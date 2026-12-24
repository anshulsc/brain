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
import { homedir } from 'node:os';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';

export const MAX_RULE_BYTES = 16_384;
export const MAX_SKILL_BYTES = 16_384;
export const DEFAULT_MAX_INJECTED_RULES_CHARS = 32_768;

export type RuleSource = 'workspace-brain' | 'workspace-cursor' | 'global';
export type SkillSource = 'workspace-brain' | 'workspace-claude' | 'global';

export interface ScopedRule {
  id: string;
  slug: string;
  name: string;
  description: string;
  globs: string[];
  alwaysApply: boolean;
  body: string;
  source: RuleSource;
  filePath: string;
  relPath: string;
  truncated: boolean;
}

export interface WorkspaceSkill {
  id: string;
  name: string;
  description: string;
  body: string;
  source: SkillSource;
  filePath: string;
  relPath: string;
  truncated: boolean;
}

export interface WorkspaceRulesAndSkills {
  rules: ScopedRule[];
  skills: WorkspaceSkill[];
}

export interface SaveWorkspaceRuleInput {
  slug: string;
  description?: string;
  globs?: readonly string[];
  alwaysApply?: boolean;
  body: string;
  append?: boolean;
}

export interface SavedWorkspaceRule {
  slug: string;
  filePath: string;
  relPath: string;
  created: boolean;
}

export interface RulesAndSkillsOptions {
  homeDir?: string;
}

interface ParsedFrontmatter {
  meta: Record<string, string | boolean | string[]>;
  body: string;
}

const VALID_RULE_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

function unquoteScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseInlineArray(raw: string): string[] {
  const inner = raw.slice(1, -1).trim();
  if (!inner) return [];
  const items: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === undefined) continue;
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ',') {
      const cleaned = unquoteScalar(current);
      if (cleaned) items.push(cleaned);
      current = '';
      continue;
    }
    current += ch;
  }
  const last = unquoteScalar(current);
  if (last) items.push(last);
  return items;
}

/**
 * Tiny zero-dep YAML-like frontmatter parser supporting scalars (`description`),
 * booleans (`alwaysApply`), inline arrays (`globs: ["src/**", "shared/**"]`),
 * comma-separated glob strings, and YAML block lists (`- pattern`).
 */
export function parseFrontmatter(raw: string): ParsedFrontmatter {
  const normalized = raw.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n') && normalized !== '---') {
    return { meta: {}, body: normalized.trim() };
  }
  const lines = normalized.split('\n');
  let closingIdx = -1;
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line !== undefined && line.trim() === '---') {
      closingIdx = i;
      break;
    }
  }
  if (closingIdx === -1) {
    return { meta: {}, body: normalized.trim() };
  }

  const meta: Record<string, string | boolean | string[]> = {};
  let activeListKey: string | null = null;

  for (let i = 1; i < closingIdx; i += 1) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (activeListKey && /^\s+-\s+/.test(line)) {
      const val = unquoteScalar(trimmed.slice(1).trim());
      if (val) {
        const current = meta[activeListKey];
        if (Array.isArray(current)) {
          current.push(val);
        } else {
          meta[activeListKey] = [val];
        }
      }
      continue;
    }

    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) {
      activeListKey = null;
      continue;
    }
    const key = line.slice(0, colonIdx).trim();
    const rest = line.slice(colonIdx + 1).trim();
    if (!key) continue;

    if (!rest) {
      meta[key] = [];
      activeListKey = key;
      continue;
    }

    activeListKey = null;
    if (rest.startsWith('[') && rest.endsWith(']')) {
      meta[key] = parseInlineArray(rest);
      continue;
    }
    if (rest === 'true' || rest === 'True' || rest === 'TRUE') {
      meta[key] = true;
      continue;
    }
    if (rest === 'false' || rest === 'False' || rest === 'FALSE') {
      meta[key] = false;
      continue;
    }
    meta[key] = unquoteScalar(rest);
  }

  const body = lines.slice(closingIdx + 1).join('\n').trim();
  return { meta, body };
}

function normalizePosixPath(input: string): string {
  return input
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+/g, '/')
    .replace(/\/$/, '');
}

/**
 * Lightweight zero-dep glob matcher supporting `*`, `**`, `?`, and simple `[...]` classes.
 * Paths are normalized to POSIX forward slashes without leading `./`.
 */
export function matchGlob(pattern: string, targetPath: string): boolean {
  const normPattern = normalizePosixPath(pattern);
  const normTarget = normalizePosixPath(targetPath);
  if (!normPattern || !normTarget) return false;
  if (normPattern === '**' || normPattern === '**/*') return true;

  let regexStr = '^';
  let i = 0;
  while (i < normPattern.length) {
    const ch = normPattern[i];
    if (ch === undefined) break;

    if (ch === '*') {
      const next = normPattern[i + 1];
      if (next === '*') {
        // Consume consecutive `*`
        while (normPattern[i + 1] === '*') i += 1;
        if (normPattern[i + 1] === '/') {
          // `**/` matches zero or more directories
          regexStr += '(?:.*/)?';
          i += 2;
        } else {
          regexStr += '.*';
          i += 1;
        }
        continue;
      }
      regexStr += '[^/]*';
      i += 1;
      continue;
    }

    if (ch === '?') {
      regexStr += '[^/]';
      i += 1;
      continue;
    }

    if (ch === '[') {
      const closeIdx = normPattern.indexOf(']', i + 1);
      if (closeIdx > i + 1) {
        let cls = normPattern.slice(i + 1, closeIdx);
        if (cls.startsWith('!')) cls = `^${cls.slice(1)}`;
        // Disallow `/` inside character class for predictable path-segment matching
        regexStr += `[${cls.replace(/\\/g, '\\\\')}]`;
        i = closeIdx + 1;
        continue;
      }
    }

    if (/[.+^${}()|\\]/.test(ch)) {
      regexStr += `\\${ch}`;
    } else {
      regexStr += ch;
    }
    i += 1;
  }
  regexStr += '$';

  try {
    return new RegExp(regexStr).test(normTarget);
  } catch {
    return false;
  }
}

function readCappedUtf8(filePath: string, maxBytes: number): { text: string; truncated: boolean } | null {
  try {
    const stats = statSync(filePath);
    if (!stats.isFile()) return null;
    const raw = readFileSync(filePath);
    if (raw.byteLength > maxBytes) {
      return {
        text: raw.subarray(0, maxBytes).toString('utf8'),
        truncated: true,
      };
    }
    return { text: raw.toString('utf8'), truncated: false };
  } catch {
    return null;
  }
}

function extractGlobs(raw: string | boolean | string[] | undefined): string[] {
  if (Array.isArray(raw)) {
    return raw.map((g) => normalizePosixPath(g)).filter(Boolean);
  }
  if (typeof raw === 'string') {
    return raw
      .split(',')
      .map((g) => normalizePosixPath(unquoteScalar(g)))
      .filter(Boolean);
  }
  return [];
}

function firstMeaningfulLine(markdown: string): string {
  for (const line of markdown.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('```')) continue;
    return trimmed.slice(0, 140);
  }
  return '';
}

function isPathInsideBase(baseReal: string, candidatePath: string): boolean {
  try {
    const realCandidate = realpathSync(candidatePath);
    return realCandidate === baseReal || realCandidate.startsWith(`${baseReal}${sep}`);
  } catch {
    return false;
  }
}

function scanRuleDirectory(params: {
  dirPath: string;
  allowedExt: '.md' | '.mdc';
  source: RuleSource;
  baseRealPath: string;
  relRoot: string;
}): ScopedRule[] {
  if (!existsSync(params.dirPath)) return [];
  if (!isPathInsideBase(params.baseRealPath, params.dirPath)) return [];

  let entries: string[];
  try {
    entries = readdirSync(params.dirPath).sort();
  } catch {
    return [];
  }

  const out: ScopedRule[] = [];
  for (const entry of entries) {
    if (entry.startsWith('.')) continue;
    if (extname(entry).toLowerCase() !== params.allowedExt) continue;
    const fullPath = join(params.dirPath, entry);
    if (!isPathInsideBase(params.baseRealPath, fullPath)) continue;

    const loaded = readCappedUtf8(fullPath, MAX_RULE_BYTES);
    if (!loaded) continue;

    const { meta, body } = parseFrontmatter(loaded.text);
    if (!body) continue;

    const slug = basename(entry, extname(entry));
    const globs = extractGlobs(meta.globs);
    const explicitAlways = typeof meta.alwaysApply === 'boolean' ? meta.alwaysApply : undefined;
    const alwaysApply = explicitAlways ?? globs.length === 0;
    const description =
      typeof meta.description === 'string' && meta.description.trim()
        ? meta.description.trim()
        : firstMeaningfulLine(body);
    const name =
      typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : slug;

    const relPath =
      params.source === 'global'
        ? `~/.brain/rules/${entry}`
        : normalizePosixPath(relative(params.relRoot, fullPath));

    out.push({
      id: `${params.source}:${slug}`,
      slug,
      name,
      description,
      globs,
      alwaysApply,
      body,
      source: params.source,
      filePath: fullPath,
      relPath,
      truncated: loaded.truncated,
    });
  }
  return out;
}

/**
 * Discovers scoped workspace rules from `.brain/rules/*.md`, `.cursor/rules/*.mdc`
 * (read-only compatibility), and global `~/.brain/rules/*.md`.
 * Workspace rules override global rules sharing the same slug.
 */
export function listWorkspaceRules(
  workspacePath: string | null,
  options?: RulesAndSkillsOptions,
): ScopedRule[] {
  const home = resolve(options?.homeDir ?? homedir());
  const bySlug = new Map<string, ScopedRule>();

  // Lowest priority first: global rules
  if (existsSync(home)) {
    const homeReal = realpathSync(home);
    const globalRules = scanRuleDirectory({
      dirPath: join(homeReal, '.brain', 'rules'),
      allowedExt: '.md',
      source: 'global',
      baseRealPath: homeReal,
      relRoot: homeReal,
    });
    for (const rule of globalRules) {
      bySlug.set(rule.slug.toLowerCase(), rule);
    }
  }

  if (workspacePath && existsSync(workspacePath)) {
    const wsReal = realpathSync(resolve(workspacePath));

    // Read-only compatibility: `.cursor/rules/*.mdc`
    const cursorRules = scanRuleDirectory({
      dirPath: join(wsReal, '.cursor', 'rules'),
      allowedExt: '.mdc',
      source: 'workspace-cursor',
      baseRealPath: wsReal,
      relRoot: wsReal,
    });
    for (const rule of cursorRules) {
      bySlug.set(rule.slug.toLowerCase(), rule);
    }

    // Highest priority: `.brain/rules/*.md`
    const brainRules = scanRuleDirectory({
      dirPath: join(wsReal, '.brain', 'rules'),
      allowedExt: '.md',
      source: 'workspace-brain',
      baseRealPath: wsReal,
      relRoot: wsReal,
    });
    for (const rule of brainRules) {
      bySlug.set(rule.slug.toLowerCase(), rule);
    }
  }

  return Array.from(bySlug.values()).sort((a, b) => a.slug.localeCompare(b.slug));
}

/** Extracts `#file:<path>` references and explicit relative file paths from a prompt. */
export function extractReferencedPaths(prompt: string): string[] {
  const found = new Set<string>();
  const chipRe = /#file:([^\s,;`'")\]]+)/g;
  let match: RegExpExecArray | null = chipRe.exec(prompt);
  while (match !== null) {
    const p = match[1];
    if (p) found.add(normalizePosixPath(p));
    match = chipRe.exec(prompt);
  }
  return Array.from(found);
}

/**
 * Filters scoped rules to those matching either `alwaysApply: true` or at least one glob
 * against `targetPaths`, bounded to `maxTotalChars` to protect the worker context window.
 */
export function matchWorkspaceRules(
  rules: readonly ScopedRule[],
  targetPaths: readonly string[],
  options?: { maxTotalChars?: number },
): ScopedRule[] {
  const maxChars = options?.maxTotalChars ?? DEFAULT_MAX_INJECTED_RULES_CHARS;
  const normalizedTargets = targetPaths.map(normalizePosixPath).filter(Boolean);

  const matched: ScopedRule[] = [];
  let usedChars = 0;

  for (const rule of rules) {
    const isMatch =
      rule.alwaysApply ||
      (rule.globs.length > 0 &&
        normalizedTargets.some((target) =>
          rule.globs.some((glob) => matchGlob(glob, target)),
        ));
    if (!isMatch) continue;
    if (usedChars + rule.body.length > maxChars && matched.length > 0) break;
    matched.push(rule);
    usedChars += rule.body.length;
  }
  return matched;
}

function scanSkillDirectory(params: {
  dirPath: string;
  source: SkillSource;
  baseRealPath: string;
  relRoot: string;
}): WorkspaceSkill[] {
  if (!existsSync(params.dirPath)) return [];
  if (!isPathInsideBase(params.baseRealPath, params.dirPath)) return [];

  let entries: string[];
  try {
    entries = readdirSync(params.dirPath).sort();
  } catch {
    return [];
  }

  const out: WorkspaceSkill[] = [];
  for (const dirName of entries) {
    if (dirName.startsWith('.')) continue;
    const skillDir = join(params.dirPath, dirName);
    try {
      if (!lstatSync(skillDir).isDirectory() && !statSync(skillDir).isDirectory()) continue;
    } catch {
      continue;
    }
    const skillFile = join(skillDir, 'SKILL.md');
    if (!existsSync(skillFile)) continue;
    if (!isPathInsideBase(params.baseRealPath, skillFile)) continue;

    const loaded = readCappedUtf8(skillFile, MAX_SKILL_BYTES);
    if (!loaded) continue;

    const { meta, body } = parseFrontmatter(loaded.text);
    const trimmedBody = body.slice(0, MAX_SKILL_BYTES);
    if (!trimmedBody) continue;

    const rawName =
      typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : dirName;
    const name = rawName.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || dirName;
    const description =
      typeof meta.description === 'string' && meta.description.trim()
        ? meta.description.trim()
        : firstMeaningfulLine(trimmedBody);
    const relPath =
      params.source === 'global'
        ? `~/.brain/skills/${dirName}/SKILL.md`
        : normalizePosixPath(relative(params.relRoot, skillFile));

    out.push({
      id: `${params.source}:${name}`,
      name,
      description,
      body: trimmedBody,
      source: params.source,
      filePath: skillFile,
      relPath,
      truncated: loaded.truncated || body.length > MAX_SKILL_BYTES,
    });
  }

  return out;
}

/**
 * Discovers reusable skills from `.brain/skills/<name>/SKILL.md`,
 * `.claude/skills/<name>/SKILL.md`, and `~/.brain/skills/<name>/SKILL.md` (16 KB cap).
 * Precedence: workspace `.brain/skills` > workspace `.claude/skills` > global `~/.brain/skills`.
 */
export function listWorkspaceSkills(
  workspacePath: string | null,
  options?: RulesAndSkillsOptions,
): WorkspaceSkill[] {
  const home = resolve(options?.homeDir ?? homedir());
  const byName = new Map<string, WorkspaceSkill>();

  if (existsSync(home)) {
    const homeReal = realpathSync(home);
    for (const skill of scanSkillDirectory({
      dirPath: join(homeReal, '.brain', 'skills'),
      source: 'global',
      baseRealPath: homeReal,
      relRoot: homeReal,
    })) {
      byName.set(skill.name, skill);
    }
  }

  if (workspacePath && existsSync(workspacePath)) {
    const wsReal = realpathSync(resolve(workspacePath));
    for (const skill of scanSkillDirectory({
      dirPath: join(wsReal, '.claude', 'skills'),
      source: 'workspace-claude',
      baseRealPath: wsReal,
      relRoot: wsReal,
    })) {
      byName.set(skill.name, skill);
    }
    for (const skill of scanSkillDirectory({
      dirPath: join(wsReal, '.brain', 'skills'),
      source: 'workspace-brain',
      baseRealPath: wsReal,
      relRoot: wsReal,
    })) {
      byName.set(skill.name, skill);
    }
  }

  return Array.from(byName.values()).sort((a, b) => a.name.localeCompare(b.name));
}

export function listWorkspaceRulesAndSkills(
  workspacePath: string | null,
  options?: RulesAndSkillsOptions,
): WorkspaceRulesAndSkills {
  return {
    rules: listWorkspaceRules(workspacePath, options),
    skills: listWorkspaceSkills(workspacePath, options),
  };
}

/**
 * Resolves a leading `/skill-name [args]` invocation against available skills.
 */
export function resolveSlashSkill(
  prompt: string,
  skills: readonly WorkspaceSkill[],
): { skill: WorkspaceSkill; args: string; cleanedPrompt: string } | null {
  const trimmed = prompt.trim();
  const match = /^\/([a-zA-Z0-9][a-zA-Z0-9_-]{0,63})(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!match?.[1]) return null;
  const requested = match[1].toLowerCase();
  const skill = skills.find((s) => s.name.toLowerCase() === requested);
  if (!skill) return null;
  const args = (match[2] ?? '').trim();
  const cleanedPrompt = args || `Apply skill /${skill.name} to the current task.`;
  return { skill, args, cleanedPrompt };
}

/** Converts a human-entered rule name into a safe rule filename slug. */
export function slugifyRuleName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function assertSafeRuleSlug(rawSlug: string): string {
  const slug = rawSlug.trim();
  if (
    !slug ||
    slug.includes('/') ||
    slug.includes('\\') ||
    slug.includes('..') ||
    slug.includes('\0') ||
    !VALID_RULE_SLUG_RE.test(slug)
  ) {
    throw new Error(`Invalid rule slug "${rawSlug}": use alphanumeric characters, hyphens, or underscores only.`);
  }
  return slug.toLowerCase();
}

function serializeRuleMarkdown(params: {
  description: string;
  globs: readonly string[];
  alwaysApply: boolean;
  body: string;
}): string {
  const frontmatter: string[] = ['---'];
  if (params.description) {
    frontmatter.push(`description: ${JSON.stringify(params.description)}`);
  }
  if (params.globs.length > 0) {
    frontmatter.push(`globs: [${params.globs.map((g) => JSON.stringify(g)).join(', ')}]`);
  }
  frontmatter.push(`alwaysApply: ${params.alwaysApply ? 'true' : 'false'}`);
  frontmatter.push('---', '');
  return `${frontmatter.join('\n')}${params.body.trim()}\n`;
}

/**
 * Atomically creates or updates `<workspace>/.brain/rules/<slug>.md` inside a strict
 * workspace path jail (rejecting traversal, invalid slugs, and escaping symlinks).
 */
export function saveWorkspaceRule(
  workspacePath: string,
  input: SaveWorkspaceRuleInput,
): SavedWorkspaceRule {
  const wsResolved = resolve(workspacePath);
  if (!existsSync(wsResolved) || !statSync(wsResolved).isDirectory()) {
    throw new Error(`Workspace directory does not exist: ${workspacePath}`);
  }
  const wsReal = realpathSync(wsResolved);
  const slug = assertSafeRuleSlug(input.slug);
  const body = input.body.trim();
  if (!body) {
    throw new Error('Rule body cannot be empty.');
  }

  const brainDir = join(wsReal, '.brain');
  const rulesDir = join(brainDir, 'rules');

  // Guard against pre-existing symlinks escaping the workspace before creating directories.
  if (existsSync(brainDir) && !isPathInsideBase(wsReal, brainDir)) {
    throw new Error('Refusing to write rule: .brain directory escapes workspace.');
  }
  if (existsSync(rulesDir) && !isPathInsideBase(wsReal, rulesDir)) {
    throw new Error('Refusing to write rule: .brain/rules directory escapes workspace.');
  }

  mkdirSync(rulesDir, { recursive: true });
  const rulesDirReal = realpathSync(rulesDir);
  if (!rulesDirReal.startsWith(`${wsReal}${sep}`)) {
    throw new Error('Refusing to write rule outside workspace jail.');
  }

  const targetPath = resolve(rulesDirReal, `${slug}.md`);
  if (dirname(targetPath) !== rulesDirReal || !targetPath.startsWith(`${rulesDirReal}${sep}`)) {
    throw new Error('Refusing to write rule outside .brain/rules/.');
  }
  if (existsSync(targetPath)) {
    const stat = lstatSync(targetPath);
    if (stat.isSymbolicLink() || !isPathInsideBase(rulesDirReal, targetPath)) {
      throw new Error('Refusing to overwrite symlinked or escaped rule file.');
    }
  }

  const normalizedGlobs = (input.globs ?? []).map(normalizePosixPath).filter(Boolean);
  const existed = existsSync(targetPath);
  let finalDescription = (input.description ?? '').trim();
  let finalGlobs = normalizedGlobs;
  let finalAlwaysApply = input.alwaysApply ?? normalizedGlobs.length === 0;
  let finalBody = body;

  if (existed && input.append) {
    const existingRaw = readFileSync(targetPath, 'utf8');
    const parsed = parseFrontmatter(existingRaw);
    const existingGlobs = extractGlobs(parsed.meta.globs);
    if (!finalDescription && typeof parsed.meta.description === 'string') {
      finalDescription = parsed.meta.description;
    }
    if (finalGlobs.length === 0 && existingGlobs.length > 0) {
      finalGlobs = existingGlobs;
    }
    if (input.alwaysApply === undefined && typeof parsed.meta.alwaysApply === 'boolean') {
      finalAlwaysApply = parsed.meta.alwaysApply;
    }
    finalBody = parsed.body ? `${parsed.body}\n\n${body}` : body;
  }

  const content = serializeRuleMarkdown({
    description: finalDescription,
    globs: finalGlobs,
    alwaysApply: finalAlwaysApply,
    body: finalBody,
  });

  const tmpPath = join(
    rulesDirReal,
    `.${slug}.${String(process.pid)}.${randomBytes(6).toString('hex')}.tmp`,
  );
  try {
    writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
    renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // Best-effort temp cleanup.
    }
    throw err;
  }

  return {
    slug,
    filePath: targetPath,
    relPath: `.brain/rules/${slug}.md`,
    created: !existed,
  };
}
