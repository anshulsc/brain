import { describe, expect, it } from 'vitest';

import type { OrchVaultEntryDetail } from '@/core/desktop/orchestrationBridge';
import type {
  AiNoteRequest as NotebookRequest,
  AiNoteResponse as NotebookResponse,
} from '@/core/desktop/aiBridge';
import {
  rankLocalNotebookDocuments,
  searchLocalNotebooks,
  vaultTranscriptMarkdown,
} from './searchSources';

const documents = [
  {
    name: 'agent-harness.md',
    title: 'Agent Harness',
    text: 'Seatbelt profiles isolate each worktree and sqlite persists checkpoints.',
    updatedAt: 100,
  },
  {
    name: 'partial.md',
    title: 'Seatbelt Notes',
    text: 'This note has no database implementation.',
    updatedAt: 200,
  },
  {
    name: 'draft.md',
    title: 'Draft Scaling Laws',
    text: 'A draft about transformer language models.',
    updatedAt: 50,
  },
];

describe('local Notebook search', () => {
  it('matches all terms across title and body and extracts a snippet', () => {
    const hits = rankLocalNotebookDocuments(documents, 'seatbelt sqlite');
    expect(hits.map((hit) => hit.name)).toEqual(['agent-harness.md']);
    expect(hits[0]?.snippet).toContain('sqlite persists checkpoints');
  });

  it('supports phrases, exclusions, and typo tolerance', () => {
    expect(
      rankLocalNotebookDocuments(documents, '"sqlite persists"').map((hit) => hit.name),
    ).toEqual(['agent-harness.md']);
    expect(rankLocalNotebookDocuments(documents, 'transformer -draft')).toEqual([]);
    expect(rankLocalNotebookDocuments(documents, 'transfrmer').map((hit) => hit.name)).toEqual([
      'draft.md',
    ]);
  });

  it('uses the existing notes bridge for recent notes and full-text reads', async () => {
    const requests: NotebookRequest[] = [];
    const bridge = {
      notes: (request: NotebookRequest): Promise<NotebookResponse> => {
        requests.push(request);
        if (request.op === 'list') {
          return Promise.resolve({
            notes: documents.map(({ name, title, updatedAt }) => ({
              name,
              title,
              chars: 100,
              updatedAt,
            })),
          });
        }
        if (request.op === 'read') {
          return Promise.resolve({
            notes: [],
            text: documents.find((note) => note.name === request.name)?.text ?? '',
          });
        }
        return Promise.reject(new Error('Unexpected notebook operation'));
      },
    };

    expect((await searchLocalNotebooks(bridge, '', 2)).map((hit) => hit.name)).toEqual([
      'partial.md',
      'agent-harness.md',
    ]);
    expect(requests).toEqual([{ op: 'list' }]);
    expect((await searchLocalNotebooks(bridge, 'sqlite', 2)).map((hit) => hit.name)).toEqual([
      'agent-harness.md',
    ]);
    expect(requests.filter((request) => request.op === 'read')).toHaveLength(3);
  });
});

describe('Vault transcript projection', () => {
  it('renders metadata and complete turns for the command-owned viewer', () => {
    const detail: OrchVaultEntryDetail = {
      id: 'session-1',
      source: 'external',
      agentId: 'claude',
      title: 'Fix hybrid search',
      workspacePath: '/tmp/workspace',
      branchName: 'feat/search',
      runId: null,
      sessionId: 'claude-session',
      messageCount: 2,
      snippet: 'Search implementation',
      updatedAt: 100,
      sourcePath: '/tmp/transcript.jsonl',
      turns: [
        { role: 'user', text: 'Implement unified search.' },
        { role: 'assistant', text: 'Implemented BM25 and local cosine ranking.' },
      ],
      truncated: false,
    };
    const source = vaultTranscriptMarkdown(detail);
    expect(source).toContain('**Workspace:** `/tmp/workspace`');
    expect(source).toContain('### You');
    expect(source).toContain('Implemented BM25 and local cosine ranking.');
  });
});
