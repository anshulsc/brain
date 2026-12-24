import type { OrbBounds, OrbSize } from '../../../shared/ipc/handsfree.js';

export type { OrbBounds, OrbSize };

export const ORB_COLLAPSED = { width: 120, height: 120 } as const;
export const ORB_COMPACT = { width: 400, height: 364 } as const;
export const ORB_EXPANDED = { width: 400, height: 532 } as const;

export function fitOrbBounds(bounds: OrbBounds, area: OrbBounds): OrbBounds {
  return {
    ...bounds,
    x: Math.min(Math.max(bounds.x, area.x), area.x + area.width - bounds.width),
    y: Math.min(Math.max(bounds.y, area.y), area.y + area.height - bounds.height),
  };
}

export function defaultOrbBounds(area: OrbBounds): OrbBounds {
  return fitOrbBounds(
    {
      x: area.x + area.width - ORB_COLLAPSED.width - 24,
      y: area.y + area.height - ORB_COLLAPSED.height - 72,
      ...ORB_COLLAPSED,
    },
    area,
  );
}

export function resizedOrbBounds(collapsed: OrbBounds, size: OrbSize, area: OrbBounds): OrbBounds {
  const dimensions = size === 'expanded' ? ORB_EXPANDED : size === 'compact' ? ORB_COMPACT : ORB_COLLAPSED;
  const centre = collapsed.x + collapsed.width / 2;
  return fitOrbBounds(
    {
      x: Math.round(centre - dimensions.width / 2),
      y: collapsed.y,
      ...dimensions,
    },
    area,
  );
}

export function draggedOrbBounds(
  origin: OrbBounds,
  pointerStart: { x: number; y: number },
  pointer: { x: number; y: number },
  area: OrbBounds,
): OrbBounds {
  const x = Math.round(origin.x + pointer.x - pointerStart.x);
  const y = Math.round(origin.y + pointer.y - pointerStart.y);
  return {
    ...origin,
    x: Math.min(Math.max(x, area.x - origin.width + 48), area.x + area.width - 48),
    y: Math.min(Math.max(y, area.y), area.y + area.height - 48),
  };
}
