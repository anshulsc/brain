import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  deleteWorkflow,
  extractWorkflowParams,
  globalWorkflowsPath,
  interpolateWorkflowCommand,
  loadWorkflows,
  loadWorkflowsFromFile,
  saveWorkflow,
  shellQuotePosix,
  workspaceWorkflowsPath,
} from './workflows.js';

function withTempDirs(fn: (dirs: { workspace: string; home: string }) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'brain-workflows-test-'));
  const workspace = join(root, 'workspace');
  const home = join(root, 'home');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(home, { recursive: true });
  try {
    fn({ workspace, home });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('saved command workflows (.brain/workflows.json & ~/.brain/workflows.json)', () => {
  it('extracts {{param}} and {{param=default}} placeholders and merges declared metadata', () => {
    const params = extractWorkflowParams(
      'npx vitest run {{file}} --reporter={{reporter=verbose}} --grep {{file}}',
      [
        { name: 'file', description: 'Spec file to execute', required: true },
        { name: 'extra', defaultValue: '--bail', required: false },
      ],
    );

    expect(params).toEqual([
      { name: 'file', description: 'Spec file to execute', required: true },
      { name: 'reporter', defaultValue: 'verbose', required: false },
      { name: 'extra', defaultValue: '--bail', required: false },
    ]);
  });

  it('interpolates parameters, applies defaults, reports missing params, sanitizes newlines, and supports POSIX shell escaping', () => {
    const template = 'npm run test -- {{file}} --filter {{pattern=unit}}';

    const ok = interpolateWorkflowCommand(template, { file: 'src/vt100.test.ts' });
    expect(ok).toEqual({
      command: 'npm run test -- src/vt100.test.ts --filter unit',
      missing: [],
      usedParams: ['file', 'pattern'],
    });

    const missing = interpolateWorkflowCommand(template, {});
    expect(missing.missing).toEqual(['file']);
    expect(missing.command).toBe('npm run test -- {{file}} --filter unit');

    // Newline & null-byte injection neutralization + optional POSIX quoting
    const escaped = interpolateWorkflowCommand(
      'grep -rn {{query}} src/',
      { query: "foo'bar\nrm -rf /\0" },
      undefined,
      { shellEscape: true },
    );
    expect(escaped.missing).toEqual([]);
    expect(escaped.command).toBe(`grep -rn ${shellQuotePosix("foo'bar rm -rf /")} src/`);
    expect(escaped.command).not.toContain('\n');
    expect(escaped.command).not.toContain('\0');
  });

  it('loads workspace and global workflows (supporting both array and object schemas) with workspace precedence', () => {
    withTempDirs(({ workspace, home }) => {
      const wsFile = workspaceWorkflowsPath(workspace);
      const globalFile = globalWorkflowsPath(home);
      mkdirSync(join(workspace, '.brain'), { recursive: true });
      mkdirSync(join(home, '.brain'), { recursive: true });

      // Global file uses top-level array schema
      writeFileSync(
        globalFile,
        JSON.stringify([
          {
            id: 'run-tests',
            name: 'Global Tests',
            command: 'npm test',
            description: 'Default global test runner',
          },
          {
            id: 'git-status',
            name: 'Git Status',
            command: 'git status -sb',
          },
        ]),
        'utf8',
      );

      // Workspace file uses `{ version, workflows }` object schema and overrides `run-tests`
      writeFileSync(
        wsFile,
        JSON.stringify({
          version: 1,
          workflows: [
            {
              id: 'run-tests',
              name: 'Workspace Vitest',
              command: 'npx vitest run {{file}}',
              description: 'Run targeted Vitest spec',
              tags: ['test'],
            },
          ],
        }),
        'utf8',
      );

      const loaded = loadWorkflows({ workspacePath: workspace, homeDir: home });
      expect(loaded).toHaveLength(2);
      expect(loaded[0]).toMatchObject({
        id: 'run-tests',
        name: 'Workspace Vitest',
        scope: 'workspace',
        tags: ['test'],
      });
      expect(loaded[0]?.params).toEqual([{ name: 'file', required: true }]);
      expect(loaded[1]).toMatchObject({
        id: 'git-status',
        name: 'Git Status',
        scope: 'global',
      });
    });
  });

  it('safely ignores missing or malformed workflows.json files', () => {
    withTempDirs(({ workspace }) => {
      const wsFile = workspaceWorkflowsPath(workspace);
      expect(loadWorkflowsFromFile(wsFile, 'workspace')).toEqual([]);

      mkdirSync(join(workspace, '.brain'), { recursive: true });
      writeFileSync(wsFile, '{ not valid json', 'utf8');
      expect(loadWorkflowsFromFile(wsFile, 'workspace')).toEqual([]);

      // Schema violation (empty command)
      writeFileSync(wsFile, JSON.stringify({ workflows: [{ name: 'Bad', command: '   ' }] }), 'utf8');
      expect(loadWorkflowsFromFile(wsFile, 'workspace')).toEqual([]);
    });
  });

  it('atomically saves, updates, validates, and deletes workflows in both workspace and global scopes', () => {
    withTempDirs(({ workspace, home }) => {
      const created = saveWorkflow({
        scope: 'workspace',
        workspacePath: workspace,
        workflow: {
          name: 'Typecheck & Test',
          command: 'npm run typecheck && npx vitest run {{target}}',
          description: 'Fast check loop',
          tags: ['ci', 'fast'],
        },
      });

      expect(created.id).toBe('typecheck-test');
      expect(created.scope).toBe('workspace');
      expect(created.params).toEqual([{ name: 'target', required: true }]);
      expect(existsSync(workspaceWorkflowsPath(workspace))).toBe(true);

      // Upsert existing workflow by id
      const updated = saveWorkflow({
        scope: 'workspace',
        workspacePath: workspace,
        workflow: {
          id: created.id,
          name: 'Typecheck & Targeted Test',
          command: 'npx vitest run {{target=src/}}',
        },
      });
      expect(updated.id).toBe(created.id);
      expect(updated.params).toEqual([{ name: 'target', defaultValue: 'src/', required: false }]);

      const rawDisk = JSON.parse(readFileSync(workspaceWorkflowsPath(workspace), 'utf8')) as {
        version: number;
        workflows: Array<{ id: string; name: string }>;
      };
      expect(rawDisk.version).toBe(1);
      expect(rawDisk.workflows).toHaveLength(1);
      expect(rawDisk.workflows[0]?.name).toBe('Typecheck & Targeted Test');

      // Global save + validation rejection
      const globalSaved = saveWorkflow({
        scope: 'global',
        homeDir: home,
        workflow: { name: 'Check Git', command: 'git diff --stat' },
      });
      expect(globalSaved.scope).toBe('global');

      expect(() =>
        saveWorkflow({
          scope: 'workspace',
          workspacePath: workspace,
          workflow: { name: '', command: 'echo hi' },
        }),
      ).toThrow(/Invalid workflow/);

      expect(() =>
        saveWorkflow({
          scope: 'workspace',
          workspacePath: workspace,
          workflow: { name: 'Null byte', command: 'echo \0 bad' },
        }),
      ).toThrow(/Invalid workflow/);

      // Delete workflow
      expect(deleteWorkflow({ scope: 'workspace', workspacePath: workspace, id: created.id })).toBe(true);
      expect(deleteWorkflow({ scope: 'workspace', workspacePath: workspace, id: 'nonexistent' })).toBe(false);
      expect(loadWorkflows({ workspacePath: workspace, homeDir: home })).toHaveLength(1);
    });
  });
});
