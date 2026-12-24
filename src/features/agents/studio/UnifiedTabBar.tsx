import { useState } from 'react';
import {
  Bell,
  Bot,
  CheckCircle2,
  Columns2,
  FileCode2,
  FileJson,
  FileText,
  GitCompareArrows,
  Globe,
  Layers,
  Pin,
  Search,
  Terminal,
  X,
} from 'lucide-react';

import { AgentProgressRing, ProviderIcon } from '@/components/icons/AgentIcons';
import type { AiCliAgentInfo } from '@/core/desktop/aiBridge';
import type { OrchGitStatusCode, OrchRun } from '@/core/desktop/orchestrationBridge';
import { cx } from '@/core/utils/cx';
import type { AgentId } from './agentMeta';
import { NewTabPopover } from './NewTabPopover';
import type { IdeTab, TabGroup, TabGroupId } from './tabStore';

function fileIconForName(name: string) {
  const lower = name.toLowerCase();
  if (lower.endsWith('.json') || lower.endsWith('.jsonc')) return FileJson;
  if (lower.endsWith('.md') || lower.endsWith('.mdx') || lower.endsWith('.txt') || lower.endsWith('.pdf')) return FileText;
  return FileCode2;
}

function gitBadgeTone(code: OrchGitStatusCode): string {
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
  group: TabGroup;
  tabs: Record<string, IdeTab>;
  isFocusedGroup: boolean;
  isSplit: boolean;
  agents: readonly AiCliAgentInfo[];
  runsById: ReadonlyMap<string, OrchRun>;
  gitStatusByPath: ReadonlyMap<string, OrchGitStatusCode>;
  hasWorkspace: boolean;
  onActivateTab: (groupId: TabGroupId, tabId: string) => void;
  onCloseTab: (groupId: TabGroupId, tabId: string) => void;
  onPromotePreview: (tabId: string) => void;
  onTogglePin: (tabId: string) => void;
  onRenameTab: (tabId: string, nextTitle: string) => void;
  onNewAgentSession: (agentId: AgentId) => void;
  onNewDag: () => void;
  onOpenChanges: () => void;
  onQuickOpen: () => void;
  onPickFolder: () => void;
  onOpenPdf: () => void;
  onNewFile: () => void;
  onNewTerminal?: () => void;
  onOpenPreview?: () => void;
  onOpenAutomations?: () => void;
  onToggleSplit: () => void;
}

export function UnifiedTabBar({
  group,
  tabs,
  isFocusedGroup,
  isSplit,
  agents,
  runsById,
  gitStatusByPath,
  hasWorkspace,
  onActivateTab,
  onCloseTab,
  onPromotePreview,
  onTogglePin,
  onRenameTab,
  onNewAgentSession,
  onNewDag,
  onOpenChanges,
  onQuickOpen,
  onPickFolder,
  onOpenPdf,
  onNewFile,
  onNewTerminal,
  onOpenPreview,
  onOpenAutomations,
  onToggleSplit,
}: Props) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const commitRename = (tabId: string): void => {
    onRenameTab(tabId, renameDraft);
    setRenamingId(null);
  };

  return (
    <div
      className={cx(
        'flex h-9 shrink-0 items-center justify-between gap-1 border-b border-hair bg-base px-1.5 select-none',
        isSplit && !isFocusedGroup && 'opacity-75',
      )}
    >
      {/* Scrollable unified tab strip */}
      <div
        role="tablist"
        aria-label="IDE tabs"
        className="flex min-w-0 flex-1 items-stretch gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {group.tabIds.map((id) => {
          const tab = tabs[id];
          if (!tab) return null;
          const active = group.activeTabId === id;
          const run = tab.kind === 'agent' && tab.runId ? runsById.get(tab.runId) : undefined;
          const isWorking = run?.status === 'active';
          const isDone = run?.status === 'completed';
          const isFailed = run?.status === 'failed';
          const gitCode = tab.kind === 'editor' ? gitStatusByPath.get(tab.relPath) : undefined;
          const displayTitle =
            tab.kind === 'agent'
              ? (tab.customTitle || run?.objective || tab.title)
              : tab.title;
          const FileIcon = tab.kind === 'editor' ? fileIconForName(tab.title) : FileCode2;

          return (
            <div
              key={id}
              role="tab"
              aria-selected={active}
              tabIndex={0}
              onClick={() => { onActivateTab(group.id, id); }}
              onAuxClick={(e) => {
                if (e.button === 1 && !tab.isPinned) {
                  e.preventDefault();
                  onCloseTab(group.id, id);
                }
              }}
              onDoubleClick={() => {
                if (tab.kind === 'editor' && tab.isPreview) {
                  onPromotePreview(id);
                } else if (tab.kind === 'agent') {
                  setRenamingId(id);
                  setRenameDraft(displayTitle);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onActivateTab(group.id, id);
                }
              }}
              title={
                tab.kind === 'editor'
                  ? `${tab.relPath}${tab.isPreview ? ' (Preview — double-click to keep open)' : ''}`
                  : displayTitle
              }
              className={cx(
                'group relative flex h-9 max-w-56 min-w-28 shrink-0 cursor-pointer items-center gap-1.5 rounded-t-xs px-2.5 text-xs transition-colors',
                active
                  ? 'bg-void text-ink-hi'
                  : tab.kind === 'agent' && tab.unreadDone
                    ? 'bg-warning/10 text-ink-hi hover:bg-warning/15'
                    : 'text-ink-lo hover:bg-raised/60 hover:text-ink-hi',
              )}
            >
              {/* Active 2px bottom hairline (Orca style — hidden on unfocused splits) */}
              {active && isFocusedGroup && (
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-accent"
                />
              )}

              {/* Leading icon + side-by-side status indicator for Agent tabs */}
              {tab.kind === 'agent' && (
                <span className="flex shrink-0 items-center gap-1">
                  {isWorking ? (
                    <AgentProgressRing percent={48} tone="working" size={12} />
                  ) : tab.unreadDone ? (
                    <Bell size={11} className="text-warning" aria-hidden />
                  ) : isDone ? (
                    <CheckCircle2 size={11} className="text-positive" aria-hidden />
                  ) : isFailed ? (
                    <span className="size-1.5 rounded-full bg-negative" aria-hidden />
                  ) : null}
                  <ProviderIcon
                    provider={tab.agentId}
                    size={12}
                    className={cx(!active && 'opacity-80')}
                  />
                </span>
              )}
              {tab.kind === 'editor' && (
                <FileIcon
                  size={12}
                  className={cx(
                    'shrink-0',
                    gitCode ? gitBadgeTone(gitCode) : 'text-ink-faint',
                  )}
                  aria-hidden
                />
              )}
              {tab.kind === 'diff' && (
                <GitCompareArrows size={12} className="shrink-0 text-warning" aria-hidden />
              )}
              {tab.kind === 'dag' && (
                <Layers size={12} className="shrink-0 text-accent" aria-hidden />
              )}
              {tab.kind === 'terminal' && (
                <Terminal size={12} className="shrink-0 text-positive" aria-hidden />
              )}
              {tab.kind === 'preview' && (
                <Globe size={12} className="shrink-0 text-accent" aria-hidden />
              )}
              {tab.kind === 'automations' && (
                <Bot size={12} className="shrink-0 text-area-research" aria-hidden />
              )}

              {/* Label or inline custom rename input */}
              {renamingId === id ? (
                <input
                  type="text"
                  autoFocus
                  value={renameDraft}
                  onChange={(e) => { setRenameDraft(e.target.value); }}
                  onClick={(e) => { e.stopPropagation(); }}
                  onBlur={() => { commitRename(id); }}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter') commitRename(id);
                    if (e.key === 'Escape') setRenamingId(null);
                  }}
                  className="min-w-0 flex-1 rounded-xs border border-soft bg-inset px-1 py-0.5 text-2xs text-ink-hi focus:outline-none"
                />
              ) : (
                <span
                  className={cx(
                    'min-w-0 flex-1 truncate',
                    tab.kind === 'editor' && tab.isPreview && 'italic',
                    tab.kind === 'editor' && gitCode && gitBadgeTone(gitCode),
                  )}
                >
                  {displayTitle}
                </span>
              )}

              {/* Trailing git status letter on editor tabs */}
              {tab.kind === 'editor' && gitCode && (
                <span
                  className={cx(
                    'shrink-0 font-mono text-[10px] font-semibold',
                    gitBadgeTone(gitCode),
                  )}
                >
                  {gitCode}
                </span>
              )}

              {/* Fixed 16x16px dirty-dot / pin / close slot (Orca zero-jitter rule) */}
              <span className="relative grid size-4 shrink-0 place-items-center">
                {tab.isPinned ? (
                  <button
                    type="button"
                    title="Unpin tab"
                    aria-label={`Unpin ${displayTitle}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onTogglePin(id);
                    }}
                    className="grid size-4 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi"
                  >
                    <Pin size={10} aria-hidden />
                  </button>
                ) : (
                  <>
                    {tab.kind === 'editor' && tab.isDirty && (
                      <span
                        aria-label="Unsaved changes"
                        className="size-1.5 rounded-full bg-accent group-hover:hidden group-focus-within:hidden"
                      />
                    )}
                    <button
                      type="button"
                      title="Close tab"
                      aria-label={`Close ${displayTitle}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onCloseTab(group.id, id);
                      }}
                      className={cx(
                        'grid size-4 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi',
                        tab.kind === 'editor' && tab.isDirty
                          ? 'hidden group-hover:grid group-focus-within:grid'
                          : active
                            ? 'opacity-70 hover:opacity-100'
                            : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100',
                      )}
                    >
                      <X size={11} aria-hidden />
                    </button>
                  </>
                )}
              </span>
            </div>
          );
        })}
      </div>

      {/* + New Tab Popover sits OUTSIDE the overflow-x-auto strip so it never clips or scrolls off-screen */}
      <div className="flex shrink-0 items-center pl-0.5">
        <NewTabPopover
          agents={agents}
          hasWorkspace={hasWorkspace}
          onNewAgentSession={onNewAgentSession}
          onNewDag={onNewDag}
          onOpenChanges={onOpenChanges}
          onQuickOpen={onQuickOpen}
          onPickFolder={onPickFolder}
          onOpenPdf={onOpenPdf}
          onNewFile={onNewFile}
          {...(onNewTerminal ? { onNewTerminal } : {})}
          {...(onOpenPreview ? { onOpenPreview } : {})}
          {...(onOpenAutomations ? { onOpenAutomations } : {})}
        />
      </div>

      {/* Right utility actions: Quick Open ⌘P + Split Right ⌘D */}
      <div className="flex shrink-0 items-center gap-0.5 pl-1">
        {hasWorkspace && (
          <button
            type="button"
            title="Quick Open file (⌘P)"
            aria-label="Quick Open file"
            onClick={onQuickOpen}
            className="hidden h-7 items-center gap-1 rounded-xs px-1.5 text-2xs text-ink-faint hover:bg-raised hover:text-ink-hi sm:inline-flex"
          >
            <Search size={11} aria-hidden />
            <span className="font-mono text-[10px]">⌘P</span>
          </button>
        )}
        <button
          type="button"
          title={isSplit ? 'Merge split view (⌘D)' : 'Split view right (⌘D)'}
          aria-label={isSplit ? 'Merge split view' : 'Split view right'}
          onClick={onToggleSplit}
          className={cx(
            'grid size-7 place-items-center rounded-xs transition-colors',
            isSplit
              ? 'bg-raised text-ink-hi'
              : 'text-ink-faint hover:bg-raised hover:text-ink-hi',
          )}
        >
          <Columns2 size={13} aria-hidden />
        </button>
      </div>
    </div>
  );
}
