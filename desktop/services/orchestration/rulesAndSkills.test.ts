import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildWorkerPreamble, isReadOnlyWorkerMode } from './preamble.js';
import {
  extractReferencedPaths,
  listWorkspaceRules,
  listWorkspaceRulesAndSkills,
  listWorkspaceSkills,
  matchGlob,
  matchWorkspaceRules,
  MAX_SKILL_BYTES,
  parseFrontmatter,
  resolveSlashSkill,
  saveWorkspaceRule,
  slugifyRuleName,
} from './rulesAndSkills.js';

describe('rulesAndSkills — frontmatter & glob matching', () => {
  it('parses YAML-like frontmatter scalars, booleans, inline arrays, and block lists', () => {
    const inline = parseFrontmatter([
      '---',
      'description: "Use strict TS tokens"',
      'globs: ["src/**/*.tsx", "src/styles/*.css"]',
      'alwaysApply: false',
      '---',
      '',
      'Never use hardcoded hex colors.',
    ].join('\n'));
    expect(inline.meta.description).toBe('Use strict TS tokens');
    expect(inline.meta.globs).toEqual(['src/**/*.tsx', 'src/styles/*.css']);
    expect(inline.meta.alwaysApply).toBe(false);
    expect(inline.body).toBe('Never use hardcoded hex colors.');

    const block = parseFrontmatter([
      '---',
      'description: IPC rules',
      'globs:',
      '  - shared/ipc/*.ts',
      '  - desktop/preload/*.cts',
      'alwaysApply: true',
      '---',
      'Keep shared pure TS.',
    ].join('\n'));
    expect(block.meta.globs).toEqual(['shared/ipc/*.ts', 'desktop/preload/*.cts']);
    expect(block.meta.alwaysApply).toBe(true);
    expect(block.body).toBe('Keep shared pure TS.');
  });

  it('matches *, **, ?, and normalized POSIX paths accurately', () => {
    expect(matchGlob('src/**/*.tsx', 'src/App.tsx')).toBe(true);
    expect(matchGlob('src/**/*.tsx', 'src/features/agents/Spec.tsx')).toBe(true);
    expect(matchGlob('src/**/*.tsx', 'src/features/agents/Spec.ts')).toBe(false);
    expect(matchGlob('**/*.test.ts', 'foo.test.ts')).toBe(true);
    expect(matchGlob('**/*.test.ts', 'a/b/c/foo.test.ts')).toBe(true);
    expect(matchGlob('src/*.ts', 'src/main.ts')).toBe(true);
    expect(matchGlob('src/*.ts', 'src/nested/main.ts')).toBe(false);
    expect(matchGlob('doc?.md', 'doc1.md')).toBe(true);
    expect(matchGlob('doc?.md', 'doc12.md')).toBe(false);
    expect(matchGlob('src/**/*.tsx', './src\\features\\View.tsx')).toBe(true);
  });

  it('extracts #file chips cleanly from prompts', () => {
    const paths = extractReferencedPaths(
      'Refactor #file:src/App.tsx and #file:desktop/services/orchestration/preamble.ts please.',
    );
    expect(paths).toEqual([
      'src/App.tsx',
      'desktop/services/orchestration/preamble.ts',
    ]);
  });
});

describe('rulesAndSkills — discovery, precedence, skills cap & path-jailed save', () => {
  it('loads .brain/rules/*.md, .cursor/rules/*.mdc compat, and global ~/.brain/rules/*.md with workspace precedence', () => {
    const temp = mkdtempSync(join(tmpdir(), 'brain-rules-test-'));
    const fakeHome = join(temp, 'home');
    const ws = join(temp, 'workspace');
    try {
      mkdirSync(join(fakeHome, '.brain', 'rules'), { recursive: true });
      mkdirSync(join(ws, '.brain', 'rules'), { recursive: true });
      mkdirSync(join(ws, '.cursor', 'rules'), { recursive: true });

      writeFileSync(
        join(fakeHome, '.brain', 'rules', 'global-only.md'),
        '---\ndescription: Global default\nalwaysApply: true\n---\nAlways check git diff.\n',
        'utf8',
      );
      writeFileSync(
        join(fakeHome, '.brain', 'rules', 'shared.md'),
        '---\ndescription: Global shared\n---\nGlobal body.\n',
        'utf8',
      );
      writeFileSync(
        join(ws, '.cursor', 'rules', 'react-ui.mdc'),
        '---\ndescription: Cursor compat\nglobs: src/**/*.tsx\nalwaysApply: false\n---\nUse CSS tokens only.\n',
        'utf8',
      );
      writeFileSync(
        join(ws, '.brain', 'rules', 'shared.md'),
        '---\ndescription: Workspace override\nglobs: ["desktop/**/*.ts"]\n---\nWorkspace body wins.\n',
        'utf8',
      );

      const rules = listWorkspaceRules(ws, { homeDir: fakeHome });
      expect(rules.map((r) => r.slug)).toEqual(['global-only', 'react-ui', 'shared']);

      const shared = rules.find((r) => r.slug === 'shared');
      expect(shared?.source).toBe('workspace-brain');
      expect(shared?.body).toBe('Workspace body wins.');
      expect(shared?.alwaysApply).toBe(false);

      const cursorRule = rules.find((r) => r.slug === 'react-ui');
      expect(cursorRule?.source).toBe('workspace-cursor');
      expect(cursorRule?.globs).toEqual(['src/**/*.tsx']);

      const matchedTsx = matchWorkspaceRules(rules, ['src/features/agents/Pane.tsx']);
      expect(matchedTsx.map((r) => r.slug)).toEqual(['global-only', 'react-ui']);

      const matchedDesktop = matchWorkspaceRules(rules, ['desktop/services/orchestration/specs.ts']);
      expect(matchedDesktop.map((r) => r.slug)).toEqual(['global-only', 'shared']);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });

  it('loads skills from .brain/skills, .claude/skills, and ~/.brain/skills with 16 KB cap and resolves /slash triggers', () => {
    const temp = mkdtempSync(join(tmpdir(), 'brain-skills-test-'));
    const fakeHome = join(temp, 'home');
    const ws = join(temp, 'workspace');
    try {
      mkdirSync(join(fakeHome, '.brain', 'skills', 'global-lint'), { recursive: true });
      mkdirSync(join(ws, '.claude', 'skills', 'review-pr'), { recursive: true });
      mkdirSync(join(ws, '.brain', 'skills', 'huge-skill'), { recursive: true });

      writeFileSync(
        join(fakeHome, '.brain', 'skills', 'global-lint', 'SKILL.md'),
        '---\ndescription: Global linter\n---\nRun lint first.\n',
        'utf8',
      );
      writeFileSync(
        join(ws, '.claude', 'skills', 'review-pr', 'SKILL.md'),
        '---\nname: review-pr\ndescription: Thorough PR review\n---\nCheck security and tests.\n',
        'utf8',
      );
      writeFileSync(
        join(ws, '.brain', 'skills', 'huge-skill', 'SKILL.md'),
        'A'.repeat(MAX_SKILL_BYTES + 4_096),
        'utf8',
      );

      const { skills } = listWorkspaceRulesAndSkills(ws, { homeDir: fakeHome });
      expect(skills.map((s) => s.name)).toEqual(['global-lint', 'huge-skill', 'review-pr']);

      const huge = skills.find((s) => s.name === 'huge-skill');
      expect(huge?.truncated).toBe(true);
      expect((huge?.body.length ?? 0) <= MAX_SKILL_BYTES).toBe(true);

      const resolved = resolveSlashSkill('/review-pr check auth module', skills);
      expect(resolved?.skill.name).toBe('review-pr');
      expect(resolved?.args).toBe('check auth module');
      expect(resolved?.cleanedPrompt).toBe('check auth module');

      expect(resolveSlashSkill('/unknown-skill test', skills)).toBeNull();
      expect(listWorkspaceSkills(null, { homeDir: fakeHome }).map((s) => s.name)).toEqual([
        'global-lint',
      ]);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });

  it('atomically saves workspace rules and rejects path traversal or escaping symlinks', () => {
    const temp = mkdtempSync(join(tmpdir(), 'brain-save-rule-'));
    const ws = join(temp, 'ws');
    const outside = join(temp, 'outside');
    mkdirSync(ws, { recursive: true });
    mkdirSync(outside, { recursive: true });

    try {
      expect(slugifyRuleName('Use Named Zod Imports!')).toBe('use-named-zod-imports');

      const saved = saveWorkspaceRule(ws, {
        slug: 'named-zod',
        description: 'Named Zod imports only',
        globs: ['src/**/*.ts', 'desktop/**/*.ts'],
        body: 'Always import named helpers from zod, never `{ z }`.',
      });
      expect(saved.created).toBe(true);
      expect(saved.relPath).toBe('.brain/rules/named-zod.md');

      const raw = readFileSync(saved.filePath, 'utf8');
      expect(raw).toContain('description: "Named Zod imports only"');
      expect(raw).toContain('globs: ["src/**/*.ts", "desktop/**/*.ts"]');
      expect(raw).toContain('alwaysApply: false');

      // Append mode merges cleanly
      const appended = saveWorkspaceRule(ws, {
        slug: 'named-zod',
        body: 'Also avoid any in schemas.',
        append: true,
      });
      expect(appended.created).toBe(false);
      const merged = readFileSync(appended.filePath, 'utf8');
      expect(merged).toContain('Always import named helpers');
      expect(merged).toContain('Also avoid any in schemas.');

      // Reject path traversal & illegal slugs
      expect(() =>
        saveWorkspaceRule(ws, { slug: '../escape', body: 'bad' }),
      ).toThrow(/Invalid rule slug/i);
      expect(() =>
        saveWorkspaceRule(ws, { slug: 'nested/rule', body: 'bad' }),
      ).toThrow(/Invalid rule slug/i);
      expect(() =>
        saveWorkspaceRule(ws, { slug: '.hidden', body: 'bad' }),
      ).toThrow(/Invalid rule slug/i);

      // Reject symlink escaping workspace
      const escapedTarget = join(outside, 'evil.md');
      writeFileSync(escapedTarget, 'outside', 'utf8');
      symlinkSync(escapedTarget, join(ws, '.brain', 'rules', 'symlinked.md'));
      expect(() =>
        saveWorkspaceRule(ws, { slug: 'symlinked', body: 'overwrite attempt' }),
      ).toThrow(/symlink/i);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});

describe('preamble — mode personas, matched rules, and skills', () => {
  it('keeps backward compatibility when optional fields are omitted and injects mode/rules/skill cleanly', () => {
    const legacy = buildWorkerPreamble({
      runId: 'run-1',
      taskId: 't1',
      dispatchId: 'd1',
      title: 'Quick fix',
      spec: 'Fix bug X',
      cliBin: 'brain-orch',
      branchName: null,
    });
    expect(legacy).toContain('Fix bug X');
    expect(legacy).toContain('Permission level: WORKSPACE WRITE');
    expect(legacy).not.toContain('## Workspace Rules');
    expect(legacy).not.toContain('## Active Skill:');

    expect(isReadOnlyWorkerMode('plan')).toBe(true);
    expect(isReadOnlyWorkerMode('architect')).toBe(true);
    expect(isReadOnlyWorkerMode('review')).toBe(true);
    expect(isReadOnlyWorkerMode('code')).toBe(false);
    expect(isReadOnlyWorkerMode('debug')).toBe(false);

    const enhanced = buildWorkerPreamble({
      runId: 'run-2',
      taskId: 't2',
      dispatchId: 'd2',
      title: 'Design auth',
      spec: 'Propose auth flow',
      cliBin: 'brain-orch',
      branchName: 'feat/auth',
      permissionMode: 'workspace-write',
      mode: 'plan',
      isMultiTask: true,
      matchedRules: [
        {
          name: 'security',
          relPath: '.brain/rules/security.md',
          description: 'Auth boundaries',
          body: 'Never log tokens.',
        },
      ],
      skill: {
        name: 'arch-review',
        description: 'Architecture checklist',
        body: 'Include a Mermaid sequence diagram.',
      },
    });

    // Plan mode enforces read-only permission line even if workspace-write was passed
    expect(enhanced).toContain('Permission level: READ-ONLY');
    expect(enhanced).toContain('Mode: PLAN (Read-Only)');
    expect(enhanced).toContain('## Workspace Rules');
    expect(enhanced).toContain('Never log tokens.');
    expect(enhanced).toContain('## Active Skill: /arch-review');
    expect(enhanced).toContain('Include a Mermaid sequence diagram.');
  });
});
