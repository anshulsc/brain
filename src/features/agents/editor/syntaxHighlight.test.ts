import { describe, expect, it } from 'vitest';
import {
  detectLanguage,
  extractMarkdownHeadings,
  markdownStats,
  resolveFenceLanguage,
} from './syntaxHighlight';

describe('editor language and Markdown metadata', () => {
  it('recognizes the language modes loaded by the CodeMirror host', () => {
    expect(detectLanguage('src/App.tsx')).toMatchObject({ id: 'ts', label: 'TSX' });
    expect(detectLanguage('main.rs').id).toBe('rust');
    expect(detectLanguage('main.go').id).toBe('go');
    expect(detectLanguage('Native.swift').id).toBe('swift');
    expect(detectLanguage('schema.sql').id).toBe('sql');
    expect(detectLanguage('changes.patch').id).toBe('diff');
    expect(detectLanguage('README.md').isMarkdown).toBe(true);
    expect(resolveFenceLanguage('typescript').id).toBe('ts');
  });

  it('extracts unique outline headings while ignoring fenced code', () => {
    expect(extractMarkdownHeadings('# Title\n```md\n# Hidden\n```\n## Title\n## Title')).toEqual([
      { level: 1, text: 'Title', slug: 'title', line: 1 },
      { level: 2, text: 'Title', slug: 'title-1', line: 5 },
      { level: 2, text: 'Title', slug: 'title-2', line: 6 },
    ]);
    expect(markdownStats('one two three')).toEqual({ words: 3, chars: 13, readMins: 1 });
  });
});
