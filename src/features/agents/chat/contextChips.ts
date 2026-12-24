import { orchestrationBridge, type OrchBridge } from '@/core/desktop/orchestrationBridge';

export const BRAIN_FILE_DRAG_MIME = 'application/x-brain-workspace-file';

export type WorkspaceContextChip =
  | { id: string; kind: 'file'; relPath: string }
  | { id: string; kind: 'diff' }
  | { id: string; kind: 'status' }
  | { id: string; kind: 'repomap' };

const MAX_CHIP_FILE_CHARS = 8_000;
const MAX_CHIP_DIFF_CHARS = 12_000;
const REPOMAP_TOKEN_BUDGET = 2_000;

export interface WorkspaceRepoMapOptions {
  focusFiles: readonly string[];
  maxTokens: number;
}

export interface WorkspaceRepoMapContext {
  markdown: string;
  estimatedTokens: number;
}

type RepoMapBridge = OrchBridge & {
  getWorkspaceRepoMap?: (
    workspacePath: string,
    options: WorkspaceRepoMapOptions,
  ) => Promise<WorkspaceRepoMapContext>;
};

export function makeFileChip(relPath: string): WorkspaceContextChip {
  const clean = relPath.trim().replace(/^\/+/, '');
  return { id: `file:${clean}`, kind: 'file', relPath: clean };
}

export function makeRepoMapChip(): WorkspaceContextChip {
  return { id: 'repomap', kind: 'repomap' };
}

export function chipLabel(chip: WorkspaceContextChip): string {
  if (chip.kind === 'diff') return '#diff';
  if (chip.kind === 'status') return '#status';
  if (chip.kind === 'repomap') return '#repomap';
  return `#${chip.relPath}`;
}

export function addContextChip(
  current: readonly WorkspaceContextChip[],
  next: WorkspaceContextChip,
): WorkspaceContextChip[] {
  if (current.some((c) => c.id === next.id)) return [...current];
  return [...current, next].slice(0, 10);
}

/**
 * Resolves `#file`, `#diff`, `#status`, and `#repomap` chips against the active workspace and appends
 * a structured `## Attached Workspace Context` block to the prompt.
 */
export async function formatWorkspaceContextChips(
  workspacePath: string | null,
  chips: readonly WorkspaceContextChip[],
): Promise<string> {
  if (!workspacePath || chips.length === 0) return '';
  const blocks: string[] = [];

  for (const chip of chips) {
    if (chip.kind === 'file') {
      try {
        const file = await orchestrationBridge().readWorkspaceFile(workspacePath, chip.relPath);
        if (!file || file.binary) continue;
        const snippet = file.content.slice(0, MAX_CHIP_FILE_CHARS);
        const truncNote = file.content.length > MAX_CHIP_FILE_CHARS ? '\n…(truncated)' : '';
        blocks.push(`### File: \`${chip.relPath}\`\n\n\`\`\`\n${snippet}${truncNote}\n\`\`\``);
      } catch {
        continue;
      }
    } else if (chip.kind === 'diff') {
      try {
        const snap = await orchestrationBridge().getWorkspaceDiff(workspacePath);
        if (!snap) continue;
        const diffBody = snap.diff.trim()
          ? snap.diff.slice(0, MAX_CHIP_DIFF_CHARS)
          : '(working tree clean)';
        blocks.push(`### Git Diff (${snap.branch ?? 'HEAD'})\n\n\`\`\`diff\n${diffBody}\n\`\`\``);
      } catch {
        continue;
      }
    } else if (chip.kind === 'repomap') {
      try {
        const bridge = orchestrationBridge() as RepoMapBridge;
        const map = await bridge.getWorkspaceRepoMap(workspacePath, {
          focusFiles: chips.flatMap((entry) => entry.kind === 'file' ? [entry.relPath] : []),
          maxTokens: REPOMAP_TOKEN_BUDGET,
        });
        if (map.markdown.trim()) blocks.push(`### Repository Map\n\n${map.markdown}`);
      } catch {
        continue;
      }
    } else {
      try {
        const snap = await orchestrationBridge().getWorkspaceDiff(workspacePath);
        if (!snap) continue;
        const statusBody = snap.status.trim() || '(working tree clean)';
        blocks.push(`### Git Status (${snap.branch ?? 'HEAD'})\n\n\`\`\`text\n${statusBody}\n\`\`\``);
      } catch {
        continue;
      }
    }
  }

  if (blocks.length === 0) return '';
  return `\n\n## Attached Workspace Context\n\n${blocks.join('\n\n---\n\n')}`;
}
