/**
 * Firestore Timestamps arrive as class instances; a pending `serverTimestamp()`
 * reads back as null on the local echo, and a document written by the seed
 * script may carry a plain ISO string. Every date in the UI goes through here
 * so that a missing or half-written timestamp renders as a dash rather than
 * throwing inside a component.
 */
import { format, formatDistanceToNowStrict, isValid } from 'date-fns';

interface TimestampLike {
  toDate: () => Date;
}

const hasToDate = (v: unknown): v is TimestampLike =>
  typeof v === 'object' && v !== null && typeof (v as TimestampLike).toDate === 'function';

export function toDate(value: unknown): Date | null {
  if (!value) return null;
  if (value instanceof Date) return isValid(value) ? value : null;
  if (hasToDate(value)) {
    const d = value.toDate();
    return isValid(d) ? d : null;
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const d = new Date(value);
    return isValid(d) ? d : null;
  }
  return null;
}

/** '5 Jan 2027'. The house date format — no ordinals, no slashes (the workbook's
 *  M/D/YYYY ambiguity cost a whole section of the gap analysis). */
export function formatDate(value: unknown, fallback = '—'): string {
  const d = toDate(value);
  return d ? format(d, 'd MMM yyyy') : fallback;
}

/** '3 days ago'. For the "last touched" line, where precision is noise. */
export function formatRelative(value: unknown, fallback = '—'): string {
  const d = toDate(value);
  return d ? `${formatDistanceToNowStrict(d)} ago` : fallback;
}

/** 'YYYY-MM-DD' in local time — the shape `<input type="date">` and every
 *  `isoDate` field in the schema expect. */
export function toIsoDate(value: unknown): string {
  const d = toDate(value);
  return d ? format(d, 'yyyy-MM-dd') : '';
}

/** Negative when overdue. Null when there is no date at all. */
export function daysUntil(iso: string | undefined): number | null {
  if (!iso) return null;
  const target = toDate(`${iso}T00:00:00`);
  if (!target) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((target.getTime() - today.getTime()) / 86_400_000);
}

/** 'in 12 days' / 'today' / '3 days ago'. Deadlines read better as a count. */
export function deadlineLabel(iso: string | undefined): string | null {
  const days = daysUntil(iso);
  if (days === null) return null;
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days === -1) return 'yesterday';
  return days > 0 ? `in ${String(days)} days` : `${String(-days)} days ago`;
}
