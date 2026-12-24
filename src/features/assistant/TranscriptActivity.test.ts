import { describe, expect, it } from 'vitest';

import type { Item } from '@/features/assistant/core/store';
import { groupTranscriptItems } from './transcriptGroup';

describe('groupTranscriptItems', () => {
  it('merges consecutive activity rows into collapsible groups while preserving turns', () => {
    const items: Item[] = [
      { kind: 'user', text: 'Audit my tasks' },
      { kind: 'activity', note: 'Searched notes', isError: false },
      { kind: 'activity', note: 'Read 2 projects', isError: false, nodeId: 'n-7' },
      { kind: 'activity', note: 'Checked inbox', isError: false },
      { kind: 'assistant', text: 'Here are the 3 projects.' },
      { kind: 'activity', note: 'Updated note', isError: false },
    ];
    const grouped = groupTranscriptItems(items);
    expect(grouped).toHaveLength(4);
    expect(grouped[0]?.kind).toBe('single');
    expect(grouped[1]).toMatchObject({ kind: 'activity-group', key: 1 });
    if (grouped[1]?.kind === 'activity-group') {
      expect(grouped[1].entries).toHaveLength(3);
    }
    expect(grouped[2]?.kind).toBe('single');
    expect(grouped[3]).toMatchObject({ kind: 'activity-group', key: 5 });
  });

  it('puts changes asked for together in one card, and later ones in their own', () => {
    const change = (id: string): Item => ({
      kind: 'change',
      call: { id, name: 'create_capture', input: {} },
      change: { kind: 'capture', text: id },
      card: { verb: 'Capture to inbox', title: id, rows: [] },
      state: 'pending',
    });
    const grouped = groupTranscriptItems([
      change('a'),
      change('b'),
      { kind: 'assistant', text: 'Done. One more:' },
      change('c'),
    ]);
    expect(grouped.map((row) => row.kind)).toEqual(['change-group', 'single', 'change-group']);
    expect(grouped[0]?.kind === 'change-group' && grouped[0].entries.map((entry) => entry.call.id)).toEqual(['a', 'b']);
  });
});
