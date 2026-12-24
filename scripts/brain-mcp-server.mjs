#!/usr/bin/env node
/**
 * Standalone stdio Model Context Protocol (MCP) server exposing Brain's local Knowledge Graph,
 * temporal memory, recent Agent Studio runs, and draft note inbox to Claude Code, Codex, Kimi,
 * Gemini CLI, VS Code, or any MCP-compatible host.
 *
 * Zero external npm dependencies (uses Node 22+ built-ins + node:sqlite).
 */
import { createInterface } from 'node:readline';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DEFAULT_USER_DATA = join(homedir(), 'Library', 'Application Support', 'Brain');
const SNAPSHOT_PATH = resolve(
  process.env.BRAIN_KNOWLEDGE_SNAPSHOT || join(DEFAULT_USER_DATA, 'brain-knowledge-snapshot.json'),
);
const INBOX_DIR = resolve(
  process.env.BRAIN_MCP_INBOX_DIR || join(DEFAULT_USER_DATA, 'mcp-inbox'),
);
const ORCH_DB_PATH = resolve(
  process.env.BRAIN_ORCH_DB || join(DEFAULT_USER_DATA, 'orchestration.sqlite'),
);

const TOOLS = [
  {
    name: 'brain_search_nodes',
    description: 'Search the user’s personal Brain Knowledge Graph by keyword and optional node type.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        type: { type: 'string' },
        limit: { type: 'integer' },
      },
      required: ['query'],
    },
  },
  {
    name: 'brain_get_node',
    description: 'Read a Brain node’s full Markdown content by id or exact title.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, title: { type: 'string' } },
    },
  },
  {
    name: 'brain_search_memory',
    description: 'Search Brain’s local temporal memory entries.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' }, limit: { type: 'integer' } },
    },
  },
  {
    name: 'brain_list_recent_sessions',
    description: 'List recent Brain Agent Studio orchestration runs.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'integer' } },
    },
  },
  {
    name: 'brain_propose_note',
    description: 'Draft a Markdown note or ADR into Brain’s local MCP inbox.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        type: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        body: { type: 'string' },
      },
      required: ['title', 'body'],
    },
  },
];

let snapshotCache = { mtimeMs: -1, snapshot: { nodes: [], memories: [] } };

function loadSnapshot() {
  const mtimeMs = existsSync(SNAPSHOT_PATH) ? statSync(SNAPSHOT_PATH).mtimeMs : 0;
  if (snapshotCache.mtimeMs === mtimeMs) return snapshotCache.snapshot;
  let snapshot = { nodes: [], memories: [] };
  try {
    const parsed = JSON.parse(readFileSync(SNAPSHOT_PATH, 'utf8'));
    snapshot = {
      nodes: Array.isArray(parsed?.nodes) ? parsed.nodes : [],
      memories: Array.isArray(parsed?.memories) ? parsed.memories : [],
    };
  } catch {
    // Preserve the empty local mirror for missing or malformed paths.
  }
  snapshotCache = { mtimeMs, snapshot };
  return snapshot;
}

function listRecentRuns(limit) {
  if (!existsSync(ORCH_DB_PATH)) return [];
  try {
    const db = new DatabaseSync(ORCH_DB_PATH, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout = 3000;');
      return db
        .prepare('SELECT id, objective, status, repo_path AS repoPath, updated_at AS updatedAt FROM runs ORDER BY updated_at DESC LIMIT ?')
        .all(limit);
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

function textResult(text, isError = false) {
  return isError
    ? { content: [{ type: 'text', text }], isError: true }
    : { content: [{ type: 'text', text }] };
}

function handleRequest(req) {
  const method = String(req?.method ?? '');
  const id = req?.id ?? null;
  if (method.startsWith('notifications/') || (req?.id === undefined && method === 'initialized')) {
    return null;
  }
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2025-03-26',
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'brain-mcp', version: '0.12.0' },
      },
    };
  }
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
  if (method === 'resources/list') {
    const snap = loadSnapshot();
    return {
      jsonrpc: '2.0',
      id,
      result: {
        resources: snap.nodes.slice(0, 50).map((n) => ({
          uri: `brain://node/${encodeURIComponent(String(n.id))}`,
          name: String(n.title ?? n.id),
          description: String(n.summary ?? n.type ?? 'node'),
          mimeType: 'text/markdown',
        })),
      },
    };
  }
  if (method === 'resources/read') {
    const uri = String(req?.params?.uri ?? '');
    const m = /^brain:\/\/node\/(.+)$/.exec(uri);
    if (!m?.[1]) return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid URI.' } };
    let decodedId;
    try {
      decodedId = decodeURIComponent(m[1]);
    } catch {
      return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Malformed URI encoding.' } };
    }
    const node = loadSnapshot().nodes.find((n) => n.id === decodedId);
    if (!node) return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Node not found.' } };
    const text = [`# ${node.title}`, node.summary ? `\n> ${node.summary}` : '', node.body ? `\n${node.body}` : '']
      .filter(Boolean)
      .join('\n');
    return { jsonrpc: '2.0', id, result: { contents: [{ uri, mimeType: 'text/markdown', text }] } };
  }
  if (method === 'tools/call') {
    const name = String(req?.params?.name ?? '');
    const args = req?.params?.arguments && typeof req.params.arguments === 'object' ? req.params.arguments : {};
    if (name === 'brain_search_nodes') {
      const snap = loadSnapshot();
      const q = String(args.query ?? '').trim().toLowerCase();
      const typeFilter = String(args.type ?? '').trim().toLowerCase();
      const limit = Math.min(25, Math.max(1, Number(args.limit) || 10));
      const hits = snap.nodes
        .filter((n) => (!typeFilter || String(n.type).toLowerCase() === typeFilter))
        .filter((n) => {
          if (!q) return true;
          const hay = `${n.title ?? ''} ${(n.tags ?? []).join(' ')} ${n.summary ?? ''} ${n.body ?? ''}`.toLowerCase();
          return hay.includes(q);
        })
        .slice(0, limit);
      const out = hits.length
        ? hits.map((n) => `- **${n.title}** (\`${n.id}\`, ${n.type})${n.summary ? `\n  ${n.summary}` : ''}`).join('\n')
        : `No Brain nodes matched "${args.query ?? ''}".`;
      return { jsonrpc: '2.0', id, result: textResult(out) };
    }
    if (name === 'brain_get_node') {
      const snap = loadSnapshot();
      const idArg = String(args.id ?? '').trim();
      const titleArg = String(args.title ?? '').trim().toLowerCase();
      const node = idArg
        ? snap.nodes.find((n) => n.id === idArg)
        : snap.nodes.find((n) => String(n.title ?? '').toLowerCase() === titleArg);
      if (!node) return { jsonrpc: '2.0', id, result: textResult('Brain node not found.', true) };
      const text = [
        `# ${node.title} (\`${node.id}\`)`,
        `- Type: ${node.type}`,
        node.summary ? `\n## Summary\n${node.summary}` : '',
        node.body ? `\n## Content\n${node.body}` : '',
      ].filter(Boolean).join('\n');
      return { jsonrpc: '2.0', id, result: textResult(text) };
    }
    if (name === 'brain_search_memory') {
      const snap = loadSnapshot();
      const q = String(args.query ?? '').trim().toLowerCase();
      const limit = Math.min(25, Math.max(1, Number(args.limit) || 10));
      const hits = snap.memories
        .filter((m) => !q || `${m.text ?? ''} ${m.category ?? ''}`.toLowerCase().includes(q))
        .slice(0, limit);
      const out = hits.length
        ? hits.map((m) => `- [${m.category ?? 'memory'}] ${m.text}`).join('\n')
        : 'No matching memories found.';
      return { jsonrpc: '2.0', id, result: textResult(out) };
    }
    if (name === 'brain_list_recent_sessions') {
      const limit = Math.min(20, Math.max(1, Number(args.limit) || 10));
      const runs = listRecentRuns(limit);
      const out = runs.length
        ? runs.map((r) => `- **${r.objective}** (\`${r.id}\`, ${r.status})`).join('\n')
        : 'No recent Agent Studio sessions found.';
      return { jsonrpc: '2.0', id, result: textResult(out) };
    }
    if (name === 'brain_propose_note') {
      const title = String(args.title ?? '').trim();
      const body = String(args.body ?? '').trim();
      if (!title || !body) return { jsonrpc: '2.0', id, result: textResult('title and body required.', true) };
      mkdirSync(INBOX_DIR, { recursive: true });
      const draftId = `draft_${randomUUID().slice(0, 12)}`;
      writeFileSync(
        join(INBOX_DIR, `${draftId}.json`),
        JSON.stringify({
          id: draftId,
          title: title.slice(0, 200),
          type: String(args.type ?? 'note').slice(0, 40),
          tags: Array.isArray(args.tags) ? args.tags.map(String).slice(0, 12) : [],
          body: body.slice(0, 32_000),
          createdAt: Date.now(),
        }, null, 2),
        { mode: 0o600, encoding: 'utf8' },
      );
      return { jsonrpc: '2.0', id, result: textResult(`Saved draft "${title}" (${draftId}) to Brain inbox.`) };
    }
    return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown tool: ${name}` } };
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unsupported method: ${method}` } };
}

process.stdout.on('error', () => process.exit(0));

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const req = JSON.parse(trimmed);
    const res = handleRequest(req);
    if (res) process.stdout.write(`${JSON.stringify(res)}\n`);
  } catch (err) {
    process.stdout.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: String(err) } })}\n`,
    );
  }
});
