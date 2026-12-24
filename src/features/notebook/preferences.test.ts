import { describe, expect, it } from 'vitest';
import { DEFAULT_NOTEBOOK_PREFERENCES, parseNotebookPreferences } from './preferences';

describe('notebook preferences', () => {
  it('defaults to autosave', () => {
    expect(parseNotebookPreferences(null)).toEqual(DEFAULT_NOTEBOOK_PREFERENCES);
    expect(parseNotebookPreferences({})).toEqual(DEFAULT_NOTEBOOK_PREFERENCES);
  });

  it('accepts an explicit choice and ignores invalid values', () => {
    expect(parseNotebookPreferences({ autosave: false })).toEqual({ autosave: false });
    expect(parseNotebookPreferences({ autosave: 'no' })).toEqual(DEFAULT_NOTEBOOK_PREFERENCES);
    expect(parseNotebookPreferences({ autosave: null })).toEqual(DEFAULT_NOTEBOOK_PREFERENCES);
  });
});
