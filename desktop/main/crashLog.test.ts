import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { appendCrashLog, MAX_CRASH_LOG_BYTES } from './crashLog.js';

describe('crash log', () => {
  it('writes timestamped diagnostics with home paths and control characters sanitized', () => {
    const directory = mkdtempSync(join(tmpdir(), 'brain-crash-log-'));
    const path = join(directory, 'logs', 'crash.log');
    try {
      appendCrashLog(path, 'test', `failure\u0000 at ${homedir()}/private`);
      const contents = readFileSync(path, 'utf8');
      expect(contents).toMatch(/^\[\d{4}-\d{2}-\d{2}T[^\]]+\] test: /);
      expect(contents).toContain('failure? at ~/private');
      expect(contents).not.toContain(homedir());
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('rotates at 512 KB and bounds the active log', () => {
    const directory = mkdtempSync(join(tmpdir(), 'brain-crash-log-'));
    const path = join(directory, 'crash.log');
    try {
      writeFileSync(path, 'x'.repeat(MAX_CRASH_LOG_BYTES));
      appendCrashLog(path, 'test', 'next entry');
      expect(statSync(path).size).toBeLessThan(MAX_CRASH_LOG_BYTES);
      expect(statSync(`${path}.1`).size).toBe(MAX_CRASH_LOG_BYTES);
      expect(readFileSync(path, 'utf8')).toContain('next entry');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
