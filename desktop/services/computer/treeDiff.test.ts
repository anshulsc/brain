import { describe, expect, it } from 'vitest';
import { ComputerTreeBaselines, diffComputerTreeText, formatIndexRanges, parseComputerTreeText } from './treeDiff.js';

const BASE_TREE = [
  'App: Safari (com.apple.Safari, pid 42) | Window: Docs (id: 99, index: 0)',
  '1 window Docs',
  '  2 toolbar',
  '    3 text field Address, Value: https://example.com',
  ...Array.from({ length: 24 }, (_, i) => `    ${String(i + 4)} button Toolbar Control ${String(i + 1)}, Description: Navigate action ${String(i + 1)}`),
  '  28 button Share',
  'Visible elements: 28 | Focused element: 3',
].join('\n');

describe('computer AX tree diff', () => {
  it('parses headers, nested elements, and footers', () => {
    const parsed = parseComputerTreeText(BASE_TREE);
    expect(parsed.header).toHaveLength(1);
    expect(parsed.elements.slice(0, 4).map((e) => [e.index, e.depth])).toEqual([
      [1, 0], [2, 1], [3, 2], [4, 2],
    ]);
    expect(parsed.elements).toHaveLength(28);
    expect(parsed.footer).toEqual(['Visible elements: 28 | Focused element: 3']);
  });

  it('formats contiguous index ranges compactly', () => {
    expect(formatIndexRanges([1, 2, 3, 7, 9, 10])).toBe('1-3, 7, 9-10');
  });

  it('reports no change when identical', () => {
    const diff = diffComputerTreeText(BASE_TREE, BASE_TREE);
    expect(diff).not.toBeNull();
    expect(diff?.changed).toBe(0);
    expect(diff?.removed).toBe(0);
    expect(diff?.text).toContain('No change in the accessibility tree');
  });

  it('emits compact diff for in-place change and removal', () => {
    const next = BASE_TREE
      .replace('https://example.com', 'https://brain.local')
      .replace('  28 button Share\n', '')
      .replace('Visible elements: 28', 'Visible elements: 27');
    const diff = diffComputerTreeText(BASE_TREE, next);
    expect(diff).not.toBeNull();
    expect(diff?.changed).toBe(1);
    expect(diff?.removed).toBe(1);
    expect(diff?.text).toContain('~     3 text field Address, Value: https://brain.local');
    expect(diff?.text).toContain('- 28');
  });

  it('returns null (full tree fallback) when a new element is added', () => {
    const next = [
      'App: Safari (com.apple.Safari, pid 42) | Window: Docs (id: 99, index: 0)',
      '1 window Docs',
      '  2 toolbar',
      '    3 text field Address, Value: https://example.com',
      '    4 button Reload',
      '    6 button New',
      '  5 button Share',
      'Visible elements: 6 | Focused element: 3',
    ].join('\n');
    expect(diffComputerTreeText(BASE_TREE, next)).toBeNull();
  });

  it('tracks baselines per pid and window key', () => {
    const baselines = new ComputerTreeBaselines();
    const first = baselines.apply(
      { snapshotId: 's1', pid: 42, windowKey: 'id:99', treeText: BASE_TREE },
      { useDiff: true },
    );
    expect(first.diff).toBeUndefined();
    const second = baselines.apply(
      { snapshotId: 's2', pid: 42, windowKey: 'id:99', treeText: BASE_TREE },
      { useDiff: true },
    );
    expect(second.diff?.baseSnapshotId).toBe('s1');
    expect(second.treeText).toContain('No change');
  });
});
