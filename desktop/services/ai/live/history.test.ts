import { describe, expect, it } from 'vitest';
import { compactHistory, RECENT_TOOL_MESSAGES } from './history.js';

const bulky = 'x'.repeat(2400);
const trimmed = /characters of older tool output trimmed/;

function toolMessage(
  provider: 'anthropic' | 'openai' | 'gemini',
  text: string,
): Record<string, unknown> {
  if (provider === 'openai') return { role: 'tool', tool_call_id: 'call', content: text };
  if (provider === 'anthropic')
    return { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call', content: text }] };
  return {
    role: 'user',
    parts: [{ functionResponse: { name: 'read', response: { result: text } } }],
  };
}

function resultText(provider: 'anthropic' | 'openai' | 'gemini', message: unknown): string {
  const item = message as Record<string, unknown>;
  if (provider === 'openai') return item.content as string;
  if (provider === 'anthropic')
    return (item.content as Record<string, unknown>[])[0]?.content as string;
  const parts = item.parts as Record<string, unknown>[];
  const call = parts[0]?.functionResponse as Record<string, unknown>;
  return (call.response as Record<string, unknown>).result as string;
}

describe('conversation tool-result trimming', () => {
  it.each(['anthropic', 'openai', 'gemini'] as const)(
    '%s trims old bulky results but keeps the recent working context',
    (provider) => {
      const old = toolMessage(provider, bulky);
      const recent = toolMessage(provider, bulky);
      const history = [
        old,
        ...Array.from({ length: RECENT_TOOL_MESSAGES - 1 }, () => toolMessage(provider, 'small')),
        recent,
      ];
      const compact = compactHistory(provider, history);
      expect(resultText(provider, compact[0])).toMatch(trimmed);
      expect(resultText(provider, compact[0]).length).toBeLessThan(bulky.length);
      expect(compact.at(-1)).toBe(recent);
      expect(resultText(provider, history[0])).toBe(bulky);
    },
  );

  it('does not modify assistant reasoning, tool calls or small results', () => {
    const thought = {
      role: 'model',
      parts: [
        { text: 'reasoning', thoughtSignature: 'signed' },
        { functionCall: { name: 'read', args: {} } },
      ],
    };
    const history = [
      thought,
      ...Array.from({ length: RECENT_TOOL_MESSAGES + 1 }, () =>
        toolMessage('gemini', 'short result'),
      ),
    ];
    const compact = compactHistory('gemini', history);
    expect(compact[0]).toBe(thought);
    expect(compact.slice(1)).toEqual(history.slice(1));
  });

  it('trims Gemini errors as well as successful results', () => {
    const error = {
      role: 'user',
      parts: [{ functionResponse: { name: 'read', response: { error: bulky } } }],
    };
    const history = [
      error,
      ...Array.from({ length: RECENT_TOOL_MESSAGES }, () => toolMessage('gemini', 'recent')),
    ];
    const compact = compactHistory('gemini', history)[0] as {
      parts: { functionResponse: { response: { error: string } } }[];
    };
    expect(compact.parts[0]?.functionResponse.response.error).toMatch(trimmed);
  });
});
