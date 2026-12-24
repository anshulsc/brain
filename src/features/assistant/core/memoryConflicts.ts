import { toIsoDate } from '@/core/utils/dates';
import { isMemoryDay, validOn } from './memoryDates';
import type { Memory, Remembered } from './memory';

export interface MemoryConflict {
  topic: string;
  memories: Memory[];
}

const topicKey = (topic: string): string => topic.trim().replace(/\s+/g, ' ').toLowerCase();

/** Only active claims that overlap on the same meaningful topic can be conflicts. */
export function currentConflicts(memories: readonly Memory[], day: string): MemoryConflict[] {
  if (!isMemoryDay(day)) throw new Error('Conflict dates must be real calendar days in YYYY-MM-DD format.');
  const groups = new Map<string, Memory[]>();
  for (const memory of memories) {
    if (memory.status !== 'active' || memory.topic === null || !validOn(memory, day)) continue;
    const key = topicKey(memory.topic);
    groups.set(key, [...(groups.get(key) ?? []), memory]);
  }
  return [...groups.entries()].flatMap(([, members]) =>
    members.length > 1
      ? [{ topic: members[0]?.topic ?? '', memories: members.toSorted((a, b) => b.observedAt - a.observedAt) }]
      : [],
  );
}

export function resolveMemoryConflict(memories: readonly Memory[], selectedId: string, now = Date.now()): Remembered {
  const selected = memories.find((memory) => memory.id === selectedId);
  if (!selected || selected.status !== 'active' || !validOn(selected, toIsoDate(now))) {
    return { ok: false, error: 'That memory is not active on this day.' };
  }
  const group = currentConflicts(memories, toIsoDate(now)).find((conflict) => conflict.memories.some((memory) => memory.id === selectedId));
  if (!group) return { ok: false, error: 'There is no active conflict to resolve for that memory.' };
  const kept: Memory = { ...selected, at: now, lastConfirmedAt: now };
  return {
    ok: true,
    memory: kept,
    memories: memories.map((memory) => {
      if (memory.id === selectedId) return kept;
      return group.memories.some((candidate) => candidate.id === memory.id)
        ? { ...memory, status: 'superseded' as const, resolution: { selectedId, at: now }, at: now }
        : memory;
    }),
  };
}

/** Retire a decision, not the selected fact. The owner can reconsider without losing its confirmation. */
export function undoMemoryResolution(memories: readonly Memory[], selectedId: string, now = Date.now()): Remembered {
  const selected = memories.find((memory) => memory.id === selectedId);
  const retired = memories.filter((memory) => memory.status === 'superseded' && memory.resolution?.selectedId === selectedId);
  if (!selected || selected.status !== 'active' || retired.length === 0) {
    return { ok: false, error: 'There is no current conflict resolution to undo.' };
  }
  const restored = new Set(retired.map((memory) => memory.id));
  return {
    ok: true,
    memory: selected,
    memories: memories.map((memory) => restored.has(memory.id)
      ? { ...memory, status: 'active' as const, resolution: null, at: now }
      : memory),
  };
}
