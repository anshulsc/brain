import { describe, expect, it, vi } from 'vitest';
import { parseUnifiedDiff, type DiffReviewComment } from './diffComments';
import {
  collectMultiBufferFiles,
  hunkEditorText,
  replaceHunkInContent,
  revertHunkInContent,
  saveMultiBufferContent,
  type MultiBufferWriter,
} from './multibuffer';

const rawDiff = [
  'diff --git a/src/demo.ts b/src/demo.ts',
  '--- a/src/demo.ts',
  '+++ b/src/demo.ts',
  '@@ -1,4 +1,4 @@',
  ' const before = true;',
  '-export const value = 1;',
  '+export const value = 2;',
  ' const after = true;',
  ' export const tail = 3;',
].join('\n');

function firstHunk() {
  const files = collectMultiBufferFiles(parseUnifiedDiff(rawDiff));
  const hunk = files[0]?.hunks[0];
  if (!hunk) throw new Error('Expected parsed hunk.');
  return hunk;
}

describe('Editable multi-buffer hunks', () => {
  it('edits the changed hunk in the full buffer and saves with the loaded mtime', async () => {
    const hunk = firstHunk();
    expect(hunkEditorText(hunk)).toBe([
      'const before = true;',
      'export const value = 2;',
      'const after = true;',
      'export const tail = 3;',
    ].join('\n'));
    const source = [
      'const before = true;',
      'export const value = 2;',
      'const after = true;',
      'export const tail = 3;',
      '',
    ].join('\n');
    const next = replaceHunkInContent(
      source,
      hunk,
      hunkEditorText(hunk).replace('value = 2', 'value = 42'),
    );
    expect(next).toContain('export const value = 42;');
    expect(next).toContain('const before = true;');
    expect(next.endsWith('\n')).toBe(true);

    const write = vi.fn<MultiBufferWriter['write']>().mockResolvedValue({
      saved: true,
      mtimeMs: 456,
      size: next.length,
    });
    const writer: MultiBufferWriter = {
      read: vi.fn(),
      write,
      create: vi.fn(),
    };
    const result = await saveMultiBufferContent({
      writer,
      workspacePath: '/workspace',
      filePath: 'src/demo.ts',
      content: next,
      expectedMtimeMs: 123,
    });
    expect(write).toHaveBeenCalledWith('/workspace', 'src/demo.ts', next, 123);
    expect(result).toMatchObject({ saved: true, mtimeMs: 456 });
  });

  it('surfaces an mtime conflict instead of overwriting externally changed content', async () => {
    const diskContent = 'export const externalEdit = true;\n';
    const write = vi.fn<MultiBufferWriter['write']>().mockResolvedValue({
      saved: false,
      conflict: true,
      diskContent,
      diskMtimeMs: 999,
    });
    const writer: MultiBufferWriter = {
      read: vi.fn(),
      write,
      create: vi.fn(),
    };
    const result = await saveMultiBufferContent({
      writer,
      workspacePath: '/workspace',
      filePath: 'src/demo.ts',
      content: 'export const value = 42;\n',
      expectedMtimeMs: 123,
    });
    expect(result).toEqual({
      saved: false,
      conflict: true,
      diskContent,
      diskMtimeMs: 999,
    });
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('reverts only one hunk and rejects stale or ambiguous replacements', () => {
    const hunk = firstHunk();
    const source = 'const before = true;\nexport const value = 2;\nconst after = true;\nexport const tail = 3;\n';
    expect(revertHunkInContent(source, hunk)).toBe(
      'const before = true;\nexport const value = 1;\nconst after = true;\nexport const tail = 3;\n',
    );
    expect(() => replaceHunkInContent('unrelated\n', hunk, 'replacement')).toThrow('no longer matches');
  });

  it('restores a wholly deleted file from an empty new-side hunk', () => {
    const deletedDiff = [
      'diff --git a/removed.txt b/removed.txt',
      'deleted file mode 100644',
      '--- a/removed.txt',
      '+++ /dev/null',
      '@@ -1,2 +0,0 @@',
      '-first line',
      '-second line',
    ].join('\n');
    const hunk = collectMultiBufferFiles(parseUnifiedDiff(deletedDiff))[0]?.hunks[0];
    if (!hunk) throw new Error('Expected deleted-file hunk.');
    expect(revertHunkInContent('', hunk)).toBe('first line\nsecond line\n');
  });

  it('anchors hunk comments to the new hunk line for the shared review queue', () => {
    const hunk = firstHunk();
    const comment: DiffReviewComment = {
      id: 'comment_1',
      filePath: hunk.filePath,
      lineNumber: hunk.newStart,
      side: 'new',
      lineText: hunkEditorText(hunk),
      hunkHeader: hunk.header,
      body: 'Keep this edit minimal.',
    };
    expect(comment).toMatchObject({ filePath: 'src/demo.ts', lineNumber: 1 });
  });
});
