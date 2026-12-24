import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NotebookEditorState } from './editorState.js';
import { isNoteName, listNotes, MAX_NOTE_CHARS, MAX_NOTES, NoteError, readNote, removeNote, renameNote, writeNote } from './notes.js';

const dirs: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-notes-'));
  dirs.push(dir);
  return join(dir, 'notebook');
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('the assistant notebook', () => {
  it.each(['about-owner', 'self', 'reading-2026'])('accepts the name %s', (name) => {
    expect(isNoteName(name)).toBe(true);
  });

  it.each(['../secrets', 'a/b', 'About', '.hidden', '', 'x'.repeat(49), 'note.md', 7])('refuses the name %s', (name) => {
    expect(isNoteName(name)).toBe(false);
  });

  it('writes, lists with a title, reads back and removes', () => {
    const dir = scratch();
    expect(listNotes(dir)).toEqual([]);
    writeNote(dir, 'about-owner', '# About the owner\n\nPrefers short answers.');
    expect(listNotes(dir)).toMatchObject([{ name: 'about-owner', title: 'About the owner', chars: 41 }]);
    expect(readNote(dir, 'about-owner')).toContain('Prefers short answers.');
    removeNote(dir, 'about-owner');
    expect(listNotes(dir)).toEqual([]);
  });

  it('never reaches outside its folder and ignores files that are not its own', () => {
    const dir = scratch();
    writeNote(dir, 'self', 'How I work.');
    writeFileSync(join(dir, 'Stray File.md'), 'x');
    expect(listNotes(dir).map((note) => note.name)).toEqual(['self']);
    expect(() => readNote(dir, '../self')).toThrow(/name/);
    expect(() => { writeNote(dir, '../escape', 'x'); }).toThrow(/name/);
  });

  it('refuses an empty or oversized note', () => {
    const dir = scratch();
    expect(() => { writeNote(dir, 'self', '  '); }).toThrow(/empty/);
    expect(() => { writeNote(dir, 'self', 'x'.repeat(MAX_NOTE_CHARS + 1)); }).toThrow(/at most/);
  });

  it('keeps the 40-note limit for both legacy and editor creates', () => {
    const dir = scratch();
    for (let index = 0; index < MAX_NOTES; index += 1) writeNote(dir, `note-${String(index)}`, 'x');
    expect(() => { writeNote(dir, 'one-more', 'x', { expectedUpdatedAt: null }); }).toThrow(expect.objectContaining({ code: 'NOTE_LIMIT' }));
    writeNote(dir, 'note-0', 'updated', { expectedUpdatedAt: listNotes(dir).find((note) => note.name === 'note-0')?.updatedAt ?? 0 });
    expect(listNotes(dir)).toHaveLength(MAX_NOTES);
  });

  it('writes atomically with private permissions and no temporary files', () => {
    const dir = scratch();
    writeNote(dir, 'self', 'first', { expectedUpdatedAt: null });
    const path = join(dir, 'self.md');
    const firstRevision = statSync(path).mtimeMs;
    writeFileSync(path, 'external', { mode: 0o644 });
    utimesSync(path, new Date(), new Date(firstRevision + 2_000));
    writeNote(dir, 'self', 'atomically replaced', { expectedUpdatedAt: statSync(path).mtimeMs });
    expect(readFileSync(path, 'utf8')).toBe('atomically replaced');
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(['self.md']);
  });

  it('rejects stale editor saves without overwriting an external change', () => {
    const dir = scratch();
    writeNote(dir, 'self', 'original');
    const stale = listNotes(dir)[0]?.updatedAt ?? 0;
    const path = join(dir, 'self.md');
    writeFileSync(path, 'someone else changed this');
    utimesSync(path, new Date(), new Date(stale + 5_000));

    let failure: unknown;
    try {
      writeNote(dir, 'self', 'editor text', { expectedUpdatedAt: stale });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(NoteError);
    expect(failure).toMatchObject({ code: 'NOTE_REVISION_CONFLICT' });
    expect(readFileSync(path, 'utf8')).toBe('someone else changed this');
    expect(() => { writeNote(dir, 'self', 'replacement expected to be new', { expectedUpdatedAt: null }); }).toThrow(
      expect.objectContaining({ code: 'NOTE_REVISION_CONFLICT' }),
    );
  });

  it('renames with revision checks and never replaces an existing note', () => {
    const dir = scratch();
    writeNote(dir, 'old', 'old text');
    writeNote(dir, 'occupied', 'keep me');
    const oldRevision = listNotes(dir).find((note) => note.name === 'old')?.updatedAt ?? 0;
    expect(() => { renameNote(dir, 'old', '../escape', oldRevision); }).toThrow(expect.objectContaining({ code: 'NOTE_INVALID_NAME' }));
    expect(() => { renameNote(dir, 'old', 'occupied', oldRevision); }).toThrow(expect.objectContaining({ code: 'NOTE_EXISTS' }));
    expect(readNote(dir, 'occupied')).toBe('keep me');

    renameNote(dir, 'old', 'new', oldRevision);
    expect(readNote(dir, 'new')).toBe('old text');
    expect(() => readNote(dir, 'old')).toThrow(expect.objectContaining({ code: 'NOTE_NOT_FOUND' }));
    utimesSync(join(dir, 'new.md'), new Date(), new Date(oldRevision + 5_000));
    expect(() => { renameNote(dir, 'new', 'other', oldRevision); }).toThrow(expect.objectContaining({ code: 'NOTE_REVISION_CONFLICT' }));
    expect(readNote(dir, 'new')).toBe('old text');
  });

  it('does not publish a new save over a note created in the meantime', () => {
    const dir = scratch();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'self.md'), 'created elsewhere');
    expect(() => { writeNote(dir, 'self', 'editor create', { expectedUpdatedAt: null }); }).toThrow(
      expect.objectContaining({ code: 'NOTE_REVISION_CONFLICT' }),
    );
    expect(readNote(dir, 'self')).toBe('created elsewhere');
  });

  it('honors a revision when removing a note', () => {
    const dir = scratch();
    writeNote(dir, 'self', 'original');
    const revision = listNotes(dir)[0]?.updatedAt ?? 0;
    expect(() => { removeNote(dir, 'self', revision - 1); }).toThrow(expect.objectContaining({ code: 'NOTE_REVISION_CONFLICT' }));
    removeNote(dir, 'self', revision);
    expect(listNotes(dir)).toEqual([]);
  });

  it('blocks only assistant changes to a dirty editor note', () => {
    const state = new NotebookEditorState();
    state.mark('self', true);
    expect(state.isDirty('self')).toBe(true);
    expect(() => { state.assertAssistantMayChange('self'); }).toThrow(expect.objectContaining({ code: 'NOTE_DIRTY' }));
    expect(() => { state.assertAssistantMayChange('another'); }).not.toThrow();
    state.saved('self');
    expect(() => { state.assertAssistantMayChange('self'); }).not.toThrow();
    state.mark('old', true);
    state.mark('occupied', true);
    state.saved('old', 'occupied');
    expect(state.isDirty('old')).toBe(false);
    expect(state.isDirty('occupied')).toBe(false);
  });
});
