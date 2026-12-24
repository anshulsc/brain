import { describe, expect, it } from 'vitest';
import { KIMI_MODEL, kimiArguments, readKimiResponse } from './kimi.js';
import type { AiChatRequest } from '../../../../shared/ipc/ai.js';

const request = (history: unknown[] = [], input: AiChatRequest['input'] = { text: 'hello' }): AiChatRequest => ({
  provider: 'kimi',
  model: KIMI_MODEL,
  thinking: 'default',
  system: 'SYSTEM',
  tools: [{ name: 'search_nodes', description: 'Find', parameters: { type: 'object' } }],
  history,
  input,
});

const body = (args: string[]): Record<string, unknown> =>
  JSON.parse(args[args.indexOf('--prompt') + 1] ?? '') as Record<string, unknown>;

const output = (content: string): string => [
  JSON.stringify({ role: 'meta', type: 'system.version', version: '2.6.1' }),
  JSON.stringify({ role: 'assistant', content }),
  JSON.stringify({ role: 'meta', type: 'session.resume_hint', session_id: 'session_abc-123' }),
  '',
].join('\n');

describe('Kimi Code CLI', () => {
  it('starts a tool-less agent with the current Brain prompt and tools', () => {
    const args = kimiArguments(request(), '/data/brain-agent.md');
    expect(args).toContain('--output-format');
    expect(args.slice(-2)).toEqual(['--agent-file', '/data/brain-agent.md']);
    expect(body(args)).toEqual({
      system: 'SYSTEM',
      tools: request().tools,
      input: { text: 'hello' },
    });
  });

  it('resumes only the conversation’s own CLI session and sends tool results', () => {
    const results = { results: [{ id: 'k1', name: 'search_nodes', content: '[]' }] };
    const args = kimiArguments(request([{ sessionId: 'session_abc-123' }], results), '/unused.md');
    expect(args.slice(-2)).toEqual(['--session', 'session_abc-123']);
    expect(args).not.toContain('--agent-file');
    expect(body(args).input).toEqual(results);
    expect(() => kimiArguments(request([{ sessionId: 'elsewhere' }]), '/unused.md')).toThrow(/state/);
  });

  it('turns the JSON reply into Brain tool calls and keeps only the resumable session', () => {
    const reply = readKimiResponse(output(JSON.stringify({
      text: 'I found it.',
      calls: [{ name: 'search_nodes', input: { query: 'attention' } }],
    })));
    expect(reply).toMatchObject({
      history: [{ sessionId: 'session_abc-123' }],
      text: 'I found it.',
      stop: 'tools',
      calls: [{ name: 'search_nodes', input: { query: 'attention' } }],
    });
    expect(reply.calls[0]?.id).toMatch(/^kimi-/);
  });

  it('accepts a plain reply and rejects output it cannot safely interpret', () => {
    expect(readKimiResponse(output('{"text":"Done.","calls":[]}'))).toMatchObject({ stop: 'end', calls: [] });
    expect(() => readKimiResponse(output('Here is the answer.'))).toThrow();
    expect(() => readKimiResponse(output('{"text":"Done."}'))).toThrow(/format/);
    expect(() => readKimiResponse(output('{"text":"","calls":[{"input":{}}]}'))).toThrow(/tool call/);
    expect(() => readKimiResponse('')).toThrow(/session/);
  });
});
