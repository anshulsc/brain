import type { OrchBridge, OrchWorkspaceFile } from '@/core/desktop/orchestrationBridge';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  chipLabel,
  formatWorkspaceContextChips,
  makeFileChip,
  makeRepoMapChip,
  type WorkspaceRepoMapContext,
  type WorkspaceRepoMapOptions,
} from './contextChips';

const getWorkspaceRepoMap = vi.fn<
  (workspacePath: string, options: WorkspaceRepoMapOptions) => Promise<WorkspaceRepoMapContext>
>();
const readWorkspaceFile = vi.fn<OrchBridge['readWorkspaceFile']>();
const getWorkspaceDiff = vi.fn<OrchBridge['getWorkspaceDiff']>();

function sourceFile(content: string): OrchWorkspaceFile {
  return { path: 'src/a.ts', content, mtimeMs: 1, size: content.length, truncated: false, binary: false };
}

function installBridge(): void {
  vi.stubGlobal('window', {
    brainOrch: {
      getWorkspaceRepoMap,
      readWorkspaceFile,
      getWorkspaceDiff,
    } as unknown as OrchBridge,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('#repomap workspace context chip', () => {
  it('has stable labels and identifiers', () => {
    expect(makeRepoMapChip()).toEqual({ id: 'repomap', kind: 'repomap' });
    expect(chipLabel(makeRepoMapChip())).toBe('#repomap');
  });

  it('formats the real repo map and personalizes it with attached files', async () => {
    installBridge();
    getWorkspaceRepoMap.mockResolvedValue({
      markdown: '# Repo Map (merkle:abc123)\n\nsrc/a.ts\n  L1 [function] exported(): void\n',
      estimatedTokens: 18,
    });
    readWorkspaceFile.mockResolvedValue(sourceFile('export const selected = true;\n'));

    const formatted = await formatWorkspaceContextChips('/repo', [
      makeFileChip('/src/a.ts'),
      makeRepoMapChip(),
    ]);

    expect(getWorkspaceRepoMap).toHaveBeenCalledOnce();
    expect(getWorkspaceRepoMap).toHaveBeenCalledWith('/repo', {
      focusFiles: ['src/a.ts'],
      maxTokens: 2_000,
    });
    expect(formatted).toContain('## Attached Workspace Context');
    expect(formatted).toContain('### File: `src/a.ts`');
    expect(formatted).toContain('### Repository Map');
    expect(formatted).toContain('# Repo Map (merkle:abc123)');
    expect(formatted).toContain('L1 [function] exported(): void');
  });

  it('keeps other context when repo-map generation is unavailable or fails', async () => {
    installBridge();
    getWorkspaceRepoMap.mockRejectedValue(new Error('index failed'));
    readWorkspaceFile.mockResolvedValue(sourceFile('contents\n'));

    const formatted = await formatWorkspaceContextChips('/repo', [
      makeRepoMapChip(),
      makeFileChip('src/a.ts'),
    ]);
    expect(formatted).toContain('### File: `src/a.ts`');
    expect(formatted).not.toContain('### Repository Map');
  });
});
