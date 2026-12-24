import { describe, expect, it, vi } from 'vitest';

import {
  buildFolderGitRollup,
  buildFolderTree,
  flattenVisibleTree,
  parseQuickOpenTarget,
  rankQuickOpenFiles,
} from '../editor/fileTreeUtils';
import {
  detectLanguage,
  extractMarkdownHeadings,
  markdownStats,
  tokenizeDocument,
  tokenizeLine,
} from '../editor/syntaxHighlight';
import {
  activateTab,
  bindAgentTabRun,
  closeTab,
  closeTabsForRun,
  createInitialTabsState,
  loadPersistedTabs,
  markRunUnreadDone,
  openAgentSessionTab,
  openEditorTab,
  openGitTab,
  openSpecTab,
  promotePreviewTab,
  setTabDirty,
  splitRight,
  togglePinTab,
  updateEditorPathAfterRename,
} from './tabStore';

describe('IDE tabStore (unified tabs, preview slots, pinning, MRU, splits)', () => {
  it('replaces a single preview editor tab slot and promotes on dirty edit or double-click', () => {
    let state = createInitialTabsState();
    state = openEditorTab(state, { workspacePath: '/repo', relPath: 'src/a.ts', preview: true });
    expect(state.groups[0].tabIds).toHaveLength(1);
    const firstId = state.groups[0].activeTabId ?? '';
    expect(state.tabs[firstId]?.kind === 'editor' && state.tabs[firstId].isPreview).toBe(true);

    // Next single-click replaces the existing preview tab cleanly.
    state = openEditorTab(state, { workspacePath: '/repo', relPath: 'src/b.ts', preview: true });
    expect(state.groups[0].tabIds).toHaveLength(1);
    const secondId = state.groups[0].activeTabId ?? '';
    expect(secondId).not.toBe(firstId);
    expect(state.tabs[secondId]?.kind === 'editor' && state.tabs[secondId].relPath).toBe('src/b.ts');

    // Marking dirty promotes preview to permanent, so subsequent preview opens alongside it.
    state = setTabDirty(state, secondId, true);
    expect(state.tabs[secondId]?.kind === 'editor' && state.tabs[secondId].isPreview).toBe(false);
    state = openEditorTab(state, { workspacePath: '/repo', relPath: 'src/c.ts', preview: true });
    expect(state.groups[0].tabIds).toHaveLength(2);

    const thirdId = state.groups[0].activeTabId ?? '';
    state = promotePreviewTab(state, thirdId);
    expect(state.tabs[thirdId]?.kind === 'editor' && state.tabs[thirdId].isPreview).toBe(false);
  });

  it('partitions pinned tabs to the left, guards closing pinned tabs, and restores MRU tab on close', () => {
    let state = createInitialTabsState();
    state = openAgentSessionTab(state, { agentId: 'claude', workspacePath: '/repo', title: 'Session 1' });
    const t1 = state.groups[0].activeTabId ?? '';
    state = openEditorTab(state, { workspacePath: '/repo', relPath: 'src/a.ts', preview: false });
    const t2 = state.groups[0].activeTabId ?? '';
    state = openEditorTab(state, { workspacePath: '/repo', relPath: 'src/b.ts', preview: false });
    const t3 = state.groups[0].activeTabId ?? '';

    // Pin t3 -> moves to index 0.
    state = togglePinTab(state, t3);
    expect(state.groups[0].tabIds[0]).toBe(t3);
    // Unforced close refuses pinned tab.
    expect(closeTab(state, 'primary', t3).groups[0].tabIds).toContain(t3);

    // Visit t1 -> t2 (MRU order: t2, t1, t3). Closing t2 restores t1!
    state = activateTab(state, 'primary', t1);
    state = activateTab(state, 'primary', t2);
    state = closeTab(state, 'primary', t2);
    expect(state.groups[0].activeTabId).toBe(t1);
  });

  it('splits into 2 panes, flags unread completion only on backgrounded runs, and updates renamed paths', () => {
    let state = createInitialTabsState();
    state = openAgentSessionTab(state, { agentId: 'kimi', workspacePath: '/repo', title: 'Draft' });
    const agentTabId = state.groups[0].activeTabId ?? '';
    state = bindAgentTabRun(state, agentTabId, {
      runId: 'run_1',
      taskId: 'task_1',
      title: 'Fix auth',
      agentId: 'kimi',
      workspacePath: '/repo',
    });
    state = openEditorTab(state, { workspacePath: '/repo', relPath: 'src/auth/login.ts', preview: false });

    // Agent tab is now backgrounded -> completion marks unreadDone.
    state = markRunUnreadDone(state, 'run_1');
    const agentTab = state.tabs[agentTabId];
    expect(agentTab?.kind === 'agent' && agentTab.unreadDone).toBe(true);

    // Split moves active editor tab into secondary group cleanly.
    state = splitRight(state, 'claude', '/repo');
    expect(state.groups).toHaveLength(2);
    expect(state.groups[1]?.tabIds).toHaveLength(1);

    // Renaming directory updates open editor tab path.
    state = updateEditorPathAfterRename(state, '/repo', 'src/auth', 'src/identity');
    const secTabId = state.groups[1]?.activeTabId ?? '';
    const secTab = state.tabs[secTabId];
    expect(secTab?.kind === 'editor' && secTab.relPath).toBe('src/identity/login.ts');

    // Closing last tab in secondary collapses back to single group.
    state = closeTab(state, 'secondary', secTabId);
    expect(state.groups).toHaveLength(1);
  });

  it('opens, deduplicates, and restores workspace-scoped Spec Studio and Git Workbench tabs', () => {
    let state = createInitialTabsState();
    state = openSpecTab(state, '/repo');
    const specId = state.groups[0].activeTabId ?? '';
    state = openGitTab(state, '/repo');
    const gitId = state.groups[0].activeTabId ?? '';

    expect(state.tabs[specId]?.kind).toBe('spec');
    expect(state.tabs[gitId]?.kind).toBe('git');
    expect(openSpecTab(state, '/repo').groups[0].tabIds).toEqual(state.groups[0].tabIds);
    expect(openGitTab(state, '/repo').groups[0].tabIds).toEqual(state.groups[0].tabIds);

    const serialized = JSON.stringify(state);
    const setItem = vi.fn();
    vi.stubGlobal('window', {
      localStorage: { getItem: vi.fn(() => serialized), setItem },
    });
    try {
      const restored = loadPersistedTabs();
      expect(restored.tabs[specId]).toMatchObject({ kind: 'spec', workspacePath: '/repo' });
      expect(restored.tabs[gitId]).toMatchObject({ kind: 'git', workspacePath: '/repo' });
      expect(restored.groups[0].activeTabId).toBe(gitId);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('force-closes all open (including pinned) agent tabs when a session run is deleted', () => {
    let state = createInitialTabsState();
    state = openEditorTab(state, { workspacePath: '/repo', relPath: 'README.md', preview: false });
    const readmeTabId = state.groups[0].activeTabId ?? '';
    state = openAgentSessionTab(state, {
      agentId: 'claude',
      workspacePath: '/repo',
      runId: 'run_del',
      title: 'Doomed session',
    });
    const doomedTabId = state.groups[0].activeTabId ?? '';
    state = togglePinTab(state, doomedTabId);
    expect(state.tabs[doomedTabId]?.isPinned).toBe(true);

    state = closeTabsForRun(state, 'run_del');
    expect(state.tabs[doomedTabId]).toBeUndefined();
    expect(state.groups[0].tabIds).toEqual([readmeTabId]);
    expect(state.groups[0].activeTabId).toBe(readmeTabId);
  });
});

describe('fileTreeUtils (tree hierarchy, git rollup, filter auto-expand, quick open)', () => {
  const sample = [
    { path: 'README.md', name: 'README.md', kind: 'file' as const },
    { path: 'src', name: 'src', kind: 'dir' as const },
    { path: 'src/lib', name: 'lib', kind: 'dir' as const },
    { path: 'src/lib/auth.ts', name: 'auth.ts', kind: 'file' as const, gitStatus: 'M' as const },
    { path: 'src/lib/new.ts', name: 'new.ts', kind: 'file' as const, gitStatus: 'U' as const },
    { path: 'src/App.tsx', name: 'App.tsx', kind: 'file' as const },
  ];

  it('sorts directories before files, rolls up highest-priority git status, and auto-expands filtered matches', () => {
    const roots = buildFolderTree(sample);
    expect(roots.map((r) => r.name)).toEqual(['src', 'README.md']);

    const rollup = buildFolderGitRollup(sample);
    expect(rollup.get('src/lib')).toBe('M');
    expect(rollup.get('src')).toBe('M');

    const collapsed = flattenVisibleTree(roots, new Set(), '');
    expect(collapsed.map((r) => r.node.path)).toEqual(['src', 'README.md']);

    const filtered = flattenVisibleTree(roots, new Set(), 'auth');
    expect(filtered.map((r) => r.node.path)).toEqual(['src', 'src/lib', 'src/lib/auth.ts']);
  });

  it('parses file:line targets and ranks exact/prefix matches first', () => {
    expect(parseQuickOpenTarget('src/lib/auth.ts:42')).toEqual({ query: 'src/lib/auth.ts', line: 42 });
    expect(parseQuickOpenTarget('README.md')).toEqual({ query: 'README.md' });

    const ranked = rankQuickOpenFiles(sample, 'auth:12');
    expect(ranked[0]?.path).toBe('src/lib/auth.ts');
  });
});

describe('syntaxHighlight', () => {
  it('detects languages and tokenizes TypeScript, JSON, and Markdown cleanly', () => {
    expect(detectLanguage('src/App.tsx')).toEqual({
      id: 'ts',
      label: 'TSX',
      isMarkdown: false,
      commentPrefix: '//',
    });
    expect(detectLanguage('docs/guide.md')).toEqual({
      id: 'markdown',
      label: 'Markdown',
      isMarkdown: true,
      commentPrefix: '<!--',
    });
    expect(detectLanguage('config.json')).toEqual({
      id: 'json',
      label: 'JSON',
      isMarkdown: false,
      commentPrefix: '//',
    });

    const tsTokens = tokenizeLine('export const count: MyType = compute(42); // ok', 'ts');
    expect(tsTokens.some((t) => t.kind === 'keyword' && t.text === 'export')).toBe(true);
    expect(tsTokens.some((t) => t.kind === 'type' && t.text === 'MyType')).toBe(true);
    expect(tsTokens.some((t) => t.kind === 'function' && t.text === 'compute')).toBe(true);
    expect(tsTokens.some((t) => t.kind === 'number' && t.text === '42')).toBe(true);
    expect(tsTokens.some((t) => t.kind === 'comment' && t.text === '// ok')).toBe(true);

    const jsonTokens = tokenizeLine('  "name": "brain",', 'json');
    expect(jsonTokens.some((t) => t.kind === 'property' && t.text === '"name"')).toBe(true);
    expect(jsonTokens.some((t) => t.kind === 'string' && t.text === '"brain"')).toBe(true);

    const mdTokens = tokenizeLine('## Heading', 'markdown');
    expect(mdTokens[0]?.kind).toBe('heading');
  });

  it('tracks multi-line block comments across lines and extracts Markdown headings & stats', () => {
    const docTokens = tokenizeDocument(
      ['/* start comment', '   still inside comment', '*/ const x = 1;'],
      'ts',
    );
    expect(docTokens[0]?.every((t) => t.kind === 'comment')).toBe(true);
    expect(docTokens[1]?.every((t) => t.kind === 'comment')).toBe(true);
    expect(docTokens[2]?.[0]).toEqual({ kind: 'comment', text: '*/' });
    expect(docTokens[2]?.some((t) => t.kind === 'keyword' && t.text === 'const')).toBe(true);

    const md = [
      '# Architecture',
      'Some introductory words here.',
      '```ts',
      '# not a heading inside code fence',
      '```',
      '## Setup',
      '## Setup',
      '### Deep Dive',
    ].join('\n');
    const headings = extractMarkdownHeadings(md);
    expect(headings).toEqual([
      { level: 1, text: 'Architecture', slug: 'architecture', line: 1 },
      { level: 2, text: 'Setup', slug: 'setup', line: 6 },
      { level: 2, text: 'Setup', slug: 'setup-1', line: 7 },
      { level: 3, text: 'Deep Dive', slug: 'deep-dive', line: 8 },
    ]);
    const stats = markdownStats(md);
    expect(stats.words).toBeGreaterThan(8);
    expect(stats.readMins).toBe(1);
  });
});
