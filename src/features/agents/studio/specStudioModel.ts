import type {
  OrchCreateRunInput,
  OrchPermissionMode,
  OrchTaskSpecInput,
  OrchWorktreeMode,
} from '@/core/desktop/orchestrationBridge';
import type { AgentId } from './agentMeta';

export type SpecStage = 'requirements' | 'design' | 'tasks';

export const SPEC_STAGES: ReadonlyArray<{
  id: SpecStage;
  step: string;
  label: string;
  file: string;
}> = [
  { id: 'requirements', step: '1', label: 'Requirements', file: 'requirements.md' },
  { id: 'design', step: '2', label: 'Design', file: 'design.md' },
  { id: 'tasks', step: '3', label: 'Tasks & Launch', file: 'tasks.md' },
];

export type SpecDocuments = Record<SpecStage, string>;

export interface SpecTaskPreview {
  key: string;
  title: string;
  completed: boolean;
  deps: string[];
  agentId?: AgentId;
  model?: string;
  permissionMode?: OrchPermissionMode;
  files: string[];
  details: string;
}

export interface SpecDagPreview {
  tasks: SpecTaskPreview[];
  pendingTasks: SpecTaskPreview[];
  errors: string[];
}

export interface CompileSpecStudioInput {
  slug: string;
  repoPath: string;
  documents: SpecDocuments;
  defaultAgentId: AgentId;
  defaultModel?: string;
  defaultPermissionMode?: OrchPermissionMode;
  defaultWorktreeMode?: OrchWorktreeMode;
}

const AGENT_IDS: readonly AgentId[] = [
  'kimi',
  'claude',
  'antigravity',
  'codex',
  'gemini',
  'opencode',
];
const PERMISSION_MODES: readonly OrchPermissionMode[] = [
  'read-only',
  'ask',
  'workspace-write',
  'full-access',
];
const CHECKBOX_RE = /^\s*[-*]\s+\[([ xX])\]\s+(.+)$/;
const TASK_KEY_RE = /^\[([A-Za-z0-9][A-Za-z0-9_-]{0,31})\]\s*(.*)$/;
const VALID_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function isAgentId(value: string): value is AgentId {
  return AGENT_IDS.some((id) => id === value);
}

function isPermissionMode(value: string): value is OrchPermissionMode {
  return PERMISSION_MODES.some((mode) => mode === value);
}

export function emptySpecDocuments(): SpecDocuments {
  return { requirements: '', design: '', tasks: '' };
}

export function slugifySpecTitle(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

export function buildSpecStarter(
  stage: SpecStage,
  title: string,
  defaultAgent: AgentId,
  sourceContext?: string,
): string {
  if (stage === 'requirements') {
    return [
      `# Requirements — ${title}`,
      '',
      '## Overview',
      sourceContext?.trim() || 'Define scope, constraints, and non-goals.',
      '',
      '## User Stories',
      '- As a user, I want clear end-to-end behavior so that the workflow is reliable and verifiable.',
      '',
      '## Acceptance Criteria (EARS)',
      '- **REQ-1:** WHEN the user triggers the workflow THE SYSTEM SHALL produce deterministic, verified results.',
      '- **REQ-2:** IF invalid input is provided THEN THE SYSTEM SHALL fail cleanly with an actionable message.',
      '',
    ].join('\n');
  }
  if (stage === 'design') {
    return [
      `# Design — ${title}`,
      '',
      '## Architecture',
      '```mermaid',
      'flowchart LR',
      '  UI["Studio Pane"] --> Service["Core Service"] --> Store["Workspace"]',
      '```',
      '',
      '## Contracts & Boundaries',
      '- Shared types, service modules, and verification commands.',
      '',
    ].join('\n');
  }
  return [
    `# Tasks — ${title}`,
    '',
    `- [ ] [T1] Define types and pure logic (deps: none) [agent: ${defaultAgent}] — files: src/core/`,
    `- [ ] [T2] Implement service & unit tests (deps: T1) [agent: ${defaultAgent}] — files: desktop/services/`,
    `- [ ] [T3] Wire UI surface & run checks (deps: T2) [agent: ${defaultAgent}] — files: src/features/`,
    '',
  ].join('\n');
}

export function parseSpecDagPreview(markdown: string): SpecDagPreview {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const tasks: SpecTaskPreview[] = [];
  const reservedKeys = new Set<string>();
  for (const line of lines) {
    const rest = CHECKBOX_RE.exec(line)?.[2]?.trim();
    const explicitKey = rest ? TASK_KEY_RE.exec(rest)?.[1] : undefined;
    if (explicitKey) reservedKeys.add(explicitKey);
  }
  let autoIndex = 0;

  for (const line of lines) {
    const checkbox = CHECKBOX_RE.exec(line);
    if (!checkbox) {
      const previous = tasks.at(-1);
      if (previous && (/^\s{2,}\S/.test(line) || /^\t\S/.test(line))) {
        const detail = line.trim();
        previous.details = previous.details ? `${previous.details}\n${detail}` : detail;
      }
      continue;
    }

    let rest = (checkbox[2] ?? '').trim();
    const explicitKey = TASK_KEY_RE.exec(rest);
    let key: string;
    if (explicitKey?.[1]) {
      key = explicitKey[1];
      rest = (explicitKey[2] ?? '').trim();
    } else {
      do {
        autoIndex += 1;
        key = `T${String(autoIndex)}`;
      } while (reservedKeys.has(key));
      reservedKeys.add(key);
    }

    let files: string[] = [];
    const filesMatch = /(?:—|--|;)\s*files\s*:\s*(.+)$/i.exec(rest);
    if (filesMatch?.[1]) {
      files = filesMatch[1]
        .split(',')
        .map((file) => file.trim().replace(/^`|`$/g, ''))
        .filter(Boolean);
      rest = rest.slice(0, filesMatch.index).trim();
    }

    let deps: string[] = [];
    const depsMatch = /\(\s*deps\s*:\s*([^)]*)\)/i.exec(rest);
    if (depsMatch?.[1] !== undefined) {
      const rawDeps = depsMatch[1].trim();
      if (rawDeps && rawDeps.toLowerCase() !== 'none' && rawDeps !== '-') {
        deps = Array.from(
          new Set(
            rawDeps
              .split(',')
              .map((dependency) => dependency.trim().replace(/^\[|\]$/g, ''))
              .filter(Boolean),
          ),
        );
      }
      rest = `${rest.slice(0, depsMatch.index)} ${rest.slice(depsMatch.index + depsMatch[0].length)}`.trim();
    }

    let agentId: AgentId | undefined;
    const agentMatch = /\[\s*agent\s*:\s*([a-zA-Z0-9_-]+)\s*\]/i.exec(rest);
    if (agentMatch?.[1]) {
      const candidate = agentMatch[1].toLowerCase();
      if (isAgentId(candidate)) agentId = candidate;
      rest = `${rest.slice(0, agentMatch.index)} ${rest.slice(agentMatch.index + agentMatch[0].length)}`.trim();
    }

    let model: string | undefined;
    const modelMatch = /\[\s*model\s*:\s*([^\]]+)\]/i.exec(rest);
    if (modelMatch?.[1]) {
      model = modelMatch[1].trim() || undefined;
      rest = `${rest.slice(0, modelMatch.index)} ${rest.slice(modelMatch.index + modelMatch[0].length)}`.trim();
    }

    let permissionMode: OrchPermissionMode | undefined;
    const modeMatch = /\[\s*mode\s*:\s*([a-z-]+)\s*\]/i.exec(rest);
    if (modeMatch?.[1]) {
      const candidate = modeMatch[1].toLowerCase();
      if (isPermissionMode(candidate)) permissionMode = candidate;
      rest = `${rest.slice(0, modeMatch.index)} ${rest.slice(modeMatch.index + modeMatch[0].length)}`.trim();
    }

    tasks.push({
      key,
      title: rest.replace(/\s+/g, ' ').trim() || key,
      completed: (checkbox[1] ?? '').toLowerCase() === 'x',
      deps,
      ...(agentId ? { agentId } : {}),
      ...(model ? { model } : {}),
      ...(permissionMode ? { permissionMode } : {}),
      files,
      details: '',
    });
  }

  const errors: string[] = [];
  const byKey = new Map<string, SpecTaskPreview>();
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const task of tasks) {
    if (byKey.has(task.key)) errors.push(`Duplicate task ID "${task.key}".`);
    else byKey.set(task.key, task);
    inDegree.set(task.key, task.deps.length);
    for (const dependency of task.deps) {
      if (dependency === task.key) errors.push(`Dependency cycle detected: ${task.key} -> ${task.key}.`);
      else if (!tasks.some((candidate) => candidate.key === dependency)) {
        errors.push(`Task "${task.key}" depends on unknown task "${dependency}".`);
      }
      const next = dependents.get(dependency) ?? [];
      next.push(task.key);
      dependents.set(dependency, next);
    }
  }

  const queue = tasks.filter((task) => (inDegree.get(task.key) ?? 0) === 0).map((task) => task.key);
  const ordered: SpecTaskPreview[] = [];
  while (queue.length > 0) {
    const key = queue.shift();
    if (!key) break;
    const task = byKey.get(key);
    if (task) ordered.push(task);
    for (const next of dependents.get(key) ?? []) {
      const degree = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, degree);
      if (degree === 0) queue.push(next);
    }
  }
  if (ordered.length !== tasks.length && !errors.some((error) => /cycle/i.test(error))) {
    errors.push('Dependency cycle detected in tasks.md.');
  }
  const orderedTasks = errors.length === 0 ? ordered : tasks;
  return {
    tasks: orderedTasks,
    pendingTasks: orderedTasks.filter((task) => !task.completed),
    errors,
  };
}

function documentTitle(documents: SpecDocuments, slug: string): string {
  for (const line of (documents.requirements || documents.design || documents.tasks).split('\n')) {
    const match = /^#\s+(?:(?:Requirements|Design|Tasks)\s*[—:-]\s*)?(.+)$/i.exec(line.trim());
    if (match?.[1]?.trim()) return match[1].trim();
  }
  return slug;
}

export function compileSpecStudioRun(input: CompileSpecStudioInput): OrchCreateRunInput {
  if (!VALID_SLUG_RE.test(input.slug)) throw new Error('Invalid spec slug.');
  const preview = parseSpecDagPreview(input.documents.tasks);
  if (preview.tasks.length === 0) throw new Error('Add at least one task before launching.');
  if (preview.errors.length > 0) throw new Error(preview.errors.join(' '));
  if (preview.pendingTasks.length === 0) throw new Error('All spec tasks are already complete.');

  const pendingKeys = new Set(preview.pendingTasks.map((task) => task.key));
  const requirements = input.documents.requirements.trim().slice(0, 3_000);
  const design = input.documents.design.trim().slice(0, 3_000);
  const tasks: OrchTaskSpecInput[] = preview.pendingTasks.map((task) => {
    const deps = task.deps.filter((dependency) => pendingKeys.has(dependency));
    const model = task.model ?? input.defaultModel;
    return {
      id: task.key,
      title: `[${task.key}] ${task.title}`,
      spec: [
        `Spec: \`.brain/specs/${input.slug}\` | Task Key: \`${task.key}\``,
        `Goal: ${task.title}`,
        ...(task.files.length > 0
          ? [`Target files: ${task.files.map((file) => `\`${file}\``).join(', ')}`]
          : []),
        ...(task.details ? ['', '### Task Details', task.details] : []),
        ...(requirements ? ['', '### Requirements Excerpt', requirements] : []),
        ...(design ? ['', '### Design Excerpt', design] : []),
      ].join('\n'),
      ...(deps.length > 0 ? { deps } : {}),
      agentId: task.agentId ?? input.defaultAgentId,
      ...(model ? { model } : {}),
      permissionMode: task.permissionMode ?? input.defaultPermissionMode ?? 'workspace-write',
      worktreeMode:
        input.defaultWorktreeMode ?? (preview.pendingTasks.length > 1 ? 'new-branch' : 'current'),
    };
  });
  return {
    objective: `Spec: ${documentTitle(input.documents, input.slug)} (.brain/specs/${input.slug})`,
    repoPath: input.repoPath,
    tasks,
  };
}

export function buildSpecDraftPrompt(input: {
  slug: string;
  stage: SpecStage;
  agentId: AgentId;
  documents: SpecDocuments;
}): string {
  const stageMeta = SPEC_STAGES.find((candidate) => candidate.id === input.stage);
  if (!stageMeta) throw new Error('Unknown spec stage.');
  const instruction =
    input.stage === 'requirements'
      ? 'Use clear User Stories and EARS acceptance criteria (`WHEN ... THE SYSTEM SHALL ...`).'
      : input.stage === 'design'
        ? 'Include a Mermaid diagram, explicit file boundaries, IPC/data contracts, and a verification plan grounded in requirements.md.'
        : `Output a cycle-free checklist using \`- [ ] [T1] Title (deps: none) [agent: ${input.agentId}] — files: ...\`. Keep completed tasks checked and preserve their IDs.`;
  return [
    `Draft or refine \`.brain/specs/${input.slug}/${stageMeta.file}\` in read-only planning mode.`,
    instruction,
    'Return the complete replacement Markdown artifact only. Do not edit workspace files.',
    '',
    'Current Requirements:',
    input.documents.requirements.slice(0, 3_000) || '(empty)',
    ...(input.stage !== 'requirements'
      ? ['', 'Current Design:', input.documents.design.slice(0, 3_000) || '(empty)']
      : []),
    ...(input.stage === 'tasks'
      ? ['', 'Current Tasks:', input.documents.tasks.slice(0, 3_000) || '(empty)']
      : []),
  ].join('\n');
}
