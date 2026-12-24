import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronRight,
  Eye,
  EyeOff,
  FileCode2,
  FileJson,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  ListCollapse,
  Loader2,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';

import {
  orchestrationBridge,
  type OrchGitStatusCode,
  type OrchSearchMatch,
  type OrchTreeEntry,
} from '@/core/desktop/orchestrationBridge';
import { cx } from '@/core/utils/cx';
import { BRAIN_FILE_DRAG_MIME } from '../chat/contextChips';
import { repoBasename } from '../studio/agentMeta';
import {
  buildFolderGitRollup,
  buildFolderTree,
  flattenVisibleTree,
} from './fileTreeUtils';

type ExplorerViewMode = 'names' | 'contents';

type InlineAction =
  | { kind: 'create'; entryKind: 'file' | 'dir'; parentDir: string }
  | { kind: 'rename'; targetPath: string; entryKind: 'file' | 'dir' };

function fileIcon(name: string) {
  const lower = name.toLowerCase();
  if (lower.endsWith('.json') || lower.endsWith('.jsonc')) return FileJson;
  if (lower.endsWith('.md') || lower.endsWith('.mdx') || lower.endsWith('.txt') || lower.endsWith('.pdf')) {
    return FileText;
  }
  return FileCode2;
}

function gitColorClass(code: OrchGitStatusCode): string {
  switch (code) {
    case 'A':
    case 'U':
      return 'text-positive';
    case 'D':
    case 'C':
      return 'text-negative';
    default:
      return 'text-warning';
  }
}

interface Props {
  workspacePath: string | null;
  branch?: string | null;
  activeFilePath: string | null;
  entries: readonly OrchTreeEntry[];
  loading: boolean;
  showHidden: boolean;
  createTriggerNonce?: number;
  onToggleHidden: () => void;
  onRefresh: () => void;
  onPickFolder: () => void;
  onOpenFile: (relPath: string, opts: { preview: boolean; jumpLine?: number }) => void;
  onEntryRenamed?: (oldRelPath: string, newRelPath: string) => void;
}

export function FolderExplorer({
  workspacePath,
  branch,
  activeFilePath,
  entries,
  loading,
  showHidden,
  createTriggerNonce,
  onToggleHidden,
  onRefresh,
  onPickFolder,
  onOpenFile,
  onEntryRenamed,
}: Props) {
  const [viewMode, setViewMode] = useState<ExplorerViewMode>('names');
  const [nameQuery, setNameQuery] = useState('');
  const [contentQuery, setContentQuery] = useState('');
  const [searchState, setSearchState] = useState<{
    query: string;
    loading: boolean;
    matches: OrchSearchMatch[];
  }>({ query: '', loading: false, matches: [] });
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(['src', 'desktop', 'app', 'lib']));
  const [inlineAction, setInlineAction] = useState<InlineAction | null>(null);
  const [inlineDraft, setInlineDraft] = useState('');
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(null);
  const [handledCreateNonce, setHandledCreateNonce] = useState(0);

  // Trigger inline New File when user clicks "New File" from the + tab popover.
  if (
    createTriggerNonce !== undefined &&
    createTriggerNonce > 0 &&
    createTriggerNonce !== handledCreateNonce &&
    workspacePath
  ) {
    setHandledCreateNonce(createTriggerNonce);
    setViewMode('names');
    setInlineAction({ kind: 'create', entryKind: 'file', parentDir: '' });
    setInlineDraft('');
    setInlineError(null);
  }

  // Debounced workspace content search (Orca `Contents` pane).
  useEffect(() => {
    if (!workspacePath || viewMode !== 'contents') return;
    const trimmed = contentQuery.trim();
    if (trimmed.length < 2) return;
    let active = true;
    const timer = window.setTimeout(() => {
      setSearchState((prev) => ({ ...prev, query: trimmed, loading: true }));
      void orchestrationBridge()
        .searchWorkspace(workspacePath, trimmed)
        .then((matches) => {
          if (active) setSearchState({ query: trimmed, loading: false, matches });
        })
        .catch(() => {
          if (active) setSearchState({ query: trimmed, loading: false, matches: [] });
        });
    }, 180);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [contentQuery, viewMode, workspacePath]);

  const treeRoots = useMemo(() => buildFolderTree(entries), [entries]);
  const folderGitRollup = useMemo(() => buildFolderGitRollup(entries), [entries]);
  const visibleRows = useMemo(
    () => flattenVisibleTree(treeRoots, expanded, nameQuery),
    [expanded, nameQuery, treeRoots],
  );

  const groupedMatches = useMemo(() => {
    if (contentQuery.trim().length < 2) return [];
    const byFile = new Map<string, OrchSearchMatch[]>();
    for (const m of searchState.matches) {
      const list = byFile.get(m.path);
      if (list) list.push(m);
      else byFile.set(m.path, [m]);
    }
    return Array.from(byFile.entries());
  }, [contentQuery, searchState.matches]);

  const toggleDir = useCallback((dirPath: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  }, []);

  const startCreate = (entryKind: 'file' | 'dir', parentDir: string): void => {
    if (parentDir) {
      setExpanded((prev) => new Set(prev).add(parentDir));
    }
    setViewMode('names');
    setInlineAction({ kind: 'create', entryKind, parentDir });
    setInlineDraft('');
    setInlineError(null);
  };

  const startRename = (targetPath: string, entryKind: 'file' | 'dir'): void => {
    const slash = targetPath.lastIndexOf('/');
    const base = slash >= 0 ? targetPath.slice(slash + 1) : targetPath;
    setInlineAction({ kind: 'rename', targetPath, entryKind });
    setInlineDraft(base);
    setInlineError(null);
  };

  const commitInlineAction = async (): Promise<void> => {
    if (!workspacePath || !inlineAction) return;
    const raw = inlineDraft.trim().replace(/^\/+|\/+$/g, '');
    if (!raw) {
      setInlineAction(null);
      setInlineError(null);
      return;
    }
    try {
      if (inlineAction.kind === 'create') {
        const relPath = inlineAction.parentDir ? `${inlineAction.parentDir}/${raw}` : raw;
        await orchestrationBridge().createEntry(workspacePath, relPath, inlineAction.entryKind);
        setInlineAction(null);
        setInlineError(null);
        onRefresh();
        if (inlineAction.entryKind === 'file') {
          onOpenFile(relPath, { preview: false });
        } else {
          setExpanded((prev) => new Set(prev).add(relPath));
        }
      } else {
        const slash = inlineAction.targetPath.lastIndexOf('/');
        const parent = slash >= 0 ? inlineAction.targetPath.slice(0, slash) : '';
        const nextRel = parent ? `${parent}/${raw}` : raw;
        if (nextRel !== inlineAction.targetPath) {
          await orchestrationBridge().renameEntry(workspacePath, inlineAction.targetPath, nextRel);
          onEntryRenamed?.(inlineAction.targetPath, nextRel);
          onRefresh();
        }
        setInlineAction(null);
        setInlineError(null);
      }
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDelete = async (relPath: string): Promise<void> => {
    if (!workspacePath) return;
    try {
      await orchestrationBridge().deleteEntry(workspacePath, relPath);
      setConfirmDeletePath(null);
      onRefresh();
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : String(err));
    }
  };

  if (!workspacePath) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-4 py-10 text-center">
        <Folder size={22} className="text-ink-faint" aria-hidden />
        <div className="flex flex-col gap-1">
          <p className="text-xs font-medium text-ink-hi">No folder open</p>
          <p className="text-2xs text-ink-lo">
            Open a local project folder to browse files, edit code, and run agents.
          </p>
        </div>
        <button
          type="button"
          onClick={onPickFolder}
          className="inline-flex items-center gap-1.5 rounded-sm border border-soft bg-raised px-3 py-1.5 text-xs text-ink-hi hover:border-accent"
        >
          <FolderOpen size={13} aria-hidden /> Open Folder
        </button>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Orca FileExplorerToolbar */}
      <div className="flex h-8 shrink-0 items-center justify-between gap-1 border-b border-hair px-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            title="Auto-syncing folder changes live"
            className={cx(
              'size-1.5 shrink-0 rounded-full transition-colors',
              loading ? 'animate-pulse bg-accent' : 'bg-positive/80',
            )}
            aria-hidden
          />
          <span className="truncate text-xs font-medium text-ink-hi" title={workspacePath}>
            {repoBasename(workspacePath)}
          </span>
          {branch && (
            <span className="truncate font-mono text-[10px] text-ink-faint">{branch}</span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            title="New file"
            aria-label="New file"
            onClick={() => { startCreate('file', ''); }}
            className="grid size-6 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi"
          >
            <FilePlus size={12} aria-hidden />
          </button>
          <button
            type="button"
            title="New folder"
            aria-label="New folder"
            onClick={() => { startCreate('dir', ''); }}
            className="grid size-6 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi"
          >
            <FolderPlus size={12} aria-hidden />
          </button>
          <button
            type="button"
            title="Collapse all folders"
            aria-label="Collapse all folders"
            onClick={() => { setExpanded(new Set()); }}
            className="grid size-6 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi"
          >
            <ListCollapse size={12} aria-hidden />
          </button>
          <button
            type="button"
            title={showHidden ? 'Hide dotfiles' : 'Show dotfiles'}
            aria-label={showHidden ? 'Hide dotfiles' : 'Show dotfiles'}
            onClick={onToggleHidden}
            className={cx(
              'grid size-6 place-items-center rounded-xs hover:bg-raised hover:text-ink-hi',
              showHidden ? 'text-ink-hi' : 'text-ink-faint',
            )}
          >
            {showHidden ? <Eye size={12} aria-hidden /> : <EyeOff size={12} aria-hidden />}
          </button>
          <button
            type="button"
            title="Refresh explorer"
            aria-label="Refresh explorer"
            onClick={onRefresh}
            className="grid size-6 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi"
          >
            <RefreshCw size={11} className={cx(loading && 'animate-spin')} aria-hidden />
          </button>
        </div>
      </div>

      {/* Orca Names | Contents Segmented Query Strip */}
      <div className="flex shrink-0 flex-col gap-1.5 border-b border-hair p-2">
        <div
          role="tablist"
          aria-label="Explorer search mode"
          className="grid grid-cols-2 rounded-sm border border-hair bg-inset p-0.5"
        >
          {(['names', 'contents'] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={viewMode === m}
              onClick={() => { setViewMode(m); }}
              className={cx(
                'rounded-xs py-0.5 text-2xs font-medium capitalize transition-colors',
                viewMode === m ? 'bg-raised text-ink-hi' : 'text-ink-lo hover:text-ink-hi',
              )}
            >
              {m}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5 rounded-sm border border-hair bg-inset px-2 py-1 focus-within:border-soft">
          <Search size={11} className="shrink-0 text-ink-faint" aria-hidden />
          {viewMode === 'names' ? (
            <input
              type="text"
              value={nameQuery}
              onChange={(e) => { setNameQuery(e.target.value); }}
              placeholder="Filter file names…"
              aria-label="Filter file names"
              className="min-w-0 flex-1 bg-transparent text-xs text-ink-hi placeholder:text-ink-faint focus:outline-none"
            />
          ) : (
            <input
              type="text"
              value={contentQuery}
              onChange={(e) => { setContentQuery(e.target.value); }}
              placeholder="Search text across files…"
              aria-label="Search file contents"
              className="min-w-0 flex-1 bg-transparent text-xs text-ink-hi placeholder:text-ink-faint focus:outline-none"
            />
          )}
          {(viewMode === 'names' ? nameQuery : contentQuery) && (
            <button
              type="button"
              aria-label="Clear filter"
              onClick={() => {
                if (viewMode === 'names') setNameQuery('');
                else setContentQuery('');
              }}
              className="text-ink-faint hover:text-ink-hi"
            >
              <X size={11} aria-hidden />
            </button>
          )}
        </div>
      </div>

      {/* Inline create banner for root creation or error feedback */}
      {inlineAction?.kind === 'create' && (
        <div className="shrink-0 border-b border-hair bg-inset/70 px-2 py-1.5">
          <p className="mb-1 font-mono text-[10px] text-ink-faint">
            New {inlineAction.entryKind}
            {inlineAction.parentDir ? ` in ${inlineAction.parentDir}/` : ' at root'}
          </p>
          <div className="flex items-center gap-1">
            <input
              type="text"
              autoFocus
              value={inlineDraft}
              onChange={(e) => { setInlineDraft(e.target.value); }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void commitInlineAction();
                } else if (e.key === 'Escape') {
                  setInlineAction(null);
                  setInlineError(null);
                }
              }}
              placeholder={inlineAction.entryKind === 'file' ? 'filename.ts' : 'folder-name'}
              className="min-w-0 flex-1 rounded-xs border border-soft bg-void px-2 py-1 font-mono text-2xs text-ink-hi focus:outline-none"
            />
            <button
              type="button"
              onClick={() => { void commitInlineAction(); }}
              className="rounded-xs bg-accent px-2 py-1 text-2xs font-medium text-void"
            >
              Add
            </button>
          </div>
        </div>
      )}

      {inlineError && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-negative/30 bg-negative/10 px-2.5 py-1 text-2xs text-negative">
          <span className="truncate">{inlineError}</span>
          <button
            type="button"
            onClick={() => { setInlineError(null); }}
            className="shrink-0 hover:text-ink-hi"
          >
            <X size={11} aria-hidden />
          </button>
        </div>
      )}

      {/* Body: Names Tree vs Contents Grep */}
      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        {viewMode === 'names' ? (
          visibleRows.length === 0 ? (
            <p className="px-3 py-6 text-center text-2xs text-ink-faint">
              {loading ? 'Loading workspace tree…' : nameQuery ? 'No matching files.' : 'Folder is empty.'}
            </p>
          ) : (
            <ul role="tree" aria-label="Project files" className="flex flex-col">
              {visibleRows.map(({ node, depth, expanded: isOpen }) => {
                const isDir = node.kind === 'dir';
                const isSelected = !isDir && activeFilePath === node.path;
                const isRenaming =
                  inlineAction?.kind === 'rename' && inlineAction.targetPath === node.path;
                const isConfirmingDelete = confirmDeletePath === node.path;
                const gitCode = isDir ? folderGitRollup.get(node.path) : node.gitStatus;
                const FileIcon = isDir ? (isOpen ? FolderOpen : Folder) : fileIcon(node.name);

                return (
                  <li key={node.path} role="treeitem" aria-expanded={isDir ? isOpen : undefined}>
                    {isRenaming ? (
                      <div
                        className="flex items-center gap-1 py-0.5 pr-2"
                        style={{ paddingLeft: `${String(depth * 14 + 8)}px` }}
                      >
                        <input
                          type="text"
                          autoFocus
                          value={inlineDraft}
                          onChange={(e) => { setInlineDraft(e.target.value); }}
                          onBlur={() => { void commitInlineAction(); }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void commitInlineAction();
                            } else if (e.key === 'Escape') {
                              setInlineAction(null);
                              setInlineError(null);
                            }
                          }}
                          className="min-w-0 flex-1 rounded-xs border border-accent bg-void px-1.5 py-0.5 font-mono text-2xs text-ink-hi focus:outline-none"
                        />
                      </div>
                    ) : (
                      <div
                        data-selected={isSelected ? 'true' : undefined}
                        draggable={!isDir}
                        onDragStart={(e) => {
                          if (isDir) return;
                          e.dataTransfer.setData(BRAIN_FILE_DRAG_MIME, node.path);
                          e.dataTransfer.setData('text/plain', node.path);
                          e.dataTransfer.effectAllowed = 'copy';
                        }}
                        className={cx(
                          'group flex h-6.5 items-center gap-1 pr-1.5 text-xs transition-colors',
                          isSelected
                            ? 'bg-raised text-ink-hi'
                            : 'text-ink-lo hover:bg-raised/55 hover:text-ink-hi',
                        )}
                        style={{ paddingLeft: `${String(depth * 14 + 6)}px` }}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            if (isDir) toggleDir(node.path);
                            else onOpenFile(node.path, { preview: true });
                          }}
                          onDoubleClick={() => {
                            if (!isDir) onOpenFile(node.path, { preview: false });
                          }}
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                        >
                          {isDir ? (
                            <ChevronRight
                              size={11}
                              className={cx(
                                'shrink-0 text-ink-faint transition-transform duration-(--duration-micro)',
                                isOpen && 'rotate-90',
                              )}
                              aria-hidden
                            />
                          ) : (
                            <span className="w-2.75 shrink-0" aria-hidden />
                          )}
                          <FileIcon
                            size={12}
                            className={cx(
                              'shrink-0',
                              isDir
                                ? 'text-ink-lo'
                                : gitCode
                                  ? gitColorClass(gitCode)
                                  : node.name.toLowerCase().endsWith('.pdf')
                                    ? 'text-negative/85'
                                    : 'text-ink-faint',
                            )}
                            aria-hidden
                          />
                          <span
                            className={cx(
                              'min-w-0 flex-1 truncate',
                              !isDir && gitCode && gitColorClass(gitCode),
                            )}
                          >
                            {node.name}
                          </span>
                        </button>

                        {/* Hover actions or delete confirmation */}
                        {isConfirmingDelete ? (
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() => { void handleDelete(node.path); }}
                              className="rounded-xs bg-negative px-1.5 py-0.5 text-[10px] font-medium text-void"
                            >
                              Trash
                            </button>
                            <button
                              type="button"
                              onClick={() => { setConfirmDeletePath(null); }}
                              className="rounded-xs px-1 py-0.5 text-[10px] text-ink-faint hover:text-ink-hi"
                            >
                              No
                            </button>
                          </div>
                        ) : (
                          <>
                            <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
                              {isDir && (
                                <button
                                  type="button"
                                  title="New file here"
                                  aria-label={`New file in ${node.name}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    startCreate('file', node.path);
                                  }}
                                  className="grid size-5 place-items-center rounded-xs text-ink-faint hover:bg-base hover:text-ink-hi"
                                >
                                  <FilePlus size={10} aria-hidden />
                                </button>
                              )}
                              <button
                                type="button"
                                title="Rename"
                                aria-label={`Rename ${node.name}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  startRename(node.path, node.kind);
                                }}
                                className="grid size-5 place-items-center rounded-xs text-ink-faint hover:bg-base hover:text-ink-hi"
                              >
                                <Pencil size={10} aria-hidden />
                              </button>
                              <button
                                type="button"
                                title="Move to Trash"
                                aria-label={`Delete ${node.name}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setConfirmDeletePath(node.path);
                                }}
                                className="grid size-5 place-items-center rounded-xs text-ink-faint hover:bg-base hover:text-negative"
                              >
                                <Trash2 size={10} aria-hidden />
                              </button>
                            </div>

                            {/* Git status letter (file) or dot rollup (folder) */}
                            {gitCode && (
                              <span
                                className={cx(
                                  'ml-1 shrink-0 font-mono text-[10px] font-semibold group-hover:hidden',
                                  gitColorClass(gitCode),
                                )}
                              >
                                {isDir ? '•' : gitCode}
                              </span>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )
        ) : (
          <div className="flex flex-col gap-2 px-2 py-1">
            {contentQuery.trim().length < 2 ? (
              <p className="px-2 py-6 text-center text-2xs text-ink-faint">
                Type at least 2 characters to search across workspace files.
              </p>
            ) : searchState.loading ? (
              <div className="flex items-center justify-center gap-1.5 py-6 text-2xs text-ink-faint">
                <Loader2 size={12} className="animate-spin" aria-hidden /> Searching…
              </div>
            ) : groupedMatches.length === 0 ? (
              <p className="px-2 py-6 text-center text-2xs text-ink-faint">
                No matches for “{contentQuery.trim()}”.
              </p>
            ) : (
              groupedMatches.map(([filePath, fileMatches]) => (
                <div key={filePath} className="flex flex-col gap-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      onOpenFile(filePath, {
                        preview: false,
                        ...(fileMatches[0]?.line !== undefined ? { jumpLine: fileMatches[0].line } : {}),
                      });
                    }}
                    className="flex items-center justify-between gap-2 rounded-xs px-1.5 py-1 text-left font-mono text-2xs font-medium text-ink-hi hover:bg-raised"
                  >
                    <span className="truncate">{filePath}</span>
                    <span className="shrink-0 text-[10px] text-ink-faint">
                      {String(fileMatches.length)}
                    </span>
                  </button>
                  {fileMatches.map((m, idx) => (
                    <button
                      key={`${filePath}:${String(m.line)}:${String(idx)}`}
                      type="button"
                      onClick={() => {
                        onOpenFile(filePath, { preview: false, jumpLine: m.line });
                      }}
                      className="flex items-baseline gap-2 rounded-xs px-2 py-0.5 text-left font-mono text-[11px] text-ink-lo hover:bg-raised/60 hover:text-ink-hi"
                    >
                      <span className="w-7 shrink-0 text-right text-ink-faint tnum">
                        {String(m.line)}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{m.text.trim()}</span>
                    </button>
                  ))}
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}
