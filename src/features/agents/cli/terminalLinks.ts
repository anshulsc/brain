/**
 * Pure parser for workspace-relative and absolute `file:line[:col]` and `file(line[,col])`
 * references inside terminal output, compiler errors, stack traces, and chat text.
 */

export interface TerminalFileLink {
  /** Exact matched substring in the source text. */
  raw: string;
  /** File path portion without line/column suffix or `file://` prefix. */
  filePath: string;
  /** Workspace-relative POSIX path if inside `workspacePath` (or already relative), else `null`. */
  relPath: string | null;
  /** True when the matched path started with `/` or `file:///`. */
  isAbsolute: boolean;
  /** 1-based line number when present. */
  line?: number;
  /** 1-based column number when present. */
  column?: number;
  /** Start character offset (inclusive) in input text. */
  start: number;
  /** End character offset (exclusive) in input text. */
  end: number;
}

export type TerminalLinkSegment =
  | { kind: 'text'; text: string }
  | { kind: 'link'; text: string; link: TerminalFileLink };

const URL_SCHEME_PREFIX_RE = /(?:https?|wss?|ftp|mailto):(?:\/\/)?$/i;

// Matches:
// 1. Paths with at least one `/` (absolute, `./`, or relative) ending in `.ext` with optional `:line[:col]` or `(line[,col])`
// 2. Root-level filenames with `.ext` that carry an explicit `:line[:col]` or `(line[,col])` suffix
// Extension must start with an ASCII letter so version numbers / timestamps (`1.2.3:4`, `12:30:00`) never match.
const FILE_LINK_RE =
  /(?:file:\/\/)?((?:\/|\.\.?\/)?(?:[\w.@+-]+\/)+[\w.@+-]+\.[A-Za-z][A-Za-z0-9]{0,11}|[\w.@+-]+\.[A-Za-z][A-Za-z0-9]{0,11}(?=:\d+|\(\d+))(?::(\d+)(?::(\d+))?|\((\d+)(?:,(\d+))?\))?/g;

function normalizeSlashes(input: string): string {
  return input.replace(/\\/g, '/').replace(/\/+/g, '/');
}

function normalizePosixSegments(rawPath: string): { path: string; escapedRoot: boolean } {
  const isAbs = rawPath.startsWith('/');
  const parts = normalizeSlashes(rawPath).split('/');
  const stack: string[] = [];
  let escapedRoot = false;

  for (const seg of parts) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (stack.length > 0) {
        stack.pop();
      } else {
        escapedRoot = true;
      }
    } else {
      stack.push(seg);
    }
  }

  return {
    path: isAbs ? `/${stack.join('/')}` : stack.join('/'),
    escapedRoot,
  };
}

/**
 * Resolves a parsed file path to a safe workspace-relative POSIX path, or `null`
 * if the path escapes `workspacePath` or belongs to a different directory.
 */
export function resolveWorkspaceRelPath(filePath: string, workspacePath?: string): string | null {
  const trimmed = filePath.trim();
  if (!trimmed || trimmed.includes('\0')) return null;

  const isAbs = trimmed.startsWith('/');
  if (!isAbs) {
    const normalized = normalizePosixSegments(trimmed);
    if (normalized.escapedRoot || !normalized.path) return null;
    return normalized.path;
  }

  if (!workspacePath?.trim()) return null;
  const normWs = normalizePosixSegments(workspacePath.trim()).path.replace(/\/+$/, '');
  const normFile = normalizePosixSegments(trimmed).path;
  if (!normWs || !normFile.startsWith(`${normWs}/`)) return null;
  const rel = normFile.slice(normWs.length + 1);
  return rel || null;
}

function parsePositiveInt(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function isBoundaryBefore(text: string, index: number): boolean {
  if (index <= 0) return true;
  const prev = text[index - 1] ?? '';
  // Reject inside words, URLs (`https://...`), or flag values without separator.
  if (/[A-Za-z0-9_]/.test(prev)) return false;
  if (prev === '/' || prev === ':') {
    const prefix = text.slice(Math.max(0, index - 16), index);
    if (URL_SCHEME_PREFIX_RE.test(prefix)) return false;
  }
  // Check whether an earlier URL scheme on the same token owns this path (e.g. `https://host/src/app.ts:4`).
  let scan = index - 1;
  while (scan >= 0 && !/[\s"'()[\]{}<>,;]/.test(text[scan] ?? '')) {
    scan -= 1;
  }
  const tokenPrefix = text.slice(scan + 1, index);
  if (/(?:https?|wss?|ftp|mailto):\/{1,2}/i.test(tokenPrefix)) return false;
  return true;
}

/** Extracts all `file[:line[:col]]` and `file(line[,col])` links from terminal or chat text. */
export function parseTerminalLinks(text: string, workspacePath?: string): TerminalFileLink[] {
  if (!text) return [];
  const links: TerminalFileLink[] = [];
  FILE_LINK_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = FILE_LINK_RE.exec(text)) !== null) {
    const raw = match[0];
    const filePath = match[1] ?? '';
    const start = match.index;
    const end = start + raw.length;

    if (!filePath || !isBoundaryBefore(text, start)) continue;

    // Avoid matching domain-like strings such as `api.example.com/v1/users.json` when preceded by scheme-less host?
    // Keep normal repo paths like `src/app.tsx` and `packages/ui/button.tsx` working cleanly.
    const isAbsolute = filePath.startsWith('/');
    const line = parsePositiveInt(match[2] ?? match[4]);
    const column = parsePositiveInt(match[3] ?? match[5]);
    const relPath = resolveWorkspaceRelPath(filePath, workspacePath);

    links.push({
      raw,
      filePath,
      relPath,
      isAbsolute,
      ...(line !== undefined ? { line } : {}),
      ...(column !== undefined ? { column } : {}),
      start,
      end,
    });
  }

  return links;
}

/** Splits `text` into interleaved plain text and clickable file-link segments. */
export function splitTextWithTerminalLinks(
  text: string,
  workspacePath?: string,
): TerminalLinkSegment[] {
  if (!text) return [];
  const links = parseTerminalLinks(text, workspacePath);
  if (links.length === 0) return [{ kind: 'text', text }];

  const segments: TerminalLinkSegment[] = [];
  let cursor = 0;
  for (const link of links) {
    if (link.start > cursor) {
      segments.push({ kind: 'text', text: text.slice(cursor, link.start) });
    }
    segments.push({ kind: 'link', text: link.raw, link });
    cursor = link.end;
  }
  if (cursor < text.length) {
    segments.push({ kind: 'text', text: text.slice(cursor) });
  }
  return segments;
}
