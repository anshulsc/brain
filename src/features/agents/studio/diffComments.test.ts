import { describe, expect, it } from 'vitest';
import { formatDiffCommentsPrompt, parseUnifiedDiff } from './diffComments';

describe('diffComments parser & prompt formatter', () => {
  it('parses unified multi-file diffs with accurate old/new line numbers', () => {
    const raw = [
      'diff --git a/src/foo.ts b/src/foo.ts',
      'index 1111111..2222222 100644',
      '--- a/src/foo.ts',
      '+++ b/src/foo.ts',
      '@@ -10,4 +10,5 @@ export function demo() {',
      ' const a = 1;',
      '-const b = 2;',
      '+const b = 3;',
      '+const c = 4;',
      ' return a + b;',
      'diff --git a/src/bar.ts b/src/bar.ts',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/src/bar.ts',
      '@@ -0,0 +1,2 @@',
      '+export const hi = true;',
      '+export const bye = false;',
    ].join('\n');

    const files = parseUnifiedDiff(raw);
    expect(files).toHaveLength(2);
    expect(files[0]?.filePath).toBe('src/foo.ts');
    expect(files[0]?.added).toBe(2);
    expect(files[0]?.removed).toBe(1);

    const fooLines = files[0]?.lines ?? [];
    expect(fooLines[0]?.kind).toBe('hunk');
    expect(fooLines[1]).toMatchObject({ kind: 'context', oldLine: 10, newLine: 10 });
    expect(fooLines[2]).toMatchObject({ kind: 'del', oldLine: 11, newLine: null });
    expect(fooLines[3]).toMatchObject({ kind: 'add', oldLine: null, newLine: 11 });
    expect(fooLines[4]).toMatchObject({ kind: 'add', oldLine: null, newLine: 12 });
    expect(fooLines[5]).toMatchObject({ kind: 'context', oldLine: 12, newLine: 13 });

    expect(files[1]?.filePath).toBe('src/bar.ts');
    expect(files[1]?.lines.find((l) => l.newLine === 2)?.text).toBe('+export const bye = false;');
  });

  it('formats inline review comments grouped by file and sorted by line number', () => {
    const prompt = formatDiffCommentsPrompt([
      {
        id: 'c2',
        filePath: 'src/foo.ts',
        lineNumber: 24,
        side: 'new',
        lineText: '+const total = count + `1`;',
        hunkHeader: '@@ -20,5 +20,6 @@',
        body: 'Avoid implicit string concatenation here.',
      },
      {
        id: 'c1',
        filePath: 'src/foo.ts',
        lineNumber: 11,
        side: 'old',
        lineText: '-validateInput(req);',
        hunkHeader: '@@ -10,4 +10,3 @@',
        body: 'Keep input validation before calling the service.',
      },
      {
        id: 'c3',
        filePath: 'src/bar.ts',
        lineNumber: 2,
        side: 'new',
        lineText: '+export const bye = false;',
        hunkHeader: '@@ -0,0 +1,2 @@',
        body: 'Export a typed constant.',
      },
    ]);

    expect(prompt).toContain('3 inline diff review comments');
    expect(prompt).toContain('### `src/foo.ts`');
    expect(prompt).toContain('### `src/bar.ts`');
    const idx11 = prompt.indexOf('src/foo.ts:11');
    const idx24 = prompt.indexOf('src/foo.ts:24');
    expect(idx11).toBeGreaterThan(-1);
    expect(idx24).toBeGreaterThan(idx11);
    expect(prompt).toContain('(removed line');
    expect(prompt).not.toContain('`1`');
  });
});
