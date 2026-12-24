import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import type { OrchKnowledgeSnapshot } from '../../../shared/ipc/orchestration.js';
import {
  buildKnowledgeFtsQuery,
  loadKnowledgeSnapshot,
  saveKnowledgeSnapshot,
  searchSnapshotNodes,
} from './knowledgeStore.js';

function fixture(): OrchKnowledgeSnapshot {
  return {
    updatedAt: 2_000,
    nodes: [
      {
        id: 'architecture',
        type: 'project',
        title: 'Seatbelt Agent Harness',
        summary: 'Isolated workers with local persistence',
        body: 'Each git worktree writes checkpoints to sqlite.',
        tags: ['macos', 'agents'],
        areas: ['craft'],
        status: 'active',
        updatedAt: 2_000,
      },
      {
        id: 'paper',
        type: 'paper',
        title: 'Transformer Scaling Laws',
        summary: 'Compute-optimal language models',
        body: 'Chinchilla experiments and analysis.',
        tags: ['research'],
        areas: ['research'],
        status: 'reading',
        updatedAt: 1_500,
      },
      {
        id: 'partial',
        type: 'note',
        title: 'Seatbelt notes',
        body: 'No database details in this document.',
        tags: [],
        areas: ['craft'],
        updatedAt: 1_000,
      },
    ],
    memories: [],
  };
}

describe('knowledge snapshot hybrid search', () => {
  it('persists an FTS5 sidecar and applies multi-token BM25, operators, phrases, and exclusions', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-knowledge-fts-'));
    try {
      const path = join(dir, 'snapshot.json');
      saveKnowledgeSnapshot(path, fixture());
      expect(existsSync(join(dir, 'knowledge-fts.sqlite'))).toBe(true);
      const snapshot = loadKnowledgeSnapshot(path);

      expect(searchSnapshotNodes(snapshot, 'seatbelt sqlite').map((node) => node.id)).toEqual([
        'architecture',
      ]);
      expect(searchSnapshotNodes(snapshot, '"scaling laws" -draft').map((node) => node.id)).toEqual(
        ['paper'],
      );
      expect(
        searchSnapshotNodes(snapshot, 'type:project area:craft #macos status:active seatbelt').map(
          (node) => node.id,
        ),
      ).toEqual(['architecture']);
      expect(searchSnapshotNodes(snapshot, 'seatbelt -type:note').map((node) => node.id)).toEqual([
        'architecture',
      ]);
      expect(searchSnapshotNodes(snapshot, 'harness', { type: 'note' })).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('escapes arbitrary FTS syntax and falls back to JSON for typo tolerance', () => {
    expect(buildKnowledgeFtsQuery('sqlite: (checkpoint) "exact phrase" -draft')).toBe(
      '"exact phrase" AND "sqlite:"* AND "(checkpoint)"*',
    );

    const dir = mkdtempSync(join(tmpdir(), 'brain-knowledge-fuzzy-'));
    try {
      const path = join(dir, 'snapshot.json');
      saveKnowledgeSnapshot(path, fixture());
      const snapshot = loadKnowledgeSnapshot(path);
      expect(searchSnapshotNodes(snapshot, 'transfrmer').map((node) => node.id)).toEqual(['paper']);
      expect(searchSnapshotNodes(snapshot, 'sqlite: (checkpoint)')).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('uses the same safe JSON search with no index or a corrupt index', () => {
    expect(searchSnapshotNodes(fixture(), 'agent worktree').map((node) => node.id)).toEqual([
      'architecture',
    ]);

    const dir = mkdtempSync(join(tmpdir(), 'brain-knowledge-fallback-'));
    try {
      const path = join(dir, 'snapshot.json');
      saveKnowledgeSnapshot(path, fixture());
      const snapshot = loadKnowledgeSnapshot(path);
      writeFileSync(join(dir, 'knowledge-fts.sqlite'), 'not a sqlite database', 'utf8');
      expect(searchSnapshotNodes(snapshot, 'transformer compute').map((node) => node.id)).toEqual([
        'paper',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
