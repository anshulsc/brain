import { describe, expect, it } from 'vitest';
import type { OrchRunDetail } from '@/core/desktop/orchestrationBridge';
import type { Edge } from '@/types/edge';
import type { BrainNode } from '@/types/node';
import { synthesizeNodeAgentSpec } from './nodeSpecSynthesis';
import { buildAutoAdrBody, buildSessionNodeDraft } from './sessionNodeDraft';

const fakeTs = (ms: number): BrainNode['updatedAt'] =>
  ({ toMillis: () => ms }) as BrainNode['updatedAt'];

function makeNode(overrides: Partial<BrainNode> & Pick<BrainNode, 'id' | 'title'>): BrainNode {
  return {
    type: 'project',
    areas: ['craft'],
    tags: [],
    fields: {},
    pinned: false,
    archived: false,
    createdAt: fakeTs(1000),
    updatedAt: fakeTs(2000),
    ...overrides,
  };
}

describe('Knowledge Graph ↔ Agent Studio & Auto-ADR Flywheel', () => {
  it('synthesizes an agent spec from a node and its non-archived linked graph neighbors', () => {
    const root = makeNode({
      id: 'n_root',
      title: 'MCP Integration',
      summary: 'Expose Brain graph to external CLIs',
      body: 'Build a zero-dep stdio MCP server.',
      tags: ['mcp', 'harness'],
    });
    const neighbor = makeNode({
      id: 'n_constraint',
      type: 'note',
      title: 'Security Invariants',
      summary: 'Never import Firebase inside desktop/.',
    });
    const archived = makeNode({
      id: 'n_old',
      type: 'note',
      title: 'Deprecated draft',
      archived: true,
    });
    const edges: Edge[] = [
      { id: 'e1', from: 'n_root', to: 'n_constraint', rel: 'part_of', weight: 1, confidence: 'explicit', createdAt: fakeTs(1000) },
      { id: 'e2', from: 'n_old', to: 'n_root', rel: 'relates_to', weight: 1, confidence: 'explicit', createdAt: fakeTs(1000) },
    ];

    const spec = synthesizeNodeAgentSpec(root, edges, [root, neighbor, archived]);
    expect(spec).toContain('**MCP Integration**');
    expect(spec).toContain('Build a zero-dep stdio MCP server.');
    expect(spec).toContain('**Security Invariants**');
    expect(spec).toContain('Never import Firebase inside desktop/.');
    expect(spec).not.toContain('Deprecated draft');
  });

  it('builds structured Auto-ADR drafts with verification proof and linkedNodeId', () => {
    const detail: OrchRunDetail = {
      run: {
        id: 'run_1',
        objective: 'Ship Brain MCP server',
        repoPath: '/Users/dev/brain',
        status: 'completed',
        createdAt: 1000,
        updatedAt: 1700000000000,
      },
      tasks: [
        {
          id: 't1',
          runId: 'run_1',
          title: 'Add stdio MCP server',
          spec: 'Implement tools',
          deps: [],
          agentId: 'claude',
          model: 'claude-opus-5-5',
          effort: 'high',
          mode: 'code',
          permissionMode: 'workspace-write',
          worktreeMode: 'new-branch',
          status: 'completed',
          outcome: 'succeeded',
          summary: 'Implemented 5 Brain MCP tools cleanly.',
          evidence: '',
          createdAt: 1000,
          updatedAt: 2000,
        },
      ],
      dispatches: [
        {
          id: 'd1',
          taskId: 't1',
          runId: 'run_1',
          agentId: 'claude',
          pid: null,
          sessionId: 's1',
          worktreePath: '/tmp/wt/d1',
          branchName: 'brain-orch/mcp',
          status: 'settled',
          lastOutputTail: '',
          verification: {
            status: 'passed',
            attempt: 1,
            maxAttempts: 3,
            checks: [
              {
                name: 'typecheck',
                command: 'npm run typecheck',
                passed: true,
                exitCode: 0,
                durationMs: 1200,
                outputTail: '',
              },
            ],
            updatedAt: 2000,
          },
          telemetry: null,
          createdAt: 1000,
          updatedAt: 2000,
        },
      ],
      messages: [],
      gates: [],
      checkpoints: [],
      queuedPrompts: [],
      convergence: 'all-done',
    };

    const draft = buildSessionNodeDraft(
      detail,
      { files: [{ code: 'A', path: 'desktop/services/mcp/server.ts' }], added: 180, removed: 0 },
      'n_root',
    );
    expect(draft.linkedNodeId).toBe('n_root');
    expect(draft.adrBody).toBeTruthy();

    const adr = buildAutoAdrBody(detail, {
      files: [{ code: 'A', path: 'desktop/services/mcp/server.ts' }],
      added: 180,
      removed: 0,
    });
    expect(adr).toContain('## Status');
    expect(adr).toContain('Accepted');
    expect(adr).toContain('## Verification Proof');
    expect(adr).toContain('[PASS] `typecheck`');
    expect(adr).toContain('desktop/services/mcp/server.ts');
  });
});
