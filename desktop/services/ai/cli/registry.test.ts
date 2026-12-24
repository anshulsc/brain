import { describe, expect, it } from 'vitest';
import {
  ANTIGRAVITY_CLI_ADAPTER,
  CLAUDE_CLI_ADAPTER,
  CODEX_CLI_ADAPTER,
  GEMINI_CLI_ADAPTER,
  KIMI_CLI_ADAPTER,
  OPENCODE_CLI_ADAPTER,
} from './adapters.js';
import { spawnCliProcess } from './process.js';
import { listCliAgents, parseCliVersionOutput } from './registry.js';
import { CLI_AGENT_IDS, isCliAgentId, isCliPermissionMode } from '../../../../shared/ipc/cli.js';

describe('multi-agent CLI adapters', () => {
  it('validates known CLI agent ids', () => {
    for (const id of CLI_AGENT_IDS) expect(isCliAgentId(id)).toBe(true);
    expect(isCliAgentId('unknown-agent')).toBe(false);
  });

  it('builds fresh and resumed worker arguments for every supported CLI', () => {
    const base = { prompt: 'Fix the bug', cwd: '/tmp/repo' };

    const kimiArgs = KIMI_CLI_ADAPTER.buildWorkerArgs({
      ...base,
      agent: 'kimi',
      permissionMode: 'full-access',
      model: 'kimi-code',
      sessionId: 'session_1',
    });
    expect(kimiArgs).toEqual([
      '--prompt', 'Fix the bug', '--output-format', 'stream-json', '--model', 'kimi-code', '--session', 'session_1',
    ]);
    expect(kimiArgs).not.toContain('--yolo');
    expect(kimiArgs).not.toContain('--auto');
    expect(kimiArgs).not.toContain('--plan');
    expect(CLAUDE_CLI_ADAPTER.buildWorkerArgs({ ...base, agent: 'claude', model: 'claude-sonnet-4-6', effort: 'high', sessionId: 's-2' })).toEqual([
      '-p', 'Fix the bug', '--output-format', 'stream-json', '--verbose',
      '--permission-mode', 'acceptEdits', '--model', 'claude-sonnet-4-6', '--effort', 'high', '--resume', 's-2',
    ]);
    expect(CODEX_CLI_ADAPTER.buildWorkerArgs({ ...base, agent: 'codex', effort: 'medium' })).toEqual([
      'exec', '--json', '--full-auto', '-C', '/tmp/repo', '-c', 'model_reasoning_effort="medium"', 'Fix the bug',
    ]);
    expect(CODEX_CLI_ADAPTER.buildWorkerArgs({ ...base, agent: 'codex', sessionId: 'thr_9' })).toEqual([
      'exec', 'resume', 'thr_9', '--json', '--full-auto', 'Fix the bug',
    ]);
    expect(GEMINI_CLI_ADAPTER.buildWorkerArgs({ ...base, agent: 'gemini', model: 'gemini-3-pro' })).toContain('-m');
    expect(OPENCODE_CLI_ADAPTER.buildWorkerArgs({ ...base, agent: 'opencode', sessionId: 'oc_1' })).toContain('--session');
    expect(
      ANTIGRAVITY_CLI_ADAPTER.buildWorkerArgs({
        ...base,
        agent: 'antigravity',
        model: 'claude-sonnet-4-6',
        effort: 'high',
        sessionId: 'conv_7',
      }),
    ).toEqual([
      '-p', 'Fix the bug', '--output-format', 'stream-json', '--mode', 'accept-edits',
      '--model', 'claude-sonnet-4-6', '--effort', 'high', '--resume', 'conv_7',
    ]);

    // 4-tier permission flags across Claude, Antigravity, Codex, and Gemini.
    expect(isCliPermissionMode('read-only')).toBe(true);
    expect(isCliPermissionMode('invalid')).toBe(false);
    expect(CLAUDE_CLI_ADAPTER.buildWorkerArgs({ ...base, agent: 'claude', permissionMode: 'read-only' })).toContain('plan');
    expect(CLAUDE_CLI_ADAPTER.buildWorkerArgs({ ...base, agent: 'claude', permissionMode: 'full-access' })).toContain('--dangerously-skip-permissions');
    expect(ANTIGRAVITY_CLI_ADAPTER.buildWorkerArgs({ ...base, agent: 'antigravity', permissionMode: 'read-only' })).toEqual([
      '-p', 'Fix the bug', '--output-format', 'stream-json', '--mode', 'plan', '--sandbox',
    ]);
    expect(ANTIGRAVITY_CLI_ADAPTER.buildWorkerArgs({ ...base, agent: 'antigravity', permissionMode: 'full-access' })).toEqual([
      '-p', 'Fix the bug', '--output-format', 'stream-json', '--mode', 'auto', '--dangerously-skip-permissions',
    ]);
    expect(CODEX_CLI_ADAPTER.buildWorkerArgs({ ...base, agent: 'codex', permissionMode: 'read-only' })).toContain('read-only');
    expect(GEMINI_CLI_ADAPTER.buildWorkerArgs({ ...base, agent: 'gemini', permissionMode: 'full-access' })).toContain('--yolo');
    expect(GEMINI_CLI_ADAPTER.buildWorkerArgs({ ...base, agent: 'gemini', permissionMode: 'read-only' })).toContain('plan');
  });

  it('extracts clean CLI versions from --version stdout', () => {
    expect(parseCliVersionOutput('1.5.18\n')).toBe('1.5.18');
    expect(parseCliVersionOutput('2.1.45 (Claude Code)')).toBe('2.1.45');
    expect(parseCliVersionOutput('kimi, version v0.24.0-beta.1')).toBe('0.24.0-beta.1');
    expect(parseCliVersionOutput('')).toBeNull();
  });

  it('parses NDJSON streams and session ids for all five adapters', () => {
    const kimiOut = [
      '{"role":"meta","type":"session.resume_hint","session_id":"session_kimi_1"}',
      '{"role":"assistant","content":"All tests pass."}',
    ].join('\n');
    expect(KIMI_CLI_ADAPTER.parseWorkerStdout(kimiOut)).toEqual({
      sessionId: 'session_kimi_1',
      text: 'All tests pass.',
    });

    const claudeOut = [
      'Starting claude...',
      '{"type":"system","session_id":"claude_sess_7"}',
      '{"type":"assistant","message":{"content":[{"type":"text","text":"Working..."}]}}',
      '{"type":"result","session_id":"claude_sess_7","result":"Completed cleanly."}',
    ].join('\n');
    expect(CLAUDE_CLI_ADAPTER.parseWorkerStdout(claudeOut)).toEqual({
      sessionId: 'claude_sess_7',
      text: 'Completed cleanly.',
    });

    const codexOut = [
      '{"type":"thread.started","thread_id":"thr_abc"}',
      '{"type":"item.completed","item":{"type":"agent_message","text":"Patched 2 files."}}',
    ].join('\n');
    expect(CODEX_CLI_ADAPTER.parseWorkerStdout(codexOut)).toEqual({
      sessionId: 'thr_abc',
      text: 'Patched 2 files.',
    });

    const geminiOut = [
      '{"type":"init","session_id":"gem_42"}',
      '{"type":"message","role":"assistant","content":"Done with refactor."}',
    ].join('\n');
    expect(GEMINI_CLI_ADAPTER.parseWorkerStdout(geminiOut)).toEqual({
      sessionId: 'gem_42',
      text: 'Done with refactor.',
    });

    const opencodeOut = [
      '{"type":"text","sessionID":"oc_99","part":{"text":"OpenCode reply."}}',
    ].join('\n');
    expect(OPENCODE_CLI_ADAPTER.parseWorkerStdout(opencodeOut)).toEqual({
      sessionId: 'oc_99',
      text: 'OpenCode reply.',
    });

    const agyOut = [
      '{"type":"assistant","conversation_id":"agy_conv_1","message":{"content":[{"type":"text","text":"Checking files"}]}}',
      '{"type":"result","conversation_id":"agy_conv_1","result":"Antigravity complete.","usage":{"input_tokens":300,"output_tokens":90,"cached_tokens":20}}',
    ].join('\n');
    expect(ANTIGRAVITY_CLI_ADAPTER.parseWorkerStdout(agyOut)).toEqual({
      sessionId: 'agy_conv_1',
      text: 'Antigravity complete.',
      usage: { inputTokens: 300, outputTokens: 90, cachedTokens: 20 },
    });
  });

  it('lists all registered CLI agents with installation status and model catalogs', async () => {
    const list = await listCliAgents(true);
    expect(list.map((a) => a.id)).toEqual([...CLI_AGENT_IDS]);
    for (const item of list) {
      expect(typeof item.installed).toBe('boolean');
      expect(item.models.length).toBeGreaterThan(1);
    }
  });

  it('cancels a running child process via AbortSignal', async () => {
    const controller = new AbortController();
    const promise = spawnCliProcess({
      executable: process.execPath,
      args: ['-e', 'setTimeout(() => {}, 10000)'],
      cwd: process.cwd(),
      timeoutMs: 10_000,
      outputLimit: 1024,
      signal: controller.signal,
    });
    setTimeout(() => { controller.abort(); }, 80);
    await expect(promise).rejects.toThrow('stopped by the owner');
  });
});
