export function trustedVisualResizeHeight(
  event: { source: MessageEventSource | null; data: unknown },
  frameWindow: MessageEventSource | null,
  frameId: string,
): number | null {
  if (event.source !== frameWindow || frameWindow === null) return null;
  if (typeof event.data !== 'object' || event.data === null) return null;
  const data = event.data as { type?: unknown; fid?: unknown; height?: unknown };
  if (
    data.type !== 'brain-visual:resize' ||
    data.fid !== frameId ||
    typeof data.height !== 'number' ||
    !Number.isFinite(data.height)
  ) return null;
  return Math.min(1800, Math.max(120, Math.ceil(data.height) + 8));
}
