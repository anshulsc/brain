import { existsSync, statSync } from 'node:fs';
import {
  loadKnowledgeSnapshot,
  searchSnapshotMemories,
  searchSnapshotNodes,
  writeProposedMcpNote,
} from './knowledgeStore.js';

export interface McpJsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface McpJsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

export interface BrainMcpServerConfig {
  snapshotPath: string;
  inboxDir: string;
  listRecentSessions?: () => Array<{
    id: string;
    objective: string;
    status: string;
    repoPath: string | null;
    updatedAt: number;
  }>;
}

const PROTOCOL_VERSION = '2025-03-26';

let snapshotCache: {
  path: string;
  mtimeMs: number;
  snapshot: ReturnType<typeof loadKnowledgeSnapshot>;
} | null = null;

function loadSnapshot(config: BrainMcpServerConfig): ReturnType<typeof loadKnowledgeSnapshot> {
  const mtimeMs = existsSync(config.snapshotPath) ? statSync(config.snapshotPath).mtimeMs : 0;
  if (snapshotCache?.path === config.snapshotPath && snapshotCache.mtimeMs === mtimeMs) {
    return snapshotCache.snapshot;
  }
  const snapshot = loadKnowledgeSnapshot(config.snapshotPath);
  snapshotCache = { path: config.snapshotPath, mtimeMs, snapshot };
  return snapshot;
}

export const BRAIN_MCP_TOOLS = [
  {
    name: 'brain_search_nodes',
    description:
      'Search the user’s personal Brain Knowledge Graph (projects, specs, notes, decisions, papers, tasks) by keyword and optional node type.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keyword or phrase to search.' },
        type: { type: 'string', description: 'Optional node type filter (e.g. project, note, task, paper, concept).' },
        limit: { type: 'integer', description: 'Max results (1-25, default 10).' },
      },
      required: ['query'],
    },
  },
  {
    name: 'brain_get_node',
    description: 'Read the full Markdown body, summary, tags, and metadata of a specific Brain node by id or exact title.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Exact node id.' },
        title: { type: 'string', description: 'Case-insensitive exact title lookup if id is unknown.' },
      },
    },
  },
  {
    name: 'brain_search_memory',
    description: 'Search Brain’s local temporal memory store for personal facts, preferences, and past engineering context.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query (empty returns most recent memories).' },
        limit: { type: 'integer', description: 'Max memories to return (1-25).' },
      },
    },
  },
  {
    name: 'brain_list_recent_sessions',
    description: 'List recent coding agent orchestration runs tracked in Brain Agent Studio.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', description: 'Max runs (1-20, default 10).' },
      },
    },
  },
  {
    name: 'brain_propose_note',
    description:
      'Draft a structured note or Architecture Decision Record (ADR) into Brain’s local inbox for owner approval.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Concise title for the note or ADR.' },
        type: { type: 'string', description: 'Suggested Brain node type (default: note).' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Relevant tags.' },
        body: { type: 'string', description: 'Markdown body content.' },
      },
      required: ['title', 'body'],
    },
  },
] as const;

function textResult(text: string, isError = false): { content: Array<{ type: 'text'; text: string }>; isError?: boolean } {
  return {
    content: [{ type: 'text', text }],
    ...(isError ? { isError: true } : {}),
  };
}

function asStr(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback;
}

/**
 * Pure JSON-RPC 2.0 request handler for Brain's local MCP server.
 * Used both by `scripts/brain-mcp-server.mjs` (stdio) and unit tests.
 */
export function handleBrainMcpRequest(
  config: BrainMcpServerConfig,
  raw: McpJsonRpcRequest,
): McpJsonRpcResponse | null {
  const method = raw.method ?? '';
  const id = raw.id ?? null;

  // Notifications carry no `id` and expect no JSON-RPC response.
  if (method.startsWith('notifications/') || (raw.id === undefined && method === 'initialized')) {
    return null;
  }

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {
          tools: {},
          resources: {},
        },
        serverInfo: {
          name: 'brain-mcp',
          version: '0.9.0',
        },
      },
    };
  }

  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { tools: BRAIN_MCP_TOOLS },
    };
  }

  if (method === 'resources/list') {
    const snap = loadSnapshot(config);
    const resources = snap.nodes.slice(0, 50).map((n) => ({
      uri: `brain://node/${encodeURIComponent(n.id)}`,
      name: n.title,
      description: n.summary ?? `${n.type} node`,
      mimeType: 'text/markdown',
    }));
    return { jsonrpc: '2.0', id, result: { resources } };
  }

  if (method === 'resources/read') {
    const uri = asStr(raw.params?.uri);
    const match = /^brain:\/\/node\/(.+)$/.exec(uri);
    if (!match?.[1]) {
      return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Unknown resource URI.' } };
    }
    let nodeId: string;
    try {
      nodeId = decodeURIComponent(match[1]);
    } catch {
      return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Malformed resource URI encoding.' } };
    }
    const snap = loadSnapshot(config);
    const node = snap.nodes.find((n) => n.id === nodeId);
    if (!node) {
      return { jsonrpc: '2.0', id, error: { code: -32602, message: `Node not found: ${nodeId}` } };
    }
    const md = [
      `# ${node.title}`,
      `Type: ${node.type}${node.status ? ` · Status: ${node.status}` : ''}`,
      node.tags.length > 0 ? `Tags: ${node.tags.join(', ')}` : '',
      node.summary ? `\n> ${node.summary}` : '',
      node.body ? `\n${node.body}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    return {
      jsonrpc: '2.0',
      id,
      result: {
        contents: [{ uri, mimeType: 'text/markdown', text: md }],
      },
    };
  }

  if (method === 'tools/call') {
    const toolName = asStr(raw.params?.name);
    const args =
      typeof raw.params?.arguments === 'object' &&
      raw.params.arguments !== null &&
      !Array.isArray(raw.params.arguments)
        ? (raw.params.arguments as Record<string, unknown>)
        : {};

    if (toolName === 'brain_search_nodes') {
      const snap = loadSnapshot(config);
      const query = asStr(args.query);
      const type = asStr(args.type) || undefined;
      const limit = asInt(args.limit, 10);
      const hits = searchSnapshotNodes(snap, query, {
        ...(type ? { type } : {}),
        limit,
      });
      if (hits.length === 0) {
        return { jsonrpc: '2.0', id, result: textResult(`No Brain nodes matched "${query}".`) };
      }
      const formatted = hits
        .map(
          (n) =>
            `- **${n.title}** (\`${n.id}\`, type: ${n.type}${n.tags.length ? `, tags: ${n.tags.join(', ')}` : ''})${n.summary ? `\n  ${n.summary}` : ''}`,
        )
        .join('\n');
      return { jsonrpc: '2.0', id, result: textResult(formatted) };
    }

    if (toolName === 'brain_get_node') {
      const snap = loadSnapshot(config);
      const targetId = asStr(args.id).trim();
      const targetTitle = asStr(args.title).trim().toLowerCase();
      const node = targetId
        ? snap.nodes.find((n) => n.id === targetId)
        : targetTitle
          ? snap.nodes.find((n) => n.title.toLowerCase() === targetTitle)
          : undefined;
      if (!node) {
        return { jsonrpc: '2.0', id, result: textResult('Brain node not found.', true) };
      }
      const md = [
        `# ${node.title} (\`${node.id}\`)`,
        `- Type: ${node.type}${node.status ? ` · Status: ${node.status}` : ''}`,
        node.areas.length ? `- Areas: ${node.areas.join(', ')}` : '',
        node.tags.length ? `- Tags: ${node.tags.join(', ')}` : '',
        node.summary ? `\n## Summary\n${node.summary}` : '',
        node.body ? `\n## Content\n${node.body}` : '',
      ]
        .filter(Boolean)
        .join('\n');
      return { jsonrpc: '2.0', id, result: textResult(md) };
    }

    if (toolName === 'brain_search_memory') {
      const snap = loadSnapshot(config);
      const query = asStr(args.query);
      const limit = asInt(args.limit, 10);
      const hits = searchSnapshotMemories(snap, query, limit);
      if (hits.length === 0) {
        return { jsonrpc: '2.0', id, result: textResult('No matching temporal memories found.') };
      }
      const formatted = hits
        .map((m) => `- [${m.category ?? 'memory'}] ${m.text}`)
        .join('\n');
      return { jsonrpc: '2.0', id, result: textResult(formatted) };
    }

    if (toolName === 'brain_list_recent_sessions') {
      const limit = Math.min(20, Math.max(1, asInt(args.limit, 10)));
      const runs = (config.listRecentSessions?.() ?? []).slice(0, limit);
      if (runs.length === 0) {
        return { jsonrpc: '2.0', id, result: textResult('No recent Agent Studio sessions found.') };
      }
      const formatted = runs
        .map(
          (r) =>
            `- **${r.objective}** (\`${r.id}\`, status: ${r.status}${r.repoPath ? `, repo: ${r.repoPath}` : ''})`,
        )
        .join('\n');
      return { jsonrpc: '2.0', id, result: textResult(formatted) };
    }

    if (toolName === 'brain_propose_note') {
      const title = asStr(args.title).trim();
      const body = asStr(args.body).trim();
      if (!title || !body) {
        return { jsonrpc: '2.0', id, result: textResult('Both title and body are required.', true) };
      }
      const type = asStr(args.type).trim() || 'note';
      const tags = Array.isArray(args.tags)
        ? args.tags.filter((t): t is string => typeof t === 'string')
        : [];
      const saved = writeProposedMcpNote(config.inboxDir, { title, type, tags, body });
      return {
        jsonrpc: '2.0',
        id,
        result: textResult(`Saved draft "${saved.title}" (${saved.id}) to Brain MCP inbox.`),
      };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Unknown MCP tool: ${toolName}` },
    };
  }

  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Unsupported MCP method: ${method}` },
  };
}
