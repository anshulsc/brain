import { randomBytes } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import {
  isCliAgentId,
  isCliPermissionMode,
  type CliAgentId,
} from '../../../shared/ipc/cli.js';
import type {
  OrchCreateRunInput,
  OrchPermissionMode,
  OrchRun,
  OrchTask,
  OrchTaskSpecInput,
  OrchWorktreeMode,
} from '../../../shared/ipc/orchestration.js';

export type SpecArtifactKind = 'requirements' | 'design' | 'tasks';

export const SPEC_ARTIFACT_FILENAMES: Record<SpecArtifactKind, string> = {
  requirements: 'requirements.md',
  design: 'design.md',
  tasks: 'tasks.md',
};

export interface SpecParsedTask {
  key: string;
  title: string;
  completed: boolean;
  deps: string[];
  agentId?: CliAgentId;
  model?: string;
  permissionMode?: OrchPermissionMode;
  files: string[];
  details: string;
  lineIndex: number;
}

export interface SpecTaskStats {
  total: number;
  completed: number;
  pending: number;
}

export interface WorkspaceSpecSummary {
  slug: string;
  title: string;
  dirPath: string;
  relDir: string;
  hasRequirements: boolean;
  hasDesign: boolean;
  hasTasks: boolean;
  taskStats: SpecTaskStats;
  updatedAt: number;
}

export interface WorkspaceSpecDetail extends WorkspaceSpecSummary {
  requirements: string;
  design: string;
  tasks: string;
  parsedTasks: SpecParsedTask[];
}

export interface CreateWorkspaceSpecInput {
  slug: string;
  title: string;
  summary?: string;
  sourceNodeTitle?: string;
  sourceNodeBody?: string;
}

export type SpecDagValidationResult =
  | { valid: true; topologicalOrder: string[] }
  | { valid: false; errors: string[] };

export interface CompileSpecOptions {
  defaultAgentId?: CliAgentId;
  defaultModel?: string;
  defaultPermissionMode?: OrchPermissionMode;
  defaultWorktreeMode?: OrchWorktreeMode;
  includeCompleted?: boolean;
}

export interface CompileSpecDocumentsInput extends CompileSpecOptions {
  slug: string;
  repoPath?: string;
  requirements: string;
  design: string;
  tasksMarkdown: string;
}

export interface MarkSpecTaskResult {
  updated: boolean;
  alreadyMatched: boolean;
  path: string;
}

export interface SyncedSpecTaskResult extends MarkSpecTaskResult {
  taskId: string;
  slug: string;
}

const VALID_SPEC_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const TASK_CHECKBOX_RE = /^(\s*[-*]\s+)\[([ xX])\]\s+(.+)$/;
const TASK_KEY_RE = /^\[([A-Za-z0-9][A-Za-z0-9_-]{0,31})\]\s*(.*)$/;
const DEPS_RE = /\(\s*deps\s*:\s*([^)]*)\)/i;
const AGENT_TAG_RE = /\[\s*agent\s*:\s*([a-zA-Z0-9_-]+)\s*\]/i;
const MODEL_TAG_RE = /\[\s*model\s*:\s*([^\]]+)\]/i;
const MODE_TAG_RE = /\[\s*mode\s*:\s*([a-z-]+)\s*\]/i;
const FILES_RE = /(?:—|--|;)\s*files\s*:\s*(.+)$/i;

/** Converts an arbitrary feature title into a safe `.brain/specs/<slug>` identifier. */
export function slugifySpecName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function assertSafeSpecSlug(rawSlug: string): string {
  const slug = rawSlug.trim();
  if (
    !slug ||
    slug.includes('/') ||
    slug.includes('\\') ||
    slug.includes('..') ||
    slug.includes('\0') ||
    !VALID_SPEC_SLUG_RE.test(slug)
  ) {
    throw new Error(
      `Invalid spec slug "${rawSlug}": use lowercase letters, digits, hyphens, or underscores only.`,
    );
  }
  return slug;
}

function isInsideRealDir(baseReal: string, candidate: string): boolean {
  try {
    const targetReal = realpathSync(candidate);
    return targetReal === baseReal || targetReal.startsWith(`${baseReal}${sep}`);
  } catch {
    return false;
  }
}

function resolveSpecDirs(
  workspacePath: string,
  slug: string,
  create: boolean,
): { wsReal: string; specsRootReal: string; specDir: string } {
  const wsResolved = resolve(workspacePath);
  if (!existsSync(wsResolved) || !statSync(wsResolved).isDirectory()) {
    throw new Error(`Workspace directory does not exist: ${workspacePath}`);
  }
  const wsReal = realpathSync(wsResolved);
  const safeSlug = assertSafeSpecSlug(slug);

  const brainDir = join(wsReal, '.brain');
  const specsRoot = join(brainDir, 'specs');

  if (existsSync(brainDir) && !isInsideRealDir(wsReal, brainDir)) {
    throw new Error('Refusing spec access: .brain escapes workspace jail.');
  }
  if (existsSync(specsRoot) && !isInsideRealDir(wsReal, specsRoot)) {
    throw new Error('Refusing spec access: .brain/specs escapes workspace jail.');
  }

  if (create) {
    mkdirSync(specsRoot, { recursive: true });
  }
  const specsRootReal = existsSync(specsRoot) ? realpathSync(specsRoot) : specsRoot;
  if (existsSync(specsRoot) && !specsRootReal.startsWith(`${wsReal}${sep}`)) {
    throw new Error('Refusing spec access outside workspace jail.');
  }

  const specDir = resolve(specsRootReal, safeSlug);
  if (dirname(specDir) !== specsRootReal || !specDir.startsWith(`${specsRootReal}${sep}`)) {
    throw new Error('Refusing spec access: slug resolves outside .brain/specs/.');
  }
  if (existsSync(specDir)) {
    if (lstatSync(specDir).isSymbolicLink() || !isInsideRealDir(specsRootReal, specDir)) {
      throw new Error('Refusing spec access: spec directory symlink escapes workspace.');
    }
  } else if (create) {
    mkdirSync(specDir, { recursive: true });
  }

  return { wsReal, specsRootReal, specDir };
}

function writeFileAtomic(targetPath: string, content: string, jailDirReal: string): void {
  const resolvedTarget = resolve(targetPath);
  if (!resolvedTarget.startsWith(`${jailDirReal}${sep}`)) {
    throw new Error('Refusing write outside jailed spec directory.');
  }
  if (existsSync(resolvedTarget)) {
    const stat = lstatSync(resolvedTarget);
    if (stat.isSymbolicLink() || !isInsideRealDir(jailDirReal, resolvedTarget)) {
      throw new Error('Refusing to overwrite symlinked spec artifact.');
    }
  }
  const tmpPath = join(
    dirname(resolvedTarget),
    `.spec.${String(process.pid)}.${randomBytes(6).toString('hex')}.tmp`,
  );
  try {
    writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
    renameSync(tmpPath, resolvedTarget);
  } catch (err) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // Best-effort cleanup.
    }
    throw err;
  }
}

export function buildRequirementsTemplate(input: {
  title: string;
  summary?: string;
  sourceNodeTitle?: string;
  sourceNodeBody?: string;
}): string {
  const lines: string[] = [
    `# Requirements — ${input.title.trim()}`,
    '',
    '## Overview',
    input.summary?.trim() || 'Describe the user goal, scope, and non-goals.',
  ];
  if (input.sourceNodeTitle?.trim()) {
    lines.push('', `> Imported from Brain Node: **${input.sourceNodeTitle.trim()}**`);
  }
  if (input.sourceNodeBody?.trim()) {
    lines.push('', '## Source Context', input.sourceNodeBody.trim().slice(0, 4_000));
  }
  lines.push(
    '',
    '## User Stories',
    '- As a user, I want clear end-to-end behavior so that the workflow is reliable and verifiable.',
    '',
    '## Acceptance Criteria (EARS)',
    '- **REQ-1 (Event-driven):** WHEN the user triggers the primary action THE SYSTEM SHALL complete the operation deterministically and reflect the updated state.',
    '- **REQ-2 (Unwanted behavior):** IF invalid or out-of-bounds input is supplied THEN THE SYSTEM SHALL reject it cleanly with an actionable error message.',
    '- **REQ-3 (State-driven):** WHILE an asynchronous operation is in progress THE SYSTEM SHALL keep the interface responsive and allow cancellation.',
    '',
  );
  return lines.join('\n');
}

export function buildDesignTemplate(title: string): string {
  return [
    `# Design — ${title.trim()}`,
    '',
    '## Architecture',
    '```mermaid',
    'flowchart LR',
    '  UI["Renderer Surface"] --> Bridge["Typed IPC / Bridge"]',
    '  Bridge --> Service["Core Service"]',
    '  Service --> Store["Workspace / State"]',
    '```',
    '',
    '## File Boundaries & Contracts',
    '- Shared contracts: list interfaces and validation schemas.',
    '- Core services: list pure modules and I/O boundaries.',
    '- UI surfaces: list components and lazy chunk boundaries.',
    '',
    '## Verification Plan',
    '- Unit tests covering happy path, edge cases, and failure modes.',
    '- Typecheck, lint, and bundle budget checks (`npm run check`).',
    '',
  ].join('\n');
}

export function buildTasksTemplate(title: string, defaultAgentId: CliAgentId = 'claude'): string {
  return [
    `# Tasks — ${title.trim()}`,
    '',
    `- [ ] [T1] Define types, schema, and core domain logic (deps: none) [agent: ${defaultAgentId}] — files: src/core/`,
    `- [ ] [T2] Implement service integration & edge-case tests (deps: T1) [agent: ${defaultAgentId}] — files: desktop/services/`,
    `- [ ] [T3] Build UI surface & verify end-to-end (deps: T2) [agent: ${defaultAgentId}] — files: src/features/`,
    '',
  ].join('\n');
}

function extractHeadingTitle(markdown: string, fallbackSlug: string): string {
  for (const line of markdown.split('\n')) {
    const match = /^#\s+(?:(?:Requirements|Design|Tasks)\s*[—:-]\s*)?(.+)$/i.exec(line.trim());
    if (match?.[1]?.trim()) return match[1].trim();
  }
  return fallbackSlug;
}

/**
 * Deterministically parses `.brain/specs/<slug>/tasks.md` into structured DAG task specs.
 * Supports `- [ ] [T1] Title (deps: T0) [agent: kimi] [model: ...] [mode: read-only] — files: a.ts, b.ts`
 * plus indented continuation lines below each task.
 */
export function parseSpecTasksMarkdown(markdown: string): SpecParsedTask[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const tasks: SpecParsedTask[] = [];
  const reservedKeys = new Set<string>();
  for (const line of lines) {
    const rest = TASK_CHECKBOX_RE.exec(line)?.[3]?.trim();
    const explicitKey = rest ? TASK_KEY_RE.exec(rest)?.[1] : undefined;
    if (explicitKey) reservedKeys.add(explicitKey);
  }
  let autoIndex = 0;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx] ?? '';
    const cbMatch = TASK_CHECKBOX_RE.exec(line);
    if (!cbMatch) {
      // Attach indented continuation lines to the most recent task
      const prev = tasks.at(-1);
      if (prev && (/^\s{2,}\S/.test(line) || /^\t\S/.test(line))) {
        const trimmed = line.trim();
        prev.details = prev.details ? `${prev.details}\n${trimmed}` : trimmed;
      }
      continue;
    }

    const completed = (cbMatch[2] ?? '').toLowerCase() === 'x';
    let rest = (cbMatch[3] ?? '').trim();

    let key: string;
    const keyMatch = TASK_KEY_RE.exec(rest);
    if (keyMatch?.[1]) {
      key = keyMatch[1];
      rest = (keyMatch[2] ?? '').trim();
    } else {
      do {
        autoIndex += 1;
        key = `T${String(autoIndex)}`;
      } while (reservedKeys.has(key));
      reservedKeys.add(key);
    }

    // Extract files suffix first (usually at end of line)
    let files: string[] = [];
    const filesMatch = FILES_RE.exec(rest);
    if (filesMatch?.[1]) {
      files = filesMatch[1]
        .split(',')
        .map((f) => f.trim().replace(/^`|`$/g, ''))
        .filter(Boolean);
      rest = rest.slice(0, filesMatch.index).trim();
    }

    // Extract deps
    let deps: string[] = [];
    const depsMatch = DEPS_RE.exec(rest);
    if (depsMatch?.[1] !== undefined) {
      const rawDeps = depsMatch[1].trim();
      if (rawDeps && rawDeps.toLowerCase() !== 'none' && rawDeps !== '-') {
        deps = Array.from(
          new Set(
            rawDeps
              .split(',')
              .map((d) => d.trim().replace(/^\[|\]$/g, ''))
              .filter(Boolean),
          ),
        );
      }
      rest = `${rest.slice(0, depsMatch.index)} ${rest.slice(depsMatch.index + depsMatch[0].length)}`.trim();
    }

    // Extract optional [agent: ...]
    let agentId: CliAgentId | undefined;
    const agentMatch = AGENT_TAG_RE.exec(rest);
    if (agentMatch?.[1]) {
      const candidate = agentMatch[1].trim().toLowerCase();
      if (isCliAgentId(candidate)) {
        agentId = candidate;
      }
      rest = `${rest.slice(0, agentMatch.index)} ${rest.slice(agentMatch.index + agentMatch[0].length)}`.trim();
    }

    // Extract optional [model: ...]
    let model: string | undefined;
    const modelMatch = MODEL_TAG_RE.exec(rest);
    if (modelMatch?.[1]) {
      const cleanedModel = modelMatch[1].trim();
      if (cleanedModel) model = cleanedModel;
      rest = `${rest.slice(0, modelMatch.index)} ${rest.slice(modelMatch.index + modelMatch[0].length)}`.trim();
    }

    // Extract optional [mode: ...]
    let permissionMode: OrchPermissionMode | undefined;
    const modeMatch = MODE_TAG_RE.exec(rest);
    if (modeMatch?.[1]) {
      const candidateMode = modeMatch[1].trim().toLowerCase();
      if (isCliPermissionMode(candidateMode)) {
        permissionMode = candidateMode;
      }
      rest = `${rest.slice(0, modeMatch.index)} ${rest.slice(modeMatch.index + modeMatch[0].length)}`.trim();
    }

    const title = rest.replace(/\s+/g, ' ').trim() || key;

    tasks.push({
      key,
      title,
      completed,
      deps,
      ...(agentId !== undefined ? { agentId } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(permissionMode !== undefined ? { permissionMode } : {}),
      files,
      details: '',
      lineIndex: idx,
    });
  }

  return tasks;
}

/**
 * Validates that parsed spec tasks form a cycle-free DAG with unique keys and valid dependencies.
 */
export function validateSpecTaskDag(tasks: readonly SpecParsedTask[]): SpecDagValidationResult {
  const errors: string[] = [];
  const byKey = new Map<string, SpecParsedTask>();

  for (const task of tasks) {
    if (byKey.has(task.key)) {
      errors.push(`Duplicate task ID "${task.key}".`);
    } else {
      byKey.set(task.key, task);
    }
  }

  for (const task of tasks) {
    for (const dep of task.deps) {
      if (dep === task.key) {
        errors.push(`Dependency cycle detected: ${task.key} -> ${task.key}.`);
      } else if (!byKey.has(dep)) {
        errors.push(`Task "${task.key}" depends on unknown task "${dep}".`);
      }
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  // Kahn's topological sort for cycle detection + deterministic execution order
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const task of tasks) {
    inDegree.set(task.key, task.deps.length);
    for (const dep of task.deps) {
      const list = dependents.get(dep) ?? [];
      list.push(task.key);
      dependents.set(dep, list);
    }
  }

  const queue: string[] = [];
  for (const task of tasks) {
    if ((inDegree.get(task.key) ?? 0) === 0) queue.push(task.key);
  }

  const order: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) break;
    order.push(current);
    for (const next of dependents.get(current) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }

  if (order.length !== tasks.length) {
    const remaining = new Set(tasks.map((t) => t.key).filter((k) => !order.includes(k)));
    // Trace one concrete cycle path for a clear diagnostic
    const cyclePath: string[] = [];
    const state = new Map<string, 'visiting' | 'visited'>();
    const stack: string[] = [];
    const dfs = (node: string): boolean => {
      state.set(node, 'visiting');
      stack.push(node);
      const task = byKey.get(node);
      for (const dep of task?.deps ?? []) {
        if (!remaining.has(dep)) continue;
        if (state.get(dep) === 'visiting') {
          const startIdx = stack.indexOf(dep);
          cyclePath.push(...stack.slice(startIdx), dep);
          return true;
        }
        if (!state.has(dep) && dfs(dep)) return true;
      }
      stack.pop();
      state.set(node, 'visited');
      return false;
    };
    for (const key of remaining) {
      if (!state.has(key) && dfs(key)) break;
    }
    const detail = cyclePath.length > 0 ? cyclePath.join(' -> ') : Array.from(remaining).join(', ');
    return { valid: false, errors: [`Dependency cycle detected: ${detail}`] };
  }

  return { valid: true, topologicalOrder: order };
}

function summarizeTasks(tasks: readonly SpecParsedTask[]): SpecTaskStats {
  const completed = tasks.filter((t) => t.completed).length;
  return {
    total: tasks.length,
    completed,
    pending: tasks.length - completed,
  };
}

/** Lists all specs stored in `<workspace>/.brain/specs/<slug>/`. */
export function listWorkspaceSpecs(workspacePath: string): WorkspaceSpecSummary[] {
  const wsResolved = resolve(workspacePath);
  if (!existsSync(wsResolved) || !statSync(wsResolved).isDirectory()) return [];
  const wsReal = realpathSync(wsResolved);
  const specsRoot = join(wsReal, '.brain', 'specs');
  if (!existsSync(specsRoot) || !isInsideRealDir(wsReal, specsRoot)) return [];

  let entries: string[];
  try {
    entries = readdirSync(specsRoot).sort();
  } catch {
    return [];
  }

  const summaries: WorkspaceSpecSummary[] = [];
  for (const slug of entries) {
    if (!VALID_SPEC_SLUG_RE.test(slug)) continue;
    const specDir = join(specsRoot, slug);
    try {
      if (lstatSync(specDir).isSymbolicLink() || !statSync(specDir).isDirectory()) continue;
      if (!isInsideRealDir(specsRoot, specDir)) continue;
    } catch {
      continue;
    }
    const detail = readWorkspaceSpec(wsReal, slug);
    if (!detail) continue;
    summaries.push({
      slug: detail.slug,
      title: detail.title,
      dirPath: detail.dirPath,
      relDir: detail.relDir,
      hasRequirements: detail.hasRequirements,
      hasDesign: detail.hasDesign,
      hasTasks: detail.hasTasks,
      taskStats: detail.taskStats,
      updatedAt: detail.updatedAt,
    });
  }
  return summaries.sort((a, b) => b.updatedAt - a.updatedAt || a.slug.localeCompare(b.slug));
}

/** Reads a single spec folder from `<workspace>/.brain/specs/<slug>/`. */
export function readWorkspaceSpec(workspacePath: string, slug: string): WorkspaceSpecDetail | null {
  const { specDir } = resolveSpecDirs(workspacePath, slug, false);
  if (!existsSync(specDir)) return null;
  const specDirReal = realpathSync(specDir);

  const readArtifact = (kind: SpecArtifactKind): { exists: boolean; text: string; mtimeMs: number } => {
    const filePath = join(specDirReal, SPEC_ARTIFACT_FILENAMES[kind]);
    if (!existsSync(filePath) || !isInsideRealDir(specDirReal, filePath)) {
      return { exists: false, text: '', mtimeMs: 0 };
    }
    try {
      if (lstatSync(filePath).isSymbolicLink()) {
        return { exists: false, text: '', mtimeMs: 0 };
      }
      const st = statSync(filePath);
      if (!st.isFile()) return { exists: false, text: '', mtimeMs: 0 };
      return { exists: true, text: readFileSync(filePath, 'utf8'), mtimeMs: st.mtimeMs };
    } catch {
      return { exists: false, text: '', mtimeMs: 0 };
    }
  };

  const req = readArtifact('requirements');
  const des = readArtifact('design');
  const tsk = readArtifact('tasks');
  const parsedTasks = parseSpecTasksMarkdown(tsk.text);
  const title = extractHeadingTitle(req.text || des.text || tsk.text, slug);
  const updatedAt = Math.max(req.mtimeMs, des.mtimeMs, tsk.mtimeMs, statSync(specDirReal).mtimeMs);

  return {
    slug,
    title,
    dirPath: specDirReal,
    relDir: `.brain/specs/${slug}`,
    hasRequirements: req.exists,
    hasDesign: des.exists,
    hasTasks: tsk.exists,
    requirements: req.text,
    design: des.text,
    tasks: tsk.text,
    parsedTasks,
    taskStats: summarizeTasks(parsedTasks),
    updatedAt,
  };
}

/** Creates a new `.brain/specs/<slug>/` folder seeded with EARS starter templates. */
export function createWorkspaceSpec(
  workspacePath: string,
  input: CreateWorkspaceSpecInput,
): WorkspaceSpecDetail {
  const safeSlug = assertSafeSpecSlug(input.slug);
  const existingDir = resolveSpecDirs(workspacePath, safeSlug, false).specDir;
  if (existsSync(existingDir)) throw new Error(`Spec "${safeSlug}" already exists.`);
  const { specDir } = resolveSpecDirs(workspacePath, safeSlug, true);
  const specDirReal = realpathSync(specDir);
  const title = input.title.trim() || safeSlug;

  const requirements = buildRequirementsTemplate({
    title,
    ...(input.summary !== undefined ? { summary: input.summary } : {}),
    ...(input.sourceNodeTitle !== undefined ? { sourceNodeTitle: input.sourceNodeTitle } : {}),
    ...(input.sourceNodeBody !== undefined ? { sourceNodeBody: input.sourceNodeBody } : {}),
  });
  const design = buildDesignTemplate(title);
  const tasks = buildTasksTemplate(title);

  writeFileAtomic(join(specDirReal, SPEC_ARTIFACT_FILENAMES.requirements), requirements, specDirReal);
  writeFileAtomic(join(specDirReal, SPEC_ARTIFACT_FILENAMES.design), design, specDirReal);
  writeFileAtomic(join(specDirReal, SPEC_ARTIFACT_FILENAMES.tasks), tasks, specDirReal);

  const created = readWorkspaceSpec(workspacePath, safeSlug);
  if (!created) {
    throw new Error(`Failed to read created spec "${safeSlug}".`);
  }
  return created;
}

/** Atomically writes one artifact (`requirements.md`, `design.md`, or `tasks.md`) inside a spec folder. */
export function writeSpecArtifact(
  workspacePath: string,
  slug: string,
  artifact: SpecArtifactKind,
  content: string,
): { path: string; updatedAt: number } {
  const safeSlug = assertSafeSpecSlug(slug);
  const { specDir } = resolveSpecDirs(workspacePath, safeSlug, true);
  const specDirReal = realpathSync(specDir);
  const targetPath = join(specDirReal, SPEC_ARTIFACT_FILENAMES[artifact]);
  writeFileAtomic(targetPath, content, specDirReal);
  return { path: targetPath, updatedAt: statSync(targetPath).mtimeMs };
}

/** Deletes a spec folder inside `<workspace>/.brain/specs/<slug>/`. */
export function deleteWorkspaceSpec(workspacePath: string, slug: string): boolean {
  const safeSlug = assertSafeSpecSlug(slug);
  const { specDir } = resolveSpecDirs(workspacePath, safeSlug, false);
  if (!existsSync(specDir)) return false;
  rmSync(specDir, { recursive: true, force: true });
  return true;
}

/**
 * Pure compiler converting spec markdown documents into a cycle-validated `OrchCreateRunInput`.
 */
export function compileSpecDocumentsToRunInput(
  input: CompileSpecDocumentsInput,
): OrchCreateRunInput {
  const safeSlug = assertSafeSpecSlug(input.slug);
  const parsed = parseSpecTasksMarkdown(input.tasksMarkdown);
  if (parsed.length === 0) {
    throw new Error(`Spec "${safeSlug}" has no tasks in tasks.md.`);
  }

  const validation = validateSpecTaskDag(parsed);
  if (!validation.valid) {
    throw new Error(`Invalid spec task DAG for "${safeSlug}": ${validation.errors.join(' ')}`);
  }

  const byKey = new Map(parsed.map((t) => [t.key, t]));
  const ordered = validation.topologicalOrder
    .map((k) => byKey.get(k))
    .filter((t): t is SpecParsedTask => t !== undefined);

  const selected = input.includeCompleted ? ordered : ordered.filter((t) => !t.completed);
  if (selected.length === 0) {
    throw new Error(`Spec "${safeSlug}" has no remaining unchecked tasks to launch.`);
  }

  const selectedKeys = new Set(selected.map((t) => t.key));
  const defaultAgent: CliAgentId = input.defaultAgentId ?? 'claude';
  const defaultPerm: OrchPermissionMode = input.defaultPermissionMode ?? 'workspace-write';
  const defaultWorktree: OrchWorktreeMode =
    input.defaultWorktreeMode ?? (selected.length > 1 ? 'new-branch' : 'current');
  const title = extractHeadingTitle(input.requirements || input.design || input.tasksMarkdown, safeSlug);

  const reqExcerpt = input.requirements.trim().slice(0, 3_000);
  const designExcerpt = input.design.trim().slice(0, 3_000);

  const tasks: OrchTaskSpecInput[] = selected.map((task) => {
    const activeDeps = task.deps.filter((dep) => selectedKeys.has(dep));
    const specParts: string[] = [
      `Spec: \`.brain/specs/${safeSlug}\` | Task Key: \`${task.key}\``,
      `Goal: ${task.title}`,
    ];
    if (task.files.length > 0) {
      specParts.push(`Target files: ${task.files.map((f) => `\`${f}\``).join(', ')}`);
    }
    if (task.details) {
      specParts.push('', '### Task Details', task.details);
    }
    if (reqExcerpt) {
      specParts.push('', '### Requirements Excerpt', reqExcerpt);
    }
    if (designExcerpt) {
      specParts.push('', '### Design Excerpt', designExcerpt);
    }

    const effectiveModel = task.model ?? input.defaultModel;
    return {
      id: task.key,
      title: `[${task.key}] ${task.title}`,
      spec: specParts.join('\n'),
      ...(activeDeps.length > 0 ? { deps: activeDeps } : {}),
      agentId: task.agentId ?? defaultAgent,
      ...(effectiveModel ? { model: effectiveModel } : {}),
      permissionMode: task.permissionMode ?? defaultPerm,
      worktreeMode: defaultWorktree,
    };
  });

  return {
    objective: `Spec: ${title} (.brain/specs/${safeSlug})`,
    ...(input.repoPath ? { repoPath: resolve(input.repoPath) } : {}),
    tasks,
  };
}

/**
 * Loads `.brain/specs/<slug>/` from disk and compiles unchecked `tasks.md` items
 * into a cycle-validated `OrchCreateRunInput`.
 */
export function compileSpecToRunInput(
  workspacePath: string,
  slug: string,
  options?: CompileSpecOptions,
): OrchCreateRunInput {
  const detail = readWorkspaceSpec(workspacePath, slug);
  if (!detail) {
    throw new Error(`Spec "${slug}" not found in workspace.`);
  }
  return compileSpecDocumentsToRunInput({
    slug: detail.slug,
    repoPath: resolve(workspacePath),
    requirements: detail.requirements,
    design: detail.design,
    tasksMarkdown: detail.tasks,
    ...options,
  });
}

/**
 * Syncs completion checkbox `[x]` (or `[ ]` when `completed === false`) for `taskKey`
 * inside `<workspace>/.brain/specs/<slug>/tasks.md` atomically.
 */
export function markSpecTaskCompleted(
  workspacePath: string,
  slug: string,
  taskKey: string,
  completed = true,
): MarkSpecTaskResult {
  const safeSlug = assertSafeSpecSlug(slug);
  const { specDir } = resolveSpecDirs(workspacePath, safeSlug, false);
  if (!existsSync(specDir)) {
    throw new Error(`Spec "${safeSlug}" does not exist.`);
  }
  const specDirReal = realpathSync(specDir);
  const tasksPath = join(specDirReal, SPEC_ARTIFACT_FILENAMES.tasks);
  if (!existsSync(tasksPath) || !isInsideRealDir(specDirReal, tasksPath)) {
    throw new Error(`Spec "${safeSlug}" is missing tasks.md.`);
  }

  const raw = readFileSync(tasksPath, 'utf8');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw.split(/\r?\n/);
  const parsed = parseSpecTasksMarkdown(raw);
  const cleanKey = taskKey.trim().replace(/^\[|\]$/g, '');
  const match = parsed.find((t) => t.key.toLowerCase() === cleanKey.toLowerCase());

  if (!match) {
    return { updated: false, alreadyMatched: false, path: tasksPath };
  }
  if (match.completed === completed) {
    return { updated: false, alreadyMatched: true, path: tasksPath };
  }

  const targetLine = lines[match.lineIndex];
  if (targetLine === undefined) {
    return { updated: false, alreadyMatched: false, path: tasksPath };
  }

  const nextMark = completed ? 'x' : ' ';
  lines[match.lineIndex] = targetLine.replace(/^(\s*[-*]\s+)\[[ xX]\]/, `$1[${nextMark}]`);
  writeFileAtomic(tasksPath, lines.join(eol), specDirReal);

  return { updated: true, alreadyMatched: false, path: tasksPath };
}

/** Synchronizes successful tasks emitted by the spec compiler; non-spec and unfinished tasks are ignored. */
export function syncCompletedSpecTasks(detail: {
  run: Pick<OrchRun, 'repoPath'>;
  tasks: readonly Pick<OrchTask, 'id' | 'spec' | 'status'>[];
}): SyncedSpecTaskResult[] {
  if (!detail.run.repoPath) return [];
  const results: SyncedSpecTaskResult[] = [];
  for (const task of detail.tasks) {
    if (task.status !== 'completed') continue;
    const match = /^Spec: `\.brain\/specs\/([a-z0-9][a-z0-9_-]{0,63})` \| Task Key: `([^`]+)`/m.exec(
      task.spec,
    );
    const slug = match?.[1];
    const taskKey = match?.[2];
    if (!slug || !taskKey) continue;
    results.push({
      taskId: task.id,
      slug,
      ...markSpecTaskCompleted(detail.run.repoPath, slug, taskKey, true),
    });
  }
  return results;
}
