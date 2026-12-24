export function hasPreviousRoute(state: unknown): boolean {
  return typeof state === 'object' && state !== null &&
    'idx' in state && typeof state.idx === 'number' && state.idx > 0;
}
