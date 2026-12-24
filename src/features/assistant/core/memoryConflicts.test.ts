import { describe, expect, it } from 'vitest';

import { readMemory, type Memory } from './memory';
import { currentConflicts, resolveMemoryConflict, undoMemoryResolution } from './memoryConflicts';
import { recallMemories } from './memoryRetrieval';

const NOW = new Date('2026-11-22T12:00:00');
const DAY = '2026-11-22';
function fact(id: string, text: string, over: Partial<Memory> = {}): Memory {
  return {
    id,
    text,
    topic: 'home city',
    origin: 'owner',
    status: 'active',
    source: { kind: 'conversation', conversationId: 'source-chat' },
    observedAt: 100,
    at: 100,
    validFrom: null,
    validUntil: null,
    lastConfirmedAt: 100,
    replaces: null,
    ...over,
  };
}
function successful(memories: Memory[], selectedId: string, now = NOW.getTime()) {
  const result = resolveMemoryConflict(memories, selectedId, now);
  if (!result.ok) throw new Error(result.error);
  return result.memories;
}

describe('memory conflict review', () => {
  it('does not manufacture conflicts from unknown topics, history, pending facts or disjoint dates', () => {
    const memories = [
      fact('legacy', 'A source-free earlier fact', { topic: null }),
      fact('pending', 'A possible future city', { origin: 'inferred', status: 'pending' }),
      fact('past', 'Lived in Berlin', { validUntil: '2026-01-01' }),
      fact('now', 'Lives in Munich', { topic: ' Home  City ', validFrom: '2026-11-01' }),
      fact('replaced', 'Lives in Rome', { status: 'superseded' }),
    ];
    expect(currentConflicts(memories, DAY)).toEqual([]);
    expect(() => currentConflicts(memories, '2026-02-30')).toThrow(/real calendar/);
  });

  it('normalizes case and whitespace within a meaningful topic', () => {
    expect(currentConflicts([
      fact('berlin', 'Lives in Berlin', { topic: ' home city ' }),
      fact('munich', 'Lives in Munich', { topic: 'HOME  city' }),
    ], DAY)).toHaveLength(1);
    expect(recallMemories([
      fact('berlin', 'Lives in Berlin', { topic: ' home city ' }),
      fact('munich', 'Lives in Munich', { topic: 'HOME  city' }),
    ], { query: 'Berlin', asOf: null, includeHistory: false, limit: 6 }, NOW).conflicts).toHaveLength(1);
  });

  it('stores a reversible owner decision without erasing provenance or an earlier correction', () => {
    const memories = [
      fact('berlin', 'Lives in Berlin', { replaces: 'older-city', observedAt: 200 }),
      fact('munich', 'Lives in Munich', { origin: 'observed', observedAt: 300 }),
    ];
    const before = structuredClone(memories);
    const resolved = successful(memories, 'munich');
    expect(resolved.find((memory) => memory.id === 'munich')).toMatchObject({
      status: 'active', origin: 'observed', source: { kind: 'conversation', conversationId: 'source-chat' },
      observedAt: 300, lastConfirmedAt: NOW.getTime(),
    });
    expect(resolved.find((memory) => memory.id === 'berlin')).toMatchObject({
      text: 'Lives in Berlin', status: 'superseded', replaces: 'older-city',
      resolution: { selectedId: 'munich', at: NOW.getTime() },
    });
    expect(memories).toEqual(before);
    expect(recallMemories(resolved, { query: 'city', asOf: null, includeHistory: false, limit: 6 }, NOW).conflicts).toHaveLength(0);

    const undone = undoMemoryResolution(resolved, 'munich', NOW.getTime() + 1);
    expect(undone.ok && undone.memory.id).toBe('munich');
    expect(restore(undone, 'berlin')).toMatchObject({ status: 'active', resolution: null, replaces: 'older-city', observedAt: 200 });
    expect(restore(undone, 'munich')).toMatchObject({ status: 'active', origin: 'observed', lastConfirmedAt: NOW.getTime() });
    expect(recallMemories(undone.ok ? undone.memories : [], { query: 'city', asOf: null, includeHistory: false, limit: 6 }, NOW).conflicts).toHaveLength(1);
    expect(undoMemoryResolution(undone.ok ? undone.memories : [], 'munich').ok).toBe(false);
  });

  it('rejects a stale, missing, independently valid or already completed decision', () => {
    const open = fact('city', 'Lives in Berlin');
    const unrelated = fact('style', 'Prefers concise answers', { topic: 'response style' });
    expect(resolveMemoryConflict([open], 'city').ok).toBe(false);
    expect(resolveMemoryConflict([open, unrelated], 'city').ok).toBe(false);
    expect(resolveMemoryConflict([open, fact('other', 'Lives in Munich', { status: 'pending' })], 'city').ok).toBe(false);
    expect(resolveMemoryConflict([open], 'missing').ok).toBe(false);
    expect(resolveMemoryConflict([{ ...open, validUntil: '2026-01-01' }], 'city').ok).toBe(false);
    expect(undoMemoryResolution([open], 'city').ok).toBe(false);
  });

  it('rejects stored resolution metadata that contradicts the record state', () => {
    const active = fact('active', 'An active fact');
    expect(readMemory({ ...active, resolution: { selectedId: 'other', at: 100 } })).toBeNull();
    const superseded = fact('retired', 'A retired fact', { status: 'superseded' });
    expect(readMemory({ ...superseded, resolution: { selectedId: 'retired', at: 100 } })).toBeNull();
    expect(readMemory({ ...superseded, resolution: { selectedId: 'winner', at: 100 } })?.resolution).toEqual({ selectedId: 'winner', at: 100 });
    expect(readMemory({ ...active, resolution: { selectedId: 'winner', at: 'unknown' } })).toBeNull();
  });
});

function restore(result: ReturnType<typeof undoMemoryResolution>, id: string): Memory {
  if (!result.ok) throw new Error(result.error);
  const found = result.memories.find((memory) => memory.id === id);
  if (!found) throw new Error(`No restored memory ${id}`);
  return found;
}
