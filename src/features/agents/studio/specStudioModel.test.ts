import { describe, expect, it } from 'vitest';
import {
  buildSpecDraftPrompt,
  buildSpecStarter,
  compileSpecStudioRun,
  emptySpecDocuments,
  parseSpecDagPreview,
  slugifySpecTitle,
} from './specStudioModel';

describe('spec studio parser and compiler', () => {
  it('parses hints and emits unchecked tasks in deterministic topological order', () => {
    const tasks = [
      '# Tasks — Search',
      '',
      '- [x] [T1] Schema (deps: none) [agent: claude] — files: src/schema.ts',
      '- [ ] [T3] UI (deps: T2) [agent: codex] [model: gpt-5.1] [mode: ask] — files: src/Search.tsx',
      '  Keep the existing keyboard shortcuts.',
      '- [ ] [T2] Service (deps: T1) [agent: kimi] — files: desktop/search.ts',
    ].join('\n');
    const preview = parseSpecDagPreview(tasks);

    expect(preview.errors).toEqual([]);
    expect(preview.tasks.map((task) => task.key)).toEqual(['T1', 'T2', 'T3']);
    expect(preview.pendingTasks.map((task) => task.key)).toEqual(['T2', 'T3']);
    expect(preview.tasks[2]).toMatchObject({
      agentId: 'codex',
      model: 'gpt-5.1',
      permissionMode: 'ask',
      details: 'Keep the existing keyboard shortcuts.',
      files: ['src/Search.tsx'],
    });

    const documents = { requirements: '# Requirements — Search', design: '# Design — Search', tasks };
    const compiled = compileSpecStudioRun({
      slug: 'search',
      repoPath: '/workspace',
      documents,
      defaultAgentId: 'claude',
    });
    expect(compiled.tasks.map((task) => task.id)).toEqual(['T2', 'T3']);
    expect(compiled.tasks[0]).toMatchObject({
      agentId: 'kimi',
      title: '[T2] Service',
      worktreeMode: 'new-branch',
    });
    expect(compiled.tasks[0]?.deps).toBeUndefined();
    expect(compiled.tasks[0]?.spec).toContain('Spec: `.brain/specs/search` | Task Key: `T2`');
    expect(compiled.tasks[1]).toMatchObject({
      agentId: 'codex',
      model: 'gpt-5.1',
      permissionMode: 'ask',
      deps: ['T2'],
    });
  });

  it('rejects cycles, duplicates, unknown dependencies, and empty or completed launches', () => {
    expect(parseSpecDagPreview([
      '- [ ] [A] Alpha (deps: B)',
      '- [ ] [B] Beta (deps: A)',
    ].join('\n')).errors.join(' ')).toMatch(/cycle/i);
    expect(parseSpecDagPreview('- [ ] [A] One\n- [ ] [A] Two').errors.join(' ')).toContain(
      'Duplicate task ID "A"',
    );
    expect(parseSpecDagPreview('- [ ] [A] One (deps: Z)').errors.join(' ')).toContain(
      'unknown task "Z"',
    );

    const base = { slug: 'empty', repoPath: '/workspace', defaultAgentId: 'claude' } as const;
    expect(() => compileSpecStudioRun({ ...base, documents: emptySpecDocuments() })).toThrow(
      /at least one task/i,
    );
    expect(() => compileSpecStudioRun({
      ...base,
      documents: { ...emptySpecDocuments(), tasks: '- [x] [T1] Done' },
    })).toThrow(/already complete/i);
  });

  it('generates IDs without colliding with explicit task IDs', () => {
    const preview = parseSpecDagPreview([
      '- [ ] [T1] Explicit',
      '- [ ] Generated',
      '- [ ] [T2] Also explicit',
    ].join('\n'));
    expect(preview.tasks.map((task) => task.key)).toEqual(['T1', 'T3', 'T2']);
    expect(preview.errors).toEqual([]);
  });
});

describe('spec studio drafting and starters', () => {
  it('builds stage-specific read-only prompts with all relevant source documents', () => {
    const documents = {
      requirements: '# Requirements — Sync\nWHEN synced THE SYSTEM SHALL update state.',
      design: '# Design — Sync\nUse a typed boundary.',
      tasks: '- [ ] [T1] Implement sync (deps: none)',
    };
    const prompt = buildSpecDraftPrompt({
      slug: 'sync',
      stage: 'tasks',
      agentId: 'kimi',
      documents,
    });
    expect(prompt).toContain('read-only planning mode');
    expect(prompt).toContain('complete replacement Markdown artifact only');
    expect(prompt).toContain('[agent: kimi]');
    expect(prompt).toContain('preserve their IDs');
    expect(prompt).toContain(documents.requirements);
    expect(prompt).toContain(documents.design);
    expect(prompt).toContain(documents.tasks);
  });

  it('creates safe slugs and seeded folder artifacts', () => {
    expect(slugifySpecTitle('Offline Sync v2!')).toBe('offline-sync-v2');
    expect(buildSpecStarter('requirements', 'Sync', 'claude')).toContain('THE SYSTEM SHALL');
    expect(buildSpecStarter('design', 'Sync', 'claude')).toContain('```mermaid');
    expect(buildSpecStarter('tasks', 'Sync', 'kimi')).toContain('[agent: kimi]');
  });
});
