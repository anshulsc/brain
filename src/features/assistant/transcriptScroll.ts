export interface TranscriptMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

const PIN_DISTANCE = 32;

export function isAtTranscriptEnd({
  scrollTop,
  scrollHeight,
  clientHeight,
}: TranscriptMetrics): boolean {
  return scrollHeight - scrollTop - clientHeight <= PIN_DISTANCE;
}

/**
 * `top: null` is an explicit promise not to write scrollTop: DOM growth while the
 * owner is reading older messages must leave their position alone.
 */
export function planTranscriptFollow(
  metrics: TranscriptMetrics,
  pinned: boolean,
  ownMessage: boolean,
): { pinned: boolean; top: number | null } {
  const follow = ownMessage || pinned;
  return { pinned: follow, top: follow ? metrics.scrollHeight : null };
}
