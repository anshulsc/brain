/**
 * Pure SM-2 Spaced Repetition / Active Recall scheduler (FEAT-16).
 *
 * Zero external dependencies. Schedules `paper`, `book`, `note`, and `idea`
 * nodes for active recall in `/morning`, storing clean review state under
 * `node.fields.sr` (preserved automatically by `looseObject` in `schema.ts`).
 */
import type { BrainNode, NodeType, Priority } from '@/types/node';

export type RecallRating = 'again' | 'hard' | 'good' | 'easy';

export const RECALL_RATINGS: readonly RecallRating[] = ['again', 'hard', 'good', 'easy'] as const;

export const RECALL_ELIGIBLE_TYPES: readonly NodeType[] = [
  'paper',
  'book',
  'note',
  'idea',
] as const;

export const DEFAULT_EASE_FACTOR = 2.5;
export const MIN_EASE_FACTOR = 1.3;
export const MAX_INTERVAL_DAYS = 3650;

export interface SpacedRepetitionState {
  /** Number of consecutive successful reviews. */
  reps: number;
  /** Scheduled days between last review and next review. */
  intervalDays: number;
  /** SM-2 ease factor (clamped ≥ 1.3, default 2.5). */
  easeFactor: number;
  /** Total lapse count ('again' presses). */
  lapses: number;
  /** Last review local calendar date `YYYY-MM-DD`. */
  lastReviewedAt?: string;
  /** Next due local calendar date `YYYY-MM-DD`. */
  nextReviewAt: string;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isIsoCalendarDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === (month ?? 0) - 1 &&
    date.getUTCDate() === day
  );
}

/** Add `days` calendar days to `YYYY-MM-DD` safely using noon local anchor. */
export function addCalendarDays(isoDate: string, days: number): string {
  if (!isIsoCalendarDate(isoDate)) throw new Error(`Invalid calendar date "${isoDate}"`);
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y ?? 2026, (m ?? 1) - 1, (d ?? 1) + Math.round(days), 12, 0, 0, 0);
  const yy = String(dt.getFullYear()).padStart(4, '0');
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/** Calendar day difference `a - b` in whole days (positive when `a` is after `b`). */
export function diffCalendarDays(aIso: string, bIso: string): number {
  const [ay, am, ad] = aIso.split('-').map(Number);
  const [by, bm, bd] = bIso.split('-').map(Number);
  const aUtc = Date.UTC(ay ?? 2026, (am ?? 1) - 1, ad ?? 1);
  const bUtc = Date.UTC(by ?? 2026, (bm ?? 1) - 1, bd ?? 1);
  return Math.round((aUtc - bUtc) / 86_400_000);
}

function roundEase(ef: number): number {
  return Math.max(MIN_EASE_FACTOR, Math.round(ef * 100) / 100);
}

const QUALITY_BY_RATING: Record<RecallRating, number> = {
  again: 1,
  hard: 3,
  good: 4,
  easy: 5,
};

/**
 * Pure SM-2 review transition.
 *
 * - `again`: lapse reset (`reps = 0`, `intervalDays = 1`, `lapses + 1`, ease `-0.20`)
 * - `hard`: gentle progression (`1d` on first rep, else `round(interval * 1.2)`, ease `-0.15`)
 * - `good`: canonical SM-2 (`1d` → `6d` → `round(interval * easeFactor)`, standard SM-2 ease delta)
 * - `easy`: accelerated progression (`4d` → `8d` → `round(interval * easeFactor * 1.3)`, ease `+0.15`)
 */
export function reviewCard(
  current: SpacedRepetitionState | null | undefined,
  rating: RecallRating,
  todayIso: string,
): SpacedRepetitionState {
  const prevReps = current?.reps ?? 0;
  const prevInterval = current?.intervalDays ?? 0;
  const prevEase = current?.easeFactor ?? DEFAULT_EASE_FACTOR;
  const prevLapses = current?.lapses ?? 0;

  let reps: number;
  let intervalDays: number;
  let easeFactor: number;
  let lapses = prevLapses;

  if (rating === 'again') {
    reps = 0;
    intervalDays = 1;
    lapses = prevLapses + 1;
    easeFactor = roundEase(prevEase - 0.2);
  } else if (rating === 'hard') {
    reps = prevReps + 1;
    intervalDays = prevReps === 0 ? 1 : Math.max(1, Math.round(prevInterval * 1.2));
    easeFactor = roundEase(prevEase - 0.15);
  } else if (rating === 'good') {
    reps = prevReps + 1;
    if (prevReps === 0) intervalDays = 1;
    else if (prevReps === 1) intervalDays = 6;
    else intervalDays = Math.max(1, Math.round(prevInterval * prevEase));

    // Canonical SM-2 ease update for q = 4: EF' = EF + (0.1 - (5-q)*(0.08 + (5-q)*0.02)) = EF + 0
    const q = QUALITY_BY_RATING.good;
    const delta = 0.1 - (5 - q) * (0.08 + (5 - q) * 0.02);
    easeFactor = roundEase(prevEase + delta);
  } else {
    // easy
    reps = prevReps + 1;
    if (prevReps === 0) intervalDays = 4;
    else if (prevReps === 1) intervalDays = 8;
    else intervalDays = Math.max(1, Math.round(prevInterval * prevEase * 1.3));
    easeFactor = roundEase(prevEase + 0.15);
  }

  intervalDays = Math.min(MAX_INTERVAL_DAYS, Math.max(1, intervalDays));

  return {
    reps,
    intervalDays,
    easeFactor,
    lapses,
    lastReviewedAt: todayIso,
    nextReviewAt: addCalendarDays(todayIso, intervalDays),
  };
}

/** Preview next interval (in days) for each rating button (`Again | Hard | Good | Easy`). */
export function previewNextIntervals(
  current: SpacedRepetitionState | null | undefined,
  todayIso: string,
): Record<RecallRating, number> {
  return {
    again: reviewCard(current, 'again', todayIso).intervalDays,
    hard: reviewCard(current, 'hard', todayIso).intervalDays,
    good: reviewCard(current, 'good', todayIso).intervalDays,
    easy: reviewCard(current, 'easy', todayIso).intervalDays,
  };
}

/** Read and validate persisted SM-2 state from `node.fields.sr`. Returns null if absent/invalid. */
export function readSpacedRepetitionState(node: BrainNode): SpacedRepetitionState | null {
  const raw = node.fields.sr;
  if (typeof raw !== 'object' || raw === null) return null;
  const rec = raw as Record<string, unknown>;
  const reps = rec.reps;
  const intervalDays = rec.intervalDays;
  const easeFactor = rec.easeFactor;
  const lapses = rec.lapses;
  const nextReviewAt = rec.nextReviewAt;
  const lastReviewedAt = rec.lastReviewedAt;

  if (
    typeof reps !== 'number' ||
    !Number.isInteger(reps) ||
    reps < 0 ||
    typeof intervalDays !== 'number' ||
    !Number.isInteger(intervalDays) ||
    intervalDays < 1 ||
    intervalDays > MAX_INTERVAL_DAYS ||
    typeof easeFactor !== 'number' ||
    !Number.isFinite(easeFactor) ||
    easeFactor < MIN_EASE_FACTOR ||
    typeof lapses !== 'number' ||
    !Number.isInteger(lapses) ||
    lapses < 0 ||
    typeof nextReviewAt !== 'string' ||
    !isIsoCalendarDate(nextReviewAt) ||
    (lastReviewedAt !== undefined &&
      (typeof lastReviewedAt !== 'string' || !isIsoCalendarDate(lastReviewedAt)))
  ) {
    return null;
  }

  return {
    reps,
    intervalDays,
    easeFactor,
    lapses,
    nextReviewAt,
    ...(typeof lastReviewedAt === 'string' ? { lastReviewedAt } : {}),
  };
}

/** Produce updated `fields` object carrying the next SM-2 state under `fields.sr`. */
export function writeSpacedRepetitionFields(
  existingFields: Record<string, unknown>,
  state: SpacedRepetitionState,
): Record<string, unknown> {
  return {
    ...existingFields,
    sr: {
      reps: state.reps,
      intervalDays: state.intervalDays,
      easeFactor: state.easeFactor,
      lapses: state.lapses,
      nextReviewAt: state.nextReviewAt,
      ...(state.lastReviewedAt ? { lastReviewedAt: state.lastReviewedAt } : {}),
    },
  };
}

export interface RecallQueueItem {
  node: BrainNode;
  state: SpacedRepetitionState | null;
  /** True when the card has never been reviewed yet. */
  isNew: boolean;
  /** Days overdue (0 = due today, positive = overdue, 0 for new cards). */
  overdueDays: number;
}

const PRIORITY_RANK: Record<Priority, number> = { high: 0, medium: 1, low: 2 };

function priorityScore(node: BrainNode): number {
  return node.priority ? PRIORITY_RANK[node.priority] : 3;
}

/**
 * Build the deterministic Active Recall due queue for `todayIso`.
 *
 * Due cards appear first sorted by: most overdue → higher priority → lowest
 * ease factor (hardest cards first) → title. Optional unseen ("new") cards
 * follow, capped by `maxNew`.
 */
export function buildRecallQueue(
  nodes: readonly BrainNode[],
  todayIso: string,
  options: {
    types?: readonly NodeType[];
    includeNew?: boolean;
    maxNew?: number;
  } = {},
): RecallQueueItem[] {
  const { types = RECALL_ELIGIBLE_TYPES, includeNew = true, maxNew = 5 } = options;
  const allowed = new Set<NodeType>(types);

  const due: RecallQueueItem[] = [];
  const unseen: RecallQueueItem[] = [];

  for (const node of nodes) {
    if (node.archived || !allowed.has(node.type)) continue;
    const state = readSpacedRepetitionState(node);
    if (state === null) {
      if (includeNew) {
        unseen.push({ node, state: null, isNew: true, overdueDays: 0 });
      }
      continue;
    }
    const overdueDays = diffCalendarDays(todayIso, state.nextReviewAt);
    if (overdueDays >= 0) {
      due.push({ node, state, isNew: false, overdueDays });
    }
  }

  due.sort((a, b) => {
    if (a.overdueDays !== b.overdueDays) return b.overdueDays - a.overdueDays;
    const prioDiff = priorityScore(a.node) - priorityScore(b.node);
    if (prioDiff !== 0) return prioDiff;
    const efA = a.state?.easeFactor ?? DEFAULT_EASE_FACTOR;
    const efB = b.state?.easeFactor ?? DEFAULT_EASE_FACTOR;
    if (efA !== efB) return efA - efB;
    return a.node.title.localeCompare(b.node.title);
  });

  unseen.sort((a, b) => {
    if (a.node.pinned !== b.node.pinned) return a.node.pinned ? -1 : 1;
    const prioDiff = priorityScore(a.node) - priorityScore(b.node);
    if (prioDiff !== 0) return prioDiff;
    return a.node.title.localeCompare(b.node.title);
  });

  return [...due, ...unseen.slice(0, Math.max(0, maxNew))];
}
