/**
 * The review arithmetic (memory/reports/delivery-history.md Phase 7).
 *
 * Two rules run through all of it.
 *
 * **Every stat is traceable.** A number nobody can check is a number nobody
 * believes, so each one carries the rows it was computed from and the review
 * screen lets you open them. That is why `Stat` holds `inputs` rather than
 * just a total.
 *
 * **Sparse data is admitted, not smoothed.** With three days logged this says
 * "3 days" and refuses to average; drawing a confident line through four points
 * is how a review starts lying to you. `Stat.basis` carries that honesty.
 */
import {
  addDays,
  addMonths,
  differenceInCalendarDays,
  endOfMonth,
  endOfWeek,
  format,
  startOfMonth,
  startOfWeek,
  subDays,
} from 'date-fns';

import { indexTicks, isDue, isoDay, isTicked, type TickIndex } from '@/core/domain/events';
import { toDate } from '@/core/utils/dates';
import { AREA_IDS, type AreaId, type BrainNode } from '@/types/node';
import type { BrainEvent } from '@/types/event';

/** How many days of data before an average is worth printing. */
export const MIN_DAYS_FOR_AVERAGE = 4;

/** Untouched for this long, while still nominally active, counts as stalled. */
export const STALL_DAYS = 21;

/** When this share of everything was created in one period, call it an import.
 *  The migration landed 145 nodes in an afternoon and the first review read
 *  "145 things new this week", which is true and useless. */
const BULK_IMPORT_SHARE = 0.5;
const BULK_IMPORT_FLOOR = 20;

export interface Trace {
  id: string;
  title: string;
}

export interface Stat {
  label: string;
  /** Already formatted. `null` means "not enough data to say". */
  value: string | null;
  /** The subordinate line: "of 84 due", "5 days of data". */
  detail?: string | undefined;
  /** What produced it — the traceability requirement. */
  inputs: Trace[];
  /** Set when the answer is withheld for want of data. */
  basis?: string | undefined;
}

/**
 * A week or a month, treated identically.
 *
 * The workbook kept a weekly sheet and a monthly one with different columns,
 * which is how they drifted. Here the scale is a field: the same arithmetic
 * runs over a Monday–Sunday span or a calendar month, and only the labels and
 * two month-only tallies differ.
 */
export type Scale = 'week' | 'month';

export interface Period {
  scale: Scale;
  start: Date;
  end: Date;
  /** '2026-08-10' for a week, '2026-08' for a month. Also the reflection id. */
  key: string;
  label: string;
}

/** Weeks start on Monday. The workbook's did, and so does the ritual grid. */
export function weekOf(date: Date): Period {
  const start = startOfWeek(date, { weekStartsOn: 1 });
  const end = endOfWeek(date, { weekStartsOn: 1 });
  return {
    scale: 'week',
    start,
    end,
    key: isoDay(start),
    label: `${format(start, 'd MMM')} – ${format(end, 'd MMM yyyy')}`,
  };
}

export function monthOf(date: Date): Period {
  const start = startOfMonth(date);
  return {
    scale: 'month',
    start,
    end: endOfMonth(date),
    key: format(start, 'yyyy-MM'),
    label: format(start, 'MMMM yyyy'),
  };
}

/** The reflection note's document id, and the date it is filed under.
 *
 *  Matching on the id matters: a month contains its weeks' notes, and finding
 *  the first `reflection` event inside the span would load a week's text into
 *  the month's box. */
export const reflectionId = (period: Period): string => `reflection_${period.key}`;
export const periodDate = (period: Period): string => isoDay(period.start);

/** Step by whole periods, in whichever scale the period already is. */
export const shiftPeriod = (period: Period, by: number): Period =>
  period.scale === 'week' ? weekOf(addDays(period.start, 7 * by)) : monthOf(addMonths(period.start, by));

const within = (value: unknown, period: Period): boolean => {
  const d = toDate(value);
  return d !== null && d >= period.start && d <= period.end;
};

const inPeriod = (event: BrainEvent, period: Period): boolean =>
  event.date >= isoDay(period.start) && event.date <= isoDay(period.end);

/* ── What state a node is in ───────────────────────────────────────────── */

/** Statuses that mean the thing is finished, across every type's vocabulary. */
const DONE = new Set([
  'done', 'completed', 'shipped', 'finished', 'read', 'watched', 'consumed',
  'submitted', 'decided', 'received',
]);

/** Statuses that mean it is meant to be moving right now. */
const ACTIVE = new Set(['doing', 'active', 'preparing', 'reading', 'watching', 'drafting', 'review']);

export const isDone = (n: BrainNode): boolean => Boolean(n.status && DONE.has(n.status));
export const isActive = (n: BrainNode): boolean => Boolean(n.status && ACTIVE.has(n.status));

const trace = (n: BrainNode): Trace => ({ id: n.id, title: n.title });

/* ── The period ────────────────────────────────────────────────────────── */

export interface PeriodReview {
  period: Period;
  shipped: BrainNode[];
  created: BrainNode[];
  touched: BrainNode[];
  stalled: { node: BrainNode; days: number }[];
  habits: Stat;
  perHabit: { habit: BrainNode; done: number; due: number }[];
  body: Stat[];
  byArea: { area: AreaId; count: number; inputs: Trace[] }[];
  /** Timed session minutes per area — the real answer to "where did the time
   *  go", as opposed to `byArea`, which counts things touched. Empty until
   *  sessions have actually been timed. */
  hoursByArea: { area: AreaId; minutes: number; inputs: Trace[] }[];
  /** The `📊 Monthly Log` tallies, on months only — the sheet asked for courses
   *  and books by name, and a month is the span where those numbers move. */
  tallies: Stat[];
  /** The written note for this period, if one has been saved. */
  reflection: BrainEvent | null;
  /** Set when most of the database appears to have been created in this one
   *  period — an import, not a week's work. The screen says so rather than
   *  reporting "145 new" as if it were achievement. */
  bulkImport: boolean;
  /** True when the period has essentially nothing in it — the screen says so
   *  rather than rendering a page of zeroes. */
  quiet: boolean;
}

/** Due/done count for one habit within the period, up to today. */
function habitTally(
  habit: BrainNode,
  period: Period,
  index: TickIndex,
  now: Date,
): { habit: BrainNode; done: number; due: number } {
  let due = 0;
  let done = 0;
  for (let day = period.start; day <= period.end; day = addDays(day, 1)) {
    if (day > now) break; // the rest of this period has not happened
    if (!isDue(habit, day)) continue;
    due++;
    if (isTicked(index, habit.id, isoDay(day))) done++;
  }
  return { habit, done, due };
}

/** The "Habits kept" summary stat, withheld when nothing was due yet this period. */
function habitsStat(perHabit: readonly { habit: BrainNode; done: number; due: number }[], noun: string): Stat {
  const totalDue = perHabit.reduce((sum, h) => sum + h.due, 0);
  const totalDone = perHabit.reduce((sum, h) => sum + h.done, 0);
  return {
    label: 'Habits kept',
    value: totalDue === 0 ? null : `${String(Math.round((totalDone / totalDue) * 100))}%`,
    detail: totalDue === 0 ? undefined : `${String(totalDone)} of ${String(totalDue)} due`,
    inputs: perHabit.filter((h) => h.done > 0).map((h) => trace(h.habit)),
    ...(totalDue === 0 ? { basis: `No habits were due yet this ${noun}.` } : {}),
  };
}

/** Essentially nothing happened this period — the screen says so rather than
 *  rendering a page of zeroes. */
function isQuiet(
  shipped: readonly BrainNode[],
  created: readonly BrainNode[],
  touched: readonly BrainNode[],
  periodEvents: readonly BrainEvent[],
): boolean {
  return shipped.length === 0 && created.length === 0 && touched.length === 0 && periodEvents.length === 0;
}

export function reviewPeriod(
  period: Period,
  nodes: readonly BrainNode[],
  events: readonly BrainEvent[],
): PeriodReview {
  const periodEvents = events.filter((e) => inPeriod(e, period));

  const shipped = nodes.filter(
    (n) => isDone(n) && (within(n.completedAt, period) || within(n.updatedAt, period)),
  );
  const created = nodes.filter((n) => within(n.createdAt, period));
  const touched = nodes.filter((n) => within(n.updatedAt, period) && !shipped.includes(n));

  const habits = nodes.filter((n) => n.type === 'habit');
  const index = indexTicks(periodEvents);
  const now = new Date();
  const perHabit = habits.map((habit) => habitTally(habit, period, index, now));
  const noun = period.scale === 'week' ? 'week' : 'month';

  return {
    period,
    shipped,
    created,
    touched,
    stalled: findStalled(nodes, events),
    habits: habitsStat(perHabit, noun),
    perHabit: perHabit.filter((h) => h.due > 0),
    body: bodyStats(periodEvents),
    byArea: areaBreakdown(shipped, touched, created),
    hoursByArea: sessionBreakdown(periodEvents, nodes),
    tallies: period.scale === 'month' ? monthTallies(shipped) : [],
    reflection: periodEvents.find((e) => e.id === reflectionId(period)) ?? null,
    bulkImport: nodes.length >= BULK_IMPORT_FLOOR && created.length / nodes.length >= BULK_IMPORT_SHARE,
    quiet: isQuiet(shipped, created, touched, periodEvents),
  };
}

/**
 * `📊 Monthly Log`'s surviving columns: courses done, books read. Its money
 * columns are Vault's (ADR 0002 §F4) and its habit rate is already above.
 *
 * The sheet stored these as typed-in numbers and every one of them was blank —
 * which is the argument for computing them. Here they are counts of nodes that
 * actually reached a finished status this month, and they open to the titles.
 */
function monthTallies(shipped: readonly BrainNode[]): Stat[] {
  const spec = [
    { type: 'course', label: 'Courses' },
    { type: 'book', label: 'Books' },
    { type: 'paper', label: 'Papers' },
    { type: 'project', label: 'Projects' },
  ] as const;

  return spec.map(({ type, label }) => {
    const done = shipped.filter((n) => n.type === type);
    return {
      label,
      value: String(done.length),
      detail: done.length === 0 ? undefined : 'finished',
      inputs: done.map(trace),
    };
  });
}

/**
 * Averages for sleep, mood and water, and a count for meals — each refusing to
 * average fewer than four days.
 */
function bodyStats(weekEvents: readonly BrainEvent[]): Stat[] {
  const spec = [
    { kind: 'sleep', label: 'Sleep', unit: 'h', digits: 1 },
    { kind: 'mood', label: 'Mood', unit: '/5', digits: 1 },
    { kind: 'water', label: 'Water', unit: 'L', digits: 1 },
  ] as const;

  const out: Stat[] = spec.map(({ kind, label, unit, digits }) => {
    const values = weekEvents.filter((e) => e.kind === kind && typeof e.value === 'number');
    const days = values.length;
    const inputs: Trace[] = values.map((e) => ({ id: e.id, title: `${e.date} · ${String(e.value)}` }));

    if (days < MIN_DAYS_FOR_AVERAGE) {
      return {
        label,
        value: null,
        detail: `${String(days)} ${days === 1 ? 'day' : 'days'} logged`,
        inputs,
        basis: `Needs ${String(MIN_DAYS_FOR_AVERAGE)} days before an average means anything.`,
      };
    }
    const mean = values.reduce((sum, e) => sum + (e.value ?? 0), 0) / days;
    return {
      label,
      value: `${mean.toFixed(digits)}${unit}`,
      detail: `across ${String(days)} days`,
      inputs,
    };
  });

  const meals = weekEvents.filter((e) => e.kind === 'meals');
  const good = meals.filter((e) => e.value === 1).length;
  out.push({
    label: 'Meals',
    value: meals.length === 0 ? null : `${String(good)}/${String(meals.length)}`,
    detail: meals.length === 0 ? undefined : 'days on track',
    inputs: meals.map((e) => ({ id: e.id, title: `${e.date} · ${e.value === 1 ? 'good' : 'off'}` })),
    ...(meals.length === 0 ? { basis: 'Nothing logged.' } : {}),
  });

  return out;
}

/**
 * Minutes actually timed, by area.
 *
 * The event carries the areas of the node it was spent on, but a node can be
 * re-tagged after the fact, so the node's current areas win when it still
 * exists. A session split across two areas counts in both — the alternative is
 * dividing an hour into halves nobody worked.
 */
/** Fold one session event's minutes into every area it touched — a node's
 *  current areas win over the event's own when the node still exists, since
 *  a node can be re-tagged after the fact. */
function accumulateSession(
  e: BrainEvent,
  byId: ReadonlyMap<string, BrainNode>,
  minutes: Map<AreaId, number>,
  inputs: Map<AreaId, Trace[]>,
): void {
  if (e.kind !== 'session' || typeof e.value !== 'number') return;
  const node = e.nodeId === undefined ? undefined : byId.get(e.nodeId);
  const areas = node?.areas ?? e.areas;
  for (const a of areas) {
    minutes.set(a, (minutes.get(a) ?? 0) + e.value);
    const list = inputs.get(a) ?? [];
    list.push({ id: e.id, title: `${e.date} · ${String(e.value)}m · ${node?.title ?? 'unknown'}` });
    inputs.set(a, list);
  }
}

function sessionBreakdown(
  periodEvents: readonly BrainEvent[],
  nodes: readonly BrainNode[],
): { area: AreaId; minutes: number; inputs: Trace[] }[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const minutes = new Map<AreaId, number>();
  const inputs = new Map<AreaId, Trace[]>();

  for (const e of periodEvents) accumulateSession(e, byId, minutes, inputs);

  return AREA_IDS.map((area) => ({
    area,
    minutes: minutes.get(area) ?? 0,
    inputs: inputs.get(area) ?? [],
  }))
    .filter((a) => a.minutes > 0)
    .sort((a, b) => b.minutes - a.minutes);
}

function areaBreakdown(
  ...groups: readonly (readonly BrainNode[])[]
): { area: AreaId; count: number; inputs: Trace[] }[] {
  const counts = new Map<AreaId, Trace[]>();
  // A node finished this period was also edited this period, so it arrives in
  // two groups. Counting it twice made `learning` read 72 against 36 real
  // nodes — a bar that overstates by a factor of two is worse than no bar.
  const seen = new Set<string>();
  for (const group of groups) {
    for (const n of group) {
      if (seen.has(n.id)) continue;
      seen.add(n.id);
      for (const a of n.areas) {
        const list = counts.get(a) ?? [];
        list.push(trace(n));
        counts.set(a, list);
      }
    }
  }
  return AREA_IDS.map((area) => ({ area, count: counts.get(area)?.length ?? 0, inputs: counts.get(area) ?? [] }))
    .filter((a) => a.count > 0)
    .sort((a, b) => b.count - a.count);
}

/**
 * Nominally active, but nothing has happened to it in three weeks — no edit,
 * no event. This is the single most useful thing a review can tell you, because
 * a stalled item never announces itself.
 */
/** Most recent event date per node id. */
function lastEventDates(events: readonly BrainEvent[]): Map<string, string> {
  const lastEvent = new Map<string, string>();
  for (const e of events) {
    if (!e.nodeId) continue;
    const seen = lastEvent.get(e.nodeId);
    if (!seen || e.date > seen) lastEvent.set(e.nodeId, e.date);
  }
  return lastEvent;
}

/** How long a nominally-active node has gone untouched, if long enough to
 *  count as stalled. Null when the node does not qualify at all. */
function stallFor(
  node: BrainNode,
  lastEvent: ReadonlyMap<string, string>,
  now: Date,
): { node: BrainNode; days: number } | null {
  if (!isActive(node) || node.archived) return null;

  const edited = toDate(node.updatedAt);
  if (!edited) return null;
  let quietSince = edited;

  const eventDay = toDate(lastEvent.get(node.id));
  if (eventDay && eventDay > quietSince) quietSince = eventDay;

  const days = differenceInCalendarDays(now, quietSince);
  return days >= STALL_DAYS ? { node, days } : null;
}

export function findStalled(
  nodes: readonly BrainNode[],
  events: readonly BrainEvent[],
  now = new Date(),
): { node: BrainNode; days: number }[] {
  const lastEvent = lastEventDates(events);
  return nodes
    .map((node) => stallFor(node, lastEvent, now))
    .filter((s): s is { node: BrainNode; days: number } => s !== null)
    .sort((a, b) => b.days - a.days);
}

/** Consistency over the window, for the habits section of the review. */
export function habitConsistency(
  habit: BrainNode,
  index: TickIndex,
  days: number,
  now = new Date(),
): { done: number; due: number } {
  let done = 0;
  let due = 0;
  for (let i = 0; i < days; i++) {
    const day = subDays(now, i);
    if (!isDue(habit, day)) continue;
    due++;
    if (isTicked(index, habit.id, isoDay(day))) done++;
  }
  return { done, due };
}
