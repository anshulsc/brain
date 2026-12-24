import { useMemo, useState } from 'react';
import {
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronRight,
  FolderGit2,
  FolderOpen,
  FolderTree,
  GitBranch,
  MessageSquareText,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';

import { AgentProgressRing } from '@/components/icons/AgentIcons';
import type { AiCliAgentInfo } from '@/core/desktop/aiBridge';
import type {
  OrchRepoSelection,
  OrchRun,
  OrchTreeEntry,
} from '@/core/desktop/orchestrationBridge';
import { cx } from '@/core/utils/cx';
import {
  formatRelativeTime,
  groupRunsByRepo,
  statusDotClass,
  type AgentId,
} from './agentMeta';
import { CliFleetTray } from '../cli/CliFleetTray';
import { FolderExplorer } from '../editor/FolderExplorer';

export type LeftSidebarMode = 'sessions' | 'explorer';

interface Props {
  mode: LeftSidebarMode;
  agents: readonly AiCliAgentInfo[];
  runs: readonly OrchRun[];
  workspaces: readonly OrchRepoSelection[];
  activeWorkspacePath: string | null;
  selectedRunId: string | null;
  activeFilePath: string | null;
  treeEntries: readonly OrchTreeEntry[];
  treeLoading: boolean;
  showHidden: boolean;
  createFileNonce?: number;
  onModeChange: (mode: LeftSidebarMode) => void;
  onSelectWorkspace: (workspacePath: string) => void;
  onPickFolder: () => void;
  onSelectRun: (runId: string) => void;
  onDeleteRun: (runId: string) => void;
  onSaveRunAsNode: (runId: string) => void;
  onNewSession: (opts?: { agentId?: AgentId; repoPath?: string | null }) => void;
  onOpenFile: (relPath: string, opts: { preview: boolean; jumpLine?: number }) => void;
  onEntryRenamed: (oldRelPath: string, newRelPath: string) => void;
  onToggleHidden: () => void;
  onRefreshTree: () => void;
  onRefresh: () => void;
}

export function WorkspaceSidebar({
  mode,
  agents,
  runs,
  workspaces,
  activeWorkspacePath,
  selectedRunId,
  activeFilePath,
  treeEntries,
  treeLoading,
  showHidden,
  createFileNonce,
  onModeChange,
  onSelectWorkspace,
  onPickFolder,
  onSelectRun,
  onDeleteRun,
  onSaveRunAsNode,
  onNewSession,
  onOpenFile,
  onEntryRenamed,
  onToggleHidden,
  onRefreshTree,
  onRefresh,
}: Props) {
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.path === activeWorkspacePath) ?? null,
    [activeWorkspacePath, workspaces],
  );

  const filteredRuns = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return runs;
    return runs.filter(
      (r) =>
        r.objective.toLowerCase().includes(q) ||
        (r.repoPath?.toLowerCase().includes(q) ?? false),
    );
  }, [query, runs]);

  const groups = useMemo(() => groupRunsByRepo(filteredRuns), [filteredRuns]);

  return (
    <aside
      aria-label="Agent IDE sidebar"
      className="flex w-full shrink-0 flex-col border-b border-hair bg-base md:w-64 md:border-b-0 md:border-r"
    >
      {/* Top IDE Sidebar Mode Switch: Sessions | Explorer + Open Folder */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-1.5 border-b border-hair px-2">
        <div
          role="tablist"
          aria-label="Sidebar view"
          className="glide relative grid flex-1 grid-cols-2 rounded-sm border border-hair bg-inset p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'sessions'}
            onClick={() => { onModeChange('sessions'); }}
            className={cx(
              'inline-flex items-center justify-center gap-1 rounded-xs py-0.5 text-2xs font-medium transition-colors',
              mode === 'sessions' ? 'bg-raised text-ink-hi' : 'text-ink-lo hover:text-ink-hi',
            )}
          >
            <MessageSquareText size={11} aria-hidden /> Sessions
          </button>
          <button
            type="button"
            role="tab"
            title="Folder Explorer (⌘E)"
            aria-selected={mode === 'explorer'}
            onClick={() => { onModeChange('explorer'); }}
            className={cx(
              'inline-flex items-center justify-center gap-1 rounded-xs py-0.5 text-2xs font-medium transition-colors',
              mode === 'explorer' ? 'bg-raised text-ink-hi' : 'text-ink-lo hover:text-ink-hi',
            )}
          >
            <FolderTree size={11} aria-hidden /> Explorer
          </button>
        </div>

        <button
          type="button"
          title="Open local project folder"
          aria-label="Open local project folder"
          onClick={onPickFolder}
          className="grid size-6.5 shrink-0 place-items-center rounded-xs border border-hair text-ink-lo hover:bg-raised hover:text-ink-hi"
        >
          <FolderOpen size={12} aria-hidden />
        </button>
        <button
          type="button"
          title="New Agent Chat Session tab (⌘T)"
          aria-label="New agent session"
          onClick={() => { onNewSession({ repoPath: activeWorkspacePath }); }}
          className="grid size-6.5 shrink-0 place-items-center rounded-xs border border-hair text-ink-lo hover:bg-raised hover:text-ink-hi"
        >
          <Plus size={13} aria-hidden />
        </button>
      </div>

      {/* Active project folder selector */}
      {workspaces.length > 0 && (
        <div className="flex shrink-0 items-center gap-1.5 border-b border-hair bg-inset/45 px-2 py-1.5">
          <FolderGit2 size={12} className="shrink-0 text-ink-faint" aria-hidden />
          <select
            aria-label="Active workspace folder"
            value={activeWorkspacePath ?? ''}
            onChange={(e) => {
              if (e.target.value) onSelectWorkspace(e.target.value);
            }}
            className="min-w-0 flex-1 truncate bg-transparent text-xs font-medium text-ink-hi focus:outline-none"
          >
            {workspaces.map((ws) => (
              <option key={ws.path} value={ws.path}>
                {ws.name}{ws.branch ? ` (${ws.branch})` : ''}
              </option>
            ))}
          </select>
          {activeWorkspace?.branch && (
            <span className="hidden shrink-0 items-center gap-0.5 font-mono text-[10px] text-ink-faint xl:inline-flex">
              <GitBranch size={9} aria-hidden />
              <span className="max-w-16 truncate">{activeWorkspace.branch}</span>
            </span>
          )}
        </div>
      )}

      {mode === 'explorer' ? (
        <div className="min-h-0 flex-1 overflow-hidden">
          <FolderExplorer
            workspacePath={activeWorkspacePath}
            branch={activeWorkspace?.branch ?? null}
            activeFilePath={activeFilePath}
            entries={treeEntries}
            loading={treeLoading}
            showHidden={showHidden}
            {...(createFileNonce !== undefined ? { createTriggerNonce: createFileNonce } : {})}
            onToggleHidden={onToggleHidden}
            onRefresh={onRefreshTree}
            onPickFolder={onPickFolder}
            onOpenFile={onOpenFile}
            onEntryRenamed={onEntryRenamed}
          />
        </div>
      ) : (
        <>
          <div className="shrink-0 border-b border-hair px-2 py-1.5">
            <div className="flex items-center gap-1.5 rounded-sm border border-hair bg-inset px-2 py-1 focus-within:border-soft">
              <Search size={11} className="shrink-0 text-ink-faint" aria-hidden />
              <input
                type="text"
                value={query}
                onChange={(e) => { setQuery(e.target.value); }}
                placeholder="Filter agent sessions…"
                aria-label="Filter agent sessions"
                className="min-w-0 flex-1 bg-transparent text-xs text-ink-hi placeholder:text-ink-faint focus:outline-none"
              />
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-2">
            {groups.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-3 py-8 text-center">
                <p className="text-xs text-ink-lo">
                  {runs.length === 0 ? 'No agent sessions yet' : 'No matching sessions'}
                </p>
                {runs.length === 0 && (
                  <div className="flex flex-wrap justify-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => { onNewSession({ repoPath: activeWorkspacePath }); }}
                      className="rounded-sm border border-soft bg-raised px-2.5 py-1 text-2xs text-ink-hi hover:border-accent"
                    >
                      New Session
                    </button>
                    {!activeWorkspacePath && (
                      <button
                        type="button"
                        onClick={onPickFolder}
                        className="rounded-sm border border-hair px-2.5 py-1 text-2xs text-ink-lo hover:bg-raised hover:text-ink-hi"
                      >
                        Open Folder
                      </button>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {groups.map((group) => {
                  const isCollapsed = collapsed[group.key] === true;
                  return (
                    <section key={group.key} aria-label={group.label}>
                      <div className="group/section flex h-7 items-center justify-between gap-1 px-1.5">
                        <button
                          type="button"
                          aria-expanded={!isCollapsed}
                          onClick={() => {
                            setCollapsed((prev) => ({ ...prev, [group.key]: !prev[group.key] }));
                          }}
                          className="flex min-w-0 flex-1 items-center gap-1 text-left text-2xs font-medium text-ink-lo hover:text-ink-hi"
                        >
                          {isCollapsed ? (
                            <ChevronRight size={12} className="shrink-0 text-ink-faint" aria-hidden />
                          ) : (
                            <ChevronDown size={12} className="shrink-0 text-ink-faint" aria-hidden />
                          )}
                          <FolderGit2 size={12} className="shrink-0 text-ink-faint" aria-hidden />
                          <span className="truncate">{group.label}</span>
                          <span className="ml-0.5 shrink-0 font-mono text-[10px] text-ink-faint">
                            {String(group.runs.length)}
                          </span>
                        </button>
                        <button
                          type="button"
                          title={`New session in ${group.label}`}
                          aria-label={`New session in ${group.label}`}
                          onClick={() => { onNewSession({ repoPath: group.repoPath }); }}
                          className="grid size-5 shrink-0 place-items-center rounded-xs text-ink-faint opacity-0 transition-opacity hover:bg-raised hover:text-ink-hi group-hover/section:opacity-100 focus-visible:opacity-100"
                        >
                          <Plus size={12} aria-hidden />
                        </button>
                      </div>

                      {!isCollapsed && (
                        <ul className="mt-0.5 flex flex-col gap-0.5">
                          {group.runs.map((run) => {
                            const current = selectedRunId === run.id;
                            const confirming = confirmDeleteId === run.id;
                            return (
                              <li
                                key={run.id}
                                className={cx(
                                  'group/run flex items-center gap-1 rounded-sm transition-colors',
                                  current
                                    ? 'bg-raised text-ink-hi'
                                    : 'text-ink-lo hover:bg-raised/55 hover:text-ink-hi',
                                )}
                              >
                                <button
                                  type="button"
                                  data-current={current ? 'true' : undefined}
                                  onClick={() => { onSelectRun(run.id); }}
                                  className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pl-2.5 pr-1 text-left"
                                >
                                  {run.status === 'active' ? (
                                    <AgentProgressRing percent={42} tone="working" size={12} />
                                  ) : (
                                    <span
                                      className={cx(
                                        'size-1.5 shrink-0 rounded-full',
                                        statusDotClass(run.status),
                                      )}
                                    />
                                  )}
                                  <span className="min-w-0 flex-1 truncate text-xs">
                                    {run.objective}
                                  </span>
                                </button>

                                {confirming ? (
                                  <span className="flex shrink-0 items-center gap-0.5 pr-1">
                                    <button
                                      type="button"
                                      title="Confirm delete session"
                                      aria-label="Confirm delete session"
                                      onClick={() => {
                                        setConfirmDeleteId(null);
                                        onDeleteRun(run.id);
                                      }}
                                      className="grid size-5 place-items-center rounded-xs bg-negative text-void hover:opacity-90"
                                    >
                                      <Check size={11} aria-hidden />
                                    </button>
                                    <button
                                      type="button"
                                      title="Cancel delete"
                                      aria-label="Cancel delete"
                                      onClick={() => { setConfirmDeleteId(null); }}
                                      className="grid size-5 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi"
                                    >
                                      <X size={11} aria-hidden />
                                    </button>
                                  </span>
                                ) : (
                                  <>
                                    <span className="shrink-0 pr-2 font-mono text-[10px] text-ink-faint group-hover/run:hidden group-focus-within/run:hidden">
                                      {formatRelativeTime(run.updatedAt)}
                                    </span>
                                    <span className="hidden shrink-0 items-center gap-0.5 pr-1 group-hover/run:flex group-focus-within/run:flex">
                                      <button
                                        type="button"
                                        title="Save session as Brain Node"
                                        aria-label="Save session as Brain Node"
                                        onClick={() => { onSaveRunAsNode(run.id); }}
                                        className="grid size-5 place-items-center rounded-xs text-ink-faint hover:bg-inset hover:text-accent"
                                      >
                                        <BookmarkPlus size={11} aria-hidden />
                                      </button>
                                      <button
                                        type="button"
                                        title="Delete session"
                                        aria-label="Delete session"
                                        onClick={() => { setConfirmDeleteId(run.id); }}
                                        className="grid size-5 place-items-center rounded-xs text-ink-faint hover:bg-negative/15 hover:text-negative"
                                      >
                                        <Trash2 size={11} aria-hidden />
                                      </button>
                                    </span>
                                  </>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </section>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}

      <CliFleetTray
        agents={agents}
        onPickAgent={(agentId) => {
          onNewSession({ agentId, repoPath: activeWorkspacePath });
        }}
        onRefresh={onRefresh}
      />
    </aside>
  );
}
