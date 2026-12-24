import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  compileSpecDocumentsToRunInput,
  compileSpecToRunInput,
  createWorkspaceSpec,
  deleteWorkspaceSpec,
  listWorkspaceSpecs,
  markSpecTaskCompleted,
  parseSpecTasksMarkdown,
  readWorkspaceSpec,
  slugifySpecName,
  syncCompletedSpecTasks,
  validateSpecTaskDag,
  writeSpecArtifact,
} from './specs.js';

describe('specs — CRUD, EARS templates, and path jail', () => {
  it('creates, lists, reads, updates, and deletes .brain/specs/<slug> artifacts cleanly', () => {
    const temp = mkdtempSync(join(tmpdir(), 'brain-specs-crud-'));
    try {
      expect(slugifySpecName('Auth OAuth2 PKCE Flow!')).toBe('auth-oauth2-pkce-flow');

      const created = createWorkspaceSpec(temp, {
        slug: 'oauth-pkce',
        title: 'OAuth2 PKCE Flow',
        summary: 'Add secure PKCE token refresh.',
        sourceNodeTitle: 'Auth Architecture',
        sourceNodeBody: 'Use short-lived access tokens.',
      });

      expect(created.slug).toBe('oauth-pkce');
      expect(created.hasRequirements).toBe(true);
      expect(created.hasDesign).toBe(true);
      expect(created.hasTasks).toBe(true);
      expect(created.requirements).toContain('WHEN');
      expect(created.requirements).toContain('THE SYSTEM SHALL');
      expect(created.requirements).toContain('Auth Architecture');
      expect(created.design).toContain('```mermaid');
      expect(created.parsedTasks).toHaveLength(3);
      expect(created.taskStats).toEqual({ total: 3, completed: 0, pending: 3 });
      expect(() =>
        createWorkspaceSpec(temp, { slug: 'oauth-pkce', title: 'Overwrite Attempt' }),
      ).toThrow(/already exists/i);
      expect(readWorkspaceSpec(temp, 'oauth-pkce')?.title).toBe('OAuth2 PKCE Flow');

      writeSpecArtifact(temp, 'oauth-pkce', 'design', '# Design — OAuth2 PKCE Flow\n\nUpdated architecture.\n');
      const reloaded = readWorkspaceSpec(temp, 'oauth-pkce');
      expect(reloaded?.design).toContain('Updated architecture.');

      const listed = listWorkspaceSpecs(temp);
      expect(listed).toHaveLength(1);
      expect(listed[0]?.slug).toBe('oauth-pkce');

      expect(deleteWorkspaceSpec(temp, 'oauth-pkce')).toBe(true);
      expect(readWorkspaceSpec(temp, 'oauth-pkce')).toBeNull();
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });

  it('rejects traversal slugs and escaping symlinks in .brain/specs', () => {
    const temp = mkdtempSync(join(tmpdir(), 'brain-specs-jail-'));
    const ws = join(temp, 'ws');
    const outside = join(temp, 'outside');
    mkdirSync(ws, { recursive: true });
    mkdirSync(outside, { recursive: true });

    try {
      expect(() =>
        createWorkspaceSpec(ws, { slug: '../pwn', title: 'Bad' }),
      ).toThrow(/Invalid spec slug/i);
      expect(() =>
        readWorkspaceSpec(ws, 'a/b'),
      ).toThrow(/Invalid spec slug/i);
      expect(() =>
        markSpecTaskCompleted(ws, '..\\evil', 'T1'),
      ).toThrow(/Invalid spec slug/i);

      mkdirSync(join(ws, '.brain', 'specs'), { recursive: true });
      symlinkSync(outside, join(ws, '.brain', 'specs', 'linked'));
      expect(() => readWorkspaceSpec(ws, 'linked')).toThrow(/symlink|escapes/i);
      expect(() =>
        writeSpecArtifact(ws, 'linked', 'tasks', '- [ ] [T1] Bad\n'),
      ).toThrow(/symlink|escapes/i);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });

  it('never reads or overwrites a symlinked spec artifact', () => {
    const temp = mkdtempSync(join(tmpdir(), 'brain-specs-artifact-jail-'));
    const ws = join(temp, 'ws');
    const outside = join(temp, 'outside');
    mkdirSync(ws, { recursive: true });
    mkdirSync(outside, { recursive: true });
    const outsideRequirements = join(outside, 'requirements.md');
    writeFileSync(outsideRequirements, '# Outside secret\n');

    try {
      createWorkspaceSpec(ws, { slug: 'safe-spec', title: 'Safe Spec' });
      const artifact = join(ws, '.brain', 'specs', 'safe-spec', 'requirements.md');
      rmSync(artifact);
      symlinkSync(outsideRequirements, artifact);

      expect(readWorkspaceSpec(ws, 'safe-spec')?.hasRequirements).toBe(false);
      expect(() =>
        writeSpecArtifact(ws, 'safe-spec', 'requirements', '# Replacement\n'),
      ).toThrow(/symlink/i);
      expect(readFileSync(outsideRequirements, 'utf8')).toBe('# Outside secret\n');
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});

describe('specs — deterministic tasks.md parser, DAG compiler, cycle validation & checkbox sync', () => {
  it('parses dependencies, agent hints, files, and compiles unchecked tasks to OrchCreateRunInput', () => {
    const temp = mkdtempSync(join(tmpdir(), 'brain-specs-dag-'));
    try {
      createWorkspaceSpec(temp, { slug: 'eval-suite', title: 'Eval Suite' });
      const tasksMd = [
        '# Tasks — Eval Suite',
        '',
        '- [x] [T1] Define Zod schema (deps: none) [agent: claude] — files: desktop/services/evals.ts',
        '- [ ] [T2] Implement runner (deps: T1) [agent: kimi] [model: kimi-k2] — files: desktop/services/evals.ts, desktop/services/trace.ts',
        '  Must clean up temporary worktrees in finally block.',
        '- [ ] [T3] Build timeline pane (deps: T2) [agent: codex] [mode: workspace-write] — files: src/features/agents/studio/RunTimelinePane.tsx',
        '',
      ].join('\n');
      writeSpecArtifact(temp, 'eval-suite', 'tasks', tasksMd);

      const parsed = parseSpecTasksMarkdown(tasksMd);
      expect(parsed).toHaveLength(3);
      expect(parsed[0]?.completed).toBe(true);
      expect(parsed[1]?.deps).toEqual(['T1']);
      expect(parsed[1]?.agentId).toBe('kimi');
      expect(parsed[1]?.model).toBe('kimi-k2');
      expect(parsed[1]?.files).toEqual([
        'desktop/services/evals.ts',
        'desktop/services/trace.ts',
      ]);
      expect(parsed[1]?.details).toContain('clean up temporary worktrees');

      const compiled = compileSpecToRunInput(temp, 'eval-suite', {
        defaultAgentId: 'claude',
      });
      // T1 is already completed, so only T2 and T3 are scheduled, and T2's completed dep T1 is pruned.
      expect(compiled.tasks.map((t) => t.id)).toEqual(['T2', 'T3']);
      expect(compiled.tasks[0]?.deps).toBeUndefined();
      expect(compiled.tasks[0]?.agentId).toBe('kimi');
      expect(compiled.tasks[0]?.model).toBe('kimi-k2');
      expect(compiled.tasks[0]?.worktreeMode).toBe('new-branch');
      expect(compiled.tasks[1]?.deps).toEqual(['T2']);
      expect(compiled.tasks[1]?.agentId).toBe('codex');

      // Checkbox sync flips [ ] -> [x] cleanly and is idempotent on repeat
      const sync1 = markSpecTaskCompleted(temp, 'eval-suite', 'T2');
      expect(sync1.updated).toBe(true);
      expect(sync1.alreadyMatched).toBe(false);

      const sync2 = markSpecTaskCompleted(temp, 'eval-suite', 'T2');
      expect(sync2.updated).toBe(false);
      expect(sync2.alreadyMatched).toBe(true);

      const updatedDisk = readFileSync(sync1.path, 'utf8');
      expect(updatedDisk).toContain('- [x] [T2] Implement runner');
      expect(updatedDisk).toContain('- [ ] [T3] Build timeline pane');
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });

  it('rejects cycles, self-dependencies, unknown deps, and duplicate task keys', () => {
    const cyclic = parseSpecTasksMarkdown([
      '- [ ] [T1] First (deps: T3)',
      '- [ ] [T2] Second (deps: T1)',
      '- [ ] [T3] Third (deps: T2)',
    ].join('\n'));
    const cycleRes = validateSpecTaskDag(cyclic);
    expect(cycleRes.valid).toBe(false);
    if (!cycleRes.valid) {
      expect(cycleRes.errors[0]).toMatch(/cycle/i);
    }

    expect(() =>
      compileSpecDocumentsToRunInput({
        slug: 'cyclic',
        requirements: '# Req',
        design: '# Design',
        tasksMarkdown: [
          '- [ ] [A] Alpha (deps: B)',
          '- [ ] [B] Beta (deps: A)',
        ].join('\n'),
      }),
    ).toThrow(/cycle/i);

    const missingDep = validateSpecTaskDag(
      parseSpecTasksMarkdown('- [ ] [T1] Only (deps: T99)\n'),
    );
    expect(missingDep.valid).toBe(false);
    if (!missingDep.valid) {
      expect(missingDep.errors[0]).toContain('unknown task "T99"');
    }

    const dupes = validateSpecTaskDag(
      parseSpecTasksMarkdown('- [ ] [T1] One\n- [ ] [T1] Two\n'),
    );
    expect(dupes.valid).toBe(false);
    if (!dupes.valid) {
      expect(dupes.errors[0]).toContain('Duplicate task ID "T1"');
    }
  });

  it('generates non-colliding IDs and a stable topological order', () => {
    const markdown = [
      '- [ ] [T1] Explicit first',
      '- [ ] Generated second (deps: T1)',
      '- [ ] [T2] Explicit third (deps: T1)',
      '- [ ] [T4] Independent last',
    ].join('\n');
    const parsed = parseSpecTasksMarkdown(markdown);
    expect(parsed.map((task) => task.key)).toEqual(['T1', 'T3', 'T2', 'T4']);
    const validation = validateSpecTaskDag(parsed);
    expect(validation).toEqual({ valid: true, topologicalOrder: ['T1', 'T4', 'T3', 'T2'] });

    const first = compileSpecDocumentsToRunInput({
      slug: 'stable',
      requirements: '',
      design: '',
      tasksMarkdown: markdown,
    });
    const second = compileSpecDocumentsToRunInput({
      slug: 'stable',
      requirements: '',
      design: '',
      tasksMarkdown: markdown,
    });
    expect(first).toEqual(second);
    expect(first.tasks.map((task) => task.id)).toEqual(['T1', 'T4', 'T3', 'T2']);
  });

  it('synchronizes only completed compiler-generated tasks back to the source spec', () => {
    const temp = mkdtempSync(join(tmpdir(), 'brain-specs-run-sync-'));
    try {
      createWorkspaceSpec(temp, { slug: 'sync-run', title: 'Sync Run' });
      const compiled = compileSpecToRunInput(temp, 'sync-run');
      const first = compiled.tasks[0];
      const second = compiled.tasks[1];
      const unrelated = compiled.tasks[2];
      expect(first && second && unrelated).toBeDefined();
      if (!first || !second || !unrelated) return;

      const results = syncCompletedSpecTasks({
        run: { repoPath: temp },
        tasks: [
          { id: 'db-task-1', spec: first.spec, status: 'completed' },
          { id: 'db-task-2', spec: second.spec, status: 'failed' },
          { id: 'db-task-3', spec: 'Ordinary task', status: 'completed' },
        ],
      });
      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({ slug: 'sync-run', updated: true });
      expect(readWorkspaceSpec(temp, 'sync-run')?.parsedTasks.map((task) => task.completed)).toEqual([
        true,
        false,
        false,
      ]);
      expect(() =>
        syncCompletedSpecTasks({
          run: { repoPath: null },
          tasks: [{ id: 'db-task-1', spec: first.spec, status: 'completed' }],
        }),
      ).not.toThrow();
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});
