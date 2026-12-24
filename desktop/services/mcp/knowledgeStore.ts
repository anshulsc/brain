import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { array, number, object, string } from 'zod';
import type {
  OrchKnowledgeMemorySnapshot,
  OrchKnowledgeNodeSnapshot,
  OrchKnowledgeSnapshot,
} from '../../../shared/ipc/orchestration.js';

const nodeSnapshotSchema = object({
  id: string().min(1).max(120),
  type: string().min(1).max(40),
  title: string().min(1).max(300),
  summary: string().max(2_000).optional(),
  body: string().max(32_000).optional(),
  tags: array(string().max(60)).max(32),
  areas: array(string().max(40)).max(12),
  status: string().max(40).optional(),
  updatedAt: number(),
});

const memorySnapshotSchema = object({
  id: string().min(1).max(120),
  text: string().min(1).max(4_000),
  category: string().max(60).optional(),
  updatedAt: number(),
});

const snapshotSchema = object({
  updatedAt: number(),
  nodes: array(nodeSnapshotSchema).max(5_000),
  memories: array(memorySnapshotSchema).max(2_000),
});

export function parseKnowledgeSnapshot(raw: unknown): OrchKnowledgeSnapshot {
  const parsed = snapshotSchema.parse(raw);
  return {
    updatedAt: parsed.updatedAt,
    nodes: parsed.nodes.map((n) => ({
      id: n.id,
      type: n.type,
      title: n.title,
      tags: n.tags,
      areas: n.areas,
      updatedAt: n.updatedAt,
      ...(n.summary !== undefined ? { summary: n.summary } : {}),
      ...(n.body !== undefined ? { body: n.body } : {}),
      ...(n.status !== undefined ? { status: n.status } : {}),
    })),
    memories: parsed.memories.map((m) => ({
      id: m.id,
      text: m.text,
      updatedAt: m.updatedAt,
      ...(m.category !== undefined ? { category: m.category } : {}),
    })),
  };
}

/** Atomically writes the local read-only knowledge mirror used by Brain's local MCP server. */
export function saveKnowledgeSnapshot(snapshotPath: string, snapshot: OrchKnowledgeSnapshot): void {
  const full = resolve(snapshotPath);
  mkdirSync(dirname(full), { recursive: true });
  const tmp = `${full}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, JSON.stringify(snapshot), { mode: 0o600, encoding: 'utf8' });
  renameSync(tmp, full);
  try {
    chmodSync(full, 0o600);
  } catch {
    /* ignore */
  }
  snapshotPaths.set(snapshot, full);
  refreshKnowledgeFts(full, snapshot);
}

const snapshotPaths = new WeakMap<OrchKnowledgeSnapshot, string>();

/** Reads the local knowledge mirror cleanly (returns empty snapshot if absent or malformed). */
export function loadKnowledgeSnapshot(snapshotPath: string): OrchKnowledgeSnapshot {
  const full = resolve(snapshotPath);
  if (!existsSync(full)) return { updatedAt: 0, nodes: [], memories: [] };
  try {
    const raw: unknown = JSON.parse(readFileSync(full, 'utf8'));
    const parsed = snapshotSchema.safeParse(raw);
    if (!parsed.success) return { updatedAt: 0, nodes: [], memories: [] };
    const snapshot = parseKnowledgeSnapshot(parsed.data);
    snapshotPaths.set(snapshot, full);
    return snapshot;
  } catch {
    return { updatedAt: 0, nodes: [], memories: [] };
  }
}

interface SnapshotQuery {
  terms: string[];
  phrases: string[];
  excluded: string[];
  types: string[];
  excludeTypes: string[];
  areas: string[];
  excludeAreas: string[];
  tags: string[];
  excludeTags: string[];
  statuses: string[];
  excludeStatuses: string[];
}

function parseSnapshotQuery(raw: string): SnapshotQuery {
  const query: SnapshotQuery = {
    terms: [],
    phrases: [],
    excluded: [],
    types: [],
    excludeTypes: [],
    areas: [],
    excludeAreas: [],
    tags: [],
    excludeTags: [],
    statuses: [],
    excludeStatuses: [],
  };
  for (const match of raw.matchAll(/(-)?(?:"([^"]+)"|([^\s]+))/g)) {
    const negated = match[1] === '-';
    const value = (match[2] ?? match[3] ?? '').trim().toLowerCase();
    if (!value) continue;
    const list = negated ? query.excluded : null;
    if (match[2] !== undefined) {
      (list ?? query.phrases).push(value);
      continue;
    }
    const colon = value.indexOf(':');
    const key = colon > 0 ? value.slice(0, colon) : '';
    const operatorValue = value.slice(colon + 1).replace(/^"|"$/g, '');
    const target =
      key === 'type'
        ? negated
          ? query.excludeTypes
          : query.types
        : key === 'area'
          ? negated
            ? query.excludeAreas
            : query.areas
          : key === 'status'
            ? negated
              ? query.excludeStatuses
              : query.statuses
            : null;
    if (target) {
      const values = operatorValue
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
      target.push(
        ...(key === 'status' ? values.map((value) => value.replace(/[\s-]+/g, '_')) : values),
      );
    } else if (value.startsWith('#') && value.length > 1) {
      (negated ? query.excludeTags : query.tags).push(value.slice(1));
    } else {
      (list ?? query.terms).push(value);
    }
  }
  return query;
}

function snapshotWords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}_-]+/u)
    .filter(Boolean);
}

function withinOneEdit(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a === b) return true;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (a.length > b.length) i += 1;
    else if (b.length > a.length) j += 1;
    else {
      i += 1;
      j += 1;
    }
  }
  return true;
}

function fieldMatch(text: string, words: readonly string[], term: string): number {
  if (!text) return 0;
  let tf = 0;
  for (const word of words) {
    if (word === term || word.startsWith(term)) tf += 1;
  }
  if (tf > 0) return tf;
  if (text.includes(term)) return Math.max(1, text.split(term).length - 1);
  if (term.length < 5) return 0;
  for (const word of words) {
    if (word.length >= 4 && withinOneEdit(term, word)) tf += 0.55;
  }
  return tf;
}

interface SnapshotDocument {
  node: OrchKnowledgeNodeSnapshot;
  title: string;
  tags: string;
  summary: string;
  body: string;
  all: string;
  words: [string[], string[], string[], string[]];
  length: number;
}

function indexSnapshotNode(node: OrchKnowledgeNodeSnapshot): SnapshotDocument {
  const title = node.title.toLowerCase();
  const tags = node.tags.join(' ').toLowerCase();
  const summary = (node.summary ?? '').toLowerCase();
  const body = (node.body ?? '').toLowerCase();
  const words: [string[], string[], string[], string[]] = [
    snapshotWords(title),
    snapshotWords(tags),
    snapshotWords(summary),
    snapshotWords(body),
  ];
  return {
    node,
    title,
    tags,
    summary,
    body,
    words,
    all: [title, tags, summary, body].join('\n'),
    length: Math.max(
      1,
      words.reduce((total, field) => total + field.length, 0),
    ),
  };
}

function matchesSnapshotFilters(
  doc: SnapshotDocument,
  query: SnapshotQuery,
  typeFilter: string | undefined,
): boolean {
  const node = doc.node;
  if (typeFilter && node.type.toLowerCase() !== typeFilter) return false;
  if (query.types.length > 0 && !query.types.includes(node.type.toLowerCase())) return false;
  if (query.excludeTypes.includes(node.type.toLowerCase())) return false;
  if (query.areas.some((area) => !node.areas.some((value) => value.toLowerCase() === area)))
    return false;
  if (query.excludeAreas.some((area) => node.areas.some((value) => value.toLowerCase() === area)))
    return false;
  if (query.tags.some((tag) => !node.tags.some((value) => value.toLowerCase().includes(tag))))
    return false;
  if (query.excludeTags.some((tag) => node.tags.some((value) => value.toLowerCase().includes(tag))))
    return false;
  const status = (node.status ?? '').toLowerCase().replace(/[\s-]+/g, '_');
  if (query.statuses.length > 0 && !query.statuses.includes(status)) return false;
  if (query.excludeStatuses.includes(status)) return false;
  return !query.excluded.some((term) => doc.all.includes(term));
}

function rankSnapshotNodes(
  nodes: readonly OrchKnowledgeNodeSnapshot[],
  rawQuery: string,
  typeFilter: string | undefined,
  limit: number,
): OrchKnowledgeNodeSnapshot[] {
  const query = parseSnapshotQuery(rawQuery);
  const docs = nodes
    .map(indexSnapshotNode)
    .filter((doc) => matchesSnapshotFilters(doc, query, typeFilter));
  const positives = [...query.terms, ...query.phrases];
  if (positives.length === 0) {
    return docs
      .map((doc) => doc.node)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit);
  }
  if (docs.length === 0) return [];

  const averageLength = docs.reduce((total, doc) => total + doc.length, 0) / docs.length;
  const documentFrequency = positives.map((term) =>
    docs.reduce(
      (count, doc) => count + (fieldMatch(doc.all, doc.words.flat(), term) > 0 ? 1 : 0),
      0,
    ),
  );
  const ranked: Array<{ node: OrchKnowledgeNodeSnapshot; score: number }> = [];
  for (const doc of docs) {
    let score = 0;
    let matched = true;
    for (let termIndex = 0; termIndex < positives.length; termIndex += 1) {
      const term = positives[termIndex] ?? '';
      const df = documentFrequency[termIndex] ?? 0;
      const idf = Math.log(1 + (docs.length - df + 0.5) / (df + 0.5));
      const fields = [doc.title, doc.tags, doc.summary, doc.body];
      const weights = [4, 3, 2, 1];
      const tf = fields.reduce(
        (total, field, index) =>
          total + fieldMatch(field, doc.words[index] ?? [], term) * (weights[index] ?? 1),
        0,
      );
      if (tf <= 0) {
        matched = false;
        break;
      }
      const denominator = tf + 1.2 * (0.25 + 0.75 * (doc.length / Math.max(1, averageLength)));
      score += idf * ((tf * 2.2) / denominator);
      if (doc.title.startsWith(term)) score += 3;
    }
    if (matched) ranked.push({ node: doc.node, score });
  }
  return ranked
    .sort((a, b) => b.score - a.score || b.node.updatedAt - a.node.updatedAt)
    .slice(0, limit)
    .map((entry) => entry.node);
}

function knowledgeFtsPath(snapshotPath: string): string {
  return join(dirname(resolve(snapshotPath)), 'knowledge-fts.sqlite');
}

function refreshKnowledgeFts(snapshotPath: string, snapshot: OrchKnowledgeSnapshot): void {
  let db: DatabaseSync | null = null;
  let transaction = false;
  try {
    const path = knowledgeFtsPath(snapshotPath);
    db = new DatabaseSync(path);
    db.exec('PRAGMA busy_timeout = 3000; PRAGMA journal_mode = WAL;');
    db.exec(`
      CREATE TABLE IF NOT EXISTS knowledge_nodes (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS knowledge_meta (id INTEGER PRIMARY KEY CHECK (id = 1), updated_at REAL NOT NULL);
      CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_fts USING fts5(
        node_id UNINDEXED, title, tags, summary, body, tokenize = 'porter unicode61'
      );
    `);
    const insertNode = db.prepare('INSERT INTO knowledge_nodes (id, payload) VALUES (?, ?)');
    const insertFts = db.prepare(
      'INSERT INTO knowledge_fts (node_id, title, tags, summary, body) VALUES (?, ?, ?, ?, ?)',
    );
    db.exec('BEGIN IMMEDIATE');
    transaction = true;
    db.exec('DELETE FROM knowledge_fts; DELETE FROM knowledge_nodes; DELETE FROM knowledge_meta;');
    for (const node of snapshot.nodes) {
      insertNode.run(node.id, JSON.stringify(node));
      insertFts.run(node.id, node.title, node.tags.join(' '), node.summary ?? '', node.body ?? '');
    }
    db.prepare('INSERT INTO knowledge_meta (id, updated_at) VALUES (1, ?)').run(snapshot.updatedAt);
    db.exec('COMMIT');
    transaction = false;
    try {
      chmodSync(path, 0o600);
    } catch {
      /* chmod is best-effort on non-POSIX filesystems */
    }
  } catch {
    if (transaction) {
      try {
        db?.exec('ROLLBACK');
      } catch {
        /* preserve the JSON snapshot as the source of truth */
      }
    }
  } finally {
    try {
      db?.close();
    } catch {
      /* the optional index must never break snapshot persistence */
    }
  }
}

export function buildKnowledgeFtsQuery(rawQuery: string): string | null {
  const query = parseSnapshotQuery(rawQuery);
  const positives = [
    ...query.phrases.map((phrase) => `"${phrase.replaceAll('"', '""')}"`),
    ...query.terms.map((term) => `"${term.replaceAll('"', '""')}"*`),
  ];
  return positives.length > 0 ? positives.slice(0, 16).join(' AND ') : null;
}

function searchFtsNodes(
  snapshotPath: string,
  snapshot: OrchKnowledgeSnapshot,
  rawQuery: string,
): OrchKnowledgeNodeSnapshot[] | null {
  const expression = buildKnowledgeFtsQuery(rawQuery);
  const path = knowledgeFtsPath(snapshotPath);
  if (!expression || !existsSync(path)) return null;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    const meta = db.prepare('SELECT updated_at FROM knowledge_meta WHERE id = 1').get() as
      { updated_at: number } | undefined;
    if (meta?.updated_at !== snapshot.updatedAt) return null;
    const rows = db
      .prepare(
        `
      SELECT n.payload FROM knowledge_fts
      JOIN knowledge_nodes n ON n.id = knowledge_fts.node_id
      WHERE knowledge_fts MATCH ?
      ORDER BY bm25(knowledge_fts, 0, 4, 3, 2, 1)
      LIMIT 5000
    `,
      )
      .all(expression) as Array<{ payload: string }>;
    const nodes: OrchKnowledgeNodeSnapshot[] = [];
    for (const row of rows) {
      const parsed = nodeSnapshotSchema.safeParse(JSON.parse(row.payload) as unknown);
      if (!parsed.success) continue;
      const [node] = parseKnowledgeSnapshot({
        updatedAt: 0,
        nodes: [parsed.data],
        memories: [],
      }).nodes;
      if (node) nodes.push(node);
    }
    return nodes;
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      /* JSON search below remains available */
    }
  }
}

export function searchSnapshotNodes(
  snapshot: OrchKnowledgeSnapshot,
  query: string,
  options?: { type?: string; limit?: number },
): OrchKnowledgeNodeSnapshot[] {
  const limit = Math.min(25, Math.max(1, options?.limit ?? 10));
  const typeFilter = options?.type?.trim().toLowerCase();
  const snapshotPath = snapshotPaths.get(snapshot);
  const ftsNodes = snapshotPath ? searchFtsNodes(snapshotPath, snapshot, query) : null;
  if (ftsNodes) {
    const hits = rankSnapshotNodes(ftsNodes, query, typeFilter, limit);
    const fuzzyTerm = parseSnapshotQuery(query).terms.some((term) => term.length >= 5);
    if (hits.length > 0 || !fuzzyTerm) return hits;
  }
  return rankSnapshotNodes(snapshot.nodes, query, typeFilter, limit);
}

export function searchSnapshotMemories(
  snapshot: OrchKnowledgeSnapshot,
  query: string,
  limit = 10,
): OrchKnowledgeMemorySnapshot[] {
  const q = query.trim().toLowerCase();
  const cap = Math.min(25, Math.max(1, limit));
  const filtered = q
    ? snapshot.memories.filter(
        (m) => m.text.toLowerCase().includes(q) || (m.category ?? '').toLowerCase().includes(q),
      )
    : snapshot.memories;
  return [...filtered].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, cap);
}

export interface ProposedMcpNote {
  id: string;
  title: string;
  type: string;
  tags: string[];
  body: string;
  createdAt: number;
}

/** Saves an agent-proposed note/ADR into a local inbox folder for owner review inside Brain. */
export function writeProposedMcpNote(
  inboxDir: string,
  input: { title: string; type?: string; tags?: string[]; body: string },
): ProposedMcpNote {
  const dir = resolve(inboxDir);
  mkdirSync(dir, { recursive: true });
  const id = `draft_${randomUUID().slice(0, 12)}`;
  const note: ProposedMcpNote = {
    id,
    title: input.title.trim().slice(0, 200),
    type: (input.type ?? 'note').trim().slice(0, 40) || 'note',
    tags: (input.tags ?? [])
      .map((t) => t.trim().slice(0, 40))
      .filter(Boolean)
      .slice(0, 12),
    body: input.body.trim().slice(0, 32_000),
    createdAt: Date.now(),
  };
  writeFileSync(join(dir, `${id}.json`), JSON.stringify(note, null, 2), {
    mode: 0o600,
    encoding: 'utf8',
  });
  return note;
}
