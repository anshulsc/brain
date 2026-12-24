export function snapshotTimestampMs(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string') {
    const milliseconds = Date.parse(value);
    return Number.isFinite(milliseconds) ? milliseconds : 0;
  }
  if (value instanceof Date) {
    const milliseconds = value.getTime();
    return Number.isFinite(milliseconds) ? milliseconds : 0;
  }
  if (typeof value === 'object' && value !== null && 'toMillis' in value) {
    try {
      const toMillis: unknown = value.toMillis;
      if (typeof toMillis !== 'function') return 0;
      const milliseconds: unknown = Reflect.apply(toMillis, value, []);
      return typeof milliseconds === 'number' && Number.isFinite(milliseconds) ? milliseconds : 0;
    } catch {
      return 0;
    }
  }
  return 0;
}
