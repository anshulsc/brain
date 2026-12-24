import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WINDOW_STATE,
  loadWindowState,
  parseWindowState,
  saveWindowState,
  windowStateFor,
} from './windowState.js';

describe('window state', () => {
  it('restores valid bounds and maximization', () => {
    expect(
      parseWindowState(
        JSON.stringify({
          bounds: { x: 20, y: 30, width: 1200, height: 800 },
          maximized: true,
        }),
      ),
    ).toEqual({
      bounds: { x: 20, y: 30, width: 1200, height: 800 },
      maximized: true,
    });
  });

  it.each(['', 'null', '{}', '{"bounds":{"width":100,"height":100}}', 'not json'])(
    'uses the default for malformed input: %s',
    (input) => {
      expect(parseWindowState(input)).toEqual(DEFAULT_WINDOW_STATE);
    },
  );

  it('saves normal bounds while maximized', () => {
    const bounds = { x: 0, y: 0, width: 1920, height: 1080 };
    const normal = { x: 100, y: 100, width: 1200, height: 800 };
    expect(windowStateFor(bounds, normal, true)).toEqual({ bounds: normal, maximized: true });
    expect(windowStateFor(bounds, normal, false)).toEqual({ bounds, maximized: false });
  });

  it('returns the default state for an unreadable path', () => {
    const directory = mkdtempSync(join(tmpdir(), 'brain-window-state-'));
    try {
      expect(() => loadWindowState(directory)).not.toThrow();
      expect(loadWindowState(directory)).toEqual(DEFAULT_WINDOW_STATE);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('atomically saves and reloads state without leaving a temporary file', () => {
    const directory = mkdtempSync(join(tmpdir(), 'brain-window-state-'));
    const path = join(directory, 'nested', 'window-state.json');
    const bounds = { x: 20, y: 30, width: 1200, height: 800 };
    try {
      saveWindowState(path, { bounds, maximized: true });
      expect(loadWindowState(path)).toEqual({ bounds, maximized: true });
      expect(existsSync(`${path}.tmp.${String(process.pid)}`)).toBe(false);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
