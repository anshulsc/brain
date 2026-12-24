import { app } from 'electron';
import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const MAX_CRASH_LOG_BYTES = 512 * 1024;
const MAX_DIAGNOSTIC_CHARS = 32 * 1024;

function hasCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

function sanitizeCrashDiagnostic(value: unknown): string {
  const text =
    value instanceof Error ? (value.stack ?? `${value.name}: ${value.message}`) : String(value);
  let sanitized = '';
  for (const character of text.slice(0, MAX_DIAGNOSTIC_CHARS)) {
    const code = character.charCodeAt(0);
    sanitized +=
      code <= 8 || code === 11 || code === 12 || (code >= 14 && code <= 31) || code === 127
        ? '?'
        : character;
  }
  return sanitized.replaceAll(homedir(), '~');
}

export function appendCrashLog(path: string, source: string, value: unknown): void {
  const entry = `[${new Date().toISOString()}] ${source}: ${sanitizeCrashDiagnostic(value)}\n`;
  mkdirSync(dirname(path), { recursive: true });
  try {
    if (statSync(path).size + Buffer.byteLength(entry) > MAX_CRASH_LOG_BYTES) {
      rmSync(`${path}.1`, { force: true });
      renameSync(path, `${path}.1`);
    }
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error;
  }
  appendFileSync(path, entry, { encoding: 'utf8', mode: 0o600 });
}

export function reportCrash(source: string, value: unknown): void {
  try {
    appendCrashLog(join(app.getPath('userData'), 'logs', 'crash.log'), source, value);
  } catch {
    try {
      process.stderr.write(`Brain ${source}: ${sanitizeCrashDiagnostic(value)}\n`);
    } catch {
      // Crash reporting must never become another uncaught exception.
    }
  }
}
