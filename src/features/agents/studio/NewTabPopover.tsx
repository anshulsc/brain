import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { PropsWithChildren } from 'react';
import { createPortal } from 'react-dom';
import {
  Bot,
  FilePlus,
  FileText,
  FolderKanban,
  FolderOpen,
  GitBranch,
  GitCompareArrows,
  Globe,
  Layers,
  MessageSquarePlus,
  Plus,
  Search,
  Sparkles,
  Terminal,
} from 'lucide-react';

import { ProviderIcon } from '@/components/icons/AgentIcons';
import type { AiCliAgentInfo } from '@/core/desktop/aiBridge';
import { cx } from '@/core/utils/cx';
import { useUi } from '@/core/state/ui';
import type { AgentId } from './agentMeta';

interface StudioNewTabActions {
  onOpenSpec: () => void;
  onOpenGit: () => void;
}

const StudioNewTabActionsContext = createContext<StudioNewTabActions | null>(null);

export function StudioNewTabActionsProvider({
  value,
  children,
}: PropsWithChildren<{ value: StudioNewTabActions }>) {
  return <StudioNewTabActionsContext.Provider value={value}>{children}</StudioNewTabActionsContext.Provider>;
}

interface Props {
  agents: readonly AiCliAgentInfo[];
  hasWorkspace: boolean;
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
}

const POPOVER_WIDTH = 304;

export function NewTabPopover({
  agents,
  hasWorkspace,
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
}: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const openNewNode = useUi((s) => s.openNewNode);
  const studioActions = useContext(StudioNewTabActionsContext);

  const updateCoords = useCallback(() => {
    const btn = buttonRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const maxLeft = Math.max(8, window.innerWidth - POPOVER_WIDTH - 10);
    const left = Math.max(8, Math.min(rect.left, maxLeft));
    const estimatedHeight = 360;
    const top =
      rect.bottom + 6 + estimatedHeight > window.innerHeight && rect.top > estimatedHeight
        ? Math.max(8, rect.top - estimatedHeight - 6)
        : rect.bottom + 6;
    setCoords({ top, left });
  }, []);

  useEffect(() => {
    if (!open) return;
    updateCoords();
    const onPointerDown = (e: MouseEvent): void => {
      const target = e.target as Node;
      if (buttonRef.current?.contains(target) || popoverRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', updateCoords);
    window.addEventListener('scroll', updateCoords, true);
    const id = window.requestAnimationFrame(() => { inputRef.current?.focus(); });
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', updateCoords);
      window.removeEventListener('scroll', updateCoords, true);
      window.cancelAnimationFrame(id);
    };
  }, [open, updateCoords]);

  const filteredAgents = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return agents;
    return agents.filter(
      (a) =>
        a.label.toLowerCase().includes(q) ||
        a.id.toLowerCase().includes(q) ||
        a.models.some((m) => m.label.toLowerCase().includes(q)),
    );
  }, [agents, query]);

  const defaultAgent: AgentId = agents.find((a) => a.installed)?.id ?? 'kimi';

  const run = (fn: () => void): void => {
    setOpen(false);
    setQuery('');
    fn();
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        title="New tab (Agent session, spec, Git, DAG, file, diff, Brain node)"
        aria-label="New tab"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => { setOpen((v) => !v); }}
        className={cx(
          'grid size-7 shrink-0 place-items-center rounded-xs border transition-colors',
          open
            ? 'border-soft bg-raised text-ink-hi'
            : 'border-transparent text-ink-lo hover:border-hair hover:bg-raised/80 hover:text-ink-hi',
        )}
      >
        <Plus size={14} aria-hidden />
      </button>

      {open &&
        coords &&
        createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label="New IDE tab"
            style={{ top: coords.top, left: coords.left, width: POPOVER_WIDTH }}
            className="fixed z-[90] overflow-hidden rounded-md border border-soft bg-base p-2 shadow-(--shadow-overlay)"
          >
            {/* 1. Omnibox search */}
            <div className="flex items-center gap-1.5 rounded-sm border border-hair bg-inset px-2.5 py-1.5 focus-within:border-accent/60">
              <Search size={12} className="shrink-0 text-ink-faint" aria-hidden />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => { setQuery(e.target.value); }}
                onKeyDown={(e) => {
                  const firstAgent = filteredAgents[0];
                  if (e.key === 'Enter' && firstAgent) {
                    e.preventDefault();
                    run(() => { onNewAgentSession(firstAgent.id); });
                  }
                }}
                placeholder="New agent session or action…"
                className="min-w-0 flex-1 bg-transparent text-xs text-ink-hi placeholder:text-ink-faint focus:outline-none"
              />
            </div>

            {/* 2. Quick-create strip (Orca TabBarCreateRow + PDF & Brain Node) */}
            <div className="mt-2 grid grid-cols-4 gap-1 border-b border-hair pb-2">
              <button
                type="button"
                title="New Agent Chat Session (⌘T)"
                onClick={() => { run(() => { onNewAgentSession(defaultAgent); }); }}
                className="flex flex-col items-center gap-1 rounded-xs py-1.5 text-[10px] text-ink-lo transition-colors hover:bg-raised hover:text-ink-hi"
              >
                <MessageSquarePlus size={13} className="text-accent" aria-hidden />
                <span>Chat</span>
              </button>
              <button
                type="button"
                title="New Multi-Agent Task DAG"
                onClick={() => { run(onNewDag); }}
                className="flex flex-col items-center gap-1 rounded-xs py-1.5 text-[10px] text-ink-lo transition-colors hover:bg-raised hover:text-ink-hi"
              >
                <Layers size={13} className="text-area-research" aria-hidden />
                <span>DAG</span>
              </button>
              <button
                type="button"
                title="Open PDF document"
                onClick={() => { run(onOpenPdf); }}
                className="flex flex-col items-center gap-1 rounded-xs py-1.5 text-[10px] text-ink-lo transition-colors hover:bg-raised hover:text-ink-hi"
              >
                <FileText size={13} className="text-negative" aria-hidden />
                <span>PDF</span>
              </button>
              <button
                type="button"
                title="Create a new Brain Node"
                onClick={() => { run(openNewNode); }}
                className="flex flex-col items-center gap-1 rounded-xs py-1.5 text-[10px] text-ink-lo transition-colors hover:bg-raised hover:text-ink-hi"
              >
                <Sparkles size={13} className="text-area-culture" aria-hidden />
                <span>Node</span>
              </button>
              <button
                type="button"
                title="New File in Explorer"
                disabled={!hasWorkspace}
                onClick={() => { run(onNewFile); }}
                className="flex flex-col items-center gap-1 rounded-xs py-1.5 text-[10px] text-ink-lo transition-colors hover:bg-raised hover:text-ink-hi disabled:opacity-40"
              >
                <FilePlus size={13} className="text-positive" aria-hidden />
                <span>File</span>
              </button>
              <button
                type="button"
                title="Open Local Folder"
                onClick={() => { run(onPickFolder); }}
                className="flex flex-col items-center gap-1 rounded-xs py-1.5 text-[10px] text-ink-lo transition-colors hover:bg-raised hover:text-ink-hi"
              >
                <FolderOpen size={13} className="text-area-career" aria-hidden />
                <span>Folder</span>
              </button>
              <button
                type="button"
                title="Open Workspace Diff"
                disabled={!hasWorkspace}
                onClick={() => { run(onOpenChanges); }}
                className="flex flex-col items-center gap-1 rounded-xs py-1.5 text-[10px] text-ink-lo transition-colors hover:bg-raised hover:text-ink-hi disabled:opacity-40"
              >
                <GitCompareArrows size={13} className="text-warning" aria-hidden />
                <span>Diff</span>
              </button>
              {studioActions && (
                <>
                  <button
                    type="button"
                    title="Author requirements, design, and tasks and compile a spec into an agent DAG"
                    disabled={!hasWorkspace}
                    onClick={() => { run(studioActions.onOpenSpec); }}
                    className="flex flex-col items-center gap-1 rounded-xs py-1.5 text-[10px] text-ink-lo transition-colors hover:bg-raised hover:text-ink-hi disabled:opacity-40"
                  >
                    <FolderKanban size={13} className="text-accent" aria-hidden />
                    <span>Spec</span>
                  </button>
                  <button
                    type="button"
                    title="Open Git status, branches, GitHub pull requests, CI, and BugBot review"
                    disabled={!hasWorkspace}
                    onClick={() => { run(studioActions.onOpenGit); }}
                    className="flex flex-col items-center gap-1 rounded-xs py-1.5 text-[10px] text-ink-lo transition-colors hover:bg-raised hover:text-ink-hi disabled:opacity-40"
                  >
                    <GitBranch size={13} className="text-positive" aria-hidden />
                    <span>Git</span>
                  </button>
                </>
              )}
              {onNewTerminal && (
                <button
                  type="button"
                  title="Open Interactive Terminal (PTY)"
                  disabled={!hasWorkspace}
                  onClick={() => { run(onNewTerminal); }}
                  className="flex flex-col items-center gap-1 rounded-xs py-1.5 text-[10px] text-ink-lo transition-colors hover:bg-raised hover:text-ink-hi disabled:opacity-40"
                >
                  <Terminal size={13} className="text-ink-hi" aria-hidden />
                  <span>Terminal</span>
                </button>
              )}
              {onOpenPreview && (
                <button
                  type="button"
                  title="Open Embedded Preview Browser + Design Mode"
                  onClick={() => { run(onOpenPreview); }}
                  className="flex flex-col items-center gap-1 rounded-xs py-1.5 text-[10px] text-ink-lo transition-colors hover:bg-raised hover:text-ink-hi"
                >
                  <Globe size={13} className="text-accent" aria-hidden />
                  <span>Preview</span>
                </button>
              )}
              {onOpenAutomations && (
                <button
                  type="button"
                  title="Scheduled Automations & Markdown Bots"
                  onClick={() => { run(onOpenAutomations); }}
                  className="flex flex-col items-center gap-1 rounded-xs py-1.5 text-[10px] text-ink-lo transition-colors hover:bg-raised hover:text-ink-hi"
                >
                  <Bot size={13} className="text-positive" aria-hidden />
                  <span>Bots</span>
                </button>
              )}
            </div>

            {/* 3. CLI Agent Session Launchers */}
            <div className="mt-1.5 flex max-h-60 flex-col gap-0.5 overflow-y-auto">
              <div className="flex items-center justify-between px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-ink-faint">
                <span>Agent Chat Sessions</span>
                {hasWorkspace && (
                  <button
                    type="button"
                    onClick={() => { run(onQuickOpen); }}
                    className="font-mono text-[10px] normal-case tracking-normal text-ink-lo hover:text-ink-hi"
                  >
                    ⌘P Open file
                  </button>
                )}
              </div>
              {filteredAgents.map((agent) => (
                <button
                  key={agent.id}
                  type="button"
                  onClick={() => { run(() => { onNewAgentSession(agent.id); }); }}
                  className="flex w-full items-center gap-2 rounded-xs px-2 py-1.5 text-left text-xs text-ink-lo transition-colors hover:bg-raised hover:text-ink-hi"
                >
                  <ProviderIcon provider={agent.id} size={14} className="shrink-0" />
                  <span className="min-w-0 flex-1 truncate font-medium text-ink-hi">{agent.label}</span>
                  <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10px] text-ink-faint">
                    <span
                      className={cx(
                        'size-1.5 rounded-full',
                        agent.installed ? 'bg-positive' : 'bg-ink-faint/50',
                      )}
                    />
                    {agent.installed ? (agent.version ? `v${agent.version}` : 'Ready') : 'Install'}
                  </span>
                </button>
              ))}
              {filteredAgents.length === 0 && (
                <p className="px-2 py-3 text-center text-2xs text-ink-faint">No matching agents.</p>
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
