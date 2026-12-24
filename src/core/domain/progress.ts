/**
 * Progress derived from a count, where the node type has one.
 *
 * A course carries `lecturesDone` / `totalLectures`; a book carries
 * `pagesRead` / `totalPages`. Both also carry the generic `progress` percent,
 * which means the same fact is stored twice — and two numbers for one fact
 * drift the moment you update only one of them.
 *
 * That is not hypothetical. The AI Safety course sat at `lecturesDone: 3` and
 * `progress: 0.14` at the same time: three of fourteen lectures showing as 14%
 * because the count had moved on and the percent had not.
 *
 * So the count wins wherever a count exists, and the percent input becomes a
 * readout. Types with no count pair keep the percent as a free field.
 */
import type { NodeType } from '@/types/node';

/** `[done, total]` field keys, for the types that count something. */
const COUNTERS: Partial<Record<NodeType, readonly [string, string]>> = {
  course: ['lecturesDone', 'totalLectures'],
  book: ['pagesRead', 'totalPages'],
};

export const counterFor = (type: NodeType): readonly [string, string] | undefined =>
  COUNTERS[type];

const asCount = (value: unknown): number | undefined => {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : undefined;
};

/**
 * The progress a node's counts imply, or `undefined` when they imply nothing —
 * wrong type, missing either number, or a total of zero (which is not 0% done,
 * it is unknown).
 *
 * Rounded to whole percent because that is the precision the editor round-trips
 * (`Math.round(progress * 100)` in, `pct / 100` out); storing anything finer
 * degrades silently the next time the form is opened.
 */
export function derivedProgress(
  type: NodeType,
  fields: Record<string, unknown>,
): number | undefined {
  const counter = COUNTERS[type];
  if (!counter) return undefined;

  const done = asCount(fields[counter[0]]);
  const total = asCount(fields[counter[1]]);
  if (done === undefined || total === undefined || total === 0) return undefined;

  return Math.round(Math.min(1, done / total) * 100) / 100;
}
