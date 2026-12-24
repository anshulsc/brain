import { describe, expect, it } from 'vitest';
import { bridgeError, noteErrorCode } from '@/core/desktop/aiBridge';

describe('assistant bridge notebook errors', () => {
  it('unwraps Electron and custom error prefixes to a stable user-facing message', () => {
    const error = new Error("Error invoking remote method 'brain:ai:notes': NoteError: NOTE_DIRTY: Unsaved edits");
    expect(bridgeError(error)).toBe('NOTE_DIRTY: Unsaved edits');
    expect(noteErrorCode(error)).toBe('NOTE_DIRTY');
  });

  it('recognizes revision conflicts and returns null for unrelated failures', () => {
    const conflict = new Error("Error invoking remote method 'brain:ai:notes': Error: NOTE_REVISION_CONFLICT: Re-read it");
    expect(noteErrorCode(conflict)).toBe('NOTE_REVISION_CONFLICT');
    expect(noteErrorCode(new Error('disk unavailable'))).toBeNull();
  });
});
