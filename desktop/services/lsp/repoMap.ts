import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, extname, join, posix, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';

const runFile = promisify(execFile);

const MAX_INDEX_FILE_BYTES = 512 * 1024;
const MAX_INDEXED_FILES = 10_000;
const PAGERANK_ITERATIONS = 15;
const PAGERANK_DAMPING = 0.85;
const DEFAULT_TOKEN_BUDGET = 2_000;
const CHARS_PER_TOKEN = 4;

const DEFAULT_IGNORE_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'dist-electron',
  'build',
  '.venv',
  'venv',
  '.next',
  '.nuxt',
  'target',
  'coverage',
  '.cache',
  '__pycache__',
  '.turbo',
  '.parcel-cache',
  '.svelte-kit',
  'release',
]);

export type RepoLanguage = 'typescript' | 'javascript' | 'python' | 'go' | 'rust' | 'swift' | 'other';

export type RepoSymbolKind =
  | 'class'
  | 'interface'
  | 'type'
  | 'function'
  | 'method'
  | 'struct'
  | 'enum'
  | 'trait'
  | 'protocol'
  | 'const';

export interface RepoSymbol {
  name: string;
  kind: RepoSymbolKind;
  line: number;
  signature: string;
  exported: boolean;
}

export interface ExtractedFileStructure {
  language: RepoLanguage;
  symbols: RepoSymbol[];
  imports: string[];
}

export interface RepoIndexSummary {
  rootPath: string;
  rootHash: string;
  totalFiles: number;
  indexedFiles: number;
  skippedFiles: number;
  rehashedUnchanged: number;
  removedFiles: number;
  dirCount: number;
  durationMs: number;
}

export interface RankedRepoFile {
  path: string;
  score: number;
  symbolCount: number;
  symbols: RepoSymbol[];
}

export interface RepoMapOptions {
  /** Files currently focused (open editor tabs, `#file` chips, git-modified files). */
  focusFiles?: readonly string[];
  /** Strict upper bound on rendered output tokens (1 token ≈ 4 chars). Default 2000. */
  maxTokens?: number;
  /** Re-index workspace before computing PageRank (default true). */
  refresh?: boolean;
}

export interface RepoMapResult {
  rootHash: string;
  tokenBudget: number;
  estimatedTokens: number;
  totalFiles: number;
  includedFiles: number;
  markdown: string;
  rankedFiles: RankedRepoFile[];
}

export interface RepoFileGraphNode {
  relPath: string;
  symbols: RepoSymbol[];
  imports: string[];
}

interface StoredFileRow extends RepoFileGraphNode {
  sha256: string;
  mtimeMs: number;
  size: number;
}

interface TypeScriptNode {
  name?: { text: string };
  modifiers?: readonly unknown[];
  declarationList?: { declarations: readonly TypeScriptNode[] };
  members?: readonly TypeScriptNode[];
  getStart(source: TypeScriptSourceFile): number;
  getText(source: TypeScriptSourceFile): string;
}

interface TypeScriptSourceFile {
  statements: readonly TypeScriptNode[];
  getLineAndCharacterOfPosition(position: number): { line: number };
}

interface TypeScriptCompiler {
  SyntaxKind: { ExportKeyword: number; PrivateKeyword: number };
  ScriptTarget: { Latest: number };
  ScriptKind: { TS: number; TSX: number; JS: number; JSX: number };
  createSourceFile(
    fileName: string,
    sourceText: string,
    languageVersion: number,
    setParentNodes?: boolean,
    scriptKind?: number,
  ): TypeScriptSourceFile;
  isClassDeclaration(node: TypeScriptNode): boolean;
  isInterfaceDeclaration(node: TypeScriptNode): boolean;
  isTypeAliasDeclaration(node: TypeScriptNode): boolean;
  isFunctionDeclaration(node: TypeScriptNode): boolean;
  isMethodDeclaration(node: TypeScriptNode): boolean;
  isVariableStatement(node: TypeScriptNode): boolean;
  isArrowFunction(node: unknown): boolean;
  isFunctionExpression(node: unknown): boolean;
  hasSyntacticModifier(node: TypeScriptNode, kind: number): boolean;
}

function loadWorkspaceTypeScript(rootPath: string): TypeScriptCompiler | null {
  try {
    const loaded: unknown = createRequire(join(rootPath, 'package.json'))('typescript');
    if (typeof loaded !== 'object' || loaded === null) return null;
    const candidate = loaded as Partial<TypeScriptCompiler>;
    return typeof candidate.createSourceFile === 'function' &&
      typeof candidate.isClassDeclaration === 'function' &&
      candidate.SyntaxKind !== undefined
      ? (loaded as TypeScriptCompiler)
      : null;
  } catch {
    return null;
  }
}

interface GitIgnoreRule {
  baseDir: string;
  negated: boolean;
  dirOnly: boolean;
  anchored: boolean;
  regex: RegExp;
}

const LANGUAGE_BY_EXT: Readonly<Record<string, RepoLanguage>> = {
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.py': 'python',
  '.go': 'go',
  '.rs': 'rust',
  '.swift': 'swift',
};

export function detectRepoLanguage(relPath: string): RepoLanguage {
  const ext = extname(relPath).toLowerCase();
  return LANGUAGE_BY_EXT[ext] ?? 'other';
}

function sha256Hex(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

function toPosixPath(p: string): string {
  return sep === '/' ? p : p.split(sep).join('/');
}

function normalizeRelPath(p: string): string {
  return toPosixPath(p).replace(/^\.\/+/, '').replace(/^\/+/, '').replace(/\/+$/, '');
}

function asStr(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asNum(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : Number(value ?? 0);
}

function parseJsonArray<T>(raw: unknown): T[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function escapeRegexChar(ch: string): string {
  return ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function globSegmentToRegex(pattern: string): RegExp {
  let out = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i] ?? '';
    const next = pattern[i + 1] ?? '';
    if (ch === '*' && next === '*') {
      if (pattern[i + 2] === '/') {
        out += '(?:.*/)?';
        i += 2;
      } else {
        out += '.*';
        i += 1;
      }
    } else if (ch === '*') {
      out += '[^/]*';
    } else if (ch === '?') {
      out += '[^/]';
    } else {
      out += escapeRegexChar(ch);
    }
  }
  return new RegExp(`^${out}$`);
}

function parseGitIgnoreFile(baseDir: string, content: string): GitIgnoreRule[] {
  const rules: GitIgnoreRule[] = [];
  for (const rawLine of content.split('\n')) {
    const trimmed = rawLine.replace(/\r$/, '').trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const negated = trimmed.startsWith('!');
    let body = negated ? trimmed.slice(1) : trimmed;
    if (!body) continue;
    const dirOnly = body.endsWith('/');
    if (dirOnly) body = body.slice(0, -1);
    const anchored = body.startsWith('/') || body.includes('/');
    if (body.startsWith('/')) body = body.slice(1);
    if (!body) continue;
    rules.push({
      baseDir,
      negated,
      dirOnly,
      anchored,
      regex: globSegmentToRegex(body),
    });
  }
  return rules;
}

function isIgnoredByRules(relPath: string, isDir: boolean, rules: readonly GitIgnoreRule[]): boolean {
  let ignored = false;
  for (const rule of rules) {
    if (rule.dirOnly && !isDir) continue;
    let candidate = relPath;
    if (rule.baseDir) {
      if (!relPath.startsWith(`${rule.baseDir}/`)) continue;
      candidate = relPath.slice(rule.baseDir.length + 1);
    }
    const matched = rule.anchored
      ? rule.regex.test(candidate)
      : rule.regex.test(candidate) || rule.regex.test(posix.basename(candidate));
    if (matched) ignored = !rule.negated;
  }
  return ignored;
}

async function listWorkspaceFilesRespectingGitIgnore(root: string): Promise<string[]> {
  if (existsSync(join(root, '.git'))) {
    try {
      const { stdout } = await runFile(
        'git',
        ['-C', root, 'ls-files', '--cached', '--others', '--exclude-standard', '-z'],
        { timeout: 12_000, maxBuffer: 16 * 1024 * 1024 },
      );
      const files = stdout
        .split('\0')
        .map((entry) => normalizeRelPath(entry))
        .filter((entry) => entry.length > 0 && !entry.startsWith('.git/'))
        .slice(0, MAX_INDEXED_FILES);
      files.sort();
      return files;
    } catch {
      // Fall back to pure-Node walker honoring `.gitignore`.
    }
  }

  const files: string[] = [];
  const walk = (absDir: string, relDir: string, inheritedRules: readonly GitIgnoreRule[]): void => {
    if (files.length >= MAX_INDEXED_FILES) return;
    let rules = inheritedRules;
    const gitIgnorePath = join(absDir, '.gitignore');
    if (existsSync(gitIgnorePath)) {
      try {
        const parsed = parseGitIgnoreFile(relDir, readFileSync(gitIgnorePath, 'utf8'));
        if (parsed.length > 0) rules = [...inheritedRules, ...parsed];
      } catch {
        /* ignore unreadable .gitignore */
      }
    }

    let entries;
    try {
      entries = readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (files.length >= MAX_INDEXED_FILES) return;
      if (entry.isSymbolicLink()) continue;
      if (entry.name === '.git' || entry.name === '.DS_Store') continue;
      if (entry.isDirectory() && DEFAULT_IGNORE_DIRS.has(entry.name)) continue;

      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (isIgnoredByRules(rel, entry.isDirectory(), rules)) continue;

      if (entry.isDirectory()) {
        walk(join(absDir, entry.name), rel, rules);
      } else if (entry.isFile()) {
        files.push(rel);
      }
    }
  };

  walk(root, '', []);
  files.sort();
  return files;
}

function readTextFileBounded(absPath: string, size: number): Buffer | null {
  if (size > MAX_INDEX_FILE_BYTES) return null;
  if (size === 0) return Buffer.alloc(0);
  const buf = Buffer.allocUnsafe(size);
  const fd = openSync(absPath, 'r');
  let bytesRead: number;
  try {
    bytesRead = readSync(fd, buf, 0, size, 0);
  } finally {
    closeSync(fd);
  }
  const slice = buf.subarray(0, bytesRead);
  const probeLen = Math.min(slice.length, 4_096);
  for (let i = 0; i < probeLen; i += 1) {
    if (slice[i] === 0) return null;
  }
  return slice;
}

function compactSignature(line: string): string {
  return line.trim().replace(/\s+/g, ' ').replace(/\{$/, '').trim().slice(0, 140);
}

function extractTsJsStructure(content: string): { symbols: RepoSymbol[]; imports: string[] } {
  const symbols: RepoSymbol[] = [];
  const imports = new Set<string>();
  const lines = content.split('\n');
  let inBlockComment = false;
  let inClassBraceDepth = -1;
  let braceDepth = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i] ?? '';
    const lineNum = i + 1;
    let trimmed = raw.trim();

    if (inBlockComment) {
      const endIdx = trimmed.indexOf('*/');
      if (endIdx === -1) continue;
      trimmed = trimmed.slice(endIdx + 2).trim();
      inBlockComment = false;
    }
    if (trimmed.startsWith('/*')) {
      const endIdx = trimmed.indexOf('*/', 2);
      if (endIdx === -1) {
        inBlockComment = true;
        continue;
      }
      trimmed = trimmed.slice(endIdx + 2).trim();
    }
    if (!trimmed || trimmed.startsWith('//')) continue;

    // Imports / re-exports / require
    const fromMatch = /(?:^|\s)from\s+['"]([^'"]+)['"]/.exec(trimmed);
    if (fromMatch?.[1]) imports.add(fromMatch[1]);
    const sideEffectImport = /^import\s+['"]([^'"]+)['"]/.exec(trimmed);
    if (sideEffectImport?.[1]) imports.add(sideEffectImport[1]);
    const requireMatch = /\brequire\(\s*['"]([^'"]+)['"]\s*\)/.exec(trimmed);
    if (requireMatch?.[1]) imports.add(requireMatch[1]);

    // Exported & top-level declarations
    const classMatch = /^(export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/.exec(trimmed);
    if (classMatch?.[2]) {
      symbols.push({
        name: classMatch[2],
        kind: 'class',
        line: lineNum,
        signature: compactSignature(trimmed),
        exported: Boolean(classMatch[1]),
      });
      inClassBraceDepth = braceDepth + 1;
    } else {
      const ifaceMatch = /^(export\s+)?interface\s+([A-Za-z_$][\w$]*)/.exec(trimmed);
      if (ifaceMatch?.[2]) {
        symbols.push({
          name: ifaceMatch[2],
          kind: 'interface',
          line: lineNum,
          signature: compactSignature(trimmed),
          exported: Boolean(ifaceMatch[1]),
        });
      } else {
        const typeMatch = /^(export\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:<[^>]+>)?\s*=/.exec(trimmed);
        if (typeMatch?.[2]) {
          symbols.push({
            name: typeMatch[2],
            kind: 'type',
            line: lineNum,
            signature: compactSignature(trimmed),
            exported: Boolean(typeMatch[1]),
          });
        } else {
          const fnMatch =
            /^(export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*(?:<[^>]+>)?\s*\(/.exec(
              trimmed,
            );
          if (fnMatch?.[2]) {
            symbols.push({
              name: fnMatch[2],
              kind: 'function',
              line: lineNum,
              signature: compactSignature(trimmed),
              exported: Boolean(fnMatch[1]),
            });
          } else {
            const constMatch =
              /^(export\s+)const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\(|[A-Za-z_$][\w$]*\s*=>|function\b|{)/.exec(
                trimmed,
              );
            if (constMatch?.[2]) {
              const isFn = /=>|\bfunction\b/.test(trimmed);
              symbols.push({
                name: constMatch[2],
                kind: isFn ? 'function' : 'const',
                line: lineNum,
                signature: compactSignature(trimmed),
                exported: true,
              });
            } else if (inClassBraceDepth > 0 && braceDepth === inClassBraceDepth) {
              const methodMatch =
                /^(?:public\s+|protected\s+|private\s+|readonly\s+|static\s+|override\s+|async\s+|get\s+|set\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]+>)?\s*\([^)]*\)/.exec(
                  trimmed,
                );
              const name = methodMatch?.[1];
              if (
                name &&
                name !== 'constructor' &&
                name !== 'if' &&
                name !== 'for' &&
                name !== 'while' &&
                name !== 'switch' &&
                name !== 'catch' &&
                name !== 'return' &&
                !trimmed.startsWith('private ')
              ) {
                symbols.push({
                  name,
                  kind: 'method',
                  line: lineNum,
                  signature: compactSignature(trimmed),
                  exported: true,
                });
              }
            }
          }
        }
      }
    }

    for (const ch of trimmed) {
      if (ch === '{') braceDepth += 1;
      else if (ch === '}') {
        braceDepth = Math.max(0, braceDepth - 1);
        if (braceDepth < inClassBraceDepth) inClassBraceDepth = -1;
      }
    }
  }

  return { symbols, imports: [...imports] };
}

function extractTypeScriptAstStructure(
  compiler: TypeScriptCompiler,
  relPath: string,
  content: string,
  imports: string[],
): { symbols: RepoSymbol[]; imports: string[] } {
  const lower = relPath.toLowerCase();
  const scriptKind = lower.endsWith('.tsx') || lower.endsWith('.jsx')
    ? lower.endsWith('.tsx')
      ? compiler.ScriptKind.TSX
      : compiler.ScriptKind.JSX
    : /\.[cm]?js$/.test(lower)
      ? compiler.ScriptKind.JS
      : compiler.ScriptKind.TS;
  const source = compiler.createSourceFile(
    relPath,
    content,
    compiler.ScriptTarget.Latest,
    true,
    scriptKind,
  );
  const symbols: RepoSymbol[] = [];
  const exported = (node: TypeScriptNode): boolean =>
    compiler.hasSyntacticModifier(node, compiler.SyntaxKind.ExportKeyword);
  const addSymbol = (
    node: TypeScriptNode,
    kind: RepoSymbolKind,
    isExported: boolean,
    includePrivate = false,
  ): void => {
    const name = node.name?.text;
    if (!name) return;
    if (!includePrivate && compiler.hasSyntacticModifier(node, compiler.SyntaxKind.PrivateKeyword)) return;
    const start = node.getStart(source);
    symbols.push({
      name,
      kind,
      line: source.getLineAndCharacterOfPosition(start).line + 1,
      signature: compactSignature(node.getText(source)),
      exported: isExported,
    });
  };

  for (const statement of source.statements) {
    const isExported = exported(statement);
    if (compiler.isClassDeclaration(statement)) {
      addSymbol(statement, 'class', isExported);
      for (const member of statement.members ?? []) {
        if (compiler.isMethodDeclaration(member)) addSymbol(member, 'method', true);
      }
    } else if (compiler.isInterfaceDeclaration(statement)) {
      addSymbol(statement, 'interface', isExported, true);
    } else if (compiler.isTypeAliasDeclaration(statement)) {
      addSymbol(statement, 'type', isExported, true);
    } else if (compiler.isFunctionDeclaration(statement)) {
      addSymbol(statement, 'function', isExported);
    } else if (compiler.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList?.declarations ?? []) {
        const value = declaration as TypeScriptNode & { initializer?: unknown };
        const isFunction =
          compiler.isArrowFunction(value.initializer) || compiler.isFunctionExpression(value.initializer);
        addSymbol(declaration, isFunction ? 'function' : 'const', isExported);
      }
    }
  }
  return { symbols, imports };
}

function extractPythonStructure(content: string): { symbols: RepoSymbol[]; imports: string[] } {
  const symbols: RepoSymbol[] = [];
  const imports = new Set<string>();
  const lines = content.split('\n');

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i] ?? '';
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;
    const lineNum = i + 1;

    const fromImport = /^from\s+([.\w]+)\s+import\b/.exec(trimmed);
    if (fromImport?.[1]) {
      imports.add(fromImport[1]);
      continue;
    }
    const bareImport = /^import\s+([\w.,\s]+)/.exec(trimmed);
    if (bareImport?.[1]) {
      for (const part of bareImport[1].split(',')) {
        const mod = part.trim().split(/\s+/)[0];
        if (mod) imports.add(mod);
      }
      continue;
    }

    const classMatch = /^class\s+([A-Za-z_]\w*)/.exec(trimmed);
    if (classMatch?.[1]) {
      symbols.push({
        name: classMatch[1],
        kind: 'class',
        line: lineNum,
        signature: compactSignature(trimmed),
        exported: !classMatch[1].startsWith('_'),
      });
      continue;
    }

    const defMatch = /^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/.exec(trimmed);
    if (defMatch?.[1]) {
      const name = defMatch[1];
      symbols.push({
        name,
        kind: indent > 0 ? 'method' : 'function',
        line: lineNum,
        signature: compactSignature(trimmed),
        exported: !name.startsWith('_'),
      });
    }
  }

  return { symbols, imports: [...imports] };
}

function extractGoStructure(content: string): { symbols: RepoSymbol[]; imports: string[] } {
  const symbols: RepoSymbol[] = [];
  const imports = new Set<string>();
  const lines = content.split('\n');
  let inImportBlock = false;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = (lines[i] ?? '').trim();
    if (!trimmed || trimmed.startsWith('//')) continue;
    const lineNum = i + 1;

    if (inImportBlock) {
      if (trimmed.startsWith(')')) {
        inImportBlock = false;
        continue;
      }
      const quoted = /"([^"]+)"/.exec(trimmed);
      if (quoted?.[1]) imports.add(quoted[1]);
      continue;
    }

    if (/^import\s*\($/.test(trimmed)) {
      inImportBlock = true;
      continue;
    }
    const singleImport = /^import\s+(?:[A-Za-z_.]\w*\s+)?"([^"]+)"/.exec(trimmed);
    if (singleImport?.[1]) {
      imports.add(singleImport[1]);
      continue;
    }

    const methodMatch = /^func\s*\([^)]+\)\s*([A-Za-z_]\w*)\s*\(/.exec(trimmed);
    if (methodMatch?.[1]) {
      symbols.push({
        name: methodMatch[1],
        kind: 'method',
        line: lineNum,
        signature: compactSignature(trimmed),
        exported: /^[A-Z]/.test(methodMatch[1]),
      });
      continue;
    }

    const funcMatch = /^func\s+([A-Za-z_]\w*)\s*(?:\[[^\]]+\])?\s*\(/.exec(trimmed);
    if (funcMatch?.[1]) {
      symbols.push({
        name: funcMatch[1],
        kind: 'function',
        line: lineNum,
        signature: compactSignature(trimmed),
        exported: /^[A-Z]/.test(funcMatch[1]),
      });
      continue;
    }

    const typeMatch = /^type\s+([A-Za-z_]\w*)\s+(struct|interface)\b/.exec(trimmed);
    if (typeMatch?.[1] && typeMatch[2]) {
      symbols.push({
        name: typeMatch[1],
        kind: typeMatch[2] === 'struct' ? 'struct' : 'interface',
        line: lineNum,
        signature: compactSignature(trimmed),
        exported: /^[A-Z]/.test(typeMatch[1]),
      });
    }
  }

  return { symbols, imports: [...imports] };
}

function extractRustStructure(content: string): { symbols: RepoSymbol[]; imports: string[] } {
  const symbols: RepoSymbol[] = [];
  const imports = new Set<string>();
  const lines = content.split('\n');
  let braceDepth = 0;
  let implBraceDepth = -1;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = (lines[i] ?? '').trim();
    if (!trimmed || trimmed.startsWith('//')) continue;
    const lineNum = i + 1;
    if (/^impl(?:\s|<)/.test(trimmed) && trimmed.includes('{')) implBraceDepth = braceDepth + 1;

    const useMatch = /^(?:pub\s+)?use\s+([^;]+);/.exec(trimmed);
    const modMatch = /^(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_]\w*)\s*;/.exec(trimmed);
    const fnMatch = /^(pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)/.exec(trimmed);
    const itemMatch =
      /^(pub(?:\([^)]*\))?\s+)?(struct|enum|trait)\s+([A-Za-z_]\w*)/.exec(trimmed);
    if (useMatch?.[1]) {
      imports.add(useMatch[1].trim());
    } else if (modMatch?.[1]) {
      imports.add(`mod::${modMatch[1]}`);
    } else if (fnMatch?.[2]) {
      symbols.push({
        name: fnMatch[2],
        kind: implBraceDepth > 0 && braceDepth === implBraceDepth ? 'method' : 'function',
        line: lineNum,
        signature: compactSignature(trimmed),
        exported: Boolean(fnMatch[1]),
      });
    } else if (itemMatch?.[2] && itemMatch[3]) {
      const kind: RepoSymbolKind =
        itemMatch[2] === 'struct' ? 'struct' : itemMatch[2] === 'enum' ? 'enum' : 'trait';
      symbols.push({
        name: itemMatch[3],
        kind,
        line: lineNum,
        signature: compactSignature(trimmed),
        exported: Boolean(itemMatch[1]),
      });
    }
    for (const ch of trimmed) {
      if (ch === '{') braceDepth += 1;
      else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
    }
    if (braceDepth < implBraceDepth) implBraceDepth = -1;
  }

  return { symbols, imports: [...imports] };
}

function extractSwiftStructure(content: string): { symbols: RepoSymbol[]; imports: string[] } {
  const symbols: RepoSymbol[] = [];
  const imports = new Set<string>();
  const lines = content.split('\n');
  let braceDepth = 0;
  let typeBraceDepth = -1;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = (lines[i] ?? '').trim();
    if (!trimmed || trimmed.startsWith('//')) continue;
    const lineNum = i + 1;

    const importMatch = /^import\s+(?:[A-Za-z_]\w*\s+)?([A-Za-z_]\w*)/.exec(trimmed);
    if (importMatch?.[1]) {
      imports.add(importMatch[1]);
      continue;
    }

    const declMatch =
      /^(?:(open|public|internal|fileprivate|private)\s+)?(?:(?:final|indirect)\s+)*(class|struct|enum|protocol|actor)\s+([A-Za-z_]\w*)/.exec(
        trimmed,
      );
    if (declMatch?.[2] && declMatch[3]) {
      const access = declMatch[1] ?? 'internal';
      const rawKind = declMatch[2];
      const kind: RepoSymbolKind =
        rawKind === 'struct'
          ? 'struct'
          : rawKind === 'enum'
            ? 'enum'
            : rawKind === 'protocol'
              ? 'protocol'
              : 'class';
      symbols.push({
        name: declMatch[3],
        kind,
        line: lineNum,
        signature: compactSignature(trimmed),
        exported: access !== 'private' && access !== 'fileprivate',
      });
      if (trimmed.includes('{')) typeBraceDepth = braceDepth + 1;
    }

    const fnMatch =
      /^(?:(open|public|internal|fileprivate|private)\s+)?(?:static\s+|class\s+|mutating\s+|override\s+)?func\s+([A-Za-z_]\w*)/.exec(
        trimmed,
      );
    if (fnMatch?.[2]) {
      const access = fnMatch[1] ?? 'internal';
      symbols.push({
        name: fnMatch[2],
        kind: typeBraceDepth > 0 && braceDepth === typeBraceDepth ? 'method' : 'function',
        line: lineNum,
        signature: compactSignature(trimmed),
        exported: access !== 'private' && access !== 'fileprivate',
      });
    }
    for (const ch of trimmed) {
      if (ch === '{') braceDepth += 1;
      else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
    }
    if (braceDepth < typeBraceDepth) typeBraceDepth = -1;
  }

  return { symbols, imports: [...imports] };
}

/** Extracts structural symbols and import specifiers from TS/JS, Python, Go, Rust, and Swift source files. */
export function extractFileStructure(relPath: string, content: string): ExtractedFileStructure {
  const language = detectRepoLanguage(relPath);
  switch (language) {
    case 'typescript':
    case 'javascript':
      return { language, ...extractTsJsStructure(content) };
    case 'python':
      return { language, ...extractPythonStructure(content) };
    case 'go':
      return { language, ...extractGoStructure(content) };
    case 'rust':
      return { language, ...extractRustStructure(content) };
    case 'swift':
      return { language, ...extractSwiftStructure(content) };
    default:
      return { language, symbols: [], imports: [] };
  }
}

function resolveImportTargets(
  sourceRelPath: string,
  specifier: string,
  allFiles: ReadonlySet<string>,
  byStem: ReadonlyMap<string, readonly string[]>,
): string[] {
  const sourceDir = posix.dirname(sourceRelPath);
  const candidates: string[] = [];

  if (detectRepoLanguage(sourceRelPath) === 'python' && specifier.startsWith('.')) {
    const level = /^\.+/.exec(specifier)?.[0].length ?? 1;
    let packageDir = sourceDir;
    for (let i = 1; i < level; i += 1) packageDir = posix.dirname(packageDir);
    if (packageDir === '.') packageDir = '';
    const moduleName = specifier.slice(level).replace(/\./g, '/');
    const base = moduleName ? posix.join(packageDir, moduleName) : packageDir;
    candidates.push(`${base}.py`, `${base}/__init__.py`);
  } else if (specifier.startsWith('.')) {
    const base = posix.normalize(sourceDir === '.' ? specifier : posix.join(sourceDir, specifier));
    const stripped = base.replace(/\.(?:[cm]?js|jsx|[cm]?ts|tsx)$/i, '');
    const exts = ['', '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.py', '.rs', '.go', '.swift'];
    for (const ext of exts) {
      candidates.push(`${base}${ext}`);
      if (stripped !== base) candidates.push(`${stripped}${ext}`);
    }
    for (const indexFile of ['index.ts', 'index.tsx', 'index.js', 'index.mjs', '__init__.py', 'mod.rs']) {
      candidates.push(`${base}/${indexFile}`);
      if (stripped !== base) candidates.push(`${stripped}/${indexFile}`);
    }
  } else if (specifier.startsWith('@/') || specifier.startsWith('~/')) {
    const sub = specifier.slice(2);
    const stripped = sub.replace(/\.(?:[cm]?js|jsx|[cm]?ts|tsx)$/i, '');
    for (const prefix of ['src/', '']) {
      for (const ext of ['', '.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx', '/index.js']) {
        candidates.push(`${prefix}${sub}${ext}`);
        if (stripped !== sub) candidates.push(`${prefix}${stripped}${ext}`);
      }
    }
  } else if (specifier.startsWith('mod::')) {
    const modName = specifier.slice('mod::'.length);
    const prefix = sourceDir === '.' ? '' : `${sourceDir}/`;
    candidates.push(`${prefix}${modName}.rs`, `${prefix}${modName}/mod.rs`);
  } else if (specifier.startsWith('crate::') || specifier.startsWith('super::') || specifier.startsWith('self::')) {
    const clean = specifier.replace(/::\{.*$/, '').replace(/^crate::/, 'src/').replace(/::/g, '/');
    const parts = clean.split('/');
    for (let len = parts.length; len >= 1; len -= 1) {
      const joined = parts.slice(0, len).join('/');
      candidates.push(`${joined}.rs`, `${joined}/mod.rs`);
    }
  } else if (specifier.includes('.') && !specifier.includes('/')) {
    // Python dotted module path
    const cleanDots = specifier.replace(/^\.+/, '');
    const asPath = cleanDots.replace(/\./g, '/');
    candidates.push(`${asPath}.py`, `${asPath}/__init__.py`);
    if (sourceDir !== '.') {
      candidates.push(`${sourceDir}/${asPath}.py`, `${sourceDir}/${asPath}/__init__.py`);
    }
  } else if (specifier.includes('/')) {
    // Go or package subpath
    const parts = specifier.split('/').filter(Boolean);
    const tail = parts.at(-1);
    if (tail) {
      const matches = byStem.get(tail) ?? [];
      for (const m of matches) {
        if (m !== sourceRelPath) candidates.push(m);
      }
    }
  } else {
    const matches = byStem.get(specifier) ?? [];
    for (const m of matches) {
      if (m !== sourceRelPath) candidates.push(m);
    }
  }

  const resolved: string[] = [];
  const seen = new Set<string>();
  for (const cand of candidates) {
    const norm = normalizeRelPath(cand);
    if (norm !== sourceRelPath && allFiles.has(norm) && !seen.has(norm)) {
      seen.add(norm);
      resolved.push(norm);
    }
  }
  return resolved;
}

/**
 * Computes 15-iteration Personalized PageRank over the file reference graph.
 * Focus files receive boosted personalization weight so modules they depend on
 * and central hubs in the workspace bubble to the top of `#repomap`.
 */
export function computePersonalizedPageRank(
  files: readonly RepoFileGraphNode[],
  focusFiles: readonly string[] = [],
  iterations = PAGERANK_ITERATIONS,
): Map<string, number> {
  const n = files.length;
  const scores = new Map<string, number>();
  if (n === 0) return scores;

  const fileSet = new Set<string>(files.map((f) => f.relPath));
  const byStem = new Map<string, string[]>();
  for (const f of files) {
    const stem = posix.basename(f.relPath, posix.extname(f.relPath));
    const list = byStem.get(stem) ?? [];
    list.push(f.relPath);
    byStem.set(stem, list);
    const dirName = posix.basename(posix.dirname(f.relPath));
    if (dirName && dirName !== '.') {
      const dirList = byStem.get(dirName) ?? [];
      dirList.push(f.relPath);
      byStem.set(dirName, dirList);
    }
  }

  const indexByPath = new Map<string, number>();
  for (let i = 0; i < n; i += 1) {
    const f = files[i];
    if (f) indexByPath.set(f.relPath, i);
  }

  // Build adjacency lists (directed import edges + mild reverse-reference flow so active files lift hubs).
  const outEdges: number[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i += 1) {
    const file = files[i];
    if (!file) continue;
    const targets = new Set<number>();
    for (const spec of file.imports) {
      for (const targetPath of resolveImportTargets(file.relPath, spec, fileSet, byStem)) {
        const targetIdx = indexByPath.get(targetPath);
        if (targetIdx !== undefined && targetIdx !== i) targets.add(targetIdx);
      }
    }
    outEdges[i] = [...targets];
  }

  // Personalization vector `p`
  const focusSet = new Set(focusFiles.map((f) => normalizeRelPath(f)));
  const personalization = new Float64Array(n);
  let pSum = 0;
  for (let i = 0; i < n; i += 1) {
    const file = files[i];
    if (!file) continue;
    const baseWeight = file.symbols.length > 0 ? 1 : 0.25;
    const boost = focusSet.has(file.relPath) ? 12 : 1;
    const weight = baseWeight * boost;
    personalization[i] = weight;
    pSum += weight;
  }
  if (pSum <= 0) pSum = 1;
  for (let i = 0; i < n; i += 1) {
    personalization[i] = (personalization[i] ?? 0) / pSum;
  }

  let rank = Float64Array.from(personalization);
  let next = new Float64Array(n);

  for (let iter = 0; iter < iterations; iter += 1) {
    next.fill(0);
    let danglingMass = 0;
    for (let i = 0; i < n; i += 1) {
      const r = rank[i] ?? 0;
      const neighbors = outEdges[i] ?? [];
      if (neighbors.length === 0) {
        danglingMass += r;
      } else {
        const share = (PAGERANK_DAMPING * r) / neighbors.length;
        for (const dst of neighbors) {
          next[dst] = (next[dst] ?? 0) + share;
        }
      }
    }

    const teleportBase = 1 - PAGERANK_DAMPING + PAGERANK_DAMPING * danglingMass;
    for (let i = 0; i < n; i += 1) {
      next[i] = (next[i] ?? 0) + teleportBase * (personalization[i] ?? 0);
    }

    const swap = rank;
    rank = next;
    next = swap;
  }

  for (let i = 0; i < n; i += 1) {
    const file = files[i];
    if (file) scores.set(file.relPath, rank[i] ?? 0);
  }
  return scores;
}

function defaultCachePathForWorkspace(realRoot: string): string {
  const hash = sha256Hex(realRoot).slice(0, 16);
  return join(homedir(), '.brain', 'cache', 'repomap', `${hash}.sqlite`);
}

function normalizeTokenBudget(maxTokens: number): number {
  return Number.isFinite(maxTokens) ? Math.max(0, Math.floor(maxTokens)) : DEFAULT_TOKEN_BUDGET;
}

function renderRepoMapMarkdown(
  ranked: readonly RankedRepoFile[],
  rootHash: string,
  maxTokens: number,
): { markdown: string; includedFiles: number; estimatedTokens: number } {
  const charBudget = normalizeTokenBudget(maxTokens) * CHARS_PER_TOKEN;
  const header = `# Repo Map (merkle:${rootHash.slice(0, 12)})\n`;
  if (header.length >= charBudget) {
    const trimmed = header.slice(0, charBudget);
    return {
      markdown: trimmed,
      includedFiles: 0,
      estimatedTokens: Math.ceil(trimmed.length / CHARS_PER_TOKEN),
    };
  }

  let output = header;
  let includedFiles = 0;

  for (const file of ranked) {
    const fileHeader = `\n${file.path}\n`;
    if (output.length + fileHeader.length > charBudget) break;

    const preferredSymbols = [
      ...file.symbols.filter((s) => s.exported),
      ...file.symbols.filter((s) => !s.exported),
    ].slice(0, 24);

    let block = fileHeader;
    for (const sym of preferredSymbols) {
      const symLine = `  L${String(sym.line)} [${sym.kind}] ${sym.signature}\n`;
      if (output.length + block.length + symLine.length > charBudget) break;
      block += symLine;
    }

    if (output.length + block.length > charBudget) break;
    output += block;
    includedFiles += 1;
  }

  if (output.length > charBudget) {
    output = output.slice(0, charBudget);
  }
  return {
    markdown: output,
    includedFiles,
    estimatedTokens: Math.ceil(output.length / CHARS_PER_TOKEN),
  };
}

/**
 * Zero-dependency SQLite-backed SHA-256 Merkle codebase index & Personalized PageRank
 * `#repomap` generator for multi-language workspaces.
 */
export class RepoMapIndex {
  readonly rootPath: string;
  readonly dbPath: string;
  private readonly db: DatabaseSync;
  private readonly typeScript: TypeScriptCompiler | null;
  private closed = false;

  constructor(workspacePath: string, options?: { dbPath?: string }) {
    const resolved = resolve(workspacePath);
    this.rootPath = existsSync(resolved) ? realpathSync(resolved) : resolved;
    this.typeScript = loadWorkspaceTypeScript(this.rootPath);
    this.dbPath = options?.dbPath ?? defaultCachePathForWorkspace(this.rootPath);
    if (this.dbPath !== ':memory:') {
      mkdirSync(dirname(this.dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;');
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS repo_files (
        rel_path TEXT PRIMARY KEY,
        sha256 TEXT NOT NULL,
        mtime_ms REAL NOT NULL,
        size INTEGER NOT NULL,
        symbols_json TEXT NOT NULL,
        imports_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS merkle_dirs (
        dir_path TEXT PRIMARY KEY,
        merkle_hash TEXT NOT NULL,
        file_count INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('RepoMapIndex is closed.');
  }

  private loadExistingMeta(): Map<string, { sha256: string; mtimeMs: number; size: number }> {
    const rows = this.db
      .prepare('SELECT rel_path, sha256, mtime_ms, size FROM repo_files')
      .all() as Array<Record<string, unknown>>;
    const map = new Map<string, { sha256: string; mtimeMs: number; size: number }>();
    for (const row of rows) {
      map.set(asStr(row.rel_path), {
        sha256: asStr(row.sha256),
        mtimeMs: asNum(row.mtime_ms),
        size: asNum(row.size),
      });
    }
    return map;
  }

  /**
   * Incrementally indexes workspace files honoring `.gitignore`, skipping unchanged files via
   * `(mtimeMs, size)` fast-path and SHA-256 content comparison, and updates bottom-up Merkle hashes.
   */
  async indexWorkspace(): Promise<RepoIndexSummary> {
    this.assertOpen();
    const started = Date.now();
    const now = started;
    const candidates = await listWorkspaceFilesRespectingGitIgnore(this.rootPath);
    const existing = this.loadExistingMeta();
    const seen = new Set<string>();

    let indexedFiles = 0;
    let skippedFiles = 0;
    let rehashedUnchanged = 0;

    const upsertFile = this.db.prepare(`
      INSERT INTO repo_files (rel_path, sha256, mtime_ms, size, symbols_json, imports_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(rel_path) DO UPDATE SET
        sha256 = excluded.sha256,
        mtime_ms = excluded.mtime_ms,
        size = excluded.size,
        symbols_json = excluded.symbols_json,
        imports_json = excluded.imports_json,
        updated_at = excluded.updated_at
    `);
    const touchMeta = this.db.prepare(
      'UPDATE repo_files SET mtime_ms = ?, size = ?, updated_at = ? WHERE rel_path = ?',
    );
    const deleteFile = this.db.prepare('DELETE FROM repo_files WHERE rel_path = ?');

    const activeFileHashes = new Map<string, string>();

    this.db.exec('BEGIN');
    try {
      for (const relPath of candidates) {
        const absPath = resolve(this.rootPath, relPath);
        if (absPath !== this.rootPath && !absPath.startsWith(`${this.rootPath}${sep}`)) continue;
        let stat;
        try {
          stat = statSync(absPath);
        } catch {
          continue;
        }
        if (!stat.isFile()) continue;

        const prev = existing.get(relPath);
        if (prev && Math.abs(prev.mtimeMs - stat.mtimeMs) < 1 && prev.size === stat.size) {
          seen.add(relPath);
          activeFileHashes.set(relPath, prev.sha256);
          skippedFiles += 1;
          continue;
        }

        const rawBuf = readTextFileBounded(absPath, stat.size);
        if (!rawBuf) continue;
        seen.add(relPath);
        const digest = sha256Hex(rawBuf);
        activeFileHashes.set(relPath, digest);

        if (prev && prev.sha256 === digest) {
          touchMeta.run(stat.mtimeMs, stat.size, now, relPath);
          rehashedUnchanged += 1;
          continue;
        }

        const content = rawBuf.toString('utf8');
        const extracted = extractFileStructure(relPath, content);
        const parsed =
          this.typeScript &&
          (extracted.language === 'typescript' || extracted.language === 'javascript')
            ? extractTypeScriptAstStructure(this.typeScript, relPath, content, extracted.imports)
            : extracted;
        upsertFile.run(
          relPath,
          digest,
          stat.mtimeMs,
          stat.size,
          JSON.stringify(parsed.symbols),
          JSON.stringify(parsed.imports),
          now,
        );
        indexedFiles += 1;
      }

      let removedFiles = 0;
      for (const oldPath of existing.keys()) {
        if (!seen.has(oldPath)) {
          deleteFile.run(oldPath);
          removedFiles += 1;
        }
      }

      const { rootHash, dirCount } = this.rebuildMerkleDirectories(activeFileHashes, now);
      this.db.exec('COMMIT');

      return {
        rootPath: this.rootPath,
        rootHash,
        totalFiles: activeFileHashes.size,
        indexedFiles,
        skippedFiles,
        rehashedUnchanged,
        removedFiles,
        dirCount,
        durationMs: Math.max(0, Date.now() - started),
      };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  private rebuildMerkleDirectories(
    fileHashes: ReadonlyMap<string, string>,
    now: number,
  ): { rootHash: string; dirCount: number } {
    const dirFiles = new Map<string, Array<{ name: string; hash: string }>>();
    const dirChildren = new Map<string, Set<string>>();
    const allDirs = new Set<string>(['']);

    const registerAncestors = (dir: string): void => {
      let cur = dir;
      while (cur && !allDirs.has(cur)) {
        allDirs.add(cur);
        const parent = posix.dirname(cur);
        const parentKey = parent === '.' ? '' : parent;
        const set = dirChildren.get(parentKey) ?? new Set<string>();
        set.add(cur);
        dirChildren.set(parentKey, set);
        cur = parentKey;
      }
      if (dir) {
        const parent = posix.dirname(dir);
        const parentKey = parent === '.' ? '' : parent;
        const set = dirChildren.get(parentKey) ?? new Set<string>();
        set.add(dir);
        dirChildren.set(parentKey, set);
      }
    };

    for (const [relPath, hash] of fileHashes.entries()) {
      const parentRaw = posix.dirname(relPath);
      const dirKey = parentRaw === '.' ? '' : parentRaw;
      registerAncestors(dirKey);
      const bucket = dirFiles.get(dirKey) ?? [];
      bucket.push({ name: posix.basename(relPath), hash });
      dirFiles.set(dirKey, bucket);
    }

    // Sort deepest directories first for bottom-up Merkle calculation.
    const orderedDirs = [...allDirs].sort((a, b) => {
      const depthA = a ? a.split('/').length : 0;
      const depthB = b ? b.split('/').length : 0;
      return depthB - depthA || a.localeCompare(b);
    });

    const merkleByDir = new Map<string, { hash: string; fileCount: number }>();
    for (const dir of orderedDirs) {
      const entries: string[] = [];
      let count = 0;

      const files = [...(dirFiles.get(dir) ?? [])].sort((a, b) => a.name.localeCompare(b.name));
      for (const f of files) {
        entries.push(`f:${f.name}:${f.hash}`);
        count += 1;
      }

      const subDirs = [...(dirChildren.get(dir) ?? [])].sort();
      for (const sub of subDirs) {
        const subEntry = merkleByDir.get(sub);
        if (subEntry) {
          entries.push(`d:${posix.basename(sub)}:${subEntry.hash}`);
          count += subEntry.fileCount;
        }
      }

      merkleByDir.set(dir, {
        hash: sha256Hex(entries.join('\n')),
        fileCount: count,
      });
    }

    this.db.exec('DELETE FROM merkle_dirs');
    const insertDir = this.db.prepare(
      'INSERT INTO merkle_dirs (dir_path, merkle_hash, file_count, updated_at) VALUES (?, ?, ?, ?)',
    );
    for (const [dirPath, info] of merkleByDir.entries()) {
      insertDir.run(dirPath, info.hash, info.fileCount, now);
    }

    return {
      rootHash: merkleByDir.get('')?.hash ?? sha256Hex(''),
      dirCount: merkleByDir.size,
    };
  }

  getDirectoryHash(dirRelPath = ''): string | null {
    this.assertOpen();
    const key = normalizeRelPath(dirRelPath);
    const row = this.db
      .prepare('SELECT merkle_hash FROM merkle_dirs WHERE dir_path = ?')
      .get(key) as Record<string, unknown> | undefined;
    return row ? asStr(row.merkle_hash) : null;
  }

  private loadAllStoredFiles(): StoredFileRow[] {
    const rows = this.db
      .prepare('SELECT rel_path, sha256, mtime_ms, size, symbols_json, imports_json FROM repo_files ORDER BY rel_path ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      relPath: asStr(row.rel_path),
      sha256: asStr(row.sha256),
      mtimeMs: asNum(row.mtime_ms),
      size: asNum(row.size),
      symbols: parseJsonArray<RepoSymbol>(row.symbols_json),
      imports: parseJsonArray<string>(row.imports_json),
    }));
  }

  /** Builds a Personalized PageRank `#repomap` bounded strictly to `maxTokens`. */
  async buildRepoMap(options?: RepoMapOptions): Promise<RepoMapResult> {
    this.assertOpen();
    const shouldRefresh = options?.refresh !== false;
    let rootHash = this.getDirectoryHash('') ?? sha256Hex('');
    if (shouldRefresh) {
      const summary = await this.indexWorkspace();
      rootHash = summary.rootHash;
    }

    const stored = this.loadAllStoredFiles();
    const focus = (options?.focusFiles ?? []).map((p) => {
      if (p.startsWith(this.rootPath)) {
        return normalizeRelPath(relative(this.rootPath, p));
      }
      return normalizeRelPath(p);
    });

    const scores = computePersonalizedPageRank(stored, focus, PAGERANK_ITERATIONS);
    const rankedFiles: RankedRepoFile[] = stored
      .map((file) => ({
        path: file.relPath,
        score: scores.get(file.relPath) ?? 0,
        symbolCount: file.symbols.length,
        symbols: file.symbols,
      }))
      .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));

    const tokenBudget = normalizeTokenBudget(options?.maxTokens ?? DEFAULT_TOKEN_BUDGET);
    const rendered = renderRepoMapMarkdown(rankedFiles, rootHash, tokenBudget);

    return {
      rootHash,
      tokenBudget,
      estimatedTokens: rendered.estimatedTokens,
      totalFiles: stored.length,
      includedFiles: rendered.includedFiles,
      markdown: rendered.markdown,
      rankedFiles,
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}

/** Convenience one-shot helper for generating a `#repomap` for a workspace. */
export async function generateWorkspaceRepoMap(
  workspacePath: string,
  options?: RepoMapOptions & { dbPath?: string },
): Promise<RepoMapResult> {
  const index = new RepoMapIndex(workspacePath, options?.dbPath ? { dbPath: options.dbPath } : undefined);
  try {
    return await index.buildRepoMap(options);
  } finally {
    index.close();
  }
}
