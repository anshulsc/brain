import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { access, open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { CliAgentId } from '../../../shared/ipc/cli.js';
import type {
  OrchVaultEntry,
  OrchVaultEntryDetail,
  OrchVaultSearchQuery,
  OrchVaultTurn,
} from '../../../shared/ipc/orchestration.js';
import type { OrchestrationDb } from '../orchestration/db.js';

const MAX_SCAN_FILES = 120;
const MAX_READ_BYTES = 128 * 1024;
const MAX_BODY_CHARS = 24_000;
const MAX_TRANSCRIPT_BYTES = 256 * 1024;
const VAULT_SCHEMA_VERSION = 2;

interface DiscoveredFile {
  agentId: CliAgentId;
  filePath: string;
  mtimeMs: number;
  workspaceHint: string | null;
}

interface UpsertVaultEntry {
  id: string;
  source: 'brain' | 'external';
  agentId: CliAgentId;
  title: string;
  workspacePath: string | null;
  branchName: string | null;
  runId: string | null;
  sessionId: string | null;
  filePath: string | null;
  mtimeMs: number;
  messageCount: number;
  snippet: string;
  body: string;
  updatedAt: number;
}

interface ExternalScanSpec {
  root: string;
  ext: '.jsonl' | '.json';
  agentId: CliAgentId;
  maxDepth: number;
}

function externalScanSpecs(home: string): ExternalScanSpec[] {
  return [
    { root: join(home, '.claude', 'projects'), ext: '.jsonl', agentId: 'claude', maxDepth: 3 },
    { root: join(home, '.codex', 'sessions'), ext: '.jsonl', agentId: 'codex', maxDepth: 4 },
    { root: join(home, '.gemini', 'tmp'), ext: '.json', agentId: 'gemini', maxDepth: 4 },
    { root: join(home, '.kimi-code', 'sessions'), ext: '.jsonl', agentId: 'kimi', maxDepth: 4 },
    { root: join(home, '.kimi', 'sessions'), ext: '.jsonl', agentId: 'kimi', maxDepth: 4 },
    { root: join(home, '.local', 'share', 'opencode'), ext: '.json', agentId: 'opencode', maxDepth: 7 },
    { root: join(home, '.opencode'), ext: '.json', agentId: 'opencode', maxDepth: 6 },
    { root: join(home, '.gemini', 'antigravity'), ext: '.json', agentId: 'antigravity', maxDepth: 6 },
  ];
}

function asStr(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function asOptStr(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

function asNum(v: unknown): number {
  return typeof v === 'number' ? v : Number(v ?? 0);
}

function readHeadTailUtf8Sync(filePath: string): string {
  const st = statSync(filePath);
  const fd = openSync(filePath, 'r');
  try {
    if (st.size <= MAX_READ_BYTES) {
      const buf = Buffer.alloc(st.size);
      const n = readSync(fd, buf, 0, st.size, 0);
      return buf.subarray(0, n).toString('utf8');
    }
    const half = Math.floor(MAX_READ_BYTES / 2);
    const head = Buffer.alloc(half);
    const tail = Buffer.alloc(half);
    const n1 = readSync(fd, head, 0, half, 0);
    const n2 = readSync(fd, tail, 0, half, Math.max(0, st.size - half));
    return `${head.subarray(0, n1).toString('utf8')}\n${tail.subarray(0, n2).toString('utf8')}`;
  } finally {
    closeSync(fd);
  }
}

async function readHeadTailUtf8(filePath: string): Promise<string> {
  const st = await stat(filePath);
  const handle = await open(filePath, 'r');
  try {
    if (st.size <= MAX_READ_BYTES) {
      const buf = Buffer.alloc(st.size);
      const { bytesRead } = await handle.read(buf, 0, st.size, 0);
      return buf.subarray(0, bytesRead).toString('utf8');
    }
    const half = Math.floor(MAX_READ_BYTES / 2);
    const head = Buffer.alloc(half);
    const tail = Buffer.alloc(half);
    const first = await handle.read(head, 0, half, 0);
    const second = await handle.read(tail, 0, half, Math.max(0, st.size - half));
    return `${head.subarray(0, first.bytesRead).toString('utf8')}\n${tail.subarray(0, second.bytesRead).toString('utf8')}`;
  } finally {
    await handle.close();
  }
}

function readTranscriptPrefix(filePath: string): { text: string; truncated: boolean } {
  const st = statSync(filePath);
  const bytes = Math.min(st.size, MAX_TRANSCRIPT_BYTES);
  const fd = openSync(filePath, 'r');
  try {
    const buffer = Buffer.alloc(bytes);
    const read = readSync(fd, buffer, 0, bytes, 0);
    return { text: buffer.subarray(0, read).toString('utf8'), truncated: st.size > bytes };
  } finally {
    closeSync(fd);
  }
}

function collectFilesSync(
  root: string,
  ext: '.jsonl' | '.json',
  agentId: CliAgentId,
  maxDepth: number,
  out: DiscoveredFile[],
): void {
  if (!existsSync(root) || out.length >= MAX_SCAN_FILES * 2) return;
  const walk = (dir: string, depth: number): void => {
    if (depth > maxDepth || out.length >= MAX_SCAN_FILES * 2) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= MAX_SCAN_FILES * 2) return;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith(ext)) {
        try {
          const st = statSync(full);
          if (st.size < 20) continue;
          out.push({
            agentId,
            filePath: full,
            mtimeMs: st.mtimeMs,
            workspaceHint: basename(dir),
          });
        } catch {
          /* ignore */
        }
      }
    }
  };
  walk(root, 0);
}

async function collectFiles(
  root: string,
  ext: '.jsonl' | '.json',
  agentId: CliAgentId,
  maxDepth: number,
  out: DiscoveredFile[],
): Promise<void> {
  if (out.length >= MAX_SCAN_FILES * 2) return;
  try {
    await access(root);
  } catch {
    return;
  }
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > maxDepth || out.length >= MAX_SCAN_FILES * 2) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= MAX_SCAN_FILES * 2) return;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith(ext)) {
        try {
          const st = await stat(full);
          if (st.size < 20) continue;
          out.push({
            agentId,
            filePath: full,
            mtimeMs: st.mtimeMs,
            workspaceHint: basename(dir),
          });
        } catch {
          /* ignore */
        }
      }
    }
  };
  await walk(root, 0);
}

function parseKnownRole(value: unknown): OrchVaultTurn['role'] | null {
  const role = asStr(value).toLowerCase();
  if (role === 'user' || role === 'human') return 'user';
  if (role === 'system' || role === 'developer') return 'system';
  if (role === 'tool' || role === 'tool_result') return 'tool';
  if (role === 'assistant' || role === 'model') return 'assistant';
  return null;
}

function transcriptText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(transcriptText).filter(Boolean).join('\n');
  if (typeof value !== 'object' || value === null) return '';
  const rec = value as Record<string, unknown>;
  return transcriptText(rec.text ?? rec.content ?? rec.message ?? rec.parts);
}

/** Extracts role-preserving turns, search text, and resume metadata from a local CLI transcript. */
export function parseExternalTranscript(
  agentId: CliAgentId,
  filePath: string,
  rawText: string,
  workspaceHint: string | null,
): {
  sessionId: string;
  title: string;
  workspacePath: string | null;
  branchName: string | null;
  body: string;
  snippet: string;
  messageCount: number;
  turns: OrchVaultTurn[];
} {
  let sessionId = basename(filePath).replace(/\.(jsonl|json)$/i, '');
  let workspacePath: string | null = null;
  let branchName: string | null = null;
  let explicitTitle: string | null = null;
  const turns: OrchVaultTurn[] = [];

  const pushRecord = (rec: Record<string, unknown>, nested?: Record<string, unknown> | null): void => {
    const infoObj =
      typeof rec.info === 'object' && rec.info !== null && !Array.isArray(rec.info)
        ? (rec.info as Record<string, unknown>)
        : null;
    const role =
      parseKnownRole(rec.role) ??
      parseKnownRole(nested?.role) ??
      parseKnownRole(infoObj?.role) ??
      parseKnownRole(rec.type) ??
      'assistant';
    const text = transcriptText(
      nested?.content ?? rec.content ?? rec.text ?? rec.parts ?? rec.payload,
    ).trim();
    if (!text) return;
    if (turns.length < 2_000) turns.push({ role, text });
  };

  if (filePath.endsWith('.json')) {
    try {
      const parsed = JSON.parse(rawText) as Record<string, unknown>;
      const explicitSessionId = asOptStr(parsed.id ?? parsed.sessionID ?? parsed.sessionId ?? parsed.session_id);
      if (explicitSessionId) sessionId = explicitSessionId;
      const explicitWorkspace = asOptStr(parsed.cwd ?? parsed.directory);
      if (explicitWorkspace) workspacePath = explicitWorkspace;
      const explicitBranch = asOptStr(parsed.gitBranch ?? parsed.branch);
      if (explicitBranch) branchName = explicitBranch;
      explicitTitle = asOptStr(parsed.title);
      const messages = Array.isArray(parsed.messages) ? parsed.messages : [parsed];
      for (const message of messages) {
        if (typeof message === 'object' && message !== null && !Array.isArray(message)) {
          const msgRec = message as Record<string, unknown>;
          const nested =
            typeof msgRec.message === 'object' && msgRec.message !== null && !Array.isArray(msgRec.message)
              ? (msgRec.message as Record<string, unknown>)
              : null;
          pushRecord(msgRec, nested);
        }
      }
    } catch {
      /* Ignore malformed JSON. */
    }
  } else {
    for (const line of rawText.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('{')) continue;
      try {
        const obj = JSON.parse(trimmed) as Record<string, unknown>;
        const explicitSessionId = asOptStr(obj.sessionId ?? obj.session_id ?? obj.sessionID);
        if (explicitSessionId) sessionId = explicitSessionId;
        if (!workspacePath) workspacePath = asOptStr(obj.cwd ?? obj.directory);
        if (!branchName) branchName = asOptStr(obj.gitBranch ?? obj.branch);
        const msgObj =
          typeof obj.message === 'object' && obj.message !== null && !Array.isArray(obj.message)
            ? (obj.message as Record<string, unknown>)
            : null;
        pushRecord(obj, msgObj);
      } catch {
        /* Ignore non-JSON lines. */
      }
    }
  }

  const firstUser = turns.find((turn) => turn.role === 'user');
  const firstAssistant = turns.find((turn) => turn.role === 'assistant');
  const normalizeSnippet = (text: string): string => text.replace(/\s+/g, ' ').trim();
  const title = normalizeSnippet(firstUser?.text ?? explicitTitle ?? turns[0]?.text ?? '').slice(0, 120);
  const body = turns
    .map((turn) => `${turn.role}: ${normalizeSnippet(turn.text).slice(0, 1_000)}`)
    .join('\n')
    .slice(0, MAX_BODY_CHARS);
  const snippet = normalizeSnippet(firstAssistant?.text ?? turns[0]?.text ?? '').slice(0, 220);
  const usableWorkspaceHint = workspaceHint && existsSync(workspaceHint) ? workspaceHint : null;

  return {
    sessionId,
    title: title || `${agentId} session ${sessionId.slice(0, 12)}`,
    workspacePath: workspacePath ?? usableWorkspaceHint,
    branchName,
    body,
    snippet,
    messageCount: turns.length,
    turns,
  };
}

/** Builds a safe FTS5 MATCH expression from arbitrary user input (prevents syntax errors). */
export function buildSafeFtsQuery(rawQuery: string): string | null {
  const tokens = rawQuery
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/["'*:^()]/g, '').trim())
    .filter((t) => t.length >= 2)
    .slice(0, 10);
  if (tokens.length === 0) return null;
  return tokens.map((t) => `"${t}"*`).join(' AND ');
}

/**
 * Local SQLite FTS5 Universal AI Session Vault indexing Brain orchestration runs AND
 * external local CLI transcripts (Claude Code, Codex, Gemini CLI, Kimi Code, OpenCode, Antigravity).
 */
export class SessionVault {
  private readonly db: DatabaseSync;
  private readonly isMemory: boolean;

  constructor(dbPath: string) {
    this.isMemory = dbPath === ':memory:';
    this.db = new DatabaseSync(dbPath);
    if (!this.isMemory) {
      this.db.exec('PRAGMA journal_mode = WAL;');
    }
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA synchronous = NORMAL;

      CREATE TABLE IF NOT EXISTS vault_entries (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL CHECK (source IN ('brain', 'external')),
        agent_id TEXT NOT NULL,
        title TEXT NOT NULL,
        workspace_path TEXT,
        branch_name TEXT,
        run_id TEXT,
        session_id TEXT,
        file_path TEXT,
        mtime_ms REAL NOT NULL DEFAULT 0,
        message_count INTEGER NOT NULL DEFAULT 0,
        snippet TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS vault_fts USING fts5(
        entry_id UNINDEXED,
        title,
        body,
        workspace,
        agent,
        tokenize = 'porter unicode61'
      );

      CREATE INDEX IF NOT EXISTS idx_vault_updated ON vault_entries(updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_vault_agent_updated ON vault_entries(agent_id, updated_at DESC);
    `);

    this.migrateFtsRowIds();
  }

  private migrateFtsRowIds(): void {
    const versionRow = this.db.prepare('PRAGMA user_version').get() as Record<string, unknown> | undefined;
    const version = asNum(versionRow?.user_version);
    if (version >= VAULT_SCHEMA_VERSION) return;

    this.db.exec('BEGIN');
    try {
      this.db.exec(`
        CREATE TEMP TABLE _vault_fts_realign AS
        SELECT e.rowid AS doc_id, f.entry_id, f.title, f.body, f.workspace, f.agent
        FROM vault_fts f
        JOIN vault_entries e ON e.id = f.entry_id;
        DELETE FROM vault_fts;
        INSERT OR REPLACE INTO vault_fts (rowid, entry_id, title, body, workspace, agent)
        SELECT doc_id, entry_id, title, body, workspace, agent FROM _vault_fts_realign;
        DROP TABLE _vault_fts_realign;
      `);
      this.db.exec(`PRAGMA user_version = ${String(VAULT_SCHEMA_VERSION)};`);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  close(): void {
    if (!this.isMemory) {
      try {
        this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      } catch {
        /* ignore */
      }
    }
    this.db.close();
  }

  private prepareBrainSync(
    orchDb: OrchestrationDb,
    existingStmt: ReturnType<DatabaseSync['prepare']>,
  ): { upserts: UpsertVaultEntry[]; staleRowIds: number[] } {
    const upserts: UpsertVaultEntry[] = [];
    const staleRowIds: number[] = [];
    const runs = orchDb.listRuns(100);
    const seenRunIds = new Set<string>();

    for (const run of runs) {
      seenRunIds.add(run.id);
      const entryId = `brain:${run.id}`;
      const existing = existingStmt.get(entryId) as Record<string, unknown> | undefined;
      // Skip unchanged runs BEFORE calling expensive `getRunDetail(run.id)`.
      if (existing && asNum(existing.mtime_ms) === run.updatedAt) continue;

      const detail = orchDb.getRunDetail(run.id);
      if (!detail) continue;
      const primaryTask = detail.tasks[0];
      const primaryDispatch = detail.dispatches.at(-1);
      const agentId: CliAgentId = primaryTask?.agentId ?? primaryDispatch?.agentId ?? 'claude';

      const bodyParts = [
        run.objective,
        ...detail.tasks.map((t) => `${t.title}\n${t.spec}\n${t.summary ?? ''}`),
        ...detail.messages.map((m) => m.body),
      ]
        .filter(Boolean)
        .join('\n')
        .slice(0, MAX_BODY_CHARS);
      const snippet =
        (primaryTask?.summary?.trim() || detail.messages.at(-1)?.body.trim() || run.objective).slice(0, 220);

      upserts.push({
        id: entryId,
        source: 'brain',
        agentId,
        title: run.objective,
        workspacePath: primaryDispatch?.worktreePath ?? run.repoPath,
        branchName: primaryDispatch?.branchName ?? null,
        runId: run.id,
        sessionId: primaryDispatch?.sessionId ?? null,
        filePath: null,
        mtimeMs: run.updatedAt,
        messageCount: detail.messages.length + detail.tasks.length,
        snippet,
        body: bodyParts,
        updatedAt: run.updatedAt,
      });
    }

    const existingBrainRows = this.db
      .prepare("SELECT rowid, run_id FROM vault_entries WHERE source = 'brain'")
      .all() as Record<string, unknown>[];
    for (const row of existingBrainRows) {
      const runId = asOptStr(row.run_id);
      if (runId && seenRunIds.has(runId)) continue;
      if (!runId || !orchDb.getRun(runId)) {
        staleRowIds.push(asNum(row.rowid));
      }
    }

    return { upserts, staleRowIds };
  }

  private commitSyncBatch(upserts: readonly UpsertVaultEntry[], staleRowIds: readonly number[]): {
    indexed: number;
    pruned: number;
  } {
    if (upserts.length === 0 && staleRowIds.length === 0) {
      return { indexed: 0, pruned: 0 };
    }
    const deleteFtsStmt = this.db.prepare('DELETE FROM vault_fts WHERE rowid = ?');
    const deleteEntryStmt = this.db.prepare('DELETE FROM vault_entries WHERE rowid = ?');
    const upsertEntryStmt = this.db.prepare(
      `INSERT INTO vault_entries (
        id, source, agent_id, title, workspace_path, branch_name,
        run_id, session_id, file_path, mtime_ms, message_count, snippet, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        workspace_path = excluded.workspace_path,
        branch_name = excluded.branch_name,
        session_id = excluded.session_id,
        mtime_ms = excluded.mtime_ms,
        message_count = excluded.message_count,
        snippet = excluded.snippet,
        updated_at = excluded.updated_at
      RETURNING rowid`,
    );
    const insertFtsStmt = this.db.prepare(
      'INSERT INTO vault_fts (rowid, entry_id, title, body, workspace, agent) VALUES (?, ?, ?, ?, ?, ?)',
    );

    this.db.exec('BEGIN');
    try {
      for (const rowId of staleRowIds) {
        deleteFtsStmt.run(rowId);
        deleteEntryStmt.run(rowId);
      }
      for (const params of upserts) {
        const returned = upsertEntryStmt.get(
          params.id,
          params.source,
          params.agentId,
          params.title,
          params.workspacePath,
          params.branchName,
          params.runId,
          params.sessionId,
          params.filePath,
          params.mtimeMs,
          params.messageCount,
          params.snippet,
          params.updatedAt,
        ) as Record<string, unknown>;
        const rowId = asNum(returned.rowid);
        deleteFtsStmt.run(rowId);
        insertFtsStmt.run(rowId, params.id, params.title, params.body, params.workspacePath ?? '', params.agentId);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return { indexed: upserts.length, pruned: staleRowIds.length };
  }

  /** Syncs Brain orchestration runs and external local CLI transcripts incrementally into FTS5. */
  sync(params: { orchDb?: OrchestrationDb | null; homeDir?: string }): { indexed: number; pruned: number } {
    const existingStmt = this.db.prepare('SELECT mtime_ms FROM vault_entries WHERE id = ?');
    const upserts: UpsertVaultEntry[] = [];
    const staleRowIds: number[] = [];

    if (params.orchDb) {
      const brain = this.prepareBrainSync(params.orchDb, existingStmt);
      upserts.push(...brain.upserts);
      staleRowIds.push(...brain.staleRowIds);
    }

    const home = resolve(params.homeDir ?? homedir());
    const discovered: DiscoveredFile[] = [];
    for (const spec of externalScanSpecs(home)) {
      collectFilesSync(spec.root, spec.ext, spec.agentId, spec.maxDepth, discovered);
    }

    const discoveredPaths = new Set(discovered.map((f) => f.filePath));
    const newest = discovered.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, MAX_SCAN_FILES);

    for (const file of newest) {
      const entryId = `ext:${file.agentId}:${file.filePath}`;
      const existing = existingStmt.get(entryId) as Record<string, unknown> | undefined;
      if (existing && Math.abs(asNum(existing.mtime_ms) - file.mtimeMs) < 1) continue;
      try {
        const raw = readHeadTailUtf8Sync(file.filePath);
        const parsed = parseExternalTranscript(file.agentId, file.filePath, raw, file.workspaceHint);
        upserts.push({
          id: entryId,
          source: 'external',
          agentId: file.agentId,
          title: parsed.title,
          workspacePath: parsed.workspacePath,
          branchName: parsed.branchName,
          runId: null,
          sessionId: parsed.sessionId,
          filePath: file.filePath,
          mtimeMs: file.mtimeMs,
          messageCount: parsed.messageCount,
          snippet: parsed.snippet,
          body: parsed.body,
          updatedAt: Math.round(file.mtimeMs),
        });
      } catch {
        continue;
      }
    }

    const existingExtRows = this.db
      .prepare("SELECT rowid, file_path FROM vault_entries WHERE source = 'external'")
      .all() as Record<string, unknown>[];
    for (const row of existingExtRows) {
      const filePath = asOptStr(row.file_path);
      if (filePath && discoveredPaths.has(filePath)) continue;
      if (!filePath || !existsSync(filePath)) {
        staleRowIds.push(asNum(row.rowid));
      }
    }

    return this.commitSyncBatch(upserts, staleRowIds);
  }

  /** Non-blocking async variant using `node:fs/promises` for external transcript scanning and reads. */
  async syncAsync(params: {
    orchDb?: OrchestrationDb | null;
    homeDir?: string;
  }): Promise<{ indexed: number; pruned: number }> {
    const existingStmt = this.db.prepare('SELECT mtime_ms FROM vault_entries WHERE id = ?');
    const upserts: UpsertVaultEntry[] = [];
    const staleRowIds: number[] = [];

    if (params.orchDb) {
      const brain = this.prepareBrainSync(params.orchDb, existingStmt);
      upserts.push(...brain.upserts);
      staleRowIds.push(...brain.staleRowIds);
    }

    const home = resolve(params.homeDir ?? homedir());
    const discovered: DiscoveredFile[] = [];
    await Promise.all(
      externalScanSpecs(home).map((spec) =>
        collectFiles(spec.root, spec.ext, spec.agentId, spec.maxDepth, discovered),
      ),
    );

    const discoveredPaths = new Set(discovered.map((f) => f.filePath));
    const newest = discovered.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, MAX_SCAN_FILES);

    const pendingExternal: DiscoveredFile[] = [];
    for (const file of newest) {
      const entryId = `ext:${file.agentId}:${file.filePath}`;
      const existing = existingStmt.get(entryId) as Record<string, unknown> | undefined;
      if (existing && Math.abs(asNum(existing.mtime_ms) - file.mtimeMs) < 1) continue;
      pendingExternal.push(file);
    }

    for (const file of pendingExternal) {
      const entryId = `ext:${file.agentId}:${file.filePath}`;
      try {
        const raw = await readHeadTailUtf8(file.filePath);
        const parsed = parseExternalTranscript(file.agentId, file.filePath, raw, file.workspaceHint);
        upserts.push({
          id: entryId,
          source: 'external',
          agentId: file.agentId,
          title: parsed.title,
          workspacePath: parsed.workspacePath,
          branchName: parsed.branchName,
          runId: null,
          sessionId: parsed.sessionId,
          filePath: file.filePath,
          mtimeMs: file.mtimeMs,
          messageCount: parsed.messageCount,
          snippet: parsed.snippet,
          body: parsed.body,
          updatedAt: Math.round(file.mtimeMs),
        });
      } catch {
        continue;
      }
    }

    const existingExtRows = this.db
      .prepare("SELECT rowid, file_path FROM vault_entries WHERE source = 'external'")
      .all() as Record<string, unknown>[];
    for (const row of existingExtRows) {
      const filePath = asOptStr(row.file_path);
      if (filePath && discoveredPaths.has(filePath)) continue;
      if (!filePath) {
        staleRowIds.push(asNum(row.rowid));
        continue;
      }
      try {
        await access(filePath);
      } catch {
        staleRowIds.push(asNum(row.rowid));
      }
    }

    return this.commitSyncBatch(upserts, staleRowIds);
  }

  search(query: OrchVaultSearchQuery): OrchVaultEntry[] {
    const limit = Math.min(50, Math.max(1, query.limit ?? 25));
    const ftsExpr = buildSafeFtsQuery(query.query);
    const conditions: string[] = [];
    const params: Array<string | number> = [];

    let select = 'SELECT * FROM vault_entries';
    if (ftsExpr) {
      select = `SELECT e.*, snippet(vault_fts, 2, '', '', '…', 20) AS fts_snippet
        FROM vault_fts JOIN vault_entries e ON e.rowid = vault_fts.rowid`;
      conditions.push('vault_fts MATCH ?');
      params.push(ftsExpr);
    }
    if (query.agent) {
      conditions.push(`${ftsExpr ? 'e' : 'vault_entries'}.agent_id = ?`);
      params.push(query.agent);
    }
    if (query.source) {
      conditions.push(`${ftsExpr ? 'e' : 'vault_entries'}.source = ?`);
      params.push(query.source);
    }
    if (query.workspacePath) {
      conditions.push(`${ftsExpr ? 'e' : 'vault_entries'}.workspace_path = ?`);
      params.push(query.workspacePath);
    }
    const where = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';
    const order = ftsExpr
      ? ' ORDER BY bm25(vault_fts), e.updated_at DESC'
      : ' ORDER BY updated_at DESC';
    const rows = this.db.prepare(`${select}${where}${order} LIMIT ?`).all(...params, limit) as Record<string, unknown>[];

    return rows.map((row) => ({
      id: asStr(row.id),
      source: asStr(row.source) === 'brain' ? 'brain' : 'external',
      agentId: asStr(row.agent_id) as CliAgentId,
      title: asStr(row.title),
      workspacePath: asOptStr(row.workspace_path),
      branchName: asOptStr(row.branch_name),
      runId: asOptStr(row.run_id),
      sessionId: asOptStr(row.session_id),
      messageCount: asNum(row.message_count),
      snippet: asStr(row.fts_snippet).trim() || asStr(row.snippet),
      updatedAt: asNum(row.updated_at),
    }));
  }

  getEntry(entryId: string, orchDb?: OrchestrationDb | null): OrchVaultEntryDetail | null {
    const row = this.db.prepare('SELECT * FROM vault_entries WHERE id = ?').get(entryId) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    const entry: OrchVaultEntry = {
      id: asStr(row.id),
      source: asStr(row.source) === 'brain' ? 'brain' : 'external',
      agentId: asStr(row.agent_id) as CliAgentId,
      title: asStr(row.title),
      workspacePath: asOptStr(row.workspace_path),
      branchName: asOptStr(row.branch_name),
      runId: asOptStr(row.run_id),
      sessionId: asOptStr(row.session_id),
      messageCount: asNum(row.message_count),
      snippet: asStr(row.snippet),
      updatedAt: asNum(row.updated_at),
    };

    let turns: OrchVaultTurn[] = [];
    let truncated = false;
    const sourcePath = asOptStr(row.file_path);
    if (entry.source === 'external') {
      if (!sourcePath) return null;
      const raw = readTranscriptPrefix(sourcePath);
      truncated = raw.truncated;
      turns = parseExternalTranscript(entry.agentId, sourcePath, raw.text, entry.workspacePath).turns;
    } else {
      if (!entry.runId || !orchDb) return null;
      const detail = orchDb.getRunDetail(entry.runId);
      if (!detail) return null;
      turns.push({ role: 'user', text: detail.run.objective });
      for (const task of detail.tasks) {
        turns.push({ role: 'user', text: `${task.title}\n\n${task.spec}` });
        const dispatch = detail.dispatches.findLast((candidate) => candidate.taskId === task.id);
        const response = task.summary ?? task.evidence ?? dispatch?.lastOutputTail ?? '';
        if (response) turns.push({ role: 'assistant', text: response });
      }
      for (const message of detail.messages) {
        turns.push({
          role: message.fromHandle === 'owner' ? 'user' : message.fromHandle === 'coordinator' ? 'system' : 'assistant',
          text: message.body,
        });
      }
    }

    const capped: OrchVaultTurn[] = [];
    let remaining = MAX_TRANSCRIPT_BYTES;
    for (const turn of turns) {
      if (remaining <= 0) {
        truncated = true;
        break;
      }
      let text = turn.text;
      if (Buffer.byteLength(text, 'utf8') > remaining) {
        text = text.slice(0, remaining);
        while (Buffer.byteLength(text, 'utf8') > remaining) text = text.slice(0, -1);
        truncated = true;
      }
      capped.push({ role: turn.role, text });
      remaining -= Buffer.byteLength(text, 'utf8');
    }

    return { ...entry, sourcePath, turns: capped, truncated };
  }
}
