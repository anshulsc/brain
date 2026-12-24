import { EditorSelection, type EditorState } from '@codemirror/state';

export interface EditorDiskRevision {
  content: string;
  mtimeMs: number;
}

export interface EditorBufferSnapshot {
  readonly key: string;
  readonly workspacePath: string;
  readonly relPath: string;
  readonly loaded: boolean;
  readonly text: string;
  readonly savedText: string;
  readonly diskMtimeMs?: number;
  readonly selection: EditorSelection;
  readonly dirty: boolean;
  readonly conflict: EditorDiskRevision | null;
}

export function editorBufferKey(workspacePath: string, relPath: string): string {
  return JSON.stringify([workspacePath, relPath.replaceAll('\\', '/')]);
}

function clampSelection(selection: EditorSelection, length: number): EditorSelection {
  const clamp = (position: number) => Math.max(0, Math.min(position, length));
  return EditorSelection.create(
    selection.ranges.map((range) =>
      EditorSelection.range(clamp(range.anchor), clamp(range.head)),
    ),
    selection.mainIndex,
  );
}

function withDiskRevision(
  buffer: EditorBufferSnapshot,
  revision: EditorDiskRevision,
): EditorBufferSnapshot {
  return { ...buffer, diskMtimeMs: revision.mtimeMs };
}

export class EditorBufferRegistry {
  private readonly buffers = new Map<string, EditorBufferSnapshot>();
  private readonly listeners = new Map<string, Set<() => void>>();

  open(workspacePath: string, relPath: string): EditorBufferSnapshot {
    const key = editorBufferKey(workspacePath, relPath);
    const existing = this.buffers.get(key);
    if (existing) return existing;
    const buffer: EditorBufferSnapshot = {
      key,
      workspacePath,
      relPath,
      loaded: false,
      text: '',
      savedText: '',
      selection: EditorSelection.single(0),
      dirty: false,
      conflict: null,
    };
    this.buffers.set(key, buffer);
    return buffer;
  }

  get(key: string): EditorBufferSnapshot {
    const buffer = this.buffers.get(key);
    if (!buffer) throw new Error(`Editor buffer is not open: ${key}`);
    return buffer;
  }

  subscribe(key: string, listener: () => void): () => void {
    const keyListeners = this.listeners.get(key) ?? new Set<() => void>();
    keyListeners.add(listener);
    this.listeners.set(key, keyListeners);
    return () => {
      keyListeners.delete(listener);
      if (keyListeners.size === 0) this.listeners.delete(key);
    };
  }

  private publish(next: EditorBufferSnapshot): EditorBufferSnapshot {
    this.buffers.set(next.key, next);
    for (const listener of this.listeners.get(next.key) ?? []) listener();
    return next;
  }

  loadFromDisk(key: string, revision: EditorDiskRevision): EditorBufferSnapshot {
    const current = this.get(key);
    if (!current.loaded || !current.dirty) {
      return this.publish({
        ...withDiskRevision(current, revision),
        loaded: true,
        text: revision.content,
        savedText: revision.content,
        selection: clampSelection(current.selection, revision.content.length),
        dirty: false,
        conflict: null,
      });
    }

    const changed =
      revision.content !== current.savedText || revision.mtimeMs !== current.diskMtimeMs;
    if (!changed) return current;
    return this.publish({ ...current, conflict: revision });
  }

  recordConflict(key: string, revision: EditorDiskRevision): EditorBufferSnapshot {
    return this.publish({ ...this.get(key), conflict: revision });
  }

  reloadConflict(key: string): EditorBufferSnapshot {
    const current = this.get(key);
    const revision = current.conflict;
    if (!revision) return current;
    return this.publish({
      ...withDiskRevision(current, revision),
      text: revision.content,
      savedText: revision.content,
      selection: clampSelection(current.selection, revision.content.length),
      dirty: false,
      conflict: null,
    });
  }

  updateFromState(key: string, state: EditorState): EditorBufferSnapshot {
    const current = this.get(key);
    const text = state.doc.toString();
    if (current.text === text && current.selection.eq(state.selection)) return current;
    return this.publish({
      ...current,
      text,
      selection: state.selection,
      dirty: text !== current.savedText,
    });
  }

  markSaved(key: string, submittedText: string, mtimeMs: number): EditorBufferSnapshot {
    const current = this.get(key);
    return this.publish({
      ...current,
      loaded: true,
      savedText: submittedText,
      diskMtimeMs: mtimeMs,
      dirty: current.text !== submittedText,
      conflict: null,
    });
  }
}

export const editorBuffers = new EditorBufferRegistry();
