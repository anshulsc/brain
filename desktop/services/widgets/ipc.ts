import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { app, ipcMain } from 'electron';
import { array, boolean, iso, nullable, number, object, string } from 'zod';
import { WIDGETS_CHANNEL, type WidgetSnapshot } from '../../../shared/ipc/widgets.js';
import { RENDERER_ORIGIN } from '../../main/security.js';

const HELPER_TIMEOUT_MS = 10_000;
const title = string().max(200);
const time = nullable(iso.datetime({ precision: 0 }));

const area = nullable(string().max(40));
const tint = { area, color: nullable(string().regex(/^#[0-9a-f]{6}$/)) };
/** Far above any real garden: ten areas share this many branches and notes. */
const strokes = array(number()).max(40_000);

const snapshotSchema = object({
  days: array(object({
    date: iso.date(),
    items: array(object({ title, start: time, end: time, ...tint })).max(40),
    habits: array(object({ title, area, done: boolean(), week: array(nullable(boolean())).length(7), streak: number().int().nonnegative() })).max(40),
  })).max(14),
  marks: array(object({ date: iso.date(), tints: array(object(tint)).max(3) })).max(45),
  garden: array(object({ area: string().max(40), total: number().int().nonnegative(), fresh: number().int().nonnegative(), wood: strokes, fruit: strokes })).max(20),
  cards: array(object({ title, summary: string().max(400) })).max(40),
  inbox: number().int().nonnegative(),
});

export function parseSnapshot(value: unknown): WidgetSnapshot | null {
  return value === null ? null : snapshotSchema.parse(value);
}

/** The helper owns the shared folder: only a program signed for it may write there. */
function runHelper(helper: string, input: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(helper, [], { stdio: ['pipe', 'ignore', 'pipe'], timeout: HELPER_TIMEOUT_MS });
    let problem = '';
    child.stderr.on('data', (chunk: Buffer) => { problem = `${problem}${chunk.toString()}`.slice(-1_000); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(problem.trim() || 'The widget helper stopped before it finished.'));
    });
    // A helper that stops early closes the pipe; `close` above reports why.
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
  });
}

export function installWidgets(): void {
  const helper = join(process.resourcesPath, 'BrainWidgetHelper');
  let queue: Promise<void> = Promise.resolve();
  ipcMain.handle(WIDGETS_CHANNEL, (event, value: unknown) => {
    // A development window may hold demo data, which must not reach the real widgets.
    if (!event.senderFrame?.url.startsWith(`${RENDERER_ORIGIN}/`)) throw new Error('Not allowed.');
    const snapshot = parseSnapshot(value);
    // Built on a Mac without a signing certificate, Brain has no widgets.
    if (!app.isPackaged || !existsSync(helper)) return;
    // One at a time, so the newest snapshot is the one that stays.
    const run = queue.then(() => runHelper(helper, snapshot ? JSON.stringify(snapshot) : ''));
    queue = run.catch(() => undefined);
    return run;
  });
}
