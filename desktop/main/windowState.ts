import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { reportCrash } from './crashLog.js';

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowState {
  bounds?: WindowBounds;
  maximized: boolean;
}

export const DEFAULT_WINDOW_STATE: WindowState = {
  maximized: false,
};

function isBounds(value: unknown): value is WindowBounds {
  if (typeof value !== 'object' || value === null) return false;
  const bounds = value as Record<string, unknown>;
  return (
    ['x', 'y', 'width', 'height'].every((key) => {
      const number = bounds[key];
      return typeof number === 'number' && Number.isFinite(number);
    }) &&
    Number(bounds.width) >= 900 &&
    Number(bounds.height) >= 600
  );
}

export function parseWindowState(value: string): WindowState {
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed !== 'object' || parsed === null) return DEFAULT_WINDOW_STATE;
    const state = parsed as Record<string, unknown>;
    return {
      ...(isBounds(state.bounds) ? { bounds: state.bounds } : {}),
      maximized: state.maximized === true,
    };
  } catch {
    return DEFAULT_WINDOW_STATE;
  }
}

export function loadWindowState(path: string): WindowState {
  try {
    return parseWindowState(readFileSync(path, 'utf8'));
  } catch {
    return DEFAULT_WINDOW_STATE;
  }
}

export function saveWindowState(path: string, state: WindowState): void {
  const temporary = `${path}.tmp.${String(process.pid)}`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(temporary, JSON.stringify(state), { mode: 0o600 });
    renameSync(temporary, path);
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // The original persistence error is more useful than a cleanup error.
    }
    reportCrash('window-state-save', error);
  }
}

export function windowStateFor(
  bounds: WindowBounds,
  normalBounds: WindowBounds,
  maximized: boolean,
): WindowState {
  return { bounds: maximized ? normalBounds : bounds, maximized };
}
