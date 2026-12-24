export type WorkspaceMode = 'compact' | 'expanded';

export interface WorkspaceRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WorkspaceViewport {
  width: number;
  height: number;
  topInset: number;
}

export interface WorkspacePreferences {
  version: 1;
  mode: WorkspaceMode;
  frames: Record<WorkspaceMode, WorkspaceRect>;
}

const EDGE = 12;
const MIN_SIZE: Record<WorkspaceMode, { width: number; height: number }> = {
  compact: { width: 340, height: 400 },
  expanded: { width: 680, height: 480 },
};

export function defaultWorkspaceRect(
  mode: WorkspaceMode,
  viewport: WorkspaceViewport,
): WorkspaceRect {
  const availableWidth = Math.max(0, viewport.width - EDGE * 2);
  const availableHeight = Math.max(0, viewport.height - viewport.topInset - EDGE * 2);
  const width = Math.min(mode === 'compact' ? 410 : 1040, availableWidth);
  const height = Math.min(mode === 'compact' ? 650 : 820, availableHeight);
  return {
    x:
      mode === 'compact'
        ? Math.max(EDGE, viewport.width - width - EDGE)
        : Math.max(EDGE, (viewport.width - width) / 2),
    y: viewport.topInset + EDGE,
    width,
    height,
  };
}

export function defaultWorkspacePreferences(viewport: WorkspaceViewport): WorkspacePreferences {
  return {
    version: 1,
    mode: 'compact',
    frames: {
      compact: defaultWorkspaceRect('compact', viewport),
      expanded: defaultWorkspaceRect('expanded', viewport),
    },
  };
}

/** Keep the whole card reachable, even after the Mac window becomes much smaller. */
export function clampWorkspaceRect(
  rect: WorkspaceRect,
  mode: WorkspaceMode,
  viewport: WorkspaceViewport,
): WorkspaceRect {
  const maxWidth = Math.max(0, viewport.width - EDGE * 2);
  const maxHeight = Math.max(0, viewport.height - viewport.topInset - EDGE * 2);
  const minimum = MIN_SIZE[mode];
  const width = Math.min(Math.max(rect.width, Math.min(minimum.width, maxWidth)), maxWidth);
  const height = Math.min(Math.max(rect.height, Math.min(minimum.height, maxHeight)), maxHeight);
  const maxX = Math.max(EDGE, viewport.width - width - EDGE);
  const maxY = Math.max(viewport.topInset + EDGE, viewport.height - height - EDGE);
  return {
    x: Math.min(Math.max(rect.x, EDGE), maxX),
    y: Math.min(Math.max(rect.y, viewport.topInset + EDGE), maxY),
    width,
    height,
  };
}

function isMode(value: unknown): value is WorkspaceMode {
  return value === 'compact' || value === 'expanded';
}

function isRect(value: unknown): value is WorkspaceRect {
  if (typeof value !== 'object' || value === null) return false;
  const rect = value as Record<string, unknown>;
  return ['x', 'y', 'width', 'height'].every((key) => {
    const number = rect[key];
    return typeof number === 'number' && Number.isFinite(number);
  });
}

/** Storage is a preference, never a reason for the assistant not to open. */
export function restoreWorkspacePreferences(
  raw: string | null,
  viewport: WorkspaceViewport,
): WorkspacePreferences {
  const fallback = defaultWorkspacePreferences(viewport);
  if (raw === null) return fallback;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const frames = value.frames as Record<string, unknown> | undefined;
    return {
      version: 1,
      mode: isMode(value.mode) ? value.mode : fallback.mode,
      frames: {
        compact: clampWorkspaceRect(
          isRect(frames?.compact) ? frames.compact : fallback.frames.compact,
          'compact',
          viewport,
        ),
        expanded: clampWorkspaceRect(
          isRect(frames?.expanded) ? frames.expanded : fallback.frames.expanded,
          'expanded',
          viewport,
        ),
      },
    };
  } catch {
    return fallback;
  }
}

export function moveWorkspaceRect(
  start: WorkspaceRect,
  mode: WorkspaceMode,
  viewport: WorkspaceViewport,
  dx: number,
  dy: number,
): WorkspaceRect {
  return clampWorkspaceRect({ ...start, x: start.x + dx, y: start.y + dy }, mode, viewport);
}

export function resizeWorkspaceRect(
  start: WorkspaceRect,
  mode: WorkspaceMode,
  viewport: WorkspaceViewport,
  dx: number,
  dy: number,
): WorkspaceRect {
  return clampWorkspaceRect(
    { ...start, width: start.width + dx, height: start.height + dy },
    mode,
    viewport,
  );
}
