import { NoteError } from './notes.js';

/** Main-process-only edit state: a reload clears it, never a file lock in the owner's folder. */
export class NotebookEditorState {
  private readonly dirty = new Set<string>();

  mark(name: string, dirty: boolean): void {
    if (dirty) this.dirty.add(name);
    else this.dirty.delete(name);
  }

  saved(...names: string[]): void {
    for (const name of names) this.dirty.delete(name);
  }

  isDirty(name: string): boolean {
    return this.dirty.has(name);
  }

  rename(name: string, nextName: string): void {
    const withDraft = this.isDirty(name);
    this.saved(name, nextName);
    this.mark(nextName, withDraft);
  }

  assertAssistantMayChange(name: string): void {
    if (this.dirty.has(name)) {
      throw new NoteError(
        'NOTE_DIRTY',
        'You have unsaved edits in this note. Save or discard them before the assistant changes it.',
      );
    }
  }
}
