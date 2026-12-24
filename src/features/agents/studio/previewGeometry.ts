import type { OrchPreviewBounds } from '@/core/desktop/orchestrationBridge';

export function normalizePreviewBounds(bounds: OrchPreviewBounds | null): OrchPreviewBounds | null {
  return bounds
    ? {
        x: Math.round(bounds.x),
        y: Math.round(bounds.y),
        width: Math.round(bounds.width),
        height: Math.round(bounds.height),
      }
    : null;
}

export function samePreviewBounds(
  left: OrchPreviewBounds | null,
  right: OrchPreviewBounds | null,
): boolean {
  return (
    left === right ||
    (left !== null &&
      right !== null &&
      left.x === right.x &&
      left.y === right.y &&
      left.width === right.width &&
      left.height === right.height)
  );
}
