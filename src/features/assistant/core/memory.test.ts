import { describe, expect, it } from 'vitest';

import {
  asksToRemember,
  MAX_HISTORICAL_MEMORIES,
  pruneHistoricalMemories,
  readMemory,
  reviewMemory,
  withMemory,
  type Memory,
  type MemoryDraft,
  type MemoryOrigin,
} from './memory';

function saved(
  memories: readonly Memory[],
  text: string,
  options: { origin?: MemoryOrigin; topic?: string; replaces?: string | null; validFrom?: string | null; validUntil?: string | null } = {},
) {
  const draft: MemoryDraft = {
    text,
    topic: options.topic ?? 'response style',
    validFrom: options.validFrom ?? null,
    validUntil: options.validUntil ?? null,
    replaces: options.replaces ?? null,
  };
  const result = withMemory(memories, draft, {
    origin: options.origin ?? 'owner',
    source: { kind: 'conversation', conversationId: 'chat-1' },
  }, 1000, `memory-${String(memories.length + 1)}`);
  if (!result.ok) throw new Error(result.error);
  return result;
}

describe('assistant memory', () => {
  it('records an explicit request immediately with app-supplied provenance', () => {
    const { memory } = saved([], ' Prefers  short\nanswers ');
    expect(memory).toMatchObject({
      text: 'Prefers short answers',
      topic: 'response style',
      origin: 'owner',
      status: 'active',
      source: { kind: 'conversation', conversationId: 'chat-1' },
      observedAt: 1000,
      lastConfirmedAt: 1000,
      validFrom: null,
      validUntil: null,
      replaces: null,
    });
    expect(asksToRemember('Could you please remember this: short answers.')).toBe(true);
    expect(asksToRemember('I prefer short answers.')).toBe(false);
  });

  it('keeps inferred claims pending until the owner accepts or dismisses them', () => {
    const proposed = saved([], 'May prefer bullet points', { origin: 'inferred' });
    expect(proposed.memory).toMatchObject({ status: 'pending', lastConfirmedAt: null });
    const accepted = reviewMemory(proposed.memories, proposed.memory.id, true, 2000);
    expect(accepted.ok && accepted.memory).toMatchObject({ status: 'active', origin: 'inferred', lastConfirmedAt: 2000 });
    const pending = saved([], 'May prefer tables', { origin: 'inferred' });
    const declined = reviewMemory(pending.memories, pending.memory.id, false, 3000);
    expect(declined.ok && declined.memory.status).toBe('declined');
    expect(reviewMemory(declined.ok ? declined.memories : [], pending.memory.id, true).ok).toBe(false);
  });

  it('links a correction instead of erasing or rewriting the earlier evidence', () => {
    const earlier = saved([], 'Lives in Berlin', { topic: 'home city' });
    const corrected = saved(earlier.memories, 'Lives in Munich', { topic: 'home city', replaces: earlier.memory.id });
    expect(corrected.memory).toMatchObject({ text: 'Lives in Munich', replaces: earlier.memory.id, status: 'active' });
    expect(corrected.memories.find(({ id }) => id === earlier.memory.id)).toMatchObject({ text: 'Lives in Berlin', status: 'superseded' });
    expect(corrected.memories).toHaveLength(2);
    expect(() => saved(corrected.memories, 'Lives elsewhere', { topic: 'home city', replaces: 'removed' })).toThrow(/No current memory/);
  });

  it('does not silently replace an independent contradictory statement', () => {
    const berlin = saved([], 'Lives in Berlin', { topic: 'home city' });
    const munich = saved(berlin.memories, 'Lives in Munich', { topic: 'home city' });
    expect(munich.memories.every((memory) => memory.status === 'active')).toBe(true);
  });

  it('confirms a repeat instead of creating a duplicate or losing its id', () => {
    const initial = saved([], 'Prefers short answers');
    const repeat = saved(initial.memories, ' prefers  short answers ');
    expect(repeat.memories).toHaveLength(1);
    expect(repeat.memory).toMatchObject({ id: initial.memory.id, lastConfirmedAt: 1000 });
    const inferred = saved([], 'Might prefer short answers', { origin: 'inferred', topic: 'inferred style' });
    const direct = saved(inferred.memories, 'Might prefer short answers', { topic: 'inferred style' });
    expect(direct.memory.status).toBe('active');
  });

  it.each([
    ['', /nothing/],
    ['x'.repeat(301), /under 300/],
    ['my password is hunter2', /never kept/],
    ['the API key is AIzaSyD4f8kkkkkkkkkkkk', /never kept/],
  ])('refuses %j', (text, error) => {
    expect(() => saved([], text)).toThrow(error);
  });

  it('requires real calendar days and a later exclusive end', () => {
    for (const options of [
      { validFrom: '2025-02-29' },
      { validUntil: 'yesterday' },
      { validFrom: '2026-03-02', validUntil: '2026-03-02' },
    ]) expect(() => saved([], 'A dated fact', options)).toThrow(/real calendar|valid-until/);
    expect(() => saved([], 'A dated fact', { validFrom: '2024-02-29', validUntil: '2025-02-28' })).not.toThrow();
  });

  it('retains all deliberate records beyond the old cap', () => {
    let memories: Memory[] = [];
    for (let index = 0; index < 61; index += 1) memories = saved(memories, `Fact ${String(index)}`).memories;
    expect(memories).toHaveLength(61);
    expect(memories.at(-1)?.text).toBe('Fact 0');
  });

  it('caps historical records without evicting active memories', () => {
    const active = saved([], 'Current fact').memory;
    const historical = Array.from({ length: MAX_HISTORICAL_MEMORIES + 5 }, (_, index): Memory => ({
      ...saved([], `Historical fact ${String(index)}`).memory,
      id: `historical-${String(index)}`,
      status: 'superseded',
      at: index,
    }));
    const pruned = pruneHistoricalMemories([active, ...historical]);
    expect(pruned).toHaveLength(MAX_HISTORICAL_MEMORIES + 1);
    expect(pruned[0]).toBe(active);
    expect(pruned.some((memory) => memory.id === 'historical-0')).toBe(false);
    expect(pruned.some((memory) => memory.id === `historical-${String(MAX_HISTORICAL_MEMORIES + 4)}`)).toBe(true);
  });

  it('imports legacy facts without inventing their topic or confirmation time', () => {
    const memory = readMemory({ id: 'legacy', text: 'Prefers short answers', at: 42, extra: 'old field' });
    expect(memory).toMatchObject({ topic: null, source: { kind: 'legacy' }, origin: 'observed', observedAt: 42, lastConfirmedAt: null, status: 'active' });
    expect(readMemory({ id: 'bad', text: 'Bad range', at: 0, origin: 'owner', status: 'active', source: { kind: 'owner' }, observedAt: 0, validFrom: '2026-02-01', validUntil: '2025-01-01', lastConfirmedAt: 0, replaces: null })).toBeNull();
    expect(readMemory({ id: 'bad', text: 'my api key is AIzaSyD4f8kkkkkkkkkkkk', at: 0 })).toBeNull();
  });
});
