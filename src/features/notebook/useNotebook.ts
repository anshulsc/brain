import { useCallback, useEffect, useRef, useState } from 'react';

import { bridgeError, type AiNoteExportFormat } from '@/core/desktop/aiBridge';
import { bridgeNotebookAdapter, type NotebookAdapter } from './adapter';
import { MAX_NOTES, uniqueNoteName, validateNote } from './markdown';
import { useNotebookPreferences } from './preferences';
import {
  hasUnsavedChanges,
  initialNotebookState,
  notebookReducer,
  type NotebookAction,
  type NotebookState,
} from './notebookState';

export function useNotebook(
  adapter: NotebookAdapter = bridgeNotebookAdapter,
  initialNoteName?: string,
) {
  const [state, setState] = useState<NotebookState>(initialNotebookState);
  const autosave = useNotebookPreferences((preferences) => preferences.autosave);
  const stateRef = useRef(state);
  const listId = useRef(0);
  const loadId = useRef(0);
  const writes = useRef(new Map<string, Promise<void>>());

  const dispatch = useCallback((action: NotebookAction) => {
    const next = notebookReducer(stateRef.current, action);
    stateRef.current = next;
    setState(next);
  }, []);

  const markDirty = useCallback(
    (name: string, dirty: boolean) => {
      void adapter.setDirty(name, dirty).catch((error: unknown) => {
        dispatch({ type: 'action-error', error: bridgeError(error) });
      });
    },
    [adapter, dispatch],
  );

  const refresh = useCallback(async () => {
    const id = ++listId.current;
    dispatch({ type: 'list-start', id });
    try {
      const notes = await adapter.list();
      dispatch({ type: 'list-success', id, notes });
      const current = stateRef.current.selected;
      if (
        current === null ||
        (!stateRef.current.documents[current] && !notes.some((note) => note.name === current))
      ) {
        const preferred =
          initialNoteName && notes.some((note) => note.name === initialNoteName)
            ? initialNoteName
            : notes[0]?.name;
        dispatch({ type: 'select', name: preferred ?? null });
      }
    } catch (error) {
      dispatch({ type: 'list-error', id, error: bridgeError(error) });
    }
  }, [adapter, dispatch, initialNoteName]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const load = useCallback(
    async (name: string) => {
      const id = ++loadId.current;
      dispatch({ type: 'load-start', name, id });
      try {
        const { content, updatedAt } = await adapter.read(name);
        markDirty(name, false);
        dispatch({ type: 'load-success', name, id, content, updatedAt });
      } catch (error) {
        dispatch({ type: 'load-error', name, id, error: bridgeError(error) });
      }
    },
    [adapter, dispatch, markDirty],
  );

  useEffect(() => {
    const name = state.selected;
    if (name && !state.documents[name]) void load(name);
  }, [load, state.documents, state.selected]);

  const edit = useCallback(
    (name: string, content: string) => {
      const before = stateRef.current.documents[name];
      const wasDirty = before !== undefined && hasUnsavedChanges(before);
      dispatch({ type: 'edit', name, content });
      const after = stateRef.current.documents[name];
      const dirty = after !== undefined && hasUnsavedChanges(after);
      if (wasDirty !== dirty) markDirty(name, dirty);
    },
    [dispatch, markDirty],
  );

  const flush = useCallback(
    async (name = stateRef.current.selected) => {
      if (!name) return;
      const previous = writes.current.get(name) ?? Promise.resolve();
      const task = previous.then(async () => {
        const document = stateRef.current.documents[name];
        if (
          !document ||
          document.loadStatus !== 'ready' ||
          document.content === document.savedContent
        )
          return;
        if (document.savedContent === null && document.content.trim().length === 0) return;
        const validationError = validateNote(document.content);
        if (validationError) {
          dispatch({ type: 'save-error', name, error: validationError });
          return;
        }
        const snapshot = document.content;
        dispatch({ type: 'save-start', name, snapshot });
        try {
          const { notes, updatedAt } = await adapter.write(name, snapshot, document.revision);
          dispatch({ type: 'save-success', name, snapshot, notes, updatedAt });
          const current = stateRef.current.documents[name];
          if (current) markDirty(name, current.content !== current.savedContent);
        } catch (error) {
          dispatch({ type: 'save-error', name, error: bridgeError(error) });
        }
      });
      writes.current.set(name, task);
      try {
        await task;
      } finally {
        if (writes.current.get(name) === task) writes.current.delete(name);
      }
    },
    [adapter, dispatch, markDirty],
  );

  useEffect(() => {
    const name = state.selected;
    const document = name ? state.documents[name] : undefined;
    if (!autosave || !name || !document || document.saveStatus !== 'dirty') return;
    const timer = window.setTimeout(() => {
      void flush(name);
    }, 720);
    return () => {
      window.clearTimeout(timer);
    };
  }, [autosave, flush, state.documents, state.selected]);

  useEffect(
    () => () => {
      for (const name of Object.keys(stateRef.current.documents)) void flush(name);
    },
    [flush],
  );

  const open = useCallback(
    (name: string) => {
      const current = stateRef.current.selected;
      if (current === name) return;
      if (current) void flush(current);
      dispatch({ type: 'select', name });
    },
    [dispatch, flush],
  );

  const create = useCallback(() => {
    const localNames = Object.keys(stateRef.current.documents).filter(
      (name) => stateRef.current.documents[name]?.savedContent === null,
    );
    if (stateRef.current.notes.length + localNames.length >= MAX_NOTES) {
      dispatch({
        type: 'action-error',
        error: `The notebook holds at most ${String(MAX_NOTES)} notes. Delete one before adding another.`,
      });
      return;
    }
    const current = stateRef.current.selected;
    if (current) void flush(current);
    const names = [
      ...stateRef.current.notes.map((note) => note.name),
      ...Object.keys(stateRef.current.documents),
    ];
    dispatch({ type: 'create', name: uniqueNoteName(names) });
  }, [dispatch, flush]);

  const setEditorError = useCallback(
    (name: string, error: string | null) => {
      dispatch({ type: 'editor-error', name, error });
    },
    [dispatch],
  );

  const remove = useCallback(
    async (name: string) => {
      await writes.current.get(name);
      const document = stateRef.current.documents[name];
      if (!document) return false;
      if (
        document.savedContent === null &&
        !stateRef.current.notes.some((note) => note.name === name)
      ) {
        markDirty(name, false);
        dispatch({ type: 'remove-local', name });
        return true;
      }
      if (document.revision === null) {
        dispatch({ type: 'save-error', name, error: 'Read the latest note before deleting it.' });
        return false;
      }
      try {
        const notes = await adapter.remove(name, document.revision);
        markDirty(name, false);
        dispatch({ type: 'remove', name, notes });
        return true;
      } catch (error) {
        dispatch({ type: 'save-error', name, error: bridgeError(error) });
        return false;
      }
    },
    [adapter, dispatch, markDirty],
  );

  const rename = useCallback(
    async (name: string, nextName: string) => {
      await flush(name);
      const document = stateRef.current.documents[name];
      if (!document || document.revision === null || document.content !== document.savedContent) {
        dispatch({
          type: 'action-error',
          error: 'Save the latest version before renaming this note.',
        });
        return false;
      }
      try {
        const notes = await adapter.rename(name, nextName, document.revision);
        markDirty(name, false);
        dispatch({ type: 'rename', name, nextName, notes });
        const moved = stateRef.current.documents[nextName];
        if (moved) markDirty(nextName, hasUnsavedChanges(moved));
        return true;
      } catch (error) {
        dispatch({ type: 'action-error', error: bridgeError(error) });
        return false;
      }
    },
    [adapter, dispatch, flush, markDirty],
  );

  const exportNote = useCallback(
    async (name: string, format: AiNoteExportFormat) => {
      const document = stateRef.current.documents[name];
      if (!document || document.loadStatus !== 'ready') return null;
      const validationError = validateNote(document.content);
      if (validationError) {
        dispatch({ type: 'save-error', name, error: validationError });
        return null;
      }
      dispatch({ type: 'action-error', error: null });
      try {
        return await adapter.export(name, format, document.content);
      } catch (error) {
        dispatch({ type: 'action-error', error: bridgeError(error) });
        return null;
      }
    },
    [adapter, dispatch],
  );

  const reveal = useCallback(async () => {
    dispatch({ type: 'action-error', error: null });
    try {
      await adapter.reveal();
    } catch (error) {
      dispatch({ type: 'action-error', error: bridgeError(error) });
    }
  }, [adapter, dispatch]);

  const flushAll = useCallback(async () => {
    await Promise.all(Object.keys(stateRef.current.documents).map((name) => flush(name)));
    return Object.values(stateRef.current.documents).every(
      (document) => !hasUnsavedChanges(document),
    );
  }, [flush]);

  return {
    state,
    refresh,
    load,
    edit,
    setEditorError,
    flush,
    flushAll,
    open,
    create,
    remove,
    rename,
    exportNote,
    reveal,
  };
}
