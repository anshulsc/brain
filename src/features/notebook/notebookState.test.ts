import { describe, expect, it } from 'vitest';

import type { NotebookNote } from './adapter';
import {
  hasUnsavedChanges,
  initialNotebookState,
  notebookReducer,
  type NoteDocument,
  type NotebookState,
} from './notebookState';

const notes: NotebookNote[] = [{ name: 'ideas', title: 'Ideas', chars: 6, updatedAt: 1 }];

function documentAt(state: NotebookState, name: string): NoteDocument {
  const document = state.documents[name];
  if (!document) throw new Error(`Expected ${name} to have a draft.`);
  return document;
}

function loadedState(content = '# Ideas'): NotebookState {
  const id = 4;
  let state = notebookReducer(initialNotebookState, { type: 'load-start', name: 'ideas', id });
  state = notebookReducer(state, {
    type: 'load-success',
    name: 'ideas',
    id,
    content,
    updatedAt: 1,
  });
  return state;
}

describe('notebook documents', () => {
  it('marks a new local draft dirty on its first real edit', () => {
    let state = notebookReducer(initialNotebookState, { type: 'create', name: 'untitled' });
    expect(hasUnsavedChanges(documentAt(state, 'untitled'))).toBe(false);
    state = notebookReducer(state, { type: 'edit', name: 'untitled', content: '# First thought' });
    expect(hasUnsavedChanges(documentAt(state, 'untitled'))).toBe(true);
  });

  it('preserves an unsaved draft across note switches', () => {
    let state = notebookReducer(initialNotebookState, { type: 'create', name: 'untitled' });
    state = notebookReducer(state, {
      type: 'edit',
      name: 'untitled',
      content: '# Fragile thought\n\nNot saved yet',
    });
    state = notebookReducer(state, { type: 'list-success', id: 0, notes });
    state = notebookReducer(state, { type: 'select', name: 'ideas' });
    state = notebookReducer(state, { type: 'select', name: 'untitled' });
    expect(state.selected).toBe('untitled');
    expect(documentAt(state, 'untitled').content).toContain('Fragile thought');
    expect(documentAt(state, 'untitled').saveStatus).toBe('dirty');
  });

  it('ignores a stale read response', () => {
    let state = notebookReducer(initialNotebookState, { type: 'load-start', name: 'ideas', id: 1 });
    state = notebookReducer(state, { type: 'load-start', name: 'ideas', id: 2 });
    state = notebookReducer(state, {
      type: 'load-success',
      name: 'ideas',
      id: 1,
      content: 'old text',
      updatedAt: 1,
    });
    expect(documentAt(state, 'ideas').loadStatus).toBe('loading');
    state = notebookReducer(state, {
      type: 'load-success',
      name: 'ideas',
      id: 2,
      content: 'current text',
      updatedAt: 2,
    });
    expect(documentAt(state, 'ideas').content).toBe('current text');
  });

  it('keeps later edits dirty when an earlier save finishes', () => {
    let state = loadedState();
    state = notebookReducer(state, { type: 'edit', name: 'ideas', content: 'first version' });
    state = notebookReducer(state, {
      type: 'save-start',
      name: 'ideas',
      snapshot: 'first version',
    });
    state = notebookReducer(state, { type: 'edit', name: 'ideas', content: 'second version' });
    state = notebookReducer(state, {
      type: 'save-success',
      name: 'ideas',
      snapshot: 'first version',
      notes,
      updatedAt: 1,
    });
    expect(documentAt(state, 'ideas')).toMatchObject({
      content: 'second version',
      savedContent: 'first version',
      saveStatus: 'dirty',
    });
    state = notebookReducer(state, {
      type: 'save-start',
      name: 'ideas',
      snapshot: 'second version',
    });
    state = notebookReducer(state, {
      type: 'save-success',
      name: 'ideas',
      snapshot: 'second version',
      notes,
      updatedAt: 3,
    });
    expect(documentAt(state, 'ideas').saveStatus).toBe('saved');
  });

  it('retains the draft and a visible error after a failed write', () => {
    let state = loadedState();
    state = notebookReducer(state, { type: 'edit', name: 'ideas', content: 'still only here' });
    state = notebookReducer(state, { type: 'save-error', name: 'ideas', error: 'Disk is full' });
    expect(documentAt(state, 'ideas')).toMatchObject({
      content: 'still only here',
      saveStatus: 'error',
      error: 'Disk is full',
    });
    state = notebookReducer(state, { type: 'edit', name: 'ideas', content: 'retry this text' });
    expect(documentAt(state, 'ideas')).toMatchObject({
      content: 'retry this text',
      saveStatus: 'dirty',
      error: null,
    });
  });

  it('can discard an empty local draft and select a remaining note', () => {
    let state = notebookReducer(initialNotebookState, { type: 'create', name: 'untitled' });
    state = notebookReducer(state, { type: 'remove-local', name: 'untitled' });
    expect(state.selected).toBeNull();
    expect(state.documents).toEqual({});
  });
});
