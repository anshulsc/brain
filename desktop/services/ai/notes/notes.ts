import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { AiNote, AiNoteErrorCode } from '../../../../shared/ipc/ai.js';

/**
 * The assistant's own notebook: plain markdown files it writes and reads back, so what
 * it has learned about the owner and about doing this job well outlasts a conversation.
 * They are ordinary files in the app's data folder, there to be opened, edited or
 * deleted by hand.
 */
export const MAX_NOTES = 40;
export const MAX_NOTE_CHARS = 20_000;

export class NoteError extends Error {
  readonly code: AiNoteErrorCode;

  constructor(code: AiNoteErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = 'NoteError';
    this.code = code;
  }
}

/** `about-owner`, `reading-habits`: lowercase words and hyphens. Never a path. */
export function isNoteName(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,47}$/.test(value);
}

const file = (dir: string, name: string): string => join(dir, `${name}.md`);

/** The first heading or line, as the note's title in the index. */
const titleOf = (text: string): string =>
  (/^\s*#*\s*(.+)$/m.exec(text)?.[1] ?? '').trim().slice(0, 80);

function validateName(name: unknown): asserts name is string {
  if (!isNoteName(name))
    throw new NoteError(
      'NOTE_INVALID_NAME',
      'A note name is lowercase letters, digits and hyphens.',
    );
}

function validateContent(content: string): void {
  if (content.trim().length === 0)
    throw new NoteError('NOTE_EMPTY', 'A note cannot be empty; delete it instead.');
  if (content.length > MAX_NOTE_CHARS) {
    throw new NoteError(
      'NOTE_TOO_LARGE',
      `A note holds at most ${String(MAX_NOTE_CHARS)} characters. Split it.`,
    );
  }
}

function revision(path: string): number | null {
  return existsSync(path) ? statSync(path).mtimeMs : null;
}

function assertRevision(path: string, expectedUpdatedAt: number | null | undefined): void {
  if (expectedUpdatedAt === undefined) return;
  if (revision(path) !== expectedUpdatedAt) {
    throw new NoteError(
      'NOTE_REVISION_CONFLICT',
      'This note changed after you opened it. Re-read it before saving.',
    );
  }
}

export function listNotes(dir: string): AiNote[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((entry) => entry.endsWith('.md') && isNoteName(entry.slice(0, -3)))
    .map((entry) => {
      const name = entry.slice(0, -3);
      const path = join(dir, entry);
      const text = readFileSync(path, 'utf8');
      return { name, title: titleOf(text), chars: text.length, updatedAt: statSync(path).mtimeMs };
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function readNote(dir: string, name: string): string {
  validateName(name);
  if (!existsSync(file(dir, name)))
    throw new NoteError('NOTE_NOT_FOUND', `There is no note named ${name}.`);
  return readFileSync(file(dir, name), 'utf8');
}

export interface WriteNoteOptions {
  /** A required mtime for an existing note, or null to require that it does not exist. */
  expectedUpdatedAt?: number | null;
}

export function writeNote(
  dir: string,
  name: string,
  content: string,
  options: WriteNoteOptions = {},
): void {
  validateName(name);
  validateContent(content);
  const target = file(dir, name);
  const creating = options.expectedUpdatedAt === null || !existsSync(target);
  if (creating && listNotes(dir).length >= MAX_NOTES) {
    throw new NoteError('NOTE_LIMIT', `The notebook holds at most ${String(MAX_NOTES)} notes.`);
  }
  assertRevision(target, options.expectedUpdatedAt);
  mkdirSync(dir, { recursive: true, mode: 0o700 });

  // The temporary file lives beside its target, so renaming it never crosses a filesystem.
  const temporary = join(dir, `.${name}-${String(process.pid)}-${randomUUID()}.tmp`);
  let descriptor: number | undefined;
  try {
    descriptor = openSync(temporary, 'wx', 0o600);
    writeFileSync(descriptor, content, 'utf8');
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    assertRevision(target, options.expectedUpdatedAt);
    if (creating) {
      // A hard link publishes the complete file without replacing a last-minute creation.
      linkSync(temporary, target);
      rmSync(temporary);
    } else {
      renameSync(temporary, target);
    }
  } catch (error) {
    if (error instanceof NoteError) throw error;
    if (creating && existsSync(target) && options.expectedUpdatedAt === null) {
      throw new NoteError(
        'NOTE_REVISION_CONFLICT',
        'This note was created while you were saving. Re-read it before saving.',
      );
    }
    throw error;
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
    rmSync(temporary, { force: true });
  }
}

export function renameNote(
  dir: string,
  name: string,
  nextName: string,
  expectedUpdatedAt?: number,
): void {
  validateName(name);
  validateName(nextName);
  const source = file(dir, name);
  const target = file(dir, nextName);
  if (!existsSync(source)) throw new NoteError('NOTE_NOT_FOUND', `There is no note named ${name}.`);
  if (name === nextName) {
    assertRevision(source, expectedUpdatedAt);
    return;
  }
  if (existsSync(target))
    throw new NoteError('NOTE_EXISTS', `A note named ${nextName} already exists.`);
  assertRevision(source, expectedUpdatedAt);
  let linked = false;
  try {
    // linkSync has no-replace semantics; rmSync then completes a same-directory rename.
    linkSync(source, target);
    linked = true;
    rmSync(source);
  } catch (error) {
    if (linked) rmSync(target, { force: true });
    else if (existsSync(target))
      throw new NoteError('NOTE_EXISTS', `A note named ${nextName} already exists.`);
    throw error;
  }
}

export function removeNote(dir: string, name: string, expectedUpdatedAt?: number): void {
  validateName(name);
  const target = file(dir, name);
  if (!existsSync(target)) throw new NoteError('NOTE_NOT_FOUND', 'There is no note by that name.');
  assertRevision(target, expectedUpdatedAt);
  rmSync(target);
}
