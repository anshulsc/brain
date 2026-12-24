export type CodeLanguage =
  | 'ts'
  | 'js'
  | 'json'
  | 'markdown'
  | 'css'
  | 'html'
  | 'python'
  | 'rust'
  | 'go'
  | 'swift'
  | 'shell'
  | 'yaml'
  | 'sql'
  | 'diff'
  | 'plain';

export interface LanguageInfo {
  id: CodeLanguage;
  label: string;
  isMarkdown: boolean;
  commentPrefix: string;
}

export interface MarkdownHeadingItem {
  level: number;
  text: string;
  slug: string;
  line: number;
}

export function slugifyHeading(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[`*_~[\]()]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'section'
  );
}

/** Extracts H1–H4 outline headings (ignoring fenced code blocks) for the Markdown Preview TOC. */
export function extractMarkdownHeadings(source: string): MarkdownHeadingItem[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const seen = new Map<string, number>();
  const out: MarkdownHeadingItem[] = [];
  let inFence = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = /^(#{1,4})\s+(.+?)\s*#*$/.exec(line);
    if (!match?.[1] || !match[2]) continue;
    const text = match[2].trim();
    const base = slugifyHeading(text);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    const slug = count === 0 ? base : `${base}-${String(count)}`;
    out.push({ level: match[1].length, text, slug, line: i + 1 });
  }
  return out;
}

export function markdownStats(source: string): { words: number; chars: number; readMins: number } {
  const trimmed = source.trim();
  const words = trimmed ? trimmed.split(/\s+/).length : 0;
  return {
    words,
    chars: source.length,
    readMins: Math.max(1, Math.ceil(words / 220)),
  };
}

export function detectLanguage(relPath: string): LanguageInfo {
  const lower = relPath.toLowerCase();
  const base = lower.slice(lower.lastIndexOf('/') + 1);
  if (base === 'dockerfile') return { id: 'shell', label: 'Dockerfile', isMarkdown: false, commentPrefix: '#' };
  const dot = base.lastIndexOf('.');
  const ext = dot >= 0 ? base.slice(dot + 1) : '';
  switch (ext) {
    case 'ts':
    case 'cts':
    case 'mts':
      return { id: 'ts', label: 'TypeScript', isMarkdown: false, commentPrefix: '//' };
    case 'tsx':
      return { id: 'ts', label: 'TSX', isMarkdown: false, commentPrefix: '//' };
    case 'js':
    case 'cjs':
    case 'mjs':
      return { id: 'js', label: 'JavaScript', isMarkdown: false, commentPrefix: '//' };
    case 'jsx':
      return { id: 'js', label: 'JSX', isMarkdown: false, commentPrefix: '//' };
    case 'json':
    case 'jsonc':
      return { id: 'json', label: 'JSON', isMarkdown: false, commentPrefix: '//' };
    case 'md':
    case 'mdx':
    case 'markdown':
      return { id: 'markdown', label: 'Markdown', isMarkdown: true, commentPrefix: '<!--' };
    case 'css':
    case 'scss':
      return { id: 'css', label: ext.toUpperCase(), isMarkdown: false, commentPrefix: '//' };
    case 'html':
    case 'htm':
    case 'xml':
    case 'svg':
      return { id: 'html', label: ext.toUpperCase(), isMarkdown: false, commentPrefix: '<!--' };
    case 'py':
      return { id: 'python', label: 'Python', isMarkdown: false, commentPrefix: '#' };
    case 'rs':
      return { id: 'rust', label: 'Rust', isMarkdown: false, commentPrefix: '//' };
    case 'go':
      return { id: 'go', label: 'Go', isMarkdown: false, commentPrefix: '//' };
    case 'swift':
      return { id: 'swift', label: 'Swift', isMarkdown: false, commentPrefix: '//' };
    case 'sh':
    case 'bash':
    case 'zsh':
      return { id: 'shell', label: 'Shell', isMarkdown: false, commentPrefix: '#' };
    case 'yml':
    case 'yaml':
      return { id: 'yaml', label: 'YAML', isMarkdown: false, commentPrefix: '#' };
    case 'sql':
      return { id: 'sql', label: 'SQL', isMarkdown: false, commentPrefix: '--' };
    case 'diff':
    case 'patch':
      return { id: 'diff', label: 'Diff', isMarkdown: false, commentPrefix: '#' };
    default:
      return { id: 'plain', label: 'Plain Text', isMarkdown: false, commentPrefix: '//' };
  }
}

/** Resolves a Markdown fenced code block info string (e.g. `ts`, `python`, `bash`, `diff`). */
export function resolveFenceLanguage(rawFence: string): LanguageInfo {
  const token = rawFence.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  if (!token) return { id: 'plain', label: 'Code', isMarkdown: false, commentPrefix: '//' };
  switch (token) {
    case 'ts':
    case 'typescript':
      return { id: 'ts', label: 'TypeScript', isMarkdown: false, commentPrefix: '//' };
    case 'tsx':
      return { id: 'ts', label: 'TSX', isMarkdown: false, commentPrefix: '//' };
    case 'js':
    case 'javascript':
    case 'mjs':
    case 'cjs':
      return { id: 'js', label: 'JavaScript', isMarkdown: false, commentPrefix: '//' };
    case 'jsx':
      return { id: 'js', label: 'JSX', isMarkdown: false, commentPrefix: '//' };
    case 'json':
    case 'jsonc':
      return { id: 'json', label: 'JSON', isMarkdown: false, commentPrefix: '//' };
    case 'md':
    case 'mdx':
    case 'markdown':
      return { id: 'markdown', label: 'Markdown', isMarkdown: true, commentPrefix: '<!--' };
    case 'css':
    case 'scss':
      return { id: 'css', label: token.toUpperCase(), isMarkdown: false, commentPrefix: '//' };
    case 'html':
    case 'xml':
    case 'svg':
      return { id: 'html', label: token.toUpperCase(), isMarkdown: false, commentPrefix: '<!--' };
    case 'py':
    case 'python':
      return { id: 'python', label: 'Python', isMarkdown: false, commentPrefix: '#' };
    case 'rs':
    case 'rust':
      return { id: 'rust', label: 'Rust', isMarkdown: false, commentPrefix: '//' };
    case 'go':
    case 'golang':
      return { id: 'go', label: 'Go', isMarkdown: false, commentPrefix: '//' };
    case 'swift':
      return { id: 'swift', label: 'Swift', isMarkdown: false, commentPrefix: '//' };
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'shell':
    case 'console':
      return { id: 'shell', label: 'Shell', isMarkdown: false, commentPrefix: '#' };
    case 'yml':
    case 'yaml':
      return { id: 'yaml', label: 'YAML', isMarkdown: false, commentPrefix: '#' };
    case 'sql':
      return { id: 'sql', label: 'SQL', isMarkdown: false, commentPrefix: '--' };
    case 'diff':
    case 'patch':
      return { id: 'diff', label: 'Diff', isMarkdown: false, commentPrefix: '#' };
    default:
      return { id: 'plain', label: token, isMarkdown: false, commentPrefix: '//' };
  }
}

export function languageBadgeDot(lang: CodeLanguage): string {
  switch (lang) {
    case 'ts':
      return 'bg-area-research';
    case 'js':
      return 'bg-warning';
    case 'python':
    case 'shell':
      return 'bg-positive';
    case 'rust':
    case 'swift':
      return 'bg-accent';
    case 'go':
    case 'css':
    case 'sql':
      return 'bg-area-career';
    case 'json':
    case 'yaml':
      return 'bg-area-craft';
    case 'html':
    case 'markdown':
      return 'bg-area-culture';
    case 'diff':
      return 'bg-negative';
    default:
      return 'bg-ink-faint';
  }
}

export type TokenKind =
  | 'plain'
  | 'comment'
  | 'string'
  | 'keyword'
  | 'number'
  | 'type'
  | 'property'
  | 'function'
  | 'decorator'
  | 'operator'
  | 'heading';

export interface CodeToken {
  text: string;
  kind: TokenKind;
}

const KEYWORDS: Partial<Record<CodeLanguage, ReadonlySet<string>>> = {
  ts: new Set([
    'import', 'export', 'from', 'default', 'const', 'let', 'var', 'function', 'return',
    'if', 'else', 'for', 'while', 'switch', 'case', 'break', 'continue', 'try', 'catch',
    'finally', 'throw', 'new', 'async', 'await', 'type', 'interface', 'class', 'extends',
    'implements', 'readonly', 'private', 'public', 'protected', 'static', 'as', 'in', 'of',
    'typeof', 'keyof', 'void', 'null', 'undefined', 'true', 'false', 'this', 'super', 'satisfies',
  ]),
  js: new Set([
    'import', 'export', 'from', 'default', 'const', 'let', 'var', 'function', 'return',
    'if', 'else', 'for', 'while', 'switch', 'case', 'break', 'continue', 'try', 'catch',
    'finally', 'throw', 'new', 'async', 'await', 'class', 'extends', 'in', 'of', 'typeof',
    'void', 'null', 'undefined', 'true', 'false', 'this', 'super',
  ]),
  python: new Set([
    'import', 'from', 'as', 'def', 'class', 'return', 'yield', 'if', 'elif', 'else', 'for',
    'while', 'in', 'not', 'and', 'or', 'try', 'except', 'finally', 'raise', 'with', 'pass',
    'break', 'continue', 'async', 'await', 'lambda', 'True', 'False', 'None', 'self',
  ]),
  rust: new Set([
    'use', 'mod', 'pub', 'fn', 'let', 'mut', 'const', 'struct', 'enum', 'impl', 'trait',
    'for', 'in', 'while', 'loop', 'if', 'else', 'match', 'return', 'async', 'await', 'move',
    'where', 'type', 'ref', 'self', 'Self', 'true', 'false',
  ]),
  go: new Set([
    'package', 'import', 'func', 'var', 'const', 'type', 'struct', 'interface', 'map',
    'chan', 'go', 'defer', 'return', 'if', 'else', 'for', 'range', 'switch', 'case',
    'default', 'select', 'break', 'continue', 'true', 'false', 'nil',
  ]),
  swift: new Set([
    'import', 'let', 'var', 'func', 'struct', 'class', 'enum', 'protocol', 'extension',
    'return', 'if', 'else', 'guard', 'switch', 'case', 'for', 'in', 'while', 'try', 'catch',
    'throw', 'throws', 'async', 'await', 'private', 'public', 'internal', 'static', 'self',
    'true', 'false', 'nil',
  ]),
  shell: new Set([
    'if', 'then', 'else', 'elif', 'fi', 'for', 'in', 'do', 'done', 'while', 'case', 'esac',
    'function', 'export', 'local', 'return', 'exit', 'echo', 'set', 'true', 'false',
  ]),
  sql: new Set([
    'SELECT', 'FROM', 'WHERE', 'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE',
    'CREATE', 'TABLE', 'INDEX', 'ALTER', 'DROP', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'ON',
    'ORDER', 'BY', 'GROUP', 'LIMIT', 'AS', 'AND', 'OR', 'NOT', 'NULL', 'PRIMARY', 'KEY',
    'select', 'from', 'where', 'insert', 'into', 'values', 'update', 'set', 'delete',
    'create', 'table', 'join', 'order', 'by', 'group', 'limit', 'as', 'and', 'or', 'not', 'null',
  ]),
  json: new Set(['true', 'false', 'null']),
};

export const MAX_HIGHLIGHT_LINE_CHARS = 4_000;

const DECORATOR_RE = /@[A-Za-z_][\w.]*/y;
const HTML_TAG_RE = /<\/?[A-Za-z][\w.:-]*/y;
const NUMBER_RE = /(?:0x[0-9a-fA-F_]+|\d[\d_]*(?:\.\d[\d_]*)?)/y;
const OPERATOR_RE = /(?:===|!==|=>|<=|>=|&&|\|\||\?\?|\.\.\.|[=<>!&|+\-*/?:])/y;
const COLON_AHEAD_RE = /\s*:/y;
const CALL_AHEAD_RE = /\s*\(/y;

function matchAt(regex: RegExp, line: string, index: number): RegExpExecArray | null {
  regex.lastIndex = index;
  return regex.exec(line);
}

const HASH_COMMENT_LANGS = new Set<CodeLanguage>(['python', 'shell', 'yaml']);
const SLASH_COMMENT_LANGS = new Set<CodeLanguage>(['ts', 'js', 'css', 'rust', 'go', 'swift', 'json']);

/** Tokenizes a full multi-line document, preserving multi-line block comments (`/* ... *\/`). */
export function tokenizeDocument(lines: readonly string[], lang: CodeLanguage): CodeToken[][] {
  let inBlockComment = false;
  return lines.map((line) => {
    if (!SLASH_COMMENT_LANGS.has(lang)) return tokenizeLine(line, lang);
    const result = tokenizeLineWithBlockState(line, lang, inBlockComment);
    inBlockComment = result.inBlockComment;
    return result.tokens;
  });
}

function tokenizeLineWithBlockState(
  line: string,
  lang: CodeLanguage,
  startInComment: boolean,
): { tokens: CodeToken[]; inBlockComment: boolean } {
  if (!line) return { tokens: [{ text: '', kind: 'plain' }], inBlockComment: startInComment };
  if (startInComment) {
    const end = line.indexOf('*/');
    if (end === -1) return { tokens: [{ text: line, kind: 'comment' }], inBlockComment: true };
    const head: CodeToken = { text: line.slice(0, end + 2), kind: 'comment' };
    const tail = tokenizeLineWithBlockState(line.slice(end + 2), lang, false);
    return {
      tokens: tail.tokens.length === 1 && tail.tokens[0]?.text === '' ? [head] : [head, ...tail.tokens],
      inBlockComment: tail.inBlockComment,
    };
  }
  return tokenizeLineCore(line, lang);
}

export function tokenizeLine(line: string, lang: CodeLanguage): CodeToken[] {
  return tokenizeLineCore(line, lang).tokens;
}

function tokenizeLineCore(
  line: string,
  lang: CodeLanguage,
): { tokens: CodeToken[]; inBlockComment: boolean } {
  if (!line || lang === 'plain' || line.length > MAX_HIGHLIGHT_LINE_CHARS) {
    return { tokens: [{ text: line, kind: 'plain' }], inBlockComment: false };
  }

  if (lang === 'markdown') {
    if (/^\s*#{1,6}\s/.test(line)) return { tokens: [{ text: line, kind: 'heading' }], inBlockComment: false };
    if (/^\s*```/.test(line)) return { tokens: [{ text: line, kind: 'decorator' }], inBlockComment: false };
    if (/^\s*>\s?/.test(line)) return { tokens: [{ text: line, kind: 'comment' }], inBlockComment: false };
    return { tokens: tokenizeMarkdownInline(line), inBlockComment: false };
  }

  if (lang === 'yaml') {
    const commentIdx = line.indexOf('#');
    const codePart = commentIdx >= 0 ? line.slice(0, commentIdx) : line;
    const commentPart = commentIdx >= 0 ? line.slice(commentIdx) : '';
    const colon = codePart.indexOf(':');
    const tokens: CodeToken[] = [];
    if (colon > 0) {
      tokens.push({ text: codePart.slice(0, colon), kind: 'property' });
      tokens.push({ text: ':', kind: 'operator' });
      const val = codePart.slice(colon + 1);
      if (val) tokens.push({ text: val, kind: /^\s*(true|false|null|\d+)/.test(val) ? 'number' : 'string' });
    } else if (codePart) {
      tokens.push({ text: codePart, kind: 'plain' });
    }
    if (commentPart) tokens.push({ text: commentPart, kind: 'comment' });
    return { tokens, inBlockComment: false };
  }

  const kwSet = KEYWORDS[lang];
  const tokens: CodeToken[] = [];
  let i = 0;
  let inBlockComment = false;

  const push = (text: string, kind: TokenKind): void => {
    const last = tokens.at(-1);
    if (last && last.kind === kind) last.text += text;
    else tokens.push({ text, kind });
  };

  while (i < line.length) {
    const ch = line.charAt(i);
    const next = line[i + 1] ?? '';
    if (SLASH_COMMENT_LANGS.has(lang) && ch === '/' && next === '/') {
      push(line.slice(i), 'comment');
      break;
    }
    if (HASH_COMMENT_LANGS.has(lang) && ch === '#') {
      push(line.slice(i), 'comment');
      break;
    }
    if (lang === 'sql' && ch === '-' && next === '-') {
      push(line.slice(i), 'comment');
      break;
    }
    if (SLASH_COMMENT_LANGS.has(lang) && ch === '/' && next === '*') {
      const end = line.indexOf('*/', i + 2);
      if (end >= 0) {
        push(line.slice(i, end + 2), 'comment');
        i = end + 2;
        continue;
      }
      push(line.slice(i), 'comment');
      inBlockComment = true;
      break;
    }
    if (ch === '@' && /[A-Za-z_]/.test(next)) {
      const match = matchAt(DECORATOR_RE, line, i);
      if (match) {
        push(match[0], 'decorator');
        i += match[0].length;
        continue;
      }
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === '\\') {
          j += 2;
          continue;
        }
        if (line[j] === ch) {
          j += 1;
          break;
        }
        j += 1;
      }
      const literal = line.slice(i, j);
      if (lang === 'json' && matchAt(COLON_AHEAD_RE, line, j)) push(literal, 'property');
      else push(literal, 'string');
      i = j;
      continue;
    }
    if ((lang === 'html' || lang === 'ts' || lang === 'js') && ch === '<' && /[A-Za-z/]/.test(next)) {
      const match = matchAt(HTML_TAG_RE, line, i);
      if (match) {
        push(match[0], 'type');
        i += match[0].length;
        continue;
      }
    }
    if (/\d/.test(ch) && (i === 0 || !/[A-Za-z0-9_$]/.test(line[i - 1] ?? ''))) {
      const match = matchAt(NUMBER_RE, line, i);
      if (match) {
        push(match[0], 'number');
        i += match[0].length;
        continue;
      }
    }
    if (/[=<>!&|+\-*/?:]/.test(ch)) {
      const opMatch = matchAt(OPERATOR_RE, line, i);
      if (opMatch) {
        push(opMatch[0], 'operator');
        i += opMatch[0].length;
        continue;
      }
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < line.length) {
        const c = line[j] ?? '';
        if (!/[A-Za-z0-9_$-]/.test(c) || (lang !== 'css' && c === '-')) break;
        j += 1;
      }
      const word = line.slice(i, j);
      if (kwSet?.has(word)) push(word, 'keyword');
      else if (lang === 'css' && matchAt(COLON_AHEAD_RE, line, j)) push(word, 'property');
      else if (matchAt(CALL_AHEAD_RE, line, j)) push(word, 'function');
      else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && word.length > 1) push(word, 'type');
      else if (i > 0 && line[i - 1] === '.') push(word, 'property');
      else push(word, 'plain');
      i = j;
      continue;
    }
    push(ch, 'plain');
    i += 1;
  }
  return { tokens, inBlockComment };
}

function tokenizeMarkdownInline(line: string): CodeToken[] {
  const tokens: CodeToken[] = [];
  const regex = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(line)) !== null) {
    if (match.index > last) tokens.push({ text: line.slice(last, match.index), kind: 'plain' });
    const text = match[0];
    if (text.startsWith('`')) tokens.push({ text, kind: 'string' });
    else if (text.startsWith('**')) tokens.push({ text, kind: 'heading' });
    else tokens.push({ text, kind: 'property' });
    last = match.index + text.length;
  }
  if (last < line.length) tokens.push({ text: line.slice(last), kind: 'plain' });
  return tokens.length > 0 ? tokens : [{ text: line, kind: 'plain' }];
}

export function tokenClassName(kind: TokenKind): string {
  switch (kind) {
    case 'comment':
      return 'text-ink-faint italic';
    case 'string':
      return 'text-positive';
    case 'keyword':
      return 'text-accent font-medium';
    case 'number':
      return 'text-warning';
    case 'type':
      return 'text-area-research';
    case 'function':
      return 'text-area-career';
    case 'property':
      return 'text-area-health';
    case 'decorator':
      return 'text-area-culture';
    case 'operator':
      return 'text-ink-lo';
    case 'heading':
      return 'text-ink-hi font-semibold';
    default:
      return 'text-ink';
  }
}
