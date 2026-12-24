import { describe, expect, it } from 'vitest';

import {
  parseTerminalLinks,
  resolveWorkspaceRelPath,
  splitTextWithTerminalLinks,
} from './terminalLinks';

describe('terminalLinks', () => {
  const workspace = '/workspace/project-brain';

  it('parses workspace-relative paths with optional :line and :line:col suffixes', () => {
    const text = 'FAIL src/features/agents/cli/vt100.ts:42:11 and ./src/App.tsx:9 and desktop/main/main.ts';
    const links = parseTerminalLinks(text, workspace);

    expect(links).toHaveLength(3);
    expect(links[0]).toMatchObject({
      raw: 'src/features/agents/cli/vt100.ts:42:11',
      filePath: 'src/features/agents/cli/vt100.ts',
      relPath: 'src/features/agents/cli/vt100.ts',
      isAbsolute: false,
      line: 42,
      column: 11,
    });
    expect(links[1]).toMatchObject({
      raw: './src/App.tsx:9',
      filePath: './src/App.tsx',
      relPath: 'src/App.tsx',
      isAbsolute: false,
      line: 9,
    });
    expect(links[1]?.column).toBeUndefined();
    expect(links[2]).toMatchObject({
      raw: 'desktop/main/main.ts',
      filePath: 'desktop/main/main.ts',
      relPath: 'desktop/main/main.ts',
      isAbsolute: false,
    });
    expect(links[2]?.line).toBeUndefined();
  });

  it('parses TypeScript paren syntax file(line,col) and root-level files with line numbers', () => {
    const text = 'src/App.tsx(128,4): error TS2345 — see package.json:14';
    const links = parseTerminalLinks(text, workspace);

    expect(links).toHaveLength(2);
    expect(links[0]).toMatchObject({
      raw: 'src/App.tsx(128,4)',
      relPath: 'src/App.tsx',
      line: 128,
      column: 4,
    });
    expect(links[1]).toMatchObject({
      raw: 'package.json:14',
      relPath: 'package.json',
      line: 14,
    });
  });

  it('resolves absolute paths and file:// URIs inside workspacePath while rejecting outside paths', () => {
    const text = [
      'at run (/workspace/project-brain/src/core/utils/cx.ts:18:3)',
      'at load (file:///workspace/project-brain/shared/ipc/cli.ts:7:1)',
      'at ext (/other/repo/index.ts:5:2)',
    ].join('\n');

    const links = parseTerminalLinks(text, `${workspace}/`);
    expect(links).toHaveLength(3);

    expect(links[0]).toMatchObject({
      isAbsolute: true,
      filePath: '/workspace/project-brain/src/core/utils/cx.ts',
      relPath: 'src/core/utils/cx.ts',
      line: 18,
      column: 3,
    });
    expect(links[1]).toMatchObject({
      isAbsolute: true,
      filePath: '/workspace/project-brain/shared/ipc/cli.ts',
      relPath: 'shared/ipc/cli.ts',
      line: 7,
      column: 1,
    });
    expect(links[2]).toMatchObject({
      isAbsolute: true,
      filePath: '/other/repo/index.ts',
      relPath: null,
      line: 5,
      column: 2,
    });
  });

  it('rejects URLs, timestamps, version numbers, and path-traversal escapes', () => {
    const text = 'Visit https://example.com/src/app.ts:42 at 12:30:45 for v0.11.0 (../../etc/passwd.txt:1)';
    const links = parseTerminalLinks(text, workspace);

    // URL, timestamp, and version number must not match; traversal path has relPath === null
    expect(links.every((l) => !l.raw.includes('example.com'))).toBe(true);
    expect(links.every((l) => !l.raw.includes('12:30'))).toBe(true);
    expect(links.every((l) => !l.raw.includes('0.11.0'))).toBe(true);

    expect(resolveWorkspaceRelPath('../../etc/passwd', workspace)).toBeNull();
    expect(resolveWorkspaceRelPath('/workspace/project-brain/../secret/a.ts', workspace)).toBeNull();
    expect(resolveWorkspaceRelPath('src/../src/App.tsx', workspace)).toBe('src/App.tsx');
  });

  it('splits text cleanly into interleaved text and link segments', () => {
    const line = 'Error in src/App.tsx:10:2 — check src/main.tsx:3.';
    const segments = splitTextWithTerminalLinks(line, workspace);

    expect(segments.map((s) => `${s.kind}:${s.text}`)).toEqual([
      'text:Error in ',
      'link:src/App.tsx:10:2',
      'text: — check ',
      'link:src/main.tsx:3',
      'text:.',
    ]);
  });
});
