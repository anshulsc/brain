import { describe, expect, it } from 'vitest';
import { NotebookEditorState } from './editorState.js';

describe('notebook editor dirty state', () => {
  it('carries a draft lock through rename', () => {
    const state = new NotebookEditorState();
    state.mark('before', true);
    state.rename('before', 'after');
    expect(state.isDirty('before')).toBe(false);
    expect(state.isDirty('after')).toBe(true);
    expect(() => {
      state.assertAssistantMayChange('after');
    }).toThrow('NOTE_DIRTY');
  });

  it('leaves a renamed clean note writable by the assistant', () => {
    const state = new NotebookEditorState();
    state.mark('before', true);
    state.saved('before');
    state.rename('before', 'after');
    expect(state.isDirty('after')).toBe(false);
    expect(() => {
      state.assertAssistantMayChange('after');
    }).not.toThrow();
  });
});
