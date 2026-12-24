import { describe, expect, it } from 'vitest';

import {
  parseBibtex,
  parseBrainBackup,
  parseFrontmatter,
  parseObsidianMarkdown,
  planImportDocuments,
} from '@/core/data/import';
import type { ExportBundle } from '@/core/data/export';

const now = '2026-11-28T10:00:00.000Z';

function node(id: string, title = 'A node'): Record<string, unknown> {
  return {
    id,
    type: 'note',
    title,
    areas: ['research'],
    tags: ['test'],
    body: 'See [[Other]].',
    fields: {},
    pinned: false,
    archived: false,
    createdAt: now,
    updatedAt: now,
  };
}

function bundle(): ExportBundle {
  return {
    meta: { exportedAt: now, schemaVersion: 1, app: 'brain', counts: { nodes: 2 } },
    nodes: [node('one'), { ...node('two', 'Other'), type: 'paper' }],
    edges: [{
      id: 'one__relates_to__two',
      from: 'one',
      to: 'two',
      rel: 'relates_to',
      weight: 1,
      confidence: 'explicit',
      createdAt: now,
    }],
    events: [{
      id: 'event-one',
      kind: 'reflection',
      date: '2026-11-28',
      at: now,
      nodeId: 'one',
      areas: ['research'],
      meta: {},
      createdAt: now,
    }],
    captures: [{ id: 'capture-one', text: 'Thought', triaged: false, createdAt: now }],
    metaCollection: [],
  };
}

describe('Brain JSON import', () => {
  it('roundtrips the full export shape through JSON and previews conflicts', () => {
    const restored = parseBrainBackup(JSON.parse(JSON.stringify(bundle())), new Set(['one']));

    expect(restored.nodes).toHaveLength(2);
    expect(restored.edges).toHaveLength(1);
    expect(restored.events).toHaveLength(1);
    expect(restored.captures).toHaveLength(1);
    expect(restored.newNodes).toBe(1);
    expect(restored.updatedNodes).toBe(1);
  });

  it('skips malformed documents instead of rejecting valid neighbours', () => {
    const input = {
      ...bundle(),
      nodes: [node('valid'), { ...node('bad'), areas: ['not-an-area'] }, node('bad-date')],
      edges: [{ id: 'bad-edge' }],
    };
    input.nodes[2] = { ...node('bad-date'), updatedAt: 'not-a-date' };

    const result = parseBrainBackup(input);
    expect(result.nodes.map((item) => item.id)).toEqual(['valid']);
    expect(result.edges).toEqual([]);
    expect(result.warnings).toHaveLength(3);
  });

  it('supports skip-existing and merge conflict planning across all collections', () => {
    const result = parseBrainBackup(JSON.parse(JSON.stringify(bundle())), new Set(['one', 'event-one']));
    expect(planImportDocuments(result, 'skip')).toEqual({ operations: 3, skipped: 2 });
    expect(planImportDocuments(result, 'merge')).toEqual({ operations: 5, skipped: 0 });
  });
});

describe('Obsidian Markdown import', () => {
  it('parses frontmatter, block and inline lists, and quoted values', () => {
    const result = parseFrontmatter(`---\ntitle: "A note"\ntags: [one, two]\nareas:\n  - research\n  - craft\npinned: true\n---\nBody`);
    expect(result.attributes).toEqual({
      title: 'A note',
      tags: ['one', 'two'],
      areas: ['research', 'craft'],
      pinned: true,
    });
    expect(result.body).toBe('Body');
  });

  it('creates typed nodes and relates_to edges from wikilinks', () => {
    const result = parseObsidianMarkdown([
      {
        path: 'vault/Source.md',
        content: '---\ntitle: Source\ntype: paper\narea: research\ntags: [graph, Systems]\nstatus: reading\n---\n[[Target]] and [[Existing Note|old]]. `[[Ignored]]`',
      },
      { path: 'vault/Target.md', content: '# Target\n\nThe target body.' },
    ], [{ id: 'existing-id', title: 'Existing Note' }]);

    expect(result.nodes).toHaveLength(2);
    expect(result.nodes[0]).toMatchObject({
      type: 'paper',
      title: 'Source',
      areas: ['research'],
      tags: ['graph', 'systems'],
      status: 'reading',
    });
    expect(result.edges).toHaveLength(2);
    expect(new Set(result.edges.map((edge) => edge.to))).toEqual(new Set([result.nodes[1]?.id, 'existing-id']));
    expect(result.warnings.join('\n')).not.toContain('Ignored');
  });

  it('keeps later valid files aligned when an earlier file is skipped', () => {
    const result = parseObsidianMarkdown([
      { path: 'bad.md', content: '---\nunclosed: true\n[[Good]]' },
      { path: 'good.md', content: '# Good\n[[Other]]' },
      { path: 'other.md', content: '# Other' },
    ]);
    expect(result.nodes).toHaveLength(2);
    expect(result.edges[0]?.from).toBe(result.nodes[0]?.id);
  });
});

describe('BibTeX import', () => {
  it('imports articles, proceedings and books with research fields', () => {
    const result = parseBibtex(`
      @article{attention,
        title={Attention Is {All} You Need},
        author={Ashish Vaswani and Noam Shazeer},
        journal={NeurIPS}, year={2017}, doi={10.5555/3295222.3295349}
      }
      @inproceedings{bert, title="BERT", author="Devlin, Jacob and Chang, Ming-Wei", booktitle="NAACL", year="2019"}
      @book{ddia, title={Designing Data-Intensive Applications}, author={Martin Kleppmann}, year={2017}}
      @misc{ignored, title={Not a research node}}
    `);

    expect(result.warnings).toEqual([]);
    expect(result.nodes.map((item) => item.type)).toEqual(['paper', 'paper', 'book']);
    expect(result.nodes[0]).toMatchObject({
      title: 'Attention Is All You Need',
      areas: ['research'],
      fields: {
        authors: ['Ashish Vaswani', 'Noam Shazeer'],
        year: 2017,
        venue: 'NeurIPS',
        doi: '10.5555/3295222.3295349',
      },
    });
    expect(result.nodes[1]?.fields).toMatchObject({ venue: 'NAACL', year: 2019 });
    expect(result.nodes[2]?.fields).toMatchObject({ author: 'Martin Kleppmann' });
  });

  it('reuses DOI identity and skips entries without a title', () => {
    const withDoi = '@article{x,title={Paper},doi={10.1/ABC}}';
    const first = parseBibtex(withDoi);
    const second = parseBibtex('@article{other-key,title={Paper},doi={10.1/ABC}}');
    expect(first.nodes[0]?.id).toBe(second.nodes[0]?.id);
    expect(parseBibtex('@article{bad,author={Nobody}}').nodes).toEqual([]);
    expect(parseBibtex('@article{bad,title={Unclosed}').warnings[0]).toContain('unclosed');
  });
});
