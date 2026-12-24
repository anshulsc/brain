import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { reportCrash } from '../../main/crashLog.js';

export interface OrbPosition {
  x: number;
  y: number;
}

export function parseOrbPosition(value: string): OrbPosition | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { x, y } = parsed as Record<string, unknown>;
    return typeof x === 'number' &&
      Number.isFinite(x) &&
      typeof y === 'number' &&
      Number.isFinite(y)
      ? { x, y }
      : null;
  } catch {
    return null;
  }
}

export function loadOrbPosition(path: string): OrbPosition | null {
  try {
    return parseOrbPosition(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

export function saveOrbPosition(path: string, position: OrbPosition): void {
  const temporary = `${path}.tmp.${String(process.pid)}`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(temporary, JSON.stringify(position), { mode: 0o600 });
    renameSync(temporary, path);
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // The original persistence error is more useful than a cleanup error.
    }
    reportCrash('orb-position-save', error);
  }
}
