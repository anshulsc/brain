import { describe, expect, it } from 'vitest';

import {
  isSafeNoteLink,
  noteTitle,
  uniqueNoteName,
  validateNote,
  MAX_NOTE_CHARS,
} from './markdown';

describe('notebook Markdown helpers', () => {
  it('uses the first meaningful line as the live title', () => {
    expect(noteTitle('\n## Reading habits\nA second line', 'untitled')).toBe('Reading habits');
    expect(noteTitle('- **Durable** notes', 'untitled')).toBe('Durable notes');
    expect(noteTitle('\n', 'untitled')).toBe('untitled');
  });

  it('allocates a bridge-safe unused draft name', () => {
    expect(uniqueNoteName([])).toBe('untitled');
    expect(uniqueNoteName(['untitled', 'untitled-2', 'untitled-4'])).toBe('untitled-3');
  });

  it('explains invalid saves instead of sending them to the bridge', () => {
    expect(validateNote('  \n')).toMatch(/cannot be empty/);
    expect(validateNote('x'.repeat(MAX_NOTE_CHARS + 1))).toMatch(/character limit/);
    expect(validateNote('# A note')).toBeNull();
  });

  it.each([
    'https://example.com',
    'http://localhost:3000',
    'mailto:owner@example.com',
    '#heading',
    './related.md',
  ])('allows a safe link %s', (url) => {
    expect(isSafeNoteLink(url)).toBe(true);
  });

  it.each([
    'javascript:alert(1)',
    'data:text/html,hello',
    'file:///etc/passwd',
    'java\nscript:alert(1)',
    '',
  ])('rejects an unsafe link %s', (url) => {
    expect(isSafeNoteLink(url)).toBe(false);
  });
});
