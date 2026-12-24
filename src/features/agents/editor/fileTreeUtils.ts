import type { OrchGitStatusCode, OrchTreeEntry } from '@/core/desktop/orchestrationBridge';

export interface TreeNode {
  path: string;
  name: string;
  kind: 'file' | 'dir';
  gitStatus?: OrchGitStatusCode;
  children: TreeNode[];
}

export interface VisibleTreeRow {
  node: TreeNode;
  depth: number;
  expanded: boolean;
}

const STATUS_PRIORITY: Record<OrchGitStatusCode, number> = {
  C: 6,
  D: 5,
  M: 4,
  R: 3,
  A: 2,
  U: 1,
};

/** Builds a sorted hierarchical folder tree from flat relative entries. */
export function buildFolderTree(entries: readonly OrchTreeEntry[]): TreeNode[] {
  const roots: TreeNode[] = [];
  const byPath = new Map<string, TreeNode>();

  const ensureDir = (dirPath: string): TreeNode => {
    const existing = byPath.get(dirPath);
    if (existing) return existing;
    const slash = dirPath.lastIndexOf('/');
    const name = slash >= 0 ? dirPath.slice(slash + 1) : dirPath;
    const node: TreeNode = { path: dirPath, name, kind: 'dir', children: [] };
    byPath.set(dirPath, node);
    if (slash >= 0) {
      const parent = ensureDir(dirPath.slice(0, slash));
      parent.children.push(node);
    } else {
      roots.push(node);
    }
    return node;
  };

  for (const entry of entries) {
    if (entry.kind === 'dir') {
      ensureDir(entry.path);
      continue;
    }
    if (byPath.has(entry.path)) continue;
    const node: TreeNode = {
      path: entry.path,
      name: entry.name,
      kind: 'file',
      ...(entry.gitStatus !== undefined ? { gitStatus: entry.gitStatus } : {}),
      children: [],
    };
    byPath.set(entry.path, node);
    const slash = entry.path.lastIndexOf('/');
    if (slash >= 0) {
      ensureDir(entry.path.slice(0, slash)).children.push(node);
    } else {
      roots.push(node);
    }
  }

  const sortNodes = (list: TreeNode[]): void => {
    list.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });
    for (const item of list) {
      if (item.children.length > 0) sortNodes(item.children);
    }
  };
  sortNodes(roots);
  return roots;
}

/** Rolls up highest-priority descendant git status onto every parent folder path. */
export function buildFolderGitRollup(
  entries: readonly OrchTreeEntry[],
): Map<string, OrchGitStatusCode> {
  const map = new Map<string, OrchGitStatusCode>();
  for (const entry of entries) {
    if (entry.kind !== 'file' || !entry.gitStatus) continue;
    const code = entry.gitStatus;
    let cursor = entry.path;
    let slash = cursor.lastIndexOf('/');
    while (slash > 0) {
      cursor = cursor.slice(0, slash);
      const prev = map.get(cursor);
      if (!prev || STATUS_PRIORITY[code] > STATUS_PRIORITY[prev]) {
        map.set(cursor, code);
      }
      slash = cursor.lastIndexOf('/');
    }
  }
  return map;
}

function subtreeMatches(node: TreeNode, needle: string): boolean {
  if (node.path.toLowerCase().includes(needle) || node.name.toLowerCase().includes(needle)) {
    return true;
  }
  return node.children.some((child) => subtreeMatches(child, needle));
}

/** Flattens visible rows respecting collapsed dirs, auto-expanding matches during filter. */
export function flattenVisibleTree(
  roots: readonly TreeNode[],
  expanded: ReadonlySet<string>,
  filterQuery: string,
): VisibleTreeRow[] {
  const needle = filterQuery.trim().toLowerCase();
  const rows: VisibleTreeRow[] = [];

  const visit = (nodes: readonly TreeNode[], depth: number): void => {
    for (const node of nodes) {
      if (needle && !subtreeMatches(node, needle)) continue;
      const isExpanded = node.kind === 'dir' && (Boolean(needle) || expanded.has(node.path));
      rows.push({ node, depth, expanded: isExpanded });
      if (node.kind === 'dir' && isExpanded) {
        visit(node.children, depth + 1);
      }
    }
  };
  visit(roots, 0);
  return rows;
}

export function parseQuickOpenTarget(raw: string): { query: string; line?: number } {
  const trimmed = raw.trim();
  const match = /^(.+?):(\d+)(?::\d+)?$/.exec(trimmed);
  if (!match) return { query: trimmed };
  const line = Number.parseInt(match[2] ?? '', 10);
  return {
    query: (match[1] ?? '').trim(),
    ...(Number.isFinite(line) && line > 0 ? { line } : {}),
  };
}

export function rankQuickOpenFiles(
  entries: readonly OrchTreeEntry[],
  rawQuery: string,
  limit = 40,
): OrchTreeEntry[] {
  const { query } = parseQuickOpenTarget(rawQuery);
  const files = entries.filter((e) => e.kind === 'file');
  const q = query.toLowerCase();
  if (!q) return files.slice(0, limit);

  const scored: { entry: OrchTreeEntry; score: number }[] = [];
  for (const entry of files) {
    const nameLower = entry.name.toLowerCase();
    const pathLower = entry.path.toLowerCase();
    let score = 0;
    if (nameLower === q) score = 1000;
    else if (nameLower.startsWith(q)) score = 700 - nameLower.length;
    else if (nameLower.includes(q)) score = 450 - nameLower.indexOf(q);
    else if (pathLower.includes(q)) score = 250 - pathLower.indexOf(q);
    else {
      // Ordered subsequence fuzzy match
      let qi = 0;
      for (let i = 0; i < pathLower.length && qi < q.length; i += 1) {
        if (pathLower[i] === q[qi]) qi += 1;
      }
      if (qi === q.length) score = 100 - Math.min(80, pathLower.length);
    }
    if (score > 0) scored.push({ entry, score });
  }
  scored.sort((a, b) => b.score - a.score || a.entry.path.localeCompare(b.entry.path));
  return scored.slice(0, limit).map((item) => item.entry);
}
