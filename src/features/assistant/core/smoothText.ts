/** How long a burst of text takes to read out, roughly. Longer looks laggy, shorter looks like the burst. */
const SETTLE_MS = 220;

/**
 * How much of a reply to show next. Providers deliver text in uneven bursts; this
 * reads it out at a steady pace that speeds up with the backlog, a whole word at a
 * time so a line never reflows halfway through one.
 */
export function nextReveal(target: string, shown: number, elapsedMs: number): number {
  const left = target.length - shown;
  if (left <= 0) return target.length;
  const reach = shown + Math.ceil(left * (1 - Math.exp(-elapsedMs / SETTLE_MS)));
  const gap = target.slice(reach).search(/\s/);
  return gap === -1 ? target.length : reach + gap;
}
