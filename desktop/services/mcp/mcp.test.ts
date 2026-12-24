import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildBrainMcpSnippet,
  invokeWorkspaceMcpTool,
  listWorkspaceMcpServers,
} from './client.js';
import { loadKnowledgeSnapshot, saveKnowledgeSnapshot } from './knowledgeStore.js';
import { handleBrainMcpRequest } from './server.js';

describe('Brain-as-MCP-Server & Native MCP Client Hub', () => {
  it('handles initialize, tools/list, resources/read, search, memory, sessions, and draft notes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-mcp-unit-'));
    const snapshotPath = join(dir, 'snapshot.json');
    const inboxDir = join(dir, 'inbox');
    try {
      saveKnowledgeSnapshot(snapshotPath, {
        updatedAt: 1000,
        nodes: [
          {
            id: 'node_arch',
            type: 'project',
            title: 'Brain Agent Harness',
            summary: 'Seatbelt + checkpoints + MCP',
            body: 'Always keep shared/ipc pure TypeScript.',
            tags: ['architecture', 'harness'],
            areas: ['craft'],
            status: 'active',
            updatedAt: 1000,
          },
        ],
        memories: [
          {
            id: 'mem_1',
            text: 'Prefers Vitest and zero external dependencies where Node built-ins exist.',
            category: 'engineering',
            updatedAt: 1000,
          },
        ],
      });
      expect(loadKnowledgeSnapshot(snapshotPath).nodes).toHaveLength(1);

      const cfg = {
        snapshotPath,
        inboxDir,
        listRecentSessions: () => [
          { id: 'run_1', objective: 'Ship Wave 3', status: 'completed', repoPath: '/tmp/brain', updatedAt: 2000 },
        ],
      };

      const init = handleBrainMcpRequest(cfg, { jsonrpc: '2.0', id: 1, method: 'initialize' });
      expect(init?.result).toMatchObject({ serverInfo: { name: 'brain-mcp' } });

      const tools = handleBrainMcpRequest(cfg, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
      expect((tools?.result as { tools: unknown[] }).tools).toHaveLength(5);

      const search = handleBrainMcpRequest(cfg, {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'brain_search_nodes', arguments: { query: 'harness' } },
      });
      expect(JSON.stringify(search?.result)).toContain('Brain Agent Harness');

      const got = handleBrainMcpRequest(cfg, {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'brain_get_node', arguments: { id: 'node_arch' } },
      });
      expect(JSON.stringify(got?.result)).toContain('Always keep shared/ipc pure TypeScript.');

      const mem = handleBrainMcpRequest(cfg, {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'brain_search_memory', arguments: { query: 'Vitest' } },
      });
      expect(JSON.stringify(mem?.result)).toContain('zero external dependencies');

      const sessions = handleBrainMcpRequest(cfg, {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'brain_list_recent_sessions', arguments: { limit: 5 } },
      });
      expect(JSON.stringify(sessions?.result)).toContain('Ship Wave 3');

      const draft = handleBrainMcpRequest(cfg, {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: {
          name: 'brain_propose_note',
          arguments: { title: 'ADR: MCP Sync', body: 'Use local atomic JSON mirror.', tags: ['adr'] },
        },
      });
      expect(JSON.stringify(draft?.result)).toContain('Saved draft');
      expect(existsSync(inboxDir)).toBe(true);
      expect(readdirSync(inboxDir)).toHaveLength(1);

      const resRead = handleBrainMcpRequest(cfg, {
        jsonrpc: '2.0',
        id: 8,
        method: 'resources/read',
        params: { uri: 'brain://node/node_arch' },
      });
      expect(JSON.stringify(resRead?.result)).toContain('Brain Agent Harness');

      const malformed = handleBrainMcpRequest(cfg, {
        jsonrpc: '2.0',
        id: 9,
        method: 'resources/read',
        params: { uri: 'brain://node/%E0%A4%A' },
      });
      expect(malformed?.id).toBe(9);
      expect(malformed?.error?.code).toBe(-32602);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('handles a stdio server exiting before the initialize write', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-mcp-epipe-'));
    const workspace = join(dir, 'workspace');
    mkdirSync(workspace, { recursive: true });
    writeFileSync(
      join(workspace, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          early: { command: process.execPath, args: ['-e', 'process.exit(0)'] },
        },
      }),
    );
    try {
      const servers = await listWorkspaceMcpServers(workspace, true);
      expect(servers).toHaveLength(1);
      expect(servers[0]?.status).toBe('error');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('connects MCP Client Hub end-to-end over real stdio to scripts/brain-mcp-server.mjs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-mcp-e2e-'));
    const snapshotPath = join(dir, 'snapshot.json');
    const inboxDir = join(dir, 'inbox');
    const orchDbPath = join(dir, 'orch.sqlite');
    const ws = join(dir, 'workspace');
    mkdirSync(ws, { recursive: true });
    try {
      saveKnowledgeSnapshot(snapshotPath, {
        updatedAt: Date.now(),
        nodes: [
          {
            id: 'n_spec',
            type: 'note',
            title: 'MCP Protocol Spec',
            summary: 'Stdio JSON-RPC 2.0 bridge',
            tags: ['mcp'],
            areas: ['craft'],
            updatedAt: Date.now(),
          },
        ],
        memories: [],
      });

      const snippet = buildBrainMcpSnippet({
        serverScriptPath: resolve('scripts/brain-mcp-server.mjs'),
        snapshotPath,
        inboxDir,
        orchDbPath,
      });
      writeFileSync(join(ws, '.mcp.json'), snippet, 'utf8');

      const servers = await listWorkspaceMcpServers(ws, true);
      expect(servers).toHaveLength(1);
      expect(servers[0]?.name).toBe('brain');
      expect(servers[0]?.status).toBe('ready');
      expect(servers[0]?.tools.map((t) => t.name)).toContain('brain_search_nodes');

      const callRes = await invokeWorkspaceMcpTool({
        workspacePath: ws,
        serverName: 'brain',
        toolName: 'brain_search_nodes',
        arguments: { query: 'Protocol' },
      });
      expect(callRes.isError).toBe(false);
      expect(callRes.text).toContain('MCP Protocol Spec');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
