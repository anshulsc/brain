import type { Timestamp } from 'firebase/firestore';
import type { AreaId } from './node';

/**
 * DATAMODEL.md §6, with two amendments from ADR 0002:
 *  - `meals` added (memory/reports/gap-analysis.md §A4 — the Health sheet's `Meals OK?`
 *    column had no kind).
 *  - `spend` removed: Vault owns money (ADR 0002 §F4).
 *  - `reflection` added for memory/reports/delivery-history.md Phase 7: a week's written conclusion is a
 *    dated fact with a note, which is exactly what an event is. One per week,
 *    id `reflection_{monday}`, so re-saving overwrites.
 *  - `workout` is READ ONLY here. Asca Gym owns workouts (ADR 0002 §F5); Brain
 *    surfaces them on the timeline and never writes one.
 */
export const EVENT_KINDS = [
  'habit_tick',
  'workout',
  'sleep',
  'mood',
  'water',
  'meals',
  'session',
  'progress',
  'milestone',
  'reflection',
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/** Kinds Brain may create. Everything else arrives from another app. */
export const WRITABLE_KINDS = [
  'habit_tick',
  'sleep',
  'mood',
  'water',
  'meals',
  'session',
  'progress',
  'milestone',
  'reflection',
] as const satisfies readonly EventKind[];
export type WritableKind = (typeof WRITABLE_KINDS)[number];

export interface BrainEvent {
  id: string;
  kind: EventKind;
  /** 'YYYY-MM-DD', local. The query key — every review screen groups on it. */
  date: string;
  at: Timestamp;
  nodeId?: string;
  areas: AreaId[];
  value?: number;
  unit?: string;
  meta: Record<string, unknown>;
  note?: string;
  createdAt: Timestamp;
}

export const EVENT_LABELS: Record<EventKind, string> = {
  habit_tick: 'Habit',
  workout: 'Workout',
  sleep: 'Sleep',
  mood: 'Mood',
  water: 'Water',
  meals: 'Meals',
  session: 'Session',
  progress: 'Progress',
  milestone: 'Milestone',
  reflection: 'Reflection',
};

/** DATAMODEL.md §7 — the three-second inbox, deliberately schemaless. */
export interface Capture {
  id: string;
  text: string;
  guessedType?: string;
  guessedAreas?: AreaId[];
  url?: string;
  triaged: boolean;
  promotedToNodeId?: string;
  createdAt: Timestamp;
}
