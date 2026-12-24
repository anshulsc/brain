import { describe, expect, it } from 'vitest';
import { extractVisualDirectives } from './visualDirectives';
import { addContextChip, chipLabel, makeFileChip, makeRepoMapChip } from './contextChips';
import { trustedVisualResizeHeight } from './visualMessage';

describe('ChatVisualFrame directive parser & workspace context chips', () => {
  it('accepts resizing only from the embedded visual and clamps its height', () => {
    const source = {} as Window;
    const event = { source, data: { type: 'brain-visual:resize', fid: 'frame-1', height: 300.2 } };
    expect(trustedVisualResizeHeight(event, source, 'frame-1')).toBe(309);
    expect(trustedVisualResizeHeight(event, {} as Window, 'frame-1')).toBeNull();
    expect(trustedVisualResizeHeight(event, source, 'other-frame')).toBeNull();
    expect(trustedVisualResizeHeight(
      { source, data: { type: 'brain-visual:resize', fid: 'frame-1', height: 50_000 } },
      source,
      'frame-1',
    )).toBe(1800);
  });
  it('extracts valid ::brain-visual directives outside fenced code blocks and rejects unsafe paths', () => {
    const md = [
      'Here is the latency breakdown:',
      '',
      '::brain-visual{file="latency-chart.html" title="Latency by region"}',
      '',
      '```markdown',
      '::brain-visual{file="ignored-in-fence.html" title="Example"}',
      '```',
      '',
      '::brain-visual{file="../escape.html" title="Bad"}',
      '::brain-visual{file="diagram_2.html"}',
    ].join('\n');

    const { cleanMarkdown, visuals } = extractVisualDirectives(md);
    expect(visuals).toEqual([
      { file: 'latency-chart.html', title: 'Latency by region' },
      { file: 'diagram_2.html', title: 'diagram_2' },
    ]);
    expect(cleanMarkdown).toContain('Here is the latency breakdown:');
    expect(cleanMarkdown).toContain('ignored-in-fence.html');
    expect(cleanMarkdown).not.toContain('latency-chart.html');
  });

  it('normalizes and deduplicates #file / #diff / #status / #repomap workspace chips', () => {
    const c1 = makeFileChip('/src/App.tsx');
    expect(chipLabel(c1)).toBe('#src/App.tsx');
    let list = addContextChip([], c1);
    list = addContextChip(list, makeFileChip('src/App.tsx'));
    list = addContextChip(list, { id: 'diff', kind: 'diff' });
    list = addContextChip(list, { id: 'status', kind: 'status' });
    list = addContextChip(list, makeRepoMapChip());
    list = addContextChip(list, makeRepoMapChip());
    expect(list).toHaveLength(4);
    expect(list.map(chipLabel)).toEqual(['#src/App.tsx', '#diff', '#status', '#repomap']);
  });
});
