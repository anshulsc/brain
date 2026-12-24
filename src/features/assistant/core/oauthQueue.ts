let pending: Promise<void> = Promise.resolve();

export function serializeOAuthRequest<T>(request: () => Promise<T>): Promise<T> {
  const result = pending.then(request);
  pending = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}
