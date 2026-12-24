import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowRightLeft,
  BookmarkPlus,
  Check,
  CheckCircle2,
  Columns2,
  Copy,
  GitBranch,
  GitCompareArrows,
  GitFork,
  Layers,
  Loader2,
  MessageSquare,
  PanelRightClose,
  PanelRightOpen,
  ShieldCheck,
  Square,
  Terminal,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';

import type { AiCliAgentInfo } from '@/core/desktop/aiBridge';
import type {
  OrchDispatch,
  OrchRunDetail,
  OrchTask,
  OrchWorkerMode,
} from '@/core/desktop/orchestrationBridge';
import { cx } from '@/core/utils/cx';
import { statusDotClass, type AgentId, type DiffSummary } from '../studio/agentMeta';
import type { InspectorTab } from '../studio/RightInspector';

export type AgentSessionViewMode = 'chat' | 'cli' | 'split';

const WORKER_MODE_LABELS: Record<OrchWorkerMode, string> = {
  plan: 'Plan',
  architect: 'Architect',
  code: 'Coder',
  review: 'Reviewer',
  debug: 'Debugger',
};

interface Props {
  detail: OrchRunDetail;
  task: OrchTask | null;
  dispatch: OrchDispatch | null;
  agentInfo: AiCliAgentInfo | null;
  agents?: readonly AiCliAgentInfo[];
  diffSummary: DiffSummary | null;
  viewMode: AgentSessionViewMode;
  inspectorOpen: boolean;
  inspectorTab: InspectorTab;
  busy: boolean;
  onViewModeChange: (mode: AgentSessionViewMode) => void;
  onStopRun: () => void;
  onSaveAsNode: () => void;
  onDeleteRun: () => void;
  onHandoff?: (targetAgentId: AgentId, note?: string) => void;
  onFork?: (targetAgentId: AgentId, note?: string) => void;
  onOpenPtyHandoff?: () => void;
  onOpenInspector: (tab: InspectorTab) => void;
  onToggleInspector: () => void;
}

export function WorkerChatHeader({
  detail,
  task,
  dispatch,
  agents = [],
  diffSummary,
  viewMode,
  inspectorOpen,
  inspectorTab,
  busy,
  onViewModeChange,
  onStopRun,
  onSaveAsNode,
  onDeleteRun,
  onHandoff,
  onFork,
  onOpenPtyHandoff,
  onOpenInspector,
  onToggleInspector,
}: Props) {
  const [copiedBranch, setCopiedBranch] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [handoffAgent, setHandoffAgent] = useState<AgentId>(task?.agentId ?? 'claude');
  const [handoffNote, setHandoffNote] = useState('');
  const handoffRef = useRef<HTMLDivElement>(null);
  const confirmingDelete = confirmDeleteId === detail.run.id;
  const hasDiffStats = diffSummary !== null && (diffSummary.added > 0 || diffSummary.removed > 0);
  const activeStatus = dispatch?.status ?? task?.status ?? detail.run.status;

  const telemetry = dispatch?.telemetry ?? null;
  const ctxUsed = telemetry ? telemetry.inputTokens + telemetry.cachedTokens : 0;
  const ctxLimit = telemetry?.contextLimitTokens ?? 200_000;
  const ctxPct = ctxUsed > 0 && ctxLimit > 0 ? Math.min(100, Math.round((ctxUsed / ctxLimit) * 100)) : 0;

  useEffect(() => {
    if (!handoffOpen) return;
    const onDown = (e: MouseEvent): void => {
      if (handoffRef.current && !handoffRef.current.contains(e.target as Node)) {
        setHandoffOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => { window.removeEventListener('mousedown', onDown); };
  }, [handoffOpen]);

  const copyBranch = (): void => {
    if (!dispatch?.branchName) return;
    void navigator.clipboard.writeText(dispatch.branchName).then(() => {
      setCopiedBranch(true);
      window.setTimeout(() => { setCopiedBranch(false); }, 1400);
    }).catch(() => undefined);
  };

  return (
    <header className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-hair/60 bg-void/95 px-4">
      <div className="flex min-w-0 items-center gap-2">
        <span
          aria-hidden
          className={cx('size-1.5 shrink-0 rounded-full', statusDotClass(activeStatus))}
        />
        <span className="truncate text-[13px] font-medium text-ink-hi">
          {detail.run.objective}
        </span>
        {task && (
          <span className="shrink-0 rounded-xs bg-raised/70 px-1.5 py-0.5 font-mono text-[10.5px] text-ink-faint">
            {WORKER_MODE_LABELS[task.mode]}
          </span>
        )}
        {dispatch?.branchName && (
          <button
            type="button"
            title="Copy branch name"
            onClick={copyBranch}
            className="hidden items-center gap-1 rounded-xs px-1.5 py-0.5 font-mono text-[11px] text-ink-faint transition-colors hover:bg-raised hover:text-ink-hi lg:inline-flex"
          >
            <GitBranch size={11} aria-hidden />
            <span className="max-w-32 truncate">{dispatch.branchName}</span>
            {copiedBranch ? <Check size={10} aria-hidden /> : <Copy size={10} aria-hidden />}
          </button>
        )}
        {task && task.permissionMode !== 'full-access' && (
          <span
            title={
              task.permissionMode === 'read-only'
                ? 'macOS Seatbelt sandbox: read-only workspace enforcement'
                : 'macOS Seatbelt sandbox: writes confined to workspace'
            }
            className="hidden items-center gap-1 rounded-xs bg-raised/70 px-1.5 py-0.5 font-mono text-[10.5px] text-ink-faint xl:inline-flex"
          >
            <ShieldCheck size={10} className="text-positive/85" aria-hidden />
            <span>Sandboxed</span>
          </span>
        )}
        {dispatch?.verification && dispatch.verification.status !== 'idle' && (
          <span
            className={cx(
              'hidden items-center gap-1 rounded-xs px-1.5 py-0.5 font-mono text-[10.5px] sm:inline-flex',
              dispatch.verification.status === 'running'
                ? 'bg-accent/12 text-accent'
                : dispatch.verification.status === 'passed'
                  ? 'bg-positive/12 text-positive'
                  : 'bg-negative/12 text-negative',
            )}
          >
            {dispatch.verification.status === 'running' ? (
              <Loader2 size={10} className="animate-spin" aria-hidden />
            ) : dispatch.verification.status === 'passed' ? (
              <CheckCircle2 size={10} aria-hidden />
            ) : (
              <XCircle size={10} aria-hidden />
            )}
            <span>
              {dispatch.verification.status === 'running'
                ? `Verifying ${String(dispatch.verification.attempt)}/${String(dispatch.verification.maxAttempts)}`
                : dispatch.verification.status === 'passed'
                  ? 'Verified'
                  : 'Verify failed'}
            </span>
          </span>
        )}
        {ctxPct > 0 && (
          <button
            type="button"
            title={`Context window ~${String(ctxPct)}% used — click to open Debug inspector`}
            onClick={() => { onOpenInspector('debug'); }}
            className={cx(
              'hidden items-center gap-1 rounded-xs px-1.5 py-0.5 font-mono text-[10.5px] tnum transition-colors hover:bg-raised md:inline-flex',
              ctxPct >= 85
                ? 'bg-negative/12 text-negative'
                : ctxPct >= 65
                  ? 'bg-warning/12 text-warning'
                  : 'bg-raised/70 text-ink-faint',
            )}
          >
            <span>{String(ctxPct)}% ctx</span>
          </button>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {/* Quiet View Mode Switcher: Chat | CLI | Split */}
        <div
          role="tablist"
          aria-label="Session view mode"
          className="glide relative flex items-center rounded-md bg-base/80 p-0.5"
        >
          {(
            [
              ['chat', 'Chat', MessageSquare],
              ['cli', 'CLI', Terminal],
              ['split', 'Split', Columns2],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={viewMode === id}
              title={`Switch to ${label} view`}
              onClick={() => { onViewModeChange(id); }}
              className={cx(
                'inline-flex h-6 items-center gap-1 rounded-xs px-2 text-[11px] font-medium transition-colors',
                viewMode === id
                  ? 'bg-raised text-ink-hi'
                  : 'text-ink-faint hover:text-ink-hi',
              )}
            >
              <Icon size={11} aria-hidden />
              <span className="hidden sm:inline">{label}</span>
            </button>
          ))}
        </div>

        {detail.run.status === 'active' && (
          <button
            type="button"
            disabled={busy}
            onClick={onStopRun}
            className="inline-flex h-6.5 items-center gap-1 rounded-md border border-hair/80 px-2 text-2xs text-ink-lo hover:border-negative/50 hover:text-negative disabled:opacity-50"
          >
            <Square size={10} aria-hidden /> Stop
          </button>
        )}

        {onOpenPtyHandoff && (
          <button
            type="button"
            title="Hand off this session to an interactive POSIX PTY terminal"
            aria-label="Open session in interactive PTY"
            onClick={onOpenPtyHandoff}
            className="hidden h-6.5 items-center gap-1 rounded-md border border-hair/80 px-2 font-mono text-[10.5px] text-ink-lo hover:border-accent/60 hover:text-accent md:inline-flex"
          >
            <Terminal size={10} aria-hidden /> PTY
          </button>
        )}

        {dispatch && onHandoff && (
          <div className="relative" ref={handoffRef}>
            <button
              type="button"
              disabled={busy}
              title="Compact context or hand off to another CLI agent"
              aria-label="Compact or hand off session"
              aria-expanded={handoffOpen}
              onClick={() => {
                setHandoffAgent(task?.agentId ?? 'claude');
                setHandoffOpen((v) => !v);
              }}
              className={cx(
                'grid size-7 place-items-center rounded-md text-ink-faint transition-colors hover:bg-raised hover:text-ink-hi disabled:opacity-40',
                handoffOpen && 'bg-raised text-ink-hi',
              )}
            >
              <ArrowRightLeft size={13} aria-hidden />
            </button>
            {handoffOpen && (
              <div className="absolute top-8 right-0 z-40 flex w-64 flex-col gap-2.5 rounded-xl border border-soft/80 bg-base p-3 font-sans shadow-(--shadow-overlay)">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-ink-hi">Compact &amp; Handoff</span>
                  <button
                    type="button"
                    aria-label="Close handoff menu"
                    onClick={() => { setHandoffOpen(false); }}
                    className="grid size-5 place-items-center rounded-xs text-ink-faint hover:text-ink-hi"
                  >
                    <X size={11} aria-hidden />
                  </button>
                </div>
                <p className="text-[11px] leading-snug text-ink-lo">
                  Summarize progress, git diff, and verification state into a fresh context window.
                </p>
                <label className="flex flex-col gap-1 text-[11px] text-ink-lo">
                  <span>Target CLI agent</span>
                  <select
                    value={handoffAgent}
                    onChange={(e) => { setHandoffAgent(e.target.value as AgentId); }}
                    className="rounded-md border border-hair bg-inset px-2 py-1 text-xs text-ink-hi focus:border-soft focus:outline-none"
                  >
                    {(agents.length > 0
                      ? agents.filter((a) => a.installed || a.id === task?.agentId)
                      : [{ id: task?.agentId ?? 'claude', label: task?.agentId ?? 'Claude' }]
                    ).map((a) => (
                      <option key={a.id} value={a.id} className="bg-base text-ink-hi">
                        {a.label}{a.id === task?.agentId ? ' (Compact same CLI)' : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <textarea
                  rows={2}
                  value={handoffNote}
                  onChange={(e) => { setHandoffNote(e.target.value); }}
                  placeholder="Optional next-step note…"
                  className="resize-none rounded-md border border-hair bg-inset px-2 py-1.5 text-xs text-ink-hi placeholder:text-ink-faint focus:border-soft focus:outline-none"
                />
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      const note = handoffNote.trim();
                      setHandoffOpen(false);
                      setHandoffNote('');
                      onHandoff(handoffAgent, note || undefined);
                    }}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-ink-hi px-2.5 py-1.5 text-xs font-medium text-void hover:opacity-90 disabled:opacity-40"
                  >
                    <ArrowRightLeft size={11} aria-hidden />
                    <span>{handoffAgent === task?.agentId ? 'Compact' : `→ ${handoffAgent}`}</span>
                  </button>
                  {onFork && (
                    <button
                      type="button"
                      disabled={busy}
                      title="Fork workspace snapshot into a new isolated git worktree branch"
                      onClick={() => {
                        const note = handoffNote.trim();
                        setHandoffOpen(false);
                        setHandoffNote('');
                        onFork(handoffAgent, note || undefined);
                      }}
                      className="inline-flex items-center justify-center gap-1 rounded-lg border border-soft bg-raised px-2.5 py-1.5 text-xs font-medium text-ink-hi hover:border-accent/60 disabled:opacity-40"
                    >
                      <GitFork size={11} aria-hidden />
                      <span>Fork</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        <button
          type="button"
          title="Save session as Brain Node"
          aria-label="Save session as Brain Node"
          onClick={onSaveAsNode}
          className="grid size-7 place-items-center rounded-md text-ink-faint transition-colors hover:bg-raised hover:text-ink-hi"
        >
          <BookmarkPlus size={13} aria-hidden />
        </button>

        {confirmingDelete ? (
          <span className="inline-flex h-6.5 items-center gap-1 rounded-md border border-soft bg-raised px-2 text-2xs text-ink-hi">
            <span>Delete?</span>
            <button
              type="button"
              aria-label="Confirm delete session"
              onClick={() => {
                setConfirmDeleteId(null);
                onDeleteRun();
              }}
              className="rounded-xs bg-negative/90 px-1.5 py-0.5 text-[10px] font-medium text-void hover:opacity-90"
            >
              Yes
            </button>
            <button
              type="button"
              aria-label="Cancel delete session"
              onClick={() => { setConfirmDeleteId(null); }}
              className="grid size-4 place-items-center rounded-xs text-ink-faint hover:text-ink-hi"
            >
              <X size={11} aria-hidden />
            </button>
          </span>
        ) : (
          <button
            type="button"
            title="Delete agent session"
            aria-label="Delete agent session"
            onClick={() => { setConfirmDeleteId(detail.run.id); }}
            className="grid size-7 place-items-center rounded-md text-ink-faint transition-colors hover:bg-raised hover:text-negative"
          >
            <Trash2 size={13} aria-hidden />
          </button>
        )}

        <div className="mx-0.5 h-3.5 w-px bg-hair/70" aria-hidden />

        {(
          [
            ['changes', 'Changes', GitCompareArrows],
            ['debug', 'Debug & Telemetry', Activity],
            ['tasks', 'Flow & Tasks', Layers],
            ['terminal', 'Terminal', Terminal],
          ] as const
        ).map(([id, label, Icon]) => {
          const active = inspectorOpen && inspectorTab === id;
          return (
            <button
              key={id}
              type="button"
              title={label}
              aria-label={label}
              onClick={() => { onOpenInspector(id); }}
              className={cx(
                'inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-2xs transition-colors',
                active ? 'bg-raised text-ink-hi' : 'text-ink-faint hover:bg-raised/60 hover:text-ink-hi',
              )}
            >
              <Icon size={13} aria-hidden />
              {id === 'changes' && hasDiffStats && (
                <span className="font-mono text-[10px]">
                  <span className="text-positive">+{String(diffSummary.added)}</span>{' '}
                  <span className="text-negative">-{String(diffSummary.removed)}</span>
                </span>
              )}
              {id === 'tasks' && detail.tasks.length > 1 && (
                <span className="font-mono text-[10px]">{String(detail.tasks.length)}</span>
              )}
            </button>
          );
        })}

        <button
          type="button"
          title={inspectorOpen ? 'Hide inspector' : 'Show inspector'}
          aria-label={inspectorOpen ? 'Hide inspector' : 'Show inspector'}
          onClick={onToggleInspector}
          className="grid size-7 place-items-center rounded-md text-ink-faint transition-colors hover:bg-raised hover:text-ink-hi"
        >
          {inspectorOpen ? <PanelRightClose size={13} aria-hidden /> : <PanelRightOpen size={13} aria-hidden />}
        </button>
      </div>
    </header>
  );
}
