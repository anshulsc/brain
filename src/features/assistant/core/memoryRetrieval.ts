import { toIsoDate } from '@/core/utils/dates';
import { currentConflicts } from './memoryConflicts';
import { isMemoryDay, validOn } from './memoryDates';
import type { Memory } from './memory';

export { validOn } from './memoryDates';

export const MAX_MEMORY_RESULTS = 12;

export interface MemoryQuery {
  query: string;
  asOf: string | null;
  includeHistory: boolean;
  limit: number;
}

export interface MemoryRecall {
  as_of: string;
  matches: Record<string, unknown>[];
  conflicts: { topic: string; memories: Record<string, unknown>[]; total: number; truncated: boolean }[];
  pending_review: number;
  guidance: string;
}

const terms = (text: string): string[] =>
  [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])];

function evidence(memory: Memory): Record<string, unknown> {
  return {
    id: memory.id,
    topic: memory.topic,
    text: memory.text,
    origin: memory.origin,
    status: memory.status,
    source: memory.source,
    observed_at: memory.observedAt,
    valid_from: memory.validFrom,
    valid_until: memory.validUntil,
    last_confirmed_at: memory.lastConfirmedAt,
    replaces: memory.replaces,
    resolution: memory.resolution ?? null,
  };
}

/** Lexical, bounded, validity-filtered recall. Temporal metadata is evidence, never a guess. */
export function recallMemories(memories: readonly Memory[], request: MemoryQuery, now = new Date()): MemoryRecall {
  if (request.asOf !== null && !isMemoryDay(request.asOf)) throw new Error('as_of must be a real calendar day in YYYY-MM-DD format.');
  const day = request.asOf ?? toIsoDate(now);
  const inHistoryWindow = (memory: Memory): boolean => request.asOf === null || validOn(memory, day);
  const limit = Math.max(1, Math.min(MAX_MEMORY_RESULTS, Math.floor(request.limit)));
  const pool = memories.filter((memory) =>
    request.includeHistory
      ? inHistoryWindow(memory)
      : memory.status === 'active' && validOn(memory, day),
  );
  const phrase = request.query.trim().toLowerCase();
  const needles = terms(phrase);
  const matches = pool
    .map((memory) => {
      const haystack = `${memory.topic ?? ''} ${memory.text}`.toLowerCase();
      const score = !phrase || haystack.includes(phrase)
        ? Number.MAX_SAFE_INTEGER
        : needles.reduce((total, needle) => total + Number(needle.length > 1 && haystack.includes(needle)), 0);
      return { memory, score };
    })
    .filter(({ score }) => !phrase || score > 0)
    .sort((a, b) => b.score - a.score || b.memory.at - a.memory.at || a.memory.text.localeCompare(b.memory.text))
    .slice(0, limit)
    .map(({ memory }) => memory);
  const matchedIds = new Set(matches.map((memory) => memory.id));
  const conflicts = currentConflicts(memories, day).slice(0, MAX_MEMORY_RESULTS).flatMap((conflict) => {
    if (!conflict.memories.some((memory) => matchedIds.has(memory.id))) return [];
    const topic = conflict.topic.toLowerCase();
    const alternatives = conflict.memories;
    return alternatives.length > 1 ? [{
      topic: alternatives[0]?.topic ?? topic,
      memories: alternatives.slice(0, limit).map(evidence),
      total: alternatives.length,
      truncated: alternatives.length > limit,
    }] : [];
  });
  return {
    as_of: day,
    matches: matches.map(evidence),
    conflicts,
    pending_review: memories.filter((memory) => memory.status === 'pending').length,
    guidance: matches.length === 0
      ? 'No matching memory is available for this time window. Say so; do not fill the gap from assumption.'
      : conflicts.length > 0
        ? `Use only evidence shown here. Conflicts are unresolved: acknowledge the alternatives instead of choosing one or guessing which is newest.${conflicts.some((conflict) => conflict.truncated) ? ' Some conflict groups are truncated; additional review is needed.' : ''}`
        : 'Use only evidence shown here and describe inferred facts as inferences. Do not invent dates, sources, or claims that are absent.',
  };
}
