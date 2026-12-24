import { create } from 'zustand';
import { nanoid } from 'nanoid';
import { discriminatedUnion, literal, nullable, number, object, string, union } from 'zod';

import { log } from '@/core/utils/log';
import { isMemoryDay } from './memoryDates';
import { resolveMemoryConflict, undoMemoryResolution } from './memoryConflicts';

export { isMemoryDay } from './memoryDates';
import type { AiNote } from '@/core/desktop/aiBridge';

export const MEMORY_ORIGINS = ['owner', 'observed', 'inferred'] as const;
export const MAX_MEMORY_LENGTH = 300;
export const MAX_TOPIC_LENGTH = 80;
export const MAX_HISTORICAL_MEMORIES = 200;

/**
 * Caps superseded/declined historical memory records to prevent unbounded growth in
 * localStorage while retaining every active and pending memory untouched (OPT-13).
 */
export function pruneHistoricalMemories(
  memories: readonly Memory[],
  maxHistorical = MAX_HISTORICAL_MEMORIES,
): Memory[] {
  const historical: Memory[] = [];
  for (const memory of memories) {
    if (memory.status === 'superseded' || memory.status === 'declined') {
      historical.push(memory);
    }
  }
  if (historical.length <= maxHistorical) return [...memories];

  const keepIds = new Set(
    [...historical]
      .sort((a, b) => b.at - a.at)
      .slice(0, Math.max(0, maxHistorical))
      .map((memory) => memory.id),
  );
  return memories.filter(
    (memory) =>
      (memory.status !== 'superseded' && memory.status !== 'declined') || keepIds.has(memory.id),
  );
}

export interface MemorySourceConversation {
  kind: 'conversation';
  conversationId: string;
}
export type MemorySource = MemorySourceConversation | { kind: 'owner' | 'legacy' };
export type MemoryOrigin = (typeof MEMORY_ORIGINS)[number];

/** One observation. Corrections are separate records linked by `replaces`, not overwrites. */
export interface Memory {
  id: string;
  topic: string | null;
  text: string;
  origin: MemoryOrigin;
  status: 'active' | 'pending' | 'superseded' | 'declined';
  source: MemorySource;
  /** When this observation was made, and when this record last changed. */
  observedAt: number;
  at: number;
  /** Local ISO days. An empty bound is unknown, not forever; the end day is excluded. */
  validFrom: string | null;
  validUntil: string | null;
  lastConfirmedAt: number | null;
  replaces: string | null;
  /** An owner-selected winner for this conflict, without erasing the original `replaces` link. */
  resolution?: { selectedId: string; at: number } | null | undefined;
}

export interface MemoryDraft {
  text: string;
  topic: string;
  validFrom: string | null;
  validUntil: string | null;
  replaces: string | null;
}
export interface MemoryContext {
  origin: MemoryOrigin;
  source: MemorySource;
}
export type Remembered = { ok: true; memories: Memory[]; memory: Memory } | { ok: false; error: string };

const KEY = 'brain_assistant_memory';
const SECRET = /pass(word|code|phrase)|api[\s_-]?key|secret|token|\bpin\b|\bcvv\b|sk-[A-Za-z0-9]{8,}|AIza[\w-]{10,}/i;
export const looksSecret = (text: string): boolean => SECRET.test(text);
export const asksToRemember = (text: string): boolean =>
  /\b(?:remember(?:\s+(?:this|that|it))?\b|keep (?:this|that|it) in mind\b|save (?:this|that|it)\b)/i.test(text.trim());

const timestamp = number().nonnegative();
const sourceSchema = discriminatedUnion('kind', [
  object({ kind: literal('conversation'), conversationId: string().min(1).max(128) }).strict(),
  object({ kind: union([literal('owner'), literal('legacy')]) }).strict(),
]);
const memorySchema = object({
  id: string().min(1).max(128),
  topic: nullable(string().min(1).max(MAX_TOPIC_LENGTH)),
  text: string().min(1).max(MAX_MEMORY_LENGTH),
  origin: union([literal('owner'), literal('observed'), literal('inferred')]),
  status: union([literal('active'), literal('pending'), literal('superseded'), literal('declined')]),
  source: sourceSchema,
  observedAt: timestamp,
  at: timestamp,
  validFrom: nullable(string().refine(isMemoryDay)),
  validUntil: nullable(string().refine(isMemoryDay)),
  lastConfirmedAt: nullable(timestamp),
  replaces: nullable(string().min(1).max(128)),
  resolution: nullable(object({ selectedId: string().min(1).max(128), at: timestamp }).strict()).optional(),
}).strict();
const legacySchema = object({ id: string().min(1).max(128), text: string().min(1).max(MAX_MEMORY_LENGTH), at: timestamp }).loose();

export function readMemory(value: unknown): Memory | null {
  if (typeof value !== 'object' || value === null) return null;
  if ('origin' in value) {
    const parsed = memorySchema.safeParse(value);
    if (!parsed.success) {
      log.badDoc('assistant-memory', 'unknown', parsed.error);
      return null;
    }
    const memory = parsed.data;
    if (memory.validFrom && memory.validUntil && memory.validFrom >= memory.validUntil) {
      log.badDoc('assistant-memory', memory.id, 'validFrom must precede validUntil');
      return null;
    }
    if (looksSecret(memory.text)) {
      log.badDoc('assistant-memory', memory.id, 'secret-like text is not restored');
      return null;
    }
    if (memory.resolution && (memory.status !== 'superseded' || memory.resolution.selectedId === memory.id)) {
      log.badDoc('assistant-memory', memory.id, 'invalid conflict-resolution reference');
      return null;
    }
    return memory;
  }
  const parsed = legacySchema.safeParse(value);
  if (!parsed.success || looksSecret(parsed.data.text)) {
    log.badDoc('assistant-memory', 'legacy', parsed.success ? 'secret-like text is not restored' : parsed.error);
    return null;
  }
  return {
    ...parsed.data,
    topic: null,
    origin: 'observed',
    status: 'active',
    source: { kind: 'legacy' },
    observedAt: parsed.data.at,
    validFrom: null,
    validUntil: null,
    lastConfirmedAt: null,
    replaces: null,
  };
}

function validatedDraft(draft: MemoryDraft): MemoryDraft | string {
  const text = draft.text.replace(/\s+/g, ' ').trim();
  const topic = draft.topic.replace(/\s+/g, ' ').trim();
  if (!text) return 'There is nothing to remember.';
  if (text.length > MAX_MEMORY_LENGTH) return `Keep a memory under ${String(MAX_MEMORY_LENGTH)} characters: one fact, briefly.`;
  if (looksSecret(text)) return 'Passwords, keys and other secrets are never kept in memory.';
  if (!topic) return 'Give the memory a short topic.';
  if (topic.length > MAX_TOPIC_LENGTH) return `Keep the topic under ${String(MAX_TOPIC_LENGTH)} characters.`;
  if ((draft.validFrom && !isMemoryDay(draft.validFrom)) || (draft.validUntil && !isMemoryDay(draft.validUntil))) {
    return 'Memory dates must be real calendar days in YYYY-MM-DD format.';
  }
  if (draft.validFrom && draft.validUntil && draft.validFrom >= draft.validUntil) {
    return 'The valid-until day must be after the valid-from day.';
  }
  return { text, topic, validFrom: draft.validFrom, validUntil: draft.validUntil, replaces: draft.replaces };
}

/** Explicit conversation provenance is supplied by the app, never asserted by the model. */
export function withMemory(
  memories: readonly Memory[],
  input: MemoryDraft,
  context: MemoryContext,
  now = Date.now(),
  id = nanoid(6),
): Remembered {
  const draft = validatedDraft(input);
  if (typeof draft === 'string') return { ok: false, error: draft };
  if (draft.replaces && !memories.some((memory) => memory.id === draft.replaces && memory.status !== 'superseded')) {
    return { ok: false, error: `No current memory has id ${draft.replaces}.` };
  }
  const repeated = memories.find((memory) =>
    ['active', 'pending'].includes(memory.status) &&
    memory.text.toLowerCase() === draft.text.toLowerCase() &&
    memory.topic?.toLowerCase() === draft.topic.toLowerCase() &&
    memory.validFrom === draft.validFrom && memory.validUntil === draft.validUntil,
  );
  if (repeated) {
    const memory: Memory = {
      ...repeated,
      status: repeated.status === 'pending' && context.origin !== 'inferred' ? 'active' : repeated.status,
      lastConfirmedAt: context.origin === 'inferred' ? repeated.lastConfirmedAt : now,
      at: now,
    };
    return { ok: true, memory, memories: memories.map((candidate) => candidate.id === repeated.id ? memory : candidate) };
  }
  const memory: Memory = {
    ...draft,
    id,
    origin: context.origin,
    status: context.origin === 'inferred' ? 'pending' : 'active',
    source: context.source,
    observedAt: now,
    at: now,
    lastConfirmedAt: context.origin === 'inferred' ? null : now,
  };
  const memoriesWithReplacement = draft.replaces
    ? memories.map((candidate) => candidate.id === draft.replaces ? { ...candidate, status: 'superseded' as const, at: now } : candidate)
    : [...memories];
  return { ok: true, memory, memories: pruneHistoricalMemories([memory, ...memoriesWithReplacement]) };
}

export function reviewMemory(memories: readonly Memory[], id: string, approve: boolean, now = Date.now()): Remembered {
  const current = memories.find((memory) => memory.id === id);
  if (!current || current.status !== 'pending') return { ok: false, error: 'That inferred memory is no longer awaiting review.' };
  const memory: Memory = { ...current, status: approve ? 'active' : 'declined', lastConfirmedAt: approve ? now : null, at: now };
  const updated = memories.map((candidate) => {
    if (candidate.id === id) return memory;
    return approve && candidate.id === current.replaces ? { ...candidate, status: 'superseded' as const, at: now } : candidate;
  });
  return { ok: true, memory, memories: pruneHistoricalMemories(updated) };
}

interface MemoryStore {
  memories: Memory[];
  notes: AiNote[];
  storageError: string | null;
  setNotes: (notes: AiNote[]) => void;
  remember: (result: Remembered) => string | null;
  revise: (id: string, draft: MemoryDraft) => string | null;
  review: (id: string, approve: boolean) => string | null;
  resolve: (id: string) => string | null;
  undoResolution: (id: string) => string | null;
  forget: (id: string) => boolean;
  clear: () => void;
}

function load(): Memory[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(raw)
      ? pruneHistoricalMemories(raw.flatMap((item) => readMemory(item) ?? []))
      : [];
  } catch (error) {
    log.error('Could not restore assistant memory.', error);
    return [];
  }
}

function save(memories: Memory[]): string | null {
  try {
    localStorage.setItem(KEY, JSON.stringify(memories));
    return null;
  } catch (error) {
    log.error('Could not save assistant memory.', error);
    return 'Memory could not be saved. Check this Mac’s available browser storage.';
  }
}

export const useMemory = create<MemoryStore>((set, get) => {
  const commit = (result: Remembered): string | null => {
    if (!result.ok) return result.error;
    const pruned = pruneHistoricalMemories(result.memories);
    const storageError = save(pruned);
    set({ memories: pruned, storageError });
    return storageError;
  };
  return {
    memories: load(),
    notes: [],
    storageError: null,
    setNotes: (notes) => { set({ notes }); },
    remember: commit,
    revise: (id, draft) => commit(withMemory(get().memories, { ...draft, replaces: id }, {
      origin: 'owner',
      source: { kind: 'owner' },
    })),
    review: (id, approve) => commit(reviewMemory(get().memories, id, approve)),
    resolve: (id) => commit(resolveMemoryConflict(get().memories, id)),
    undoResolution: (id) => commit(undoMemoryResolution(get().memories, id)),
    forget: (id) => {
      const memories = get().memories.filter((memory) => memory.id !== id);
      if (memories.length === get().memories.length) return false;
      const storageError = save(memories);
      set({ memories, storageError });
      return storageError === null;
    },
    clear: () => {
      const storageError = save([]);
      set({ memories: [], storageError });
    },
  };
});
