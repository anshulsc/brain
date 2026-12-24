export const MAX_NOTES = 40;
export const MAX_NOTE_CHARS = 20_000;

export function noteTitle(markdown: string, fallback: string): string {
  const firstLine = markdown.split('\n').find((line) => line.trim().length > 0) ?? '';
  const title = firstLine
    .replace(/^\s{0,3}(?:#{1,6}|>|[-+*]|\d+\.)\s+/, '')
    .replace(/[*_~`]/g, '')
    .trim();
  return (title || fallback).slice(0, 80);
}

export function uniqueNoteName(existing: readonly string[]): string {
  const names = new Set(existing);
  if (!names.has('untitled')) return 'untitled';
  let suffix = 2;
  while (names.has(`untitled-${String(suffix)}`)) suffix += 1;
  return `untitled-${String(suffix)}`;
}

export function validateNote(content: string): string | null {
  if (content.trim().length === 0)
    return 'A note cannot be empty. Restore some text or delete the note instead.';
  if (content.length > MAX_NOTE_CHARS)
    return `This note is over the ${String(MAX_NOTE_CHARS)} character limit. Split it before saving.`;
  return null;
}

export function isSafeNoteLink(value: string): boolean {
  const url = value.trim();
  if (!url || Array.from(url).some((character) => character.charCodeAt(0) <= 31)) return false;
  try {
    const parsed = new URL(url, 'https://notebook.local');
    return ['https:', 'http:', 'mailto:'].includes(parsed.protocol);
  } catch {
    return false;
  }
}
