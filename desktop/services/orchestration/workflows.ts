import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { array, boolean, number, object, string, union } from 'zod';

const MAX_WORKFLOWS_PER_FILE = 200;
const PARAM_TOKEN_RE = /\{\{\s*([A-Za-z_][A-Za-z0-9_.-]*)(?:=([^}]*))?\s*\}\}/g;
const PARAM_NAME_RE = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const WORKFLOW_ID_RE = /^[a-z0-9][a-z0-9_-]{0,79}$/;

export type WorkflowScope = 'workspace' | 'global';

export interface WorkflowParamSpec {
  name: string;
  description?: string;
  defaultValue?: string;
  required?: boolean;
}

export interface SavedWorkflow {
  id: string;
  name: string;
  command: string;
  description?: string;
  tags?: string[];
  params: WorkflowParamSpec[];
  scope: WorkflowScope;
  source: string;
}

export interface WorkflowInput {
  id?: string;
  name: string;
  command: string;
  description?: string;
  tags?: string[];
  params?: WorkflowParamSpec[];
}

export interface InterpolateWorkflowOptions {
  /** Wrap substituted parameter values in POSIX single quotes when true. */
  shellEscape?: boolean;
}

export interface InterpolateWorkflowResult {
  command: string;
  missing: string[];
  usedParams: string[];
}

const workflowParamSchema = object({
  name: string().trim().min(1).max(64).regex(PARAM_NAME_RE),
  description: string().trim().max(240).optional(),
  defaultValue: string().max(400).optional(),
  required: boolean().optional(),
});

const workflowEntrySchema = object({
  id: string().trim().min(1).max(80).regex(WORKFLOW_ID_RE).optional(),
  name: string().trim().min(1).max(120),
  command: string()
    .trim()
    .min(1)
    .max(2_000)
    .refine((value) => !value.includes('\0'), 'Command must not contain null bytes'),
  description: string().trim().max(400).optional(),
  tags: array(string().trim().min(1).max(40)).max(12).optional(),
  params: array(workflowParamSchema).max(24).optional(),
});

const workflowsFileSchema = union([
  array(workflowEntrySchema).max(MAX_WORKFLOWS_PER_FILE),
  object({
    version: number().int().min(1).max(10).optional(),
    workflows: array(workflowEntrySchema).max(MAX_WORKFLOWS_PER_FILE),
  }),
]);

interface StoredWorkflowRecord {
  id: string;
  name: string;
  command: string;
  description?: string;
  tags?: string[];
  params?: WorkflowParamSpec[];
}

export function workspaceWorkflowsPath(workspacePath: string): string {
  return join(resolve(workspacePath), '.brain', 'workflows.json');
}

export function globalWorkflowsPath(homeDir?: string): string {
  return join(resolve(homeDir ?? homedir()), '.brain', 'workflows.json');
}

function slugifyWorkflowId(name: string, fallbackIndex: number): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  if (base && WORKFLOW_ID_RE.test(base)) return base;
  return `workflow-${String(fallbackIndex + 1)}`;
}

/** Wraps a string safely in POSIX single quotes for shell interpolation. */
export function shellQuotePosix(value: string): string {
  if (value === '') return "''";
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function sanitizeParamValue(raw: string): string {
  // Strip null bytes and collapse newlines to spaces so parameter substitution cannot inject extra shell lines.
  return raw.split('\0').join('').replace(/[\r\n]+/g, ' ');
}

/**
 * Extracts `{{param}}` and `{{param=default}}` placeholders from a command template,
 * merging metadata from any explicitly declared `WorkflowParamSpec[]`.
 */
export function extractWorkflowParams(
  command: string,
  declaredParams?: readonly WorkflowParamSpec[],
): WorkflowParamSpec[] {
  const declaredByName = new Map<string, WorkflowParamSpec>();
  if (declaredParams) {
    for (const spec of declaredParams) {
      declaredByName.set(spec.name, spec);
    }
  }

  const seen = new Set<string>();
  const result: WorkflowParamSpec[] = [];
  PARAM_TOKEN_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = PARAM_TOKEN_RE.exec(command)) !== null) {
    const name = match[1];
    if (!name || seen.has(name)) continue;
    seen.add(name);

    const inlineDefault = match[2];
    const declared = declaredByName.get(name);
    const defaultValue = declared?.defaultValue ?? inlineDefault;
    const description = declared?.description;
    const required = declared?.required ?? (defaultValue === undefined);

    result.push({
      name,
      ...(description !== undefined ? { description } : {}),
      ...(defaultValue !== undefined ? { defaultValue } : {}),
      required,
    });
  }

  // Include any extra declared params not already discovered in template order.
  if (declaredParams) {
    for (const spec of declaredParams) {
      if (seen.has(spec.name)) continue;
      seen.add(spec.name);
      result.push({
        name: spec.name,
        ...(spec.description !== undefined ? { description: spec.description } : {}),
        ...(spec.defaultValue !== undefined ? { defaultValue: spec.defaultValue } : {}),
        ...(spec.required !== undefined ? { required: spec.required } : {}),
      });
    }
  }

  return result;
}

/**
 * Interpolates `{{param}}` placeholders in a saved workflow command using caller-supplied
 * values and declared/inline defaults. Reports any unresolved required parameters in `missing`.
 */
export function interpolateWorkflowCommand(
  command: string,
  values: Readonly<Record<string, string | undefined>>,
  declaredParams?: readonly WorkflowParamSpec[],
  options: InterpolateWorkflowOptions = {},
): InterpolateWorkflowResult {
  const specs = extractWorkflowParams(command, declaredParams);
  const specByName = new Map<string, WorkflowParamSpec>(specs.map((s) => [s.name, s]));
  const missingSet = new Set<string>();
  const usedSet = new Set<string>();

  PARAM_TOKEN_RE.lastIndex = 0;
  const rendered = command.replace(PARAM_TOKEN_RE, (fullMatch, rawName: string, inlineDefault?: string) => {
    const spec = specByName.get(rawName);
    const supplied = values[rawName];
    const resolved =
      supplied !== undefined && supplied !== ''
        ? supplied
        : (spec?.defaultValue ?? inlineDefault);

    if (resolved === undefined || (resolved === '' && spec?.required !== false && inlineDefault === undefined)) {
      missingSet.add(rawName);
      return fullMatch;
    }

    usedSet.add(rawName);
    const cleaned = sanitizeParamValue(resolved);
    return options.shellEscape ? shellQuotePosix(cleaned) : cleaned;
  });

  return {
    command: rendered,
    missing: Array.from(missingSet),
    usedParams: Array.from(usedSet),
  };
}

function normalizeParsedEntry(
  entry: {
    id?: string | undefined;
    name: string;
    command: string;
    description?: string | undefined;
    tags?: string[] | undefined;
    params?:
      | Array<{
          name: string;
          description?: string | undefined;
          defaultValue?: string | undefined;
          required?: boolean | undefined;
        }>
      | undefined;
  },
  scope: WorkflowScope,
  source: string,
  index: number,
  usedIds: Set<string>,
): SavedWorkflow {
  const baseId = entry.id ?? slugifyWorkflowId(entry.name, index);
  let id = baseId;
  let suffix = 2;
  while (usedIds.has(id)) {
    id = `${baseId.slice(0, 72)}-${String(suffix)}`;
    suffix += 1;
  }
  usedIds.add(id);

  const declaredParams: WorkflowParamSpec[] | undefined = entry.params?.map((p) => ({
    name: p.name,
    ...(p.description !== undefined ? { description: p.description } : {}),
    ...(p.defaultValue !== undefined ? { defaultValue: p.defaultValue } : {}),
    ...(p.required !== undefined ? { required: p.required } : {}),
  }));

  const params = extractWorkflowParams(entry.command, declaredParams);

  return {
    id,
    name: entry.name,
    command: entry.command,
    ...(entry.description !== undefined && entry.description !== '' ? { description: entry.description } : {}),
    ...(entry.tags && entry.tags.length > 0 ? { tags: entry.tags } : {}),
    params,
    scope,
    source,
  };
}

/** Loads and validates workflows from a single JSON file; returns `[]` on missing or malformed files. */
export function loadWorkflowsFromFile(filePath: string, scope: WorkflowScope): SavedWorkflow[] {
  const resolved = resolve(filePath);
  if (!existsSync(resolved)) return [];
  try {
    const raw = readFileSync(resolved, 'utf8');
    const json: unknown = JSON.parse(raw);
    const parsed = workflowsFileSchema.safeParse(json);
    if (!parsed.success) return [];
    const list = Array.isArray(parsed.data) ? parsed.data : parsed.data.workflows;
    const usedIds = new Set<string>();
    return list.map((entry, idx) => normalizeParsedEntry(entry, scope, resolved, idx, usedIds));
  } catch {
    return [];
  }
}

/**
 * Loads workflows from both `.brain/workflows.json` (workspace) and `~/.brain/workflows.json` (global).
 * Workspace workflows appear first and shadow global workflows with the same `id`.
 */
export function loadWorkflows(options: { workspacePath?: string; homeDir?: string } = {}): SavedWorkflow[] {
  const workspaceItems = options.workspacePath
    ? loadWorkflowsFromFile(workspaceWorkflowsPath(options.workspacePath), 'workspace')
    : [];
  const globalItems = loadWorkflowsFromFile(globalWorkflowsPath(options.homeDir), 'global');

  const seenIds = new Set<string>();
  const merged: SavedWorkflow[] = [];
  for (const item of [...workspaceItems, ...globalItems]) {
    if (seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    merged.push(item);
  }
  return merged;
}

function resolveTargetFile(options: {
  scope: WorkflowScope;
  workspacePath?: string;
  homeDir?: string;
}): string {
  if (options.scope === 'workspace') {
    if (!options.workspacePath?.trim()) {
      throw new Error('workspacePath is required to modify workspace workflows.');
    }
    return workspaceWorkflowsPath(options.workspacePath);
  }
  return globalWorkflowsPath(options.homeDir);
}

function toStoredRecord(wf: SavedWorkflow): StoredWorkflowRecord {
  return {
    id: wf.id,
    name: wf.name,
    command: wf.command,
    ...(wf.description !== undefined ? { description: wf.description } : {}),
    ...(wf.tags && wf.tags.length > 0 ? { tags: wf.tags } : {}),
    ...(wf.params.length > 0 ? { params: wf.params } : {}),
  };
}

function writeWorkflowsAtomically(filePath: string, workflows: readonly SavedWorkflow[]): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const payload = `${JSON.stringify(
    {
      version: 1,
      workflows: workflows.map(toStoredRecord),
    },
    null,
    2,
  )}\n`;

  const tmpPath = join(dir, `.workflows-${String(process.pid)}-${randomBytes(6).toString('hex')}.tmp`);
  try {
    writeFileSync(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      /* ignore cleanup errors */
    }
    throw err;
  }
}

/** Validates and atomically upserts a workflow into `.brain/workflows.json` or `~/.brain/workflows.json`. */
export function saveWorkflow(options: {
  scope: WorkflowScope;
  workflow: WorkflowInput;
  workspacePath?: string;
  homeDir?: string;
}): SavedWorkflow {
  const targetFile = resolveTargetFile(options);
  const parsed = workflowEntrySchema.safeParse(options.workflow);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    throw new Error(`Invalid workflow: ${firstIssue?.message ?? 'validation failed'}`);
  }

  const existing = loadWorkflowsFromFile(targetFile, options.scope);
  const explicitId = parsed.data.id;
  const existingIdx = explicitId ? existing.findIndex((item) => item.id === explicitId) : -1;

  const usedIds = new Set(existing.filter((_, idx) => idx !== existingIdx).map((item) => item.id));
  const saved = normalizeParsedEntry(parsed.data, options.scope, targetFile, existing.length, usedIds);

  const next = [...existing];
  if (existingIdx >= 0) {
    next[existingIdx] = saved;
  } else {
    if (next.length >= MAX_WORKFLOWS_PER_FILE) {
      throw new Error(`Maximum of ${String(MAX_WORKFLOWS_PER_FILE)} workflows per file reached.`);
    }
    next.push(saved);
  }

  writeWorkflowsAtomically(targetFile, next);
  return saved;
}

/** Atomically removes a workflow by `id` from `.brain/workflows.json` or `~/.brain/workflows.json`. */
export function deleteWorkflow(options: {
  scope: WorkflowScope;
  id: string;
  workspacePath?: string;
  homeDir?: string;
}): boolean {
  const targetFile = resolveTargetFile(options);
  if (!existsSync(targetFile)) return false;
  const existing = loadWorkflowsFromFile(targetFile, options.scope);
  const filtered = existing.filter((item) => item.id !== options.id);
  if (filtered.length === existing.length) return false;
  writeWorkflowsAtomically(targetFile, filtered);
  return true;
}
