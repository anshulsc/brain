/**
 * Events are the time-series half of the model (DATAMODEL.md §6): one document
 * per thing that happened, never a 31-column row per habit (CLAUDE.md §Data).
 *
 * This file is the arithmetic over them — which habits are due today, what has
 * been ticked, how long a streak runs. No React, no Firestore.
 */
import { format, subDays } from 'date-fns';

import type { BrainEvent, EventKind } from '@/types/event';
import type { BrainNode } from '@/types/node';

/** The fast-start window shared by the today strip, habits and timeline. */
export const EVENT_WINDOW_DAYS = 90;
export const EVENT_YEAR_DAYS = 365;

export type EventWindow = typeof EVENT_WINDOW_DAYS | typeof EVENT_YEAR_DAYS | 'all';

export const isoDay = (d: Date): string => format(d, 'yyyy-MM-dd');
export const today = (): string => isoDay(new Date());

/**
 * The `since` argument for the default subscription, or an explicitly selected
 * history window. `undefined` intentionally means an unbounded, on-demand query.
 */
export function eventWindowStart(window?: typeof EVENT_WINDOW_DAYS, from?: Date): string;
export function eventWindowStart(window: typeof EVENT_YEAR_DAYS, from?: Date): string;
export function eventWindowStart(window: 'all', from?: Date): undefined;
export function eventWindowStart(window: EventWindow, from?: Date): string | undefined;
export function eventWindowStart(
  window: EventWindow = EVENT_WINDOW_DAYS,
  from = new Date(),
): string | undefined {
  if (window === 'all') return undefined;
  return isoDay(subDays(from, window));
}

/**
 * A habit tick's document id is derived, not random.
 *
 * Toggling a habit offline, in two tabs, or twice on a slow tap must not
 * produce two ticks for one day. A deterministic id makes the write idempotent
 * — the second one overwrites the first instead of duplicating it — and makes
 * "is this ticked?" a lookup rather than a scan.
 */
export const tickId = (nodeId: string, date: string): string => `tick_${nodeId}_${date}`;

/** `${kind}_${date}` for the one-per-day health kinds. Same reasoning. */
export const dailyId = (kind: EventKind, date: string): string => `${kind}_${date}`;

/* ── Habits ────────────────────────────────────────────────────────────── */

export type Cadence = 'daily' | 'weekdays' | 'weekly' | 'custom';

const cadenceOf = (habit: BrainNode): Cadence => {
  const c = habit.fields.cadence;
  return c === 'weekdays' || c === 'weekly' || c === 'custom' ? c : 'daily';
};

/**
 * Is this habit expected today?
 *
 * `weekly` deliberately returns true every day rather than picking a day of the
 * week the data does not record — a weekly habit is due *this week*, and the
 * strip's job is to let it be ticked, not to nag on a day of our choosing.
 */
export function isDue(habit: BrainNode, date: Date): boolean {
  const cadence = cadenceOf(habit);
  if (cadence === 'weekdays') {
    const day = date.getDay();
    return day >= 1 && day <= 5;
  }
  return true;
}

export interface TickIndex {
  /** `${nodeId}|${date}` for every habit_tick in the window. */
  ticked: ReadonlySet<string>;
}

export function indexTicks(events: readonly BrainEvent[]): TickIndex {
  const ticked = new Set<string>();
  for (const e of events) {
    if (e.kind === 'habit_tick' && e.nodeId) ticked.add(`${e.nodeId}|${e.date}`);
  }
  return { ticked };
}

export const isTicked = (index: TickIndex, nodeId: string, date: string): boolean =>
  index.ticked.has(`${nodeId}|${date}`);

/**
 * Consecutive days ticked, counting back from today.
 *
 * Today not being ticked yet does not break a streak — it is only 9am. The walk
 * starts at yesterday in that case, so a run of days survives until the day
 * actually ends. Days the habit was not due are skipped rather than counted
 * against it.
 */
export function streak(index: TickIndex, habit: BrainNode, from = new Date()): number {
  let count = 0;
  let cursor = from;
  if (!isTicked(index, habit.id, isoDay(cursor))) cursor = subDays(cursor, 1);

  for (let i = 0; i < EVENT_WINDOW_DAYS; i++) {
    if (!isDue(habit, cursor)) {
      cursor = subDays(cursor, 1);
      continue;
    }
    if (!isTicked(index, habit.id, isoDay(cursor))) break;
    count++;
    cursor = subDays(cursor, 1);
  }
  return count;
}

/** Ticks over the window, as a fraction of the days the habit was due. */
export function completionRate(index: TickIndex, habit: BrainNode, days = 30): number | null {
  let due = 0;
  let done = 0;
  for (let i = 0; i < days; i++) {
    const day = subDays(new Date(), i);
    if (!isDue(habit, day)) continue;
    due++;
    if (isTicked(index, habit.id, isoDay(day))) done++;
  }
  return due === 0 ? null : done / due;
}

/* ── Days ──────────────────────────────────────────────────────────────── */

export interface Day {
  date: string;
  events: BrainEvent[];
}

/** Newest first, and only days that actually hold something — an empty day in
 *  a timeline is a scroll with nothing in it. */
export function groupByDay(events: readonly BrainEvent[]): Day[] {
  const map = new Map<string, BrainEvent[]>();
  for (const e of events) {
    const list = map.get(e.date) ?? [];
    list.push(e);
    map.set(e.date, list);
  }
  return [...map.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([date, list]) => ({ date, events: list }));
}

/** The last `days` dates, oldest first — the heatmap's spine. */
export function lastDays(days: number): string[] {
  const out: string[] = [];
  for (let i = days - 1; i >= 0; i--) out.push(isoDay(subDays(new Date(), i)));
  return out;
}

/* ── Health ────────────────────────────────────────────────────────────── */

/** The four things logged once a day, and how each is entered. */
export interface HealthKindMeta {
  kind: Extract<EventKind, 'sleep' | 'mood' | 'water' | 'meals'>;
  label: string;
  unit: string;
  /** Tappable values. Two taps to log: pick the kind, pick the value. */
  choices: number[];
  format: (value: number) => string;
}

export const HEALTH_KINDS: readonly HealthKindMeta[] = [
  {
    kind: 'sleep',
    label: 'Sleep',
    unit: 'h',
    choices: [5, 5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9],
    format: (v) => `${String(v)}h`,
  },
  {
    kind: 'mood',
    label: 'Mood',
    unit: '1-5',
    choices: [1, 2, 3, 4, 5],
    format: (v) => `${String(v)}/5`,
  },
  {
    kind: 'water',
    label: 'Water',
    unit: 'L',
    choices: [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4],
    format: (v) => `${String(v)}L`,
  },
  {
    kind: 'meals',
    label: 'Meals',
    unit: 'ok',
    choices: [0, 1],
    format: (v) => (v === 1 ? 'good' : 'off'),
  },
];

/** What was logged for a kind on a date, if anything. */
export function valueFor(
  events: readonly BrainEvent[],
  kind: EventKind,
  date: string,
): number | undefined {
  for (const e of events) {
    if (e.kind === kind && e.date === date) return e.value;
  }
  return undefined;
}
