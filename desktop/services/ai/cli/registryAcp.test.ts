import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CliAgentAdapter } from '../../../../shared/ipc/cli.js';
import type { AcpStreamEvent } from './acp.js';
import { registerCliAdapter, runCliWorker } from './registry.js';

describe('production ACP transport', () => {
  it('runs ACP sessions and visibly falls back to the CLI when initialization fails', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-acp-registry-'));
    const executable = join(dir, 'agent.mjs');
    const server = `#!/usr/bin/env node
let buffer = '';
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
if (process.argv.includes('acp')) {
  process.stdin.on('data', (chunk) => {
    buffer += chunk.toString();
    let index = buffer.indexOf('\\n');
    while (index >= 0) {
      const request = JSON.parse(buffer.slice(0, index));
      buffer = buffer.slice(index + 1);
      if (request.method === 'initialize') {
        if (process.env.TEST_ACP_FAIL === '1') send({ jsonrpc: '2.0', id: request.id, error: { message: 'unsupported' } });
        else send({ jsonrpc: '2.0', id: request.id, result: {} });
      } else if (request.method === 'session/new') {
        send({ jsonrpc: '2.0', id: request.id, result: { sessionId: 'acp_session_1' } });
      } else if (request.method === 'session/prompt') {
        send({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'tool_call', toolCallId: 'tool-1', title: 'Read a.ts', kind: 'read', status: 'in_progress' } } });
        send({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'tool_call_update', title: 'Read a.ts', kind: 'read', status: 'completed', output: 'Done' } } });
        send({ jsonrpc: '2.0', id: 99, method: 'session/request_permission', params: { toolCall: { toolCallId: 'tool-1', title: 'Read a.ts', kind: 'read' }, options: [{ optionId: 'allow', kind: 'allow_once' }] } });
        send({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { text: 'ACP reply' } } } });
        send({ jsonrpc: '2.0', id: request.id, result: { stopReason: 'end_turn' } });
      }
      index = buffer.indexOf('\\n');
    }
  });
} else {
  console.log('CLI fallback');
  process.exit(0);
}
`;
    writeFileSync(executable, server, { mode: 0o755 });
    chmodSync(executable, 0o755);
    const adapter: CliAgentAdapter = {
      id: 'antigravity',
      label: 'Test ACP agent',
      binary: 'agent',
      authHint: '',
      supportsEffort: false,
      models: [],
      supportsAcp: true,
      findExecutable: () => executable,
      acpArgs: () => ['acp'],
      buildWorkerArgs: () => ['--cli'],
      parseWorkerStdout: (stdout) => ({ text: stdout }),
    };
    const unregister = registerCliAdapter(adapter);
    try {
      const streamed: string[] = [];
      const activity: AcpStreamEvent[] = [];
      const acp = await runCliWorker({
        agent: 'antigravity',
        prompt: 'Hello',
        cwd: dir,
        transport: 'acp',
        sandbox: false,
        onOutput: (chunk) => {
          streamed.push(chunk);
        },
        onAcpEvent: (event) => {
          activity.push(event);
        },
      });
      expect(acp).toMatchObject({ text: 'ACP reply', sessionId: 'acp_session_1', exitCode: 0 });
      expect(streamed).toContain('ACP reply');
      expect(streamed.join('')).toContain('[ACP completed] Read a.ts');
      const tools = activity.filter((event) => event.type === 'tool');
      expect(tools.map((event) => event.event.phase)).toEqual(['start', 'finish']);
      expect(tools.map((event) => event.event.toolCallId)).toEqual(['tool-1', 'tool-1']);
      expect(activity.some((event) => event.type === 'text' && event.delta === 'ACP reply')).toBe(
        true,
      );
      expect(
        activity.some(
          (event) =>
            event.type === 'permission' &&
            event.event.toolCallId === 'tool-1' &&
            event.event.outcome === 'approved',
        ),
      ).toBe(true);

      const warnings: string[] = [];
      const fallback = await runCliWorker({
        agent: 'antigravity',
        prompt: 'Hello',
        cwd: dir,
        transport: 'acp',
        sandbox: false,
        env: { TEST_ACP_FAIL: '1' },
        onStderr: (chunk) => {
          warnings.push(chunk);
        },
      });
      expect(fallback.text).toBe('CLI fallback\n');
      expect(warnings.join('')).toContain('falling back to CLI streaming');
    } finally {
      unregister();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
