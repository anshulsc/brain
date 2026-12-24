export type DiffLineKind = 'add' | 'del' | 'context' | 'hunk' | 'meta';

export interface ParsedDiffLine {
  key: string;
  kind: DiffLineKind;
  oldLine: number | null;
  newLine: number | null;
  text: string;
  hunkHeader: string;
}

export interface ParsedDiffFile {
  filePath: string;
  lines: ParsedDiffLine[];
  added: number;
  removed: number;
}

export interface DiffReviewComment {
  id: string;
  filePath: string;
  lineNumber: number;
  side: 'new' | 'old';
  lineText: string;
  hunkHeader: string;
  body: string;
}

const HUNK_HEADER_RE = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/;

function stripDiffPrefix(path: string): string {
  const trimmed = path.trim().replace(/^"(.*)"$/, '$1');
  if (trimmed.startsWith('a/') || trimmed.startsWith('b/')) return trimmed.slice(2);
  return trimmed;
}

/**
 * Parses unified `git diff` output into structured files, hunks, and accurate old/new line numbers
 * so reviewers can anchor inline comments to exact changed lines.
 */
export function parseUnifiedDiff(rawDiff: string): ParsedDiffFile[] {
  if (!rawDiff.trim()) return [];
  const files: ParsedDiffFile[] = [];
  let current: ParsedDiffFile | null = null;
  let oldLine = 0;
  let newLine = 0;
  let hunkHeader = '';

  const rawLines = rawDiff.split('\n');
  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i] ?? '';

    if (line.startsWith('diff --git ')) {
      const parts = line.slice('diff --git '.length).trim().split(/\s+/);
      const bPath = parts.at(-1) ?? parts[0] ?? 'unknown';
      current = {
        filePath: stripDiffPrefix(bPath),
        lines: [],
        added: 0,
        removed: 0,
      };
      files.push(current);
      oldLine = 0;
      newLine = 0;
      hunkHeader = '';
      continue;
    }

    if (!current) {
      current = { filePath: 'workspace', lines: [], added: 0, removed: 0 };
      files.push(current);
    }

    if (line.startsWith('+++ ')) {
      const nextPath = line.slice(4).trim();
      if (nextPath && nextPath !== '/dev/null') {
        current.filePath = stripDiffPrefix(nextPath);
      }
      continue;
    }

    if (
      line.startsWith('--- ') ||
      line.startsWith('index ') ||
      line.startsWith('new file mode') ||
      line.startsWith('deleted file mode') ||
      line.startsWith('old mode') ||
      line.startsWith('new mode') ||
      line.startsWith('rename from') ||
      line.startsWith('rename to') ||
      line.startsWith('similarity index')
    ) {
      continue;
    }

    const hunkMatch = HUNK_HEADER_RE.exec(line);
    if (hunkMatch) {
      oldLine = Number(hunkMatch[1]);
      newLine = Number(hunkMatch[2]);
      hunkHeader = line;
      current.lines.push({
        key: `${current.filePath}:hunk:${String(i)}`,
        kind: 'hunk',
        oldLine: null,
        newLine: null,
        text: line,
        hunkHeader,
      });
      continue;
    }

    if (line.startsWith('+')) {
      const assigned = newLine;
      newLine += 1;
      current.added += 1;
      current.lines.push({
        key: `${current.filePath}:add:${String(assigned)}:${String(i)}`,
        kind: 'add',
        oldLine: null,
        newLine: assigned,
        text: line,
        hunkHeader,
      });
      continue;
    }

    if (line.startsWith('-')) {
      const assigned = oldLine;
      oldLine += 1;
      current.removed += 1;
      current.lines.push({
        key: `${current.filePath}:del:${String(assigned)}:${String(i)}`,
        kind: 'del',
        oldLine: assigned,
        newLine: null,
        text: line,
        hunkHeader,
      });
      continue;
    }

    if (line.startsWith('\\ No newline at end of file')) {
      current.lines.push({
        key: `${current.filePath}:meta:${String(i)}`,
        kind: 'meta',
        oldLine: null,
        newLine: null,
        text: line,
        hunkHeader,
      });
      continue;
    }

    // Trailing empty newline from split('\n') at EOF
    if (i === rawLines.length - 1 && line === '') continue;

    if (hunkHeader) {
      const assignedOld = oldLine;
      const assignedNew = newLine;
      oldLine += 1;
      newLine += 1;
      current.lines.push({
        key: `${current.filePath}:ctx:${String(assignedNew)}:${String(i)}`,
        kind: 'context',
        oldLine: assignedOld,
        newLine: assignedNew,
        text: line,
        hunkHeader,
      });
    } else if (line.trim()) {
      current.lines.push({
        key: `${current.filePath}:meta:${String(i)}`,
        kind: 'meta',
        oldLine: null,
        newLine: null,
        text: line,
        hunkHeader,
      });
    }
  }

  return files;
}

/**
 * Formats line-level diff review annotations into a structured, agent-ready follow-up prompt
 * grouped by file and sorted by line number.
 */
export function formatDiffCommentsPrompt(comments: readonly DiffReviewComment[]): string {
  if (comments.length === 0) return '';
  const byFile = new Map<string, DiffReviewComment[]>();
  for (const comment of comments) {
    const bucket = byFile.get(comment.filePath) ?? [];
    bucket.push(comment);
    byFile.set(comment.filePath, bucket);
  }

  const sections: string[] = [
    `Please address the following ${String(comments.length)} inline diff review ${comments.length === 1 ? 'comment' : 'comments'}:`,
  ];

  for (const [filePath, items] of byFile) {
    const sorted = [...items].sort((a, b) => a.lineNumber - b.lineNumber);
    sections.push('', `### \`${filePath}\``);
    for (const item of sorted) {
      const sideLabel = item.side === 'old' ? 'removed line' : 'line';
      const snippet = item.lineText.trim().slice(0, 140);
      sections.push(
        `- **\`${filePath}:${String(item.lineNumber)}\`** (${sideLabel}${snippet ? ` \`${snippet.replace(/`/g, "'")}\`` : ''}):`,
        `  ${item.body.trim().replace(/\n/g, '\n  ')}`,
      );
    }
  }

  sections.push(
    '',
    'Apply surgical fixes for each comment, run the relevant verification checks, and summarize what you changed.',
  );
  return sections.join('\n');
}
