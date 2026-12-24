import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadHooksConfig } from './hooks.js';

describe('declarative lifecycle hook schemas', () => {
  it('loads both documented arrays and object-keyed event maps', () => {
    const workspace = mkdtempSync(join(tmpdir(), 'brain-hooks-schema-'));
    try {
      const brainDir = join(workspace, '.brain');
      mkdirSync(brainDir);
      const file = join(brainDir, 'hooks.json');
      writeFileSync(file, JSON.stringify({
        hooks: [{ event: 'PreDispatch', command: 'git status --short', injectStdout: true, action: 'warn' }],
      }));
      expect(loadHooksConfig(workspace)?.events.PreDispatch?.[0]).toMatchObject({
        command: 'git status --short', injectOutput: true, onBlock: 'warn',
      });

      writeFileSync(file, JSON.stringify({
        PreDispatch: [{ command: 'npm test', action: 'gate' }],
      }));
      expect(loadHooksConfig(workspace)?.events.PreDispatch?.[0]).toMatchObject({
        command: 'npm test', injectOutput: false, onBlock: 'gate',
      });
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });
});
