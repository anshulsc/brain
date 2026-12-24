import type { NotebookNote } from './adapter';

export type SaveStatus = 'new' | 'dirty' | 'saving' | 'saved' | 'error';

export interface NoteDocument {
  content: string;
  savedContent: string | null;
  revision: number | null;
  loadStatus: 'loading' | 'ready' | 'error';
  saveStatus: SaveStatus;
  loadId: number;
  error: string | null;
  editorError: string | null;
}

export interface NotebookState {
  notes: NotebookNote[];
  documents: Record<string, NoteDocument>;
  selected: string | null;
  listStatus: 'loading' | 'ready' | 'error';
  listError: string | null;
  listId: number;
  actionError: string | null;
}

export const initialNotebookState: NotebookState = {
  notes: [],
  documents: {},
  selected: null,
  listStatus: 'loading',
  listError: null,
  listId: 0,
  actionError: null,
};

export type NotebookAction =
  | { type: 'list-start'; id: number }
  | { type: 'list-success'; id: number; notes: NotebookNote[] }
  | { type: 'list-error'; id: number; error: string }
  | { type: 'select'; name: string | null }
  | { type: 'create'; name: string }
  | { type: 'load-start'; name: string; id: number }
  | { type: 'load-success'; name: string; id: number; content: string; updatedAt: number }
  | { type: 'load-error'; name: string; id: number; error: string }
  | { type: 'edit'; name: string; content: string }
  | { type: 'editor-error'; name: string; error: string | null }
  | { type: 'save-start'; name: string; snapshot: string }
  | {
      type: 'save-success';
      name: string;
      snapshot: string;
      notes: NotebookNote[];
      updatedAt: number;
    }
  | { type: 'save-error'; name: string; error: string }
  | { type: 'rename'; name: string; nextName: string; notes: NotebookNote[] }
  | { type: 'remove'; name: string; notes: NotebookNote[] }
  | { type: 'remove-local'; name: string }
  | { type: 'action-error'; error: string | null };

function updateDocument(
  state: NotebookState,
  name: string,
  update: (document: NoteDocument) => NoteDocument,
): NotebookState {
  const document = state.documents[name];
  return document
    ? { ...state, documents: { ...state.documents, [name]: update(document) } }
    : state;
}

export function hasUnsavedChanges(document: NoteDocument): boolean {
  return (
    document.content !== document.savedContent &&
    !(document.savedContent === null && document.content.trim() === '')
  );
}

export function nextSaveState(
  document: NoteDocument,
  snapshot: string,
  updatedAt: number,
): NoteDocument {
  return {
    ...document,
    savedContent: snapshot,
    revision: updatedAt,
    saveStatus: document.content === snapshot ? 'saved' : 'dirty',
    error: null,
  };
}

function withoutDocument(state: NotebookState, name: string, notes: NotebookNote[]): NotebookState {
  const documents = Object.fromEntries(
    Object.entries(state.documents).filter(([key]) => key !== name),
  );
  const selected =
    state.selected === name
      ? (notes[0]?.name ?? Object.keys(documents)[0] ?? null)
      : state.selected;
  return { ...state, notes, documents, selected };
}

export function notebookReducer(state: NotebookState, action: NotebookAction): NotebookState {
  switch (action.type) {
    case 'list-start':
      return {
        ...state,
        listStatus: 'loading',
        listError: null,
        listId: action.id,
        actionError: null,
      };
    case 'list-success':
      return action.id === state.listId
        ? { ...state, notes: action.notes, listStatus: 'ready', listError: null }
        : state;
    case 'list-error':
      return action.id === state.listId
        ? { ...state, listStatus: 'error', listError: action.error }
        : state;
    case 'select':
      return { ...state, selected: action.name, actionError: null };
    case 'create':
      return {
        ...state,
        selected: action.name,
        actionError: null,
        documents: {
          ...state.documents,
          [action.name]: {
            content: '',
            savedContent: null,
            revision: null,
            loadStatus: 'ready',
            saveStatus: 'new',
            loadId: 0,
            error: null,
            editorError: null,
          },
        },
      };
    case 'load-start':
      return {
        ...state,
        documents: {
          ...state.documents,
          [action.name]: {
            content: '',
            savedContent: null,
            revision: null,
            loadStatus: 'loading',
            saveStatus: 'new',
            loadId: action.id,
            error: null,
            editorError: null,
          },
        },
      };
    case 'load-success':
      return updateDocument(state, action.name, (document) =>
        document.loadId === action.id
          ? {
              ...document,
              content: action.content,
              savedContent: action.content,
              revision: action.updatedAt,
              loadStatus: 'ready',
              saveStatus: 'saved',
              error: null,
            }
          : document,
      );
    case 'load-error':
      return updateDocument(state, action.name, (document) =>
        document.loadId === action.id
          ? { ...document, loadStatus: 'error', error: action.error }
          : document,
      );
    case 'edit':
      return updateDocument(state, action.name, (document) => ({
        ...document,
        content: action.content,
        saveStatus: 'dirty',
        error: null,
        editorError: null,
      }));
    case 'editor-error':
      return updateDocument(state, action.name, (document) => ({
        ...document,
        editorError: action.error,
      }));
    case 'save-start':
      return updateDocument(state, action.name, (document) =>
        document.content === action.snapshot
          ? { ...document, saveStatus: 'saving', error: null }
          : document,
      );
    case 'save-success': {
      const document = state.documents[action.name];
      return document
        ? {
            ...state,
            notes: action.notes,
            documents: {
              ...state.documents,
              [action.name]: nextSaveState(document, action.snapshot, action.updatedAt),
            },
          }
        : { ...state, notes: action.notes };
    }
    case 'save-error':
      return updateDocument(state, action.name, (document) => ({
        ...document,
        saveStatus: 'error',
        error: action.error,
      }));
    case 'rename': {
      const document = state.documents[action.name];
      const documents = Object.fromEntries(
        Object.entries(state.documents).filter(([key]) => key !== action.name),
      );
      if (document) documents[action.nextName] = document;
      return {
        ...state,
        notes: action.notes,
        documents,
        selected: state.selected === action.name ? action.nextName : state.selected,
      };
    }
    case 'remove':
      return withoutDocument(state, action.name, action.notes);
    case 'remove-local':
      return withoutDocument(state, action.name, state.notes);
    case 'action-error':
      return { ...state, actionError: action.error };
  }
}
