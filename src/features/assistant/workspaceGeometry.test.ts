import { describe, expect, it } from 'vitest';

import {
  clampWorkspaceRect,
  defaultWorkspacePreferences,
  moveWorkspaceRect,
  resizeWorkspaceRect,
  restoreWorkspacePreferences,
  type WorkspacePreferences,
  type WorkspaceViewport,
} from './workspaceGeometry';

const viewport: WorkspaceViewport = { width: 1440, height: 960, topInset: 38 };

describe('assistant workspace geometry', () => {
  it('starts compact beside the content and offers a genuinely wide expanded mode', () => {
    const preferences = defaultWorkspacePreferences(viewport);
    expect(preferences.mode).toBe('compact');
    expect(preferences.frames.compact).toEqual({ x: 1018, y: 50, width: 410, height: 650 });
    expect(preferences.frames.expanded.width).toBe(1040);
    expect(preferences.frames.expanded.x).toBe(200);
  });

  it('remembers mode, position and independent sizes for both modes', () => {
    const saved: WorkspacePreferences = {
      version: 1,
      mode: 'expanded',
      frames: {
        compact: { x: 40, y: 70, width: 420, height: 560 },
        expanded: { x: 120, y: 60, width: 980, height: 760 },
      },
    };
    expect(restoreWorkspacePreferences(JSON.stringify(saved), viewport)).toEqual(saved);
  });

  it('falls back safely from malformed storage and clamps stale coordinates', () => {
    expect(restoreWorkspacePreferences('{not json', viewport)).toEqual(
      defaultWorkspacePreferences(viewport),
    );
    const restored = restoreWorkspacePreferences(
      JSON.stringify({
        mode: 'compact',
        frames: { compact: { x: 5000, y: -100, width: 5000, height: 5000 } },
      }),
      viewport,
    );
    expect(restored.frames.compact).toEqual({ x: 12, y: 50, width: 1416, height: 898 });
    expect(restored.frames.expanded).toEqual(defaultWorkspacePreferences(viewport).frames.expanded);
  });

  it('keeps the card reachable after dragging and respects minimum resize dimensions', () => {
    const start = { x: 800, y: 100, width: 410, height: 650 };
    expect(moveWorkspaceRect(start, 'compact', viewport, 1000, -500)).toEqual({
      ...start,
      x: 1018,
      y: 50,
    });
    expect(moveWorkspaceRect(start, 'compact', viewport, -2000, 500)).toEqual({
      ...start,
      x: 12,
      y: 298,
    });
    expect(resizeWorkspaceRect(start, 'compact', viewport, -500, -500)).toEqual({
      ...start,
      width: 340,
      height: 400,
    });
    expect(resizeWorkspaceRect(start, 'compact', viewport, 1000, 1000)).toEqual({
      x: 18,
      y: 50,
      width: 1410,
      height: 898,
    });
  });

  it('re-fits both remembered frames when the window shrinks', () => {
    const small = { width: 720, height: 540, topInset: 38 };
    const compact = clampWorkspaceRect(
      { x: 900, y: 700, width: 410, height: 650 },
      'compact',
      small,
    );
    const expanded = clampWorkspaceRect(
      { x: 100, y: 60, width: 1040, height: 820 },
      'expanded',
      small,
    );
    expect(compact).toEqual({ x: 298, y: 50, width: 410, height: 478 });
    expect(expanded).toEqual({ x: 12, y: 50, width: 696, height: 478 });
  });
});
