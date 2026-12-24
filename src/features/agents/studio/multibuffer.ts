import type { OrchWriteFileResult } from '@/core/desktop/orchestrationBridge';
import type { ParsedDiffFile, ParsedDiffLine } from './diffComments';

export interface MultiBufferHunk {
  id: string;
  filePath: string;
  header: string;
  oldStart: number;
  newStart: number;
  lines: ParsedDiffLine[];
  currentLines: string[];
  originalLines: string[];
}

export interface MultiBufferFile {
  filePath: string;
  added: number;
  removed: number;
  hunks: MultiBufferHunk[];
}

export interface MultiBufferWriter {
  read: (workspacePath: string, relPath: string) => Promise<{
    content: string;
    mtimeMs: number;
    binary: boolean;
    truncated: boolean;
  } | null>;
  write: (
    workspacePath: string,
    relPath: string,
    content: string,
    expectedMtimeMs?: number,
  ) => Promise<OrchWriteFileResult>;
  create: (workspacePath: string, relPath: string) => Promise<boolean>;
}

const HUNK_HEADER_RE = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/;

function contentWithoutPrefix(line: ParsedDiffLine): string {
  return line.kind === 'meta' ? '' : line.text.slice(1);
}

export function collectMultiBufferFiles(files: readonly ParsedDiffFile[]): MultiBufferFile[] {
  return files.map((file) => {
    const hunks: MultiBufferHunk[] = [];
    let active: MultiBufferHunk | null = null;
    for (const line of file.lines) {
      if (line.kind === 'hunk') {
        const match = HUNK_HEADER_RE.exec(line.text);
        if (!match) {
          active = null;
          continue;
        }
        active = {
          id: `${file.filePath}:${line.text}:${String(hunks.length)}`,
          filePath: file.filePath,
          header: line.text,
          oldStart: Number(match[1]),
          newStart: Number(match[2]),
          lines: [],
          currentLines: [],
          originalLines: [],
        };
        hunks.push(active);
        continue;
      }
      if (!active || line.kind === 'meta') continue;
      active.lines.push(line);
      if (line.kind === 'context' || line.kind === 'add') {
        active.currentLines.push(contentWithoutPrefix(line));
      }
      if (line.kind === 'context' || line.kind === 'del') {
        active.originalLines.push(contentWithoutPrefix(line));
      }
    }
    return {
      filePath: file.filePath,
      added: file.added,
      removed: file.removed,
      hunks,
    };
  }).filter((file) => file.hunks.length > 0);
}

export function hunkEditorText(hunk: MultiBufferHunk): string {
  return hunk.currentLines.join('\n');
}

function findSequence(lines: readonly string[], sequence: readonly string[]): number[] {
  if (sequence.length === 0) return [];
  const matches: number[] = [];
  for (let start = 0; start <= lines.length - sequence.length; start += 1) {
    if (sequence.every((line, offset) => lines[start + offset] === line)) matches.push(start);
  }
  return matches;
}

export function replaceHunkInContent(
  content: string,
  hunk: MultiBufferHunk,
  replacementText: string,
): string {
  const lines = content.split('\n');
  const expectedIndex = hunk.currentLines.length === 0
    ? Math.max(0, hunk.newStart)
    : Math.max(0, hunk.newStart - 1);
  const matches = hunk.currentLines.length === 0 && expectedIndex <= lines.length
    ? [expectedIndex]
    : findSequence(lines, hunk.currentLines);
  const start = matches.length === 1
    ? matches[0]
    : matches.includes(expectedIndex)
      ? expectedIndex
      : undefined;
  if (start === undefined) {
    throw new Error('This hunk no longer matches the loaded file. Reload the diff before editing.');
  }
  const replacement = replacementText.length > 0 ? replacementText.split('\n') : [];
  return [
    ...lines.slice(0, start),
    ...replacement,
    ...lines.slice(start + hunk.currentLines.length),
  ].join('\n');
}

export function revertHunkInContent(content: string, hunk: MultiBufferHunk): string {
  return replaceHunkInContent(content, hunk, hunk.originalLines.join('\n'));
}

export async function saveMultiBufferContent(params: {
  writer: MultiBufferWriter;
  workspacePath: string;
  filePath: string;
  content: string;
  expectedMtimeMs: number | null;
}): Promise<OrchWriteFileResult> {
  if (params.expectedMtimeMs === null) {
    await params.writer.create(params.workspacePath, params.filePath);
    return params.writer.write(params.workspacePath, params.filePath, params.content);
  }
  return params.writer.write(
    params.workspacePath,
    params.filePath,
    params.content,
    params.expectedMtimeMs,
  );
}
