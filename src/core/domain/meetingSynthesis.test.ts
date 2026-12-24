import { describe, expect, it } from 'vitest';

import {
  buildLocalFallbackSynthesis,
  buildMeetingSynthesisPrompt,
  matchMeetingPeople,
  parseMeetingSynthesis,
} from '@/core/domain/meetingSynthesis';
import type { BrainNode } from '@/types/node';

const stamp = new Date('2026-08-16T12:00:00Z');

function makePerson(id: string, title: string): BrainNode {
  return {
    id,
    type: 'person',
    title,
    areas: ['people'],
    tags: [],
    fields: {},
    pinned: false,
    archived: false,
    createdAt: stamp as unknown as BrainNode['createdAt'],
    updatedAt: stamp as unknown as BrainNode['updatedAt'],
  };
}

describe('meetingSynthesis', () => {
  it('builds a Granola-style prompt prioritizing user bullets over transcript', () => {
    const built = buildMeetingSynthesisPrompt({
      title: 'Weekly Lab Sync',
      date: '2026-08-20',
      attendees: ['Ada Lovelace', 'Alan Turing'],
      userBullets: '- Need ablation on 7B checkpoint\n- Ask about NeurIPS deadline',
      transcript: 'Ada said we should ship the 7B ablation by Friday 2026-08-28.',
      calendarEventTitle: 'Lab Research Sync',
    });

    expect(built.system).toContain('HIGHEST PRIORITY');
    expect(built.system).toContain('## Action Items');
    expect(built.prompt).toContain('Weekly Lab Sync');
    expect(built.prompt).toContain('Lab Research Sync');
    expect(built.prompt).toContain('Need ablation on 7B checkpoint');
    expect(built.prompt).toContain('7B ablation by Friday');
  });

  it('parses structured Markdown sections, owners, and due dates', () => {
    const md = [
      '## Summary',
      'Aligned on the v0.11 release schedule and benchmark methodology.',
      '',
      '## Key Decisions',
      '- Freeze schema changes until v0.12',
      '- Use SQLite FTS5 for desktop search',
      '',
      '## Action Items',
      '- [ ] Run 7B ablation benchmark (@Ada) [due: 2026-08-28]',
      '- [x] Share dataset access (Owner: Alan) by 2026-08-22',
      '- [ ] Draft evaluation appendix',
      '',
      '## Open Questions',
      '- Should local embeddings run on battery power?',
    ].join('\n');

    const parsed = parseMeetingSynthesis(md);
    expect(parsed.summary).toContain('v0.11 release schedule');
    expect(parsed.decisions).toEqual([
      'Freeze schema changes until v0.12',
      'Use SQLite FTS5 for desktop search',
    ]);
    expect(parsed.actionItems).toEqual([
      {
        id: 'act-1',
        title: 'Run 7B ablation benchmark',
        owner: 'Ada',
        dueDate: '2026-08-28',
        completed: false,
      },
      {
        id: 'act-2',
        title: 'Share dataset access',
        owner: 'Alan',
        dueDate: '2026-08-22',
        completed: true,
      },
      {
        id: 'act-3',
        title: 'Draft evaluation appendix',
        completed: false,
      },
    ]);
    expect(parsed.openQuestions).toEqual(['Should local embeddings run on battery power?']);
  });

  it('produces a useful offline fallback synthesis and matches person nodes', () => {
    const fallback = buildLocalFallbackSynthesis({
      title: 'Design Critique',
      date: '2026-08-20',
      userBullets: '- Decided to keep canvas zero-dep\n- TODO: Ship export spec button\n- Does pinch zoom work on trackpads?',
      transcript: 'We reviewed the spatial whiteboard layout.',
    });

    expect(fallback.decisions).toContain('Decided to keep canvas zero-dep');
    expect(fallback.actionItems.map((a) => a.title)).toContain('Ship export spec button');
    expect(fallback.openQuestions).toContain('Does pinch zoom work on trackpads?');

    const people = [
      makePerson('p1', 'Ada Lovelace'),
      makePerson('p2', 'Grace Hopper'),
    ];
    const matched = matchMeetingPeople('Follow up with Ada Lovelace next week.', ['Grace Hopper'], people);
    expect(matched.map((p) => p.id)).toEqual(['p1', 'p2']);
  });
});
