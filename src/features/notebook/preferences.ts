import { create } from 'zustand';

export interface NotebookPreferences {
  autosave: boolean;
}

export const DEFAULT_NOTEBOOK_PREFERENCES: NotebookPreferences = { autosave: true };
const STORAGE_KEY = 'brain_notebook_preferences';

export function parseNotebookPreferences(value: unknown): NotebookPreferences {
  return typeof value === 'object' &&
    value !== null &&
    'autosave' in value &&
    typeof value.autosave === 'boolean'
    ? { autosave: value.autosave }
    : DEFAULT_NOTEBOOK_PREFERENCES;
}

function storedPreferences(): NotebookPreferences {
  try {
    return parseNotebookPreferences(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null'));
  } catch {
    return DEFAULT_NOTEBOOK_PREFERENCES;
  }
}

interface NotebookPreferenceStore extends NotebookPreferences {
  setAutosave: (autosave: boolean) => void;
}

export const useNotebookPreferences = create<NotebookPreferenceStore>((set) => ({
  ...storedPreferences(),
  setAutosave: (autosave) => {
    const preferences = { autosave };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
    set(preferences);
  },
}));
