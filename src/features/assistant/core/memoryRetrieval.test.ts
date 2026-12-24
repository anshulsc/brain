import { describe, expect, it } from 'vitest';

import { recallMemories, validOn } from './memoryRetrieval';
import type { Memory } from './memory';

const fact = (id: string, text: string, over: Partial<Memory> = {}): Memory => ({
  id,
  text,
  topic: 'response style',
  origin: 'owner',
  status: 'active',
  source: { kind: 'conversation', conversationId: 'chat-1' },
  observedAt: 100,
  at: 100,
  validFrom: null,
  validUntil: null,
  lastConfirmedAt: 100,
  replaces: null,
  ...over,
});
const request = (query = '', over: { asOf?: string | null; includeHistory?: boolean; limit?: number } = {}) => ({
  query,
  asOf: over.asOf ?? null,
  includeHistory: over.includeHistory ?? false,
  limit: over.limit ?? 6,
});
const now = new Date('2026-11-19T12:00:00');

describe('temporal memory retrieval', () => {
  it('distinguishes observation time from explicit effective dates', () => {
    const memories = [
      fact('before', 'Workshop in Lisbon', { topic: 'travel', validUntil: '2026-11-19' }),
      fact('now', 'Lives in Berlin', { topic: 'home city', validFrom: '2026-11-19' }),
      fact('later', 'Sprint in Munich', { topic: 'travel', validFrom: '2026-11-20' }),
    ];
    expect(recallMemories(memories, request('travel'), now).matches.map((item) => item.id)).toEqual([]);
    const historical = recallMemories(memories, request('Lisbon', { asOf: '2026-11-18' }), now);
    expect(historical.matches.map((item) => item.id)).toEqual(['before']);
    expect(historical.as_of).toBe('2026-11-18');
    expect(recallMemories(memories, request('Berlin', { asOf: '2026-11-18' }), now).matches).toHaveLength(0);
    expect(recallMemories(memories, request('Berlin'), now).matches.map((item) => item.id)).toEqual(['now']);
    expect(validOn(memories[0] as Memory, '2026-11-19')).toBe(false);
  });

  it('does not silently forget expired or replaced evidence when history is asked for', () => {
    const memories = [
      fact('old', 'Preferred long answers', { validUntil: '2026-01-01' }),
      fact('current', 'Prefers short answers', { replaces: 'old' }),
      fact('replaced', 'Old wording', { status: 'superseded' }),
      fact('pending', 'Might prefer examples', { status: 'pending', origin: 'inferred', lastConfirmedAt: null }),
    ];
    expect(recallMemories(memories, request('answers'), now).matches.map((item) => item.id)).toEqual(['current']);
    const history = recallMemories(memories, request('', { includeHistory: true }), now);
    expect(history.matches.map((item) => item.id)).toEqual(expect.arrayContaining(['old', 'current', 'replaced', 'pending']));
    expect(history.pending_review).toBe(1);
    expect(recallMemories(memories, request('Pending', { includeHistory: false }), now).matches).toHaveLength(0);
  });

  it('returns all active alternatives on a matched topic as an unresolved conflict', () => {
    const memories = [
      fact('berlin', 'Lives in Berlin', { topic: 'home city' }),
      fact('munich', 'Lives in Munich', { topic: 'home city', at: 300, lastConfirmedAt: 300 }),
      fact('short', 'Prefers short answers', { topic: 'response style' }),
    ];
    const result = recallMemories(memories, request('Berlin'), now);
    expect(result.matches.map((item) => item.id)).toEqual(['berlin']);
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0]?.memories.map((item) => item.id)).toEqual(expect.arrayContaining(['berlin', 'munich']));
    expect(result.guidance).toContain('instead of choosing one');
    const resolved = recallMemories(memories.map((memory) => memory.id === 'berlin' ? { ...memory, status: 'superseded' as const } : memory), request('Berlin'), now);
    expect(resolved.conflicts).toHaveLength(0);
  });

  it('returns explicit absence rather than invented or semantically nearby evidence', () => {
    const result = recallMemories([fact('short', 'Prefers concise replies')], request('favourite beverage'), now);
    expect(result.matches).toEqual([]);
    expect(result.guidance).toContain('do not fill the gap');
    expect(result.matches).toHaveLength(0);
  });

  it('keeps direct recall bounded and field includes inspectable provenance', () => {
    const memories = Array.from({ length: 60 }, (_, index) => fact(`memo-${String(index)}`, `Response preference ${String(index)}`, { topic: `preference ${String(index)}` }));
    const result = recallMemories(memories, request('Response'), now);
    expect(result.matches).toHaveLength(6);
    expect(result.matches[0]).toMatchObject({
      origin: 'owner',
      source: { kind: 'conversation', conversationId: 'chat-1' },
      observed_at: 100,
      valid_from: null,
      valid_until: null,
      last_confirmed_at: 100,
    });
    expect(result.matches[0]).not.toHaveProperty('at');
    expect(JSON.stringify(result).length).toBeLessThan(JSON.stringify(memories.map(({ id, text }) => `- ${id}: ${text}`)).length);
  });

  it('bounds conflict evidence as well as direct matches and says when it is incomplete', () => {
    const memories = Array.from({ length: 20 }, (_, index) => fact(`city-${String(index)}`, `Lives in city ${String(index)}`, { topic: 'home city' }));
    const result = recallMemories(memories, request('city 1', { limit: 2 }), now);
    expect(result.conflicts[0]?.memories).toHaveLength(2);
    expect(result.conflicts[0]).toMatchObject({ total: 20, truncated: true });
    expect(result.guidance).toContain('truncated');
  });

  it('rejects malformed temporal filters', () => {
    expect(() => recallMemories([], request('', { asOf: '2025-02-29' }), now)).toThrow(/real calendar/);
    expect(() => recallMemories([], request('', { asOf: 'yesterday' }), now)).toThrow(/YYYY-MM-DD/);
  });
});
