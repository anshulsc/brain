/**
 * `String(unknown)` is a trap: an object reaches the screen as `[object
 * Object]` and nobody notices until it is in a CSV a year later. Everything in
 * this app that renders a value out of `fields` — which is `unknown` by
 * design — goes through here instead.
 *
 * Anything that is not a primitive or an array of primitives renders as empty,
 * because there is no honest one-line form of it.
 */
export function asText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (Array.isArray(value)) return value.map(asText).filter(Boolean).join(', ');
  return '';
}

/** Ordering key for a value of unknown type. Used by the grid's sort. */
export function sortKey(value: unknown): string | number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return value;
  if (typeof value === 'boolean') return value ? 0 : 1;
  if (Array.isArray(value)) return value.length === 0 ? null : asText(value);
  if (typeof value === 'string') return value;
  return null;
}
