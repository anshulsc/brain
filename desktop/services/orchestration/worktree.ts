import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { open as openAsync, rename as renameAsync, rm as rmAsync, writeFile as writeFileAsync } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import type {
  OrchDiffSnapshot,
  OrchFileContent,
  OrchGitStatusCode,
  OrchSearchMatch,
  OrchTreeEntry,
  OrchWorkspaceFile,
  OrchWriteFileResult,
} from '../../../shared/ipc/orchestration.js';

const runFile = promisify(execFile);
const MAX_DIFF_CHARS = 120_000;
const MAX_FILE_CHARS = 64_000;
const MAX_FILE_BYTES = 131_072;
const MAX_EDITOR_BYTES = 524_288;
const MAX_FILES_LIST = 250;
const MAX_TREE_ENTRIES = 2_500;
const MAX_SEARCH_MATCHES = 200;
const MAX_SEARCH_FILES = 1_200;
const MAX_NON_GIT_SEARCH_BYTES = 32 * 1024 * 1024;
const MAX_REPLACE_FILES = 200;
const DEFAULT_IGNORE_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'dist-electron',
  'build',
  '.venv',
  '.next',
  '.nuxt',
  'target',
  'coverage',
  '.cache',
  '__pycache__',
]);

export interface WorktreeInfo {
  worktreePath: string;
  branchName: string;
}

function sanitizeSlug(raw: string): string {
  const cleaned = raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  return cleaned || 'task';
}

export async function isGitRepo(dirPath: string): Promise<boolean> {
  try {
    const { stdout } = await runFile('git', ['-C', resolve(dirPath), 'rev-parse', '--is-inside-work-tree'], { timeout: 5_000 });
    return stdout.trim() === 'true';
  } catch {
    return false;
  }
}

export async function createTaskWorktree(params: {
  repoPath: string;
  worktreesRoot: string;
  runId: string;
  taskId: string;
  title: string;
}): Promise<WorktreeInfo> {
  const repo = resolve(params.repoPath);
  if (!(await isGitRepo(repo))) {
    throw new Error(`Target directory is not a git repository: ${repo}`);
  }
  const runDir = join(resolve(params.worktreesRoot), params.runId);
  mkdirSync(runDir, { recursive: true });
  const slug = sanitizeSlug(params.title);
  const shortId = params.taskId.replace(/[^a-zA-Z0-9_-]/g, '').slice(-8) || 'w1';
  const branchName = `brain-orch/${slug}-${shortId}`;
  const worktreePath = join(runDir, `${slug}-${shortId}`);
  await runFile('git', ['-C', repo, 'worktree', 'add', '-b', branchName, worktreePath, 'HEAD'], { timeout: 30_000 });
  return { worktreePath, branchName };
}

export async function summarizeWorktreeDiff(worktreePath: string): Promise<string> {
  try {
    const [statusRes, diffRes] = await Promise.all([
      runFile('git', ['-C', worktreePath, 'status', '--short'], { timeout: 10_000 }),
      runFile('git', ['-C', worktreePath, 'diff', '--stat'], { timeout: 10_000 }),
    ]);
    const parts = [
      statusRes.stdout.trim() ? `Modified files:\n${statusRes.stdout.trim()}` : '',
      diffRes.stdout.trim() ? `Diff stat:\n${diffRes.stdout.trim()}` : '',
    ].filter(Boolean);
    return parts.join('\n\n') || 'Working tree clean.';
  } catch {
    return '';
  }
}

export async function removeTaskWorktree(repoPath: string, worktreePath: string): Promise<void> {
  try {
    await runFile('git', ['-C', resolve(repoPath), 'worktree', 'remove', '--force', worktreePath], { timeout: 15_000 });
  } catch {
    // Best-effort cleanup.
  }
}

export async function currentGitBranch(dirPath: string): Promise<string | null> {
  try {
    const { stdout } = await runFile('git', ['-C', resolve(dirPath), 'rev-parse', '--abbrev-ref', 'HEAD'], { timeout: 5_000 });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

export async function readWorktreeDiff(dirPath: string): Promise<OrchDiffSnapshot> {
  const root = resolve(dirPath);
  const branch = await currentGitBranch(root);
  try {
    const [statusRes, diffRes] = await Promise.all([
      runFile('git', ['-C', root, 'status', '--short'], { timeout: 10_000, maxBuffer: 512_000 }),
      runFile('git', ['-C', root, 'diff', 'HEAD'], { timeout: 15_000, maxBuffer: 4_000_000 }).catch(() =>
        runFile('git', ['-C', root, 'diff'], { timeout: 15_000, maxBuffer: 4_000_000 }),
      ),
    ]);
    const rawDiff = diffRes.stdout;
    const truncated = rawDiff.length > MAX_DIFF_CHARS;
    return {
      worktreePath: root,
      branch,
      status: statusRes.stdout.trim(),
      diff: truncated ? rawDiff.slice(0, MAX_DIFF_CHARS) : rawDiff,
      truncated,
    };
  } catch {
    return { worktreePath: root, branch, status: '', diff: '', truncated: false };
  }
}

export async function listWorktreeFiles(dirPath: string): Promise<string[]> {
  const root = resolve(dirPath);
  try {
    const { stdout } = await runFile(
      'git',
      ['-C', root, 'ls-files', '--cached', '--others', '--exclude-standard'],
      { timeout: 10_000, maxBuffer: 2_000_000 },
    );
    return stdout.split('\n').map((line) => line.trim()).filter(Boolean).slice(0, MAX_FILES_LIST);
  } catch {
    const files: string[] = [];
    const ignore = new Set(['.git', 'node_modules', 'dist', 'build', '.venv']);
    const walk = (dir: string, prefix: string): void => {
      if (files.length >= MAX_FILES_LIST) return;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (files.length >= MAX_FILES_LIST) return;
        if (ignore.has(entry.name) || entry.isSymbolicLink()) continue;
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walk(join(dir, entry.name), rel);
        else if (entry.isFile()) files.push(rel);
      }
    };
    try { walk(root, ''); } catch { /* ignore */ }
    return files;
  }
}

export function readWorktreeFile(dirPath: string, relPath: string): OrchFileContent | null {
  const root = resolve(dirPath);
  const cleaned = relPath.trim().replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('\0')) return null;
  const full = resolve(root, cleaned);
  if (full !== root && !full.startsWith(`${root}${sep}`)) {
    throw new Error('Path escapes the worker workspace.');
  }
  const realRoot = realpathSync(root);
  const realFull = realpathSync(full);
  if (realFull !== realRoot && !realFull.startsWith(`${realRoot}${sep}`)) {
    throw new Error('Path escapes the worker workspace.');
  }
  const stat = statSync(realFull);
  if (!stat.isFile()) return null;
  const toRead = Math.min(stat.size, MAX_FILE_BYTES + 1);
  const buf = Buffer.alloc(toRead);
  const fd = openSync(realFull, 'r');
  let bytesRead: number;
  try {
    bytesRead = readSync(fd, buf, 0, toRead, 0);
  } finally {
    closeSync(fd);
  }
  const slice = buf.subarray(0, Math.min(bytesRead, MAX_FILE_BYTES));
  for (const byte of slice.subarray(0, Math.min(slice.length, 4096))) {
    if (byte === 0) {
      return { path: cleaned, content: '[Binary file preview unavailable]', truncated: false };
    }
  }
  const raw = slice.toString('utf8');
  const truncated = bytesRead > MAX_FILE_BYTES || raw.length > MAX_FILE_CHARS;
  return {
    path: cleaned,
    content: raw.length > MAX_FILE_CHARS ? raw.slice(0, MAX_FILE_CHARS) : raw,
    truncated,
  };
}

function normalizeRelPath(relPath: string): string {
  const cleaned = relPath.trim().replace(/^\/+/, '').replace(/\/+$/, '');
  if (!cleaned || cleaned.includes('\0')) {
    throw new Error('Invalid relative path.');
  }
  return cleaned;
}

function assertInsideRoot(root: string, target: string): void {
  if (target !== root && !target.startsWith(`${root}${sep}`)) {
    throw new Error('Path escapes the workspace root.');
  }
}

/** Resolves an existing path inside `dirPath`, verifying symlink containment. */
export function resolveJailedExistingPath(dirPath: string, relPath: string): { cleaned: string; full: string } {
  const root = resolve(dirPath);
  const cleaned = normalizeRelPath(relPath);
  const full = resolve(root, cleaned);
  assertInsideRoot(root, full);
  const realRoot = realpathSync(root);
  const realFull = realpathSync(full);
  assertInsideRoot(realRoot, realFull);
  return { cleaned, full: realFull };
}

/** Resolves a path that may not exist yet by checking its deepest existing ancestor. */
function resolveJailedTargetPath(dirPath: string, relPath: string): { cleaned: string; full: string } {
  const root = resolve(dirPath);
  const cleaned = normalizeRelPath(relPath);
  const full = resolve(root, cleaned);
  assertInsideRoot(root, full);
  const realRoot = realpathSync(root);

  // Reject overwriting a symlink that escapes the root.
  if (existsSync(full)) {
    const lst = lstatSync(full);
    if (lst.isSymbolicLink()) {
      const realExisting = realpathSync(full);
      assertInsideRoot(realRoot, realExisting);
    }
  }

  let ancestor = dirname(full);
  while (ancestor !== root && !existsSync(ancestor)) {
    const next = dirname(ancestor);
    if (next === ancestor) break;
    ancestor = next;
  }
  const realAncestor = realpathSync(ancestor);
  assertInsideRoot(realRoot, realAncestor);
  return { cleaned, full };
}

function parseGitShortStatus(raw: string): Map<string, OrchGitStatusCode> {
  const map = new Map<string, OrchGitStatusCode>();
  for (const line of raw.split('\n')) {
    const trimmed = line.trimEnd();
    if (trimmed.length < 4) continue;
    const xy = trimmed.slice(0, 2);
    let pathPart = trimmed.slice(3).trim();
    if (pathPart.includes(' -> ')) {
      pathPart = pathPart.split(' -> ').at(-1)?.trim() ?? pathPart;
    }
    if (pathPart.startsWith('"') && pathPart.endsWith('"')) {
      pathPart = pathPart.slice(1, -1);
    }
    if (!pathPart) continue;
    let code: OrchGitStatusCode = 'M';
    if (xy === '??') code = 'U';
    else if (xy.includes('U') || xy === 'AA' || xy === 'DD') code = 'C';
    else if (xy.includes('R')) code = 'R';
    else if (xy.includes('D')) code = 'D';
    else if (xy.includes('A')) code = 'A';
    map.set(pathPart, code);
  }
  return map;
}

export async function listWorkspaceTree(
  dirPath: string,
  options?: { showHidden?: boolean },
): Promise<OrchTreeEntry[]> {
  const root = resolve(dirPath);
  const showHidden = options?.showHidden === true;
  let gitMap = new Map<string, OrchGitStatusCode>();
  try {
    const { stdout } = await runFile('git', ['-C', root, 'status', '--short', '-uall'], {
      timeout: 6_000,
      maxBuffer: 1_000_000,
    });
    gitMap = parseGitShortStatus(stdout);
  } catch {
    // Not a git repository or git unavailable.
  }

  const entries: OrchTreeEntry[] = [];
  const walk = (dir: string, prefix: string): void => {
    if (entries.length >= MAX_TREE_ENTRIES) return;
    let dirents;
    try {
      dirents = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    dirents.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });
    for (const entry of dirents) {
      if (entries.length >= MAX_TREE_ENTRIES) return;
      if (entry.isSymbolicLink()) continue;
      if (entry.name === '.git' || entry.name === '.DS_Store') continue;
      if (entry.isDirectory() && DEFAULT_IGNORE_DIRS.has(entry.name)) continue;
      if (!showHidden && entry.name.startsWith('.') && entry.name !== '.env.example') continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        entries.push({ path: rel, name: entry.name, kind: 'dir' });
        walk(join(dir, entry.name), rel);
      } else if (entry.isFile()) {
        const gitStatus = gitMap.get(rel);
        entries.push({
          path: rel,
          name: entry.name,
          kind: 'file',
          ...(gitStatus !== undefined ? { gitStatus } : {}),
        });
      }
    }
  };
  walk(root, '');
  return entries;
}

export function readWorkspaceFileFull(dirPath: string, relPath: string): OrchWorkspaceFile | null {
  const { cleaned, full } = resolveJailedExistingPath(dirPath, relPath);
  const stat = statSync(full);
  if (!stat.isFile()) return null;
  const toRead = Math.min(stat.size, MAX_EDITOR_BYTES + 1);
  const buf = Buffer.alloc(toRead);
  const fd = openSync(full, 'r');
  let bytesRead: number;
  try {
    bytesRead = readSync(fd, buf, 0, toRead, 0);
  } finally {
    closeSync(fd);
  }
  const slice = buf.subarray(0, Math.min(bytesRead, MAX_EDITOR_BYTES));
  for (const byte of slice.subarray(0, Math.min(slice.length, 4096))) {
    if (byte === 0) {
      return {
        path: cleaned,
        content: '',
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        truncated: false,
        binary: true,
      };
    }
  }
  const truncated = bytesRead > MAX_EDITOR_BYTES;
  return {
    path: cleaned,
    content: slice.toString('utf8'),
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    truncated,
    binary: false,
  };
}

export function writeWorkspaceFile(
  dirPath: string,
  relPath: string,
  content: string,
  expectedMtimeMs?: number,
): OrchWriteFileResult {
  if (Buffer.byteLength(content, 'utf8') > 2 * 1024 * 1024) {
    throw new Error('File exceeds the 2 MB editor save limit.');
  }
  const { full } = resolveJailedTargetPath(dirPath, relPath);
  if (expectedMtimeMs !== undefined && existsSync(full)) {
    const currentStat = statSync(full);
    if (Math.abs(currentStat.mtimeMs - expectedMtimeMs) > 2) {
      const disk = readWorkspaceFileFull(dirPath, relPath);
      return {
        saved: false,
        conflict: true,
        diskContent: disk?.content ?? '',
        diskMtimeMs: currentStat.mtimeMs,
      };
    }
  }
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
  const nextStat = statSync(full);
  return { saved: true, mtimeMs: nextStat.mtimeMs, size: nextStat.size };
}

export function createWorkspaceEntry(dirPath: string, relPath: string, kind: 'file' | 'dir'): boolean {
  const { full } = resolveJailedTargetPath(dirPath, relPath);
  if (existsSync(full)) {
    throw new Error(`Already exists: ${relPath}`);
  }
  if (kind === 'dir') {
    mkdirSync(full, { recursive: true });
  } else {
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, '', 'utf8');
  }
  return true;
}

export function renameWorkspaceEntry(dirPath: string, oldRelPath: string, newRelPath: string): boolean {
  const src = resolveJailedExistingPath(dirPath, oldRelPath);
  const dst = resolveJailedTargetPath(dirPath, newRelPath);
  if (existsSync(dst.full)) {
    throw new Error(`Target already exists: ${newRelPath}`);
  }
  mkdirSync(dirname(dst.full), { recursive: true });
  renameSync(src.full, dst.full);
  return true;
}

export async function readWorkspaceFileDiff(
  dirPath: string,
  relPath?: string,
): Promise<OrchDiffSnapshot> {
  const root = resolve(dirPath);
  if (!relPath) return readWorktreeDiff(root);
  const cleaned = normalizeRelPath(relPath);
  const branch = await currentGitBranch(root);
  try {
    const [statusRes, diffRes] = await Promise.all([
      runFile('git', ['-C', root, 'status', '--short', '--', cleaned], { timeout: 8_000 }),
      runFile('git', ['-C', root, 'diff', 'HEAD', '--', cleaned], {
        timeout: 12_000,
        maxBuffer: 2_000_000,
      }).catch(() =>
        runFile('git', ['-C', root, 'diff', '--', cleaned], {
          timeout: 12_000,
          maxBuffer: 2_000_000,
        }),
      ),
    ]);
    let rawDiff = diffRes.stdout;
    // Synthesize a unified additions diff for untracked files so Changes view is still useful.
    if (!rawDiff && statusRes.stdout.trim().startsWith('??')) {
      const file = readWorkspaceFileFull(root, cleaned);
      if (file && !file.binary) {
        const lines = file.content.split('\n');
        rawDiff = [
          `diff --git a/${cleaned} b/${cleaned}`,
          'new file',
          `--- /dev/null`,
          `+++ b/${cleaned}`,
          `@@ -0,0 +1,${String(lines.length)} @@`,
          ...lines.map((l) => `+${l}`),
        ].join('\n');
      }
    }
    const truncated = rawDiff.length > MAX_DIFF_CHARS;
    return {
      worktreePath: root,
      branch,
      status: statusRes.stdout.trim(),
      diff: truncated ? rawDiff.slice(0, MAX_DIFF_CHARS) : rawDiff,
      truncated,
    };
  } catch {
    return { worktreePath: root, branch, status: '', diff: '', truncated: false };
  }
}

export async function searchWorkspaceFiles(
  dirPath: string,
  query: string,
): Promise<OrchSearchMatch[]> {
  const needle = query.trim();
  if (!needle) return [];
  const root = resolve(dirPath);

  // Fast path: git grep when in a git repository.
  if (await isGitRepo(root)) {
    try {
      const { stdout } = await runFile(
        'git',
        [
          '-C', root, 'grep', '-n', '-I', '-i', '-F',
          '--column', '--no-color', '--untracked', '-m', '5', '--', needle,
        ],
        { timeout: 8_000, maxBuffer: 2_000_000 },
      );
      const matches: OrchSearchMatch[] = [];
      for (const line of stdout.split('\n')) {
        if (!line || matches.length >= MAX_SEARCH_MATCHES) break;
        const firstColon = line.indexOf(':');
        if (firstColon <= 0) continue;
        const secondColon = line.indexOf(':', firstColon + 1);
        if (secondColon <= firstColon) continue;
        const thirdColon = line.indexOf(':', secondColon + 1);
        if (thirdColon <= secondColon) continue;
        const path = line.slice(0, firstColon);
        const lineNum = Number.parseInt(line.slice(firstColon + 1, secondColon), 10);
        const colNum = Number.parseInt(line.slice(secondColon + 1, thirdColon), 10);
        const text = line.slice(thirdColon + 1).trimEnd().slice(0, 200);
        if (Number.isFinite(lineNum) && lineNum > 0) {
          matches.push({ path, line: lineNum, column: Number.isFinite(colNum) ? colNum : 1, text });
        }
      }
      return matches;
    } catch (err) {
      // git grep exits with code 1 when there are zero matches.
      if (typeof err === 'object' && err !== null && 'code' in err && (err as { code?: number }).code === 1) {
        return [];
      }
    }
  }

  // Fallback: async bounded pure-Node text search for non-git folders (capped at 32 MB total bytes).
  const lower = needle.toLowerCase();
  const matches: OrchSearchMatch[] = [];
  const entries = await listWorkspaceTree(root, { showHidden: false });
  let scanned = 0;
  let totalBytesScanned = 0;
  for (const entry of entries) {
    if (entry.kind !== 'file') continue;
    if (
      scanned >= MAX_SEARCH_FILES ||
      matches.length >= MAX_SEARCH_MATCHES ||
      totalBytesScanned >= MAX_NON_GIT_SEARCH_BYTES
    ) {
      break;
    }
    scanned += 1;
    try {
      const { full } = resolveJailedExistingPath(root, entry.path);
      const handle = await openAsync(full, 'r');
      let buf: Buffer;
      let bytesRead = 0;
      try {
        const st = await handle.stat();
        if (!st.isFile()) continue;
        const remainingBudget = MAX_NON_GIT_SEARCH_BYTES - totalBytesScanned;
        const toRead = Math.min(st.size, MAX_EDITOR_BYTES, remainingBudget);
        if (toRead <= 0) break;
        buf = Buffer.alloc(toRead);
        const res = await handle.read(buf, 0, toRead, 0);
        bytesRead = res.bytesRead;
      } finally {
        await handle.close();
      }
      totalBytesScanned += bytesRead;
      const slice = buf.subarray(0, bytesRead);
      let isBinary = false;
      for (let b = 0; b < Math.min(slice.length, 4096); b += 1) {
        if (slice[b] === 0) {
          isBinary = true;
          break;
        }
      }
      if (isBinary) continue;
      const lines = slice.toString('utf8').split('\n');
      let perFile = 0;
      for (let i = 0; i < lines.length; i += 1) {
        const lineText = lines[i] ?? '';
        const idx = lineText.toLowerCase().indexOf(lower);
        if (idx === -1) continue;
        matches.push({
          path: entry.path,
          line: i + 1,
          column: idx + 1,
          text: lineText.trimEnd().slice(0, 200),
        });
        perFile += 1;
        if (perFile >= 5 || matches.length >= MAX_SEARCH_MATCHES) break;
      }
    } catch {
      // Skip unreadable file.
    }
  }
  return matches;
}

export interface WorkspaceReplaceOptions {
  query: string;
  replacement: string;
  isRegex?: boolean;
  caseSensitive?: boolean;
  fileGlob?: string;
  includePaths?: readonly string[];
  dryRun?: boolean;
  maxFiles?: number;
}

export interface WorkspaceReplaceFileResult {
  path: string;
  replacements: number;
}

export interface WorkspaceReplaceResult {
  filesModified: number;
  totalReplacements: number;
  files: WorkspaceReplaceFileResult[];
  truncated: boolean;
}

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compileSimpleGlob(pattern: string): RegExp {
  const cleaned = pattern.trim().replace(/^\/+/, '');
  let source = '';
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i] ?? '';
    if (ch === '*' && cleaned[i + 1] === '*') {
      source += '.*';
      i += 1;
      if (cleaned[i + 1] === '/') i += 1;
    } else if (ch === '*') {
      source += '[^/]*';
    } else if (ch === '?') {
      source += '[^/]';
    } else {
      source += escapeRegExp(ch);
    }
  }
  return new RegExp(`^${source}$`, 'i');
}

function matchesGlobPattern(relPath: string, globPattern: string): boolean {
  const patterns = globPattern
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (patterns.length === 0) return true;
  const baseName = relPath.split('/').at(-1) ?? relPath;
  return patterns.some((pattern) => {
    const re = compileSimpleGlob(pattern);
    return pattern.includes('/') ? re.test(relPath) : re.test(baseName) || re.test(relPath);
  });
}

/**
 * Project-wide safe search-and-replace inside a jailed workspace (FEAT-18).
 * Enforces symlink jail, skips binary & oversized files, caps scanned bytes at 32 MB,
 * and writes modified files atomically via temp+rename.
 */
export async function replaceInWorkspaceFiles(
  dirPath: string,
  options: WorkspaceReplaceOptions,
): Promise<WorkspaceReplaceResult> {
  const query = options.query;
  if (!query) {
    return { filesModified: 0, totalReplacements: 0, files: [], truncated: false };
  }
  const root = resolve(dirPath);
  const flags = options.caseSensitive === true ? 'g' : 'gi';
  let matcher: RegExp;
  try {
    matcher = options.isRegex === true ? new RegExp(query, flags) : new RegExp(escapeRegExp(query), flags);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid replace regex: ${detail}`, { cause: error });
  }

  const maxFiles = Math.min(MAX_REPLACE_FILES, Math.max(1, options.maxFiles ?? MAX_REPLACE_FILES));
  const candidatePaths: string[] =
    options.includePaths && options.includePaths.length > 0
      ? options.includePaths.map((p) => normalizeRelPath(p))
      : (await listWorkspaceTree(root, { showHidden: false }))
          .filter((entry) => entry.kind === 'file')
          .map((entry) => entry.path);

  const glob = options.fileGlob?.trim() ?? '';
  const files: WorkspaceReplaceFileResult[] = [];
  let totalReplacements = 0;
  let totalBytesScanned = 0;
  let truncated = false;

  for (const relPath of candidatePaths) {
    if (files.length >= maxFiles || totalBytesScanned >= MAX_NON_GIT_SEARCH_BYTES) {
      truncated = true;
      break;
    }
    if (glob && !matchesGlobPattern(relPath, glob)) continue;

    // Resolve through symlink jail — throw on explicit includePaths escape, skip otherwise.
    let full: string;
    try {
      full = resolveJailedExistingPath(root, relPath).full;
    } catch (error) {
      if (options.includePaths && options.includePaths.length > 0) throw error;
      continue;
    }

    let rawBuf: Buffer;
    let bytesRead: number;
    try {
      const handle = await openAsync(full, 'r');
      try {
        const st = await handle.stat();
        if (!st.isFile() || st.size > MAX_EDITOR_BYTES) continue;
        if (totalBytesScanned + st.size > MAX_NON_GIT_SEARCH_BYTES) {
          truncated = true;
          break;
        }
        rawBuf = Buffer.alloc(st.size);
        const res = await handle.read(rawBuf, 0, st.size, 0);
        bytesRead = res.bytesRead;
      } finally {
        await handle.close();
      }
    } catch {
      continue;
    }

    totalBytesScanned += bytesRead;
    const slice = rawBuf.subarray(0, bytesRead);
    let isBinary = false;
    for (let b = 0; b < Math.min(slice.length, 4096); b += 1) {
      if (slice[b] === 0) {
        isBinary = true;
        break;
      }
    }
    if (isBinary) continue;

    const original = slice.toString('utf8');
    let count = 0;
    matcher.lastIndex = 0;
    const updated = original.replace(matcher, (...args: unknown[]) => {
      count += 1;
      if (options.isRegex === true) {
        const matched = typeof args[0] === 'string' ? args[0] : '';
        return matched.replace(
          new RegExp(query, options.caseSensitive === true ? '' : 'i'),
          options.replacement,
        );
      }
      return options.replacement;
    });

    if (count === 0 || updated === original) continue;
    if (Buffer.byteLength(updated, 'utf8') > 2 * 1024 * 1024) continue;

    if (options.dryRun !== true) {
      const tmp = `${full}.${String(process.pid)}.${randomUUID().slice(0, 8)}.tmp`;
      try {
        await writeFileAsync(tmp, updated, 'utf8');
        await renameAsync(tmp, full);
      } catch (error) {
        try { await rmAsync(tmp, { force: true }); } catch { /* ignore */ }
        throw error;
      }
    }
    files.push({ path: relPath, replacements: count });
    totalReplacements += count;
  }

  void rmSync;
  return {
    filesModified: files.length,
    totalReplacements,
    files,
    truncated,
  };
}
