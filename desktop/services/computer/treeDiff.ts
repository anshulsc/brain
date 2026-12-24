// Adapted from stablyai/orca src/main/computer/computer-snapshot-tree-diff.ts
// MIT License — Copyright (c) 2026 Lovecast Inc.

export interface ComputerTreeElement {
  index: number;
  depth: number;
  lines: string[];
}

export interface ParsedComputerTree {
  header: string[];
  elements: ComputerTreeElement[];
  footer: string[];
}

export interface ComputerTreeDiff {
  text: string;
  changed: number;
  added: number;
  removed: number;
}

export interface ComputerTreeSnapshot {
  snapshotId: string;
  pid: number;
  windowKey: string;
  treeText: string;
}

export interface AppliedTreeDiff {
  treeText: string;
  diff?: {
    baseSnapshotId: string;
    changed: number;
    added: number;
    removed: number;
  };
}

const MAX_BASELINES = 32;
const MAX_BASELINE_AGE_MS = 2 * 60 * 1000;
const MAX_DIFF_TO_FULL_RATIO = 0.5;
const ELEMENT_LINE = /^( *)(\d+)\b/;

export function parseComputerTreeText(text: string): ParsedComputerTree {
  const rawLines = text.split('\n');
  const header: string[] = [];
  const elements: ComputerTreeElement[] = [];
  const footer: string[] = [];
  let current: ComputerTreeElement | null = null;
  let inFooter = false;

  for (const line of rawLines) {
    if (!inFooter && line.startsWith('Visible elements:')) {
      inFooter = true;
      current = null;
      footer.push(line);
      continue;
    }
    if (inFooter) {
      footer.push(line);
      continue;
    }
    const match = ELEMENT_LINE.exec(line);
    if (match) {
      const spaces = match[1] ?? '';
      const index = Number(match[2]);
      current = { index, depth: Math.floor(spaces.length / 2), lines: [line] };
      elements.push(current);
      continue;
    }
    if (current) {
      current.lines.push(line);
    } else {
      header.push(line);
    }
  }
  return { header, elements, footer };
}

export function joinComputerTreeText(
  header: readonly string[],
  body: readonly string[],
  footer: readonly string[],
): string {
  return [...header, ...body, ...footer].join('\n');
}

function elementParents(elements: readonly ComputerTreeElement[]): Map<number, number | undefined> {
  const parents = new Map<number, number | undefined>();
  const path: number[] = [];
  for (const element of elements) {
    path.length = Math.min(path.length, element.depth);
    parents.set(element.index, path.at(-1));
    path[element.depth] = element.index;
  }
  return parents;
}

export function formatIndexRanges(indexes: readonly number[]): string {
  if (indexes.length === 0) return '';
  const sorted = [...indexes].sort((a, b) => a - b);
  const ranges: string[] = [];
  let start = sorted[0] ?? 0;
  let end = start;
  for (const index of sorted.slice(1)) {
    if (index === end + 1) {
      end = index;
      continue;
    }
    ranges.push(start === end ? String(start) : `${String(start)}-${String(end)}`);
    start = index;
    end = index;
  }
  ranges.push(start === end ? String(start) : `${String(start)}-${String(end)}`);
  return ranges.join(', ');
}

/**
 * Emits a compact diff when elements only changed in place or were removed.
 * Added, moved, or reparented controls return null so the caller sends the full tree.
 */
export function diffComputerTreeText(previous: string, next: string): ComputerTreeDiff | null {
  const before = parseComputerTreeText(previous);
  const after = parseComputerTreeText(next);
  if (before.elements.length === 0 || after.elements.length === 0) return null;

  const beforeParents = elementParents(before.elements);
  const afterParents = elementParents(after.elements);
  const afterIndexes = new Set(after.elements.map((element) => element.index));
  const retainedBefore = before.elements.filter((element) => afterIndexes.has(element.index));

  const body: string[] = [];
  let changed = 0;

  for (const [position, element] of after.elements.entries()) {
    const old = retainedBefore[position];
    if (
      !old ||
      old.index !== element.index ||
      old.depth !== element.depth ||
      beforeParents.get(element.index) !== afterParents.get(element.index)
    ) {
      return null;
    }
    if (old.lines.join('\n') !== element.lines.join('\n')) {
      changed += 1;
      body.push(...element.lines.map((line) => `~ ${line}`));
    }
  }

  const removedIndexes = before.elements
    .map((element) => element.index)
    .filter((index) => !afterIndexes.has(index));
  if (removedIndexes.length > 0) {
    body.push(`- ${formatIndexRanges(removedIndexes)}`);
  }

  const summary = { changed, added: 0, removed: removedIndexes.length };
  if (body.length === 0) {
    return {
      ...summary,
      text: joinComputerTreeText(
        after.header,
        ['No change in the accessibility tree since the previous snapshot.'],
        after.footer,
      ),
    };
  }

  const text = joinComputerTreeText(
    after.header,
    [
      'Changes since previous snapshot (~ changed, - removed). Unchanged elements keep their indexes.',
      ...body,
    ],
    after.footer,
  );
  return text.length > next.length * MAX_DIFF_TO_FULL_RATIO ? null : { ...summary, text };
}

interface Baseline {
  windowKey: string;
  snapshotId: string;
  treeText: string;
  createdAtMs: number;
}

export class ComputerTreeBaselines {
  private readonly entries = new Map<string, Baseline>();

  apply(
    snapshot: ComputerTreeSnapshot,
    options: { namespace?: string; useDiff?: boolean } = {},
  ): AppliedTreeDiff {
    const key = `${options.namespace ?? 'default'}\u0000${String(snapshot.pid)}`;
    this.prune();
    const previous = this.entries.get(key);
    this.entries.delete(key);
    this.entries.set(key, {
      windowKey: snapshot.windowKey,
      snapshotId: snapshot.snapshotId,
      treeText: snapshot.treeText,
      createdAtMs: Date.now(),
    });

    if (options.useDiff !== true || !previous || previous.windowKey !== snapshot.windowKey) {
      return { treeText: snapshot.treeText };
    }
    const diff = diffComputerTreeText(previous.treeText, snapshot.treeText);
    if (!diff) return { treeText: snapshot.treeText };
    return {
      treeText: diff.text,
      diff: {
        baseSnapshotId: previous.snapshotId,
        changed: diff.changed,
        added: diff.added,
        removed: diff.removed,
      },
    };
  }

  clear(): void {
    this.entries.clear();
  }

  private prune(): void {
    const cutoff = Date.now() - MAX_BASELINE_AGE_MS;
    for (const [key, entry] of this.entries) {
      if (this.entries.size > MAX_BASELINES || entry.createdAtMs < cutoff) {
        this.entries.delete(key);
      }
    }
  }
}
