import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadOrbPosition, parseOrbPosition, saveOrbPosition } from './orbState.js';

describe('orb position', () => {
  it('restores a finite position', () => {
    expect(parseOrbPosition('{"x":120,"y":240}')).toEqual({ x: 120, y: 240 });
  });

  it.each(['', 'null', '{}', '{"x":"120","y":240}', 'not json'])(
    'ignores malformed input: %s',
    (input) => {
      expect(parseOrbPosition(input)).toBeNull();
    },
  );

  it('atomically saves and reloads the orb position', () => {
    const directory = mkdtempSync(join(tmpdir(), 'brain-orb-state-'));
    const path = join(directory, 'nested', 'orb-position.json');
    try {
      saveOrbPosition(path, { x: 120, y: 240 });
      expect(loadOrbPosition(path)).toEqual({ x: 120, y: 240 });
      expect(existsSync(`${path}.tmp.${String(process.pid)}`)).toBe(false);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
