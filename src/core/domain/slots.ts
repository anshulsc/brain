const HOURS_RE = /\((\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*[-–]\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\)/i;
const HALF_DAY = 12 * 60;
const DAY = 24 * 60;

/**
 * The hours a weekly plan slot names in its own label, as minutes after midnight:
 * "Focus Block 1 (9-12pm)" is 540 to 720. An end past midnight is over 1440.
 *
 * People write am or pm once, after the end. The start is then the latest reading that
 * still comes before it, which is what makes 9-12pm a morning.
 */
export function slotHours(label: string): { start: number; end: number } | null {
  const [, startHour, startMinute, startHalf, endHour, endMinute, endHalf] = HOURS_RE.exec(label) ?? [];
  if (!startHour || !endHour) return null;
  const at = (hour: string, minute = '0', half?: string): number => half
    ? (Number(hour) % 12) * 60 + Number(minute) + (half.toLowerCase() === 'pm' ? HALF_DAY : 0)
    : Number(hour) * 60 + Number(minute);

  const end = at(endHour, endMinute, endHalf);
  let start = at(startHour, startMinute, startHalf ?? (endHalf ? 'am' : undefined));
  if (endHalf && !startHalf && start + HALF_DAY < (end > start ? end : end + DAY)) start += HALF_DAY;
  if (start >= DAY || end > DAY) return null;
  return { start, end: end > start ? end : end + DAY };
}
