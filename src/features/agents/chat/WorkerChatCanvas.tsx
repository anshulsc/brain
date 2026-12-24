import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  CornerDownLeft,
  FolderGit2,
  GitBranch,
  Hash,
  Loader2,
  Plus,
  X,
} from 'lucide-react';

import { ProviderIcon } from '@/components/icons/AgentIcons';
import type { AiCliAgentInfo } from '@/core/desktop/aiBridge';
import {
  orchestrationBridge,
  type OrchDispatch,
  type OrchPermissionMode,
  type OrchRunDetail,
  type OrchTask,
  type OrchWorkspaceSkill,
} from '@/core/desktop/orchestrationBridge';
import { toastUndo } from '@/core/state/toast';
import { cx } from '@/core/utils/cx';
import {
  PERMISSION_CHOICES,
  repoBasename,
  type AgentId,
  type DiffSummary,
} from '../studio/agentMeta';
import {
  addContextChip,
  BRAIN_FILE_DRAG_MIME,
  chipLabel,
  formatWorkspaceContextChips,
  makeFileChip,
  makeRepoMapChip,
  type WorkspaceContextChip,
} from './contextChips';
import { AgentCliTerminalView } from '../cli/AgentCliTerminalView';
import { parseAgentStreamEvents } from '../cli/terminalAnsi';
import type { InspectorTab } from '../studio/RightInspector';
import { RaceComparisonPanel } from './RaceComparisonPanel';
import { RunProgressBar } from './RunProgressBar';
import { SkillSlashPopover } from '../studio/RuleSkillPopover';
import { WorkerChatHeader, type AgentSessionViewMode } from './WorkerChatHeader';
import { WorkerChatMessages } from './WorkerChatMessages';
import type { ActivityReplaySnapshot } from './activityReplay';

const VIEW_MODE_KEY = 'brain.ide.agentSessionView.v1';

function readStoredViewMode(): AgentSessionViewMode {
  try {
    const raw = window.localStorage.getItem(VIEW_MODE_KEY);
    if (raw === 'chat' || raw === 'cli' || raw === 'split') return raw;
  } catch {
    /* ignore */
  }
  return 'chat';
}

const FOLLOW_UP_PRESETS = [
  {
    label: 'Run tests & verify',
    prompt:
      'Run the relevant tests, typecheck, and lint checks. Fix any failures and report the exact pass/fail summary.',
  },
  {
    label: 'Review git diff',
    prompt:
      'Review your current git diff carefully for bugs, edge cases, typing issues, or missing tests. Fix anything you find and summarize.',
  },
  {
    label: 'Summarize findings',
    prompt:
      'Summarize the changes made, exact files touched, verification evidence, and any open follow-ups in crisp Markdown.',
  },
  {
    label: 'Explain changes',
    prompt:
      'Walk through the root cause and key implementation decisions step by step, referencing the modified files.',
  },
] as const;

interface Props {
  detail: OrchRunDetail;
  task: OrchTask | null;
  dispatch: OrchDispatch | null;
  agentInfo: AiCliAgentInfo | null;
  agents?: readonly AiCliAgentInfo[];
  liveTail: string;
  activity: ActivityReplaySnapshot | null;
  diffSummary: DiffSummary | null;
  inspectorOpen: boolean;
  inspectorTab: InspectorTab;
  onSelectTask: (taskId: string) => void;
  onSaveAsNode: () => void;
  onDeleteRun: () => void;
  onHandoffCreated?: (created: OrchRunDetail) => void;
  onOpenPtyHandoff?: (opts: {
    workspacePath: string;
    agentId: AgentId;
    sessionId?: string;
    title?: string;
  }) => void;
  onOpenInspector: (tab: InspectorTab) => void;
  onToggleInspector: () => void;
  onOpenFile?: (relPath: string, opts: { preview: boolean; jumpLine?: number }) => void;
  onUpdated: (next: OrchRunDetail) => void;
}

export function WorkerChatCanvas({
  detail,
  task,
  dispatch,
  agentInfo,
  agents = [],
  liveTail,
  activity,
  diffSummary,
  inspectorOpen,
  inspectorTab,
  onSelectTask,
  onSaveAsNode,
  onDeleteRun,
  onHandoffCreated,
  onOpenPtyHandoff,
  onOpenInspector,
  onToggleInspector,
  onOpenFile,
  onUpdated,
}: Props) {
  const [viewMode, setViewMode] = useState<AgentSessionViewMode>(readStoredViewMode);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chatPinnedBottom, setChatPinnedBottom] = useState(true);
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  const scrollRafRef = useRef<number | null>(null);
  const onUpdatedRef = useRef(onUpdated);

  const taskMessages = useMemo(() => {
    if (!dispatch) return [];
    return detail.messages.filter((m) => m.dispatchId === dispatch.id);
  }, [detail.messages, dispatch]);

  const dispatchCheckpoints = useMemo(() => {
    if (!dispatch) return [];
    return detail.checkpoints.filter((c) => c.dispatchId === dispatch.id);
  }, [detail.checkpoints, dispatch]);

  const pendingGates = useMemo(
    () => detail.gates.filter((g) => g.status === 'pending'),
    [detail.gates],
  );

  const output = liveTail || dispatch?.lastOutputTail || '';
  const chatOutput = activity?.hasTranscript ? '' : output;
  const chatVisible = viewMode !== 'cli' && task !== null;
  const parsedOutput = useMemo(
    () => (chatVisible ? parseAgentStreamEvents(chatOutput) : { items: [], isStructured: false }),
    [chatVisible, chatOutput],
  );
  const activeStatus = dispatch?.status ?? task?.status ?? 'pending';
  const isWorking =
    activeStatus === 'running' || activeStatus === 'starting' || activeStatus === 'dispatched';
  const queuedForDispatch = useMemo(
    () =>
      dispatch ? detail.queuedPrompts.filter((prompt) => prompt.dispatchId === dispatch.id) : [],
    [detail.queuedPrompts, dispatch],
  );

  const updateViewMode = useCallback((next: AgentSessionViewMode) => {
    setViewMode(next);
    try {
      window.localStorage.setItem(VIEW_MODE_KEY, next);
    } catch {
      /* ignore */
    }
  }, []);

  const scrollChatToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    const el = chatScrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
    setChatPinnedBottom(true);
  }, []);

  const scheduleChatScroll = useCallback(
    (behavior: ScrollBehavior) => {
      if (scrollRafRef.current !== null) window.cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = window.requestAnimationFrame(() => {
        scrollRafRef.current = null;
        scrollChatToBottom(behavior);
      });
    },
    [scrollChatToBottom],
  );

  useEffect(() => {
    onUpdatedRef.current = onUpdated;
  }, [onUpdated]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (scrollRafRef.current !== null) window.cancelAnimationFrame(scrollRafRef.current);
    };
  }, []);

  // Smart auto-scroll for Chat view: smoothly follows live streaming output & new turns.
  useEffect(() => {
    if (viewMode === 'cli' || !chatPinnedBottom) return;
    const el = chatScrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [
    activity?.revision,
    chatPinnedBottom,
    output,
    pendingGates.length,
    task?.summary,
    taskMessages.length,
    viewMode,
  ]);

  const handleChatScroll = (): void => {
    const el = chatScrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    setChatPinnedBottom(distance < 96);
  };

  const runAction = useCallback(
    async (fn: () => Promise<OrchRunDetail | null>, onSuccess?: () => void): Promise<void> => {
      const isMounted = (): boolean => mountedRef.current;
      if (!isMounted()) return;
      setBusy(true);
      setError(null);
      try {
        const next = await fn();
        if (!isMounted()) return;
        if (next) onUpdatedRef.current(next);
        onSuccess?.();
      } catch (err) {
        if (isMounted()) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (isMounted()) setBusy(false);
      }
    },
    [],
  );

  const activeWorkspace = dispatch?.worktreePath ?? detail.run.repoPath ?? null;
  const dispatchId = dispatch?.id;

  const sendSteer = useCallback(
    (
      text: string,
      chips: readonly WorkspaceContextChip[],
      immediate: boolean,
      onSent: () => void,
    ): void => {
      if (!dispatchId || !text.trim() || busy) return;
      setChatPinnedBottom(true);
      void runAction(
        async () => {
          const extra = await formatWorkspaceContextChips(activeWorkspace, chips);
          const message = `${text.trim()}${extra}`;
          return isWorking && !immediate
            ? orchestrationBridge().queueDispatchPrompt(dispatchId, message)
            : orchestrationBridge().steerDispatch(dispatchId, message);
        },
        () => {
          onSent();
          scheduleChatScroll('smooth');
        },
      );
    },
    [activeWorkspace, busy, dispatchId, isWorking, runAction, scheduleChatScroll],
  );

  const handleHandoff = (targetAgentId: AgentId, note?: string): void => {
    if (!dispatch || busy) return;
    setBusy(true);
    setError(null);
    void orchestrationBridge()
      .handoffDispatch({
        dispatchId: dispatch.id,
        targetAgentId,
        ...(note ? { note } : {}),
      })
      .then((created) => {
        if (mountedRef.current) onHandoffCreated?.(created);
      })
      .catch((err: unknown) => {
        if (mountedRef.current) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (mountedRef.current) setBusy(false);
      });
  };

  const handleFork = (targetAgentId: AgentId, note?: string): void => {
    if (!dispatch || busy) return;
    setBusy(true);
    setError(null);
    void orchestrationBridge()
      .forkDispatch({
        dispatchId: dispatch.id,
        newWorktree: true,
        targetAgentId,
        ...(note ? { note } : {}),
      })
      .then((created) => {
        if (mountedRef.current) onHandoffCreated?.(created);
      })
      .catch((err: unknown) => {
        if (mountedRef.current) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (mountedRef.current) setBusy(false);
      });
  };

  const handleRestoreCheckpoint = (checkpointId: string): void => {
    void runAction(async () => {
      const res = await orchestrationBridge().restoreCheckpoint(checkpointId);
      if (!mountedRef.current) return null;
      const removedNote =
        res.removedUntracked > 0
          ? ` (${String(res.removedUntracked)} new ${res.removedUntracked === 1 ? 'file' : 'files'} removed)`
          : '';
      if (res.backupCheckpoint) {
        const backupId = res.backupCheckpoint.id;
        toastUndo(
          `Restored checkpoint ${res.checkpoint.commitSha.slice(0, 7)}${removedNote}.`,
          () => {
            handleRestoreCheckpoint(backupId);
          },
        );
      }
      return res.detail;
    });
  };

  const handleChangePermission = useCallback(
    (mode: OrchPermissionMode): void => {
      if (!task) return;
      void runAction(() =>
        orchestrationBridge().updateTaskPermission(detail.run.id, task.id, mode),
      );
    },
    [detail.run.id, runAction, task],
  );

  const handleCancelQueuedPrompt = useCallback(
    (promptId: string): void => {
      void runAction(() => orchestrationBridge().cancelQueuedPrompt(promptId));
    },
    [runAction],
  );

  const cwdLabel = repoBasename(dispatch?.worktreePath ?? detail.run.repoPath);

  const chatPane = (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div
        ref={chatScrollRef}
        onScroll={handleChatScroll}
        className="min-h-0 flex-1 overflow-y-auto px-6 py-7"
      >
        {task ? (
          <WorkerChatMessages
            key={task.id}
            task={task}
            dispatch={dispatch}
            agentInfo={agentInfo}
            output={chatOutput}
            parsed={parsedOutput}
            activityBlocks={activity?.blocks ?? []}
            workspacePath={activeWorkspace}
            pendingGates={pendingGates}
            messages={taskMessages}
            checkpoints={dispatchCheckpoints}
            busy={busy}
            error={error ?? activity?.error ?? null}
            onResolveGate={(gateId, approve) => {
              void runAction(() => orchestrationBridge().resolveGate(gateId, approve));
            }}
            onRestoreCheckpoint={handleRestoreCheckpoint}
            onSwitchToCli={() => {
              updateViewMode('cli');
            }}
            onSaveAsNode={onSaveAsNode}
            {...(onOpenFile
              ? {
                  onOpenFile: (relPath: string, jumpLine?: number) => {
                    onOpenFile(relPath, {
                      preview: false,
                      ...(jumpLine !== undefined ? { jumpLine } : {}),
                    });
                  },
                }
              : {})}
          />
        ) : (
          <div className="grid h-full place-items-center text-xs text-ink-lo">
            Select a worker task to view its conversation.
          </div>
        )}
      </div>

      {/* Centered Circular Scroll-to-Bottom Button (Claude Chat style) */}
      {!chatPinnedBottom && (
        <button
          type="button"
          title="Scroll to latest"
          aria-label="Scroll to latest"
          onClick={() => {
            scrollChatToBottom('smooth');
          }}
          className="absolute bottom-3 left-1/2 z-10 grid size-8 -translate-x-1/2 place-items-center rounded-full border border-soft/80 bg-raised/95 text-ink-hi shadow-(--shadow-overlay) transition-colors hover:border-ink-faint"
        >
          <ArrowDown size={15} aria-hidden />
          {isWorking && (
            <span
              className="absolute -top-0.5 -right-0.5 size-2 animate-pulse rounded-full bg-accent"
              aria-hidden
            />
          )}
        </button>
      )}
    </div>
  );

  const cliPane = task ? (
    <AgentCliTerminalView
      task={task}
      dispatch={dispatch}
      agentInfo={agentInfo}
      output={output}
      cwdLabel={cwdLabel}
    />
  ) : (
    <div className="grid flex-1 place-items-center text-xs text-ink-lo">
      Select a worker task to inspect its CLI stream.
    </div>
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-void">
      <WorkerChatHeader
        detail={detail}
        task={task}
        dispatch={dispatch}
        agentInfo={agentInfo}
        agents={agents}
        diffSummary={diffSummary}
        viewMode={viewMode}
        inspectorOpen={inspectorOpen}
        inspectorTab={inspectorTab}
        busy={busy}
        onViewModeChange={updateViewMode}
        onStopRun={() => {
          void runAction(() => orchestrationBridge().cancelRun(detail.run.id));
        }}
        onSaveAsNode={onSaveAsNode}
        onDeleteRun={onDeleteRun}
        {...(onHandoffCreated ? { onHandoff: handleHandoff, onFork: handleFork } : {})}
        {...(onOpenPtyHandoff && activeWorkspace && task
          ? {
              onOpenPtyHandoff: () => {
                onOpenPtyHandoff({
                  workspacePath: activeWorkspace,
                  agentId: task.agentId,
                  ...(dispatch?.sessionId ? { sessionId: dispatch.sessionId } : {}),
                  title: `${task.agentId} PTY`,
                });
              },
            }
          : {})}
        onOpenInspector={onOpenInspector}
        onToggleInspector={onToggleInspector}
      />

      <RunProgressBar
        detail={detail}
        selectedTaskId={task?.id ?? null}
        onSelectTask={onSelectTask}
        onOpenGraph={() => {
          onOpenInspector('tasks');
        }}
      />

      <RaceComparisonPanel
        detail={detail}
        selectedTaskId={task?.id ?? null}
        onSelectTask={onSelectTask}
      />

      {/* Main Content: Chat | CLI Terminal | Split */}
      {viewMode === 'chat' ? (
        chatPane
      ) : viewMode === 'cli' ? (
        cliPane
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-hair overflow-hidden lg:grid-cols-2 lg:divide-x lg:divide-y-0">
          {chatPane}
          {cliPane}
        </div>
      )}

      {dispatch &&
        task?.mode === 'plan' &&
        dispatch.status === 'settled' &&
        task.outcome === 'succeeded' && (
          <div className="sticky bottom-0 z-20 flex shrink-0 items-center justify-between gap-3 border-t border-accent/30 bg-base/95 px-6 py-3 backdrop-blur-sm">
            <div className="min-w-0">
              <p className="text-xs font-medium text-ink-hi">Plan ready for approval</p>
              <p className="truncate text-2xs text-ink-lo">
                Execution will resume this session in coder mode with workspace-write access.
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                void runAction(() => orchestrationBridge().approveTaskPlan(dispatch.id));
              }}
              className="shrink-0 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-void hover:bg-accent/90 disabled:opacity-50"
            >
              Approve &amp; Execute Plan →
            </button>
          </div>
        )}

      {dispatch && detail.run.status !== 'cancelled' && (
        <WorkerChatComposer
          task={task}
          agentInfo={agentInfo}
          repoPath={detail.run.repoPath}
          branchName={dispatch.branchName}
          activeWorkspace={activeWorkspace}
          viewMode={viewMode}
          isWorking={isWorking}
          busy={busy}
          queuedPrompts={queuedForDispatch}
          onSend={sendSteer}
          onCancelQueuedPrompt={handleCancelQueuedPrompt}
          onChangePermission={handleChangePermission}
        />
      )}
    </div>
  );
}

interface WorkerChatComposerProps {
  task: OrchTask | null;
  agentInfo: AiCliAgentInfo | null;
  repoPath: string | null;
  branchName: string | null | undefined;
  activeWorkspace: string | null;
  viewMode: AgentSessionViewMode;
  isWorking: boolean;
  busy: boolean;
  queuedPrompts: readonly OrchRunDetail['queuedPrompts'][number][];
  onSend: (
    text: string,
    chips: readonly WorkspaceContextChip[],
    immediate: boolean,
    onSent: () => void,
  ) => void;
  onCancelQueuedPrompt: (promptId: string) => void;
  onChangePermission: (mode: OrchPermissionMode) => void;
}

const WorkerChatComposer = memo(function WorkerChatComposer({
  task,
  agentInfo,
  repoPath,
  branchName,
  activeWorkspace,
  viewMode,
  isWorking,
  busy,
  queuedPrompts,
  onSend,
  onCancelQueuedPrompt,
  onChangePermission,
}: WorkerChatComposerProps) {
  const [draft, setDraft] = useState('');
  const [contextChips, setContextChips] = useState<WorkspaceContextChip[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [skills, setSkills] = useState<OrchWorkspaceSkill[]>([]);
  const [skillPickerDismissed, setSkillPickerDismissed] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const presetsRef = useRef<HTMLDivElement>(null);
  const focusRafRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (focusRafRef.current !== null) window.cancelAnimationFrame(focusRafRef.current);
    };
  }, []);

  useEffect(() => {
    if (!presetsOpen) return;
    const onPointerDown = (event: MouseEvent): void => {
      if (presetsRef.current && !presetsRef.current.contains(event.target as Node)) {
        setPresetsOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, [presetsOpen]);

  useEffect(() => {
    let active = true;
    void orchestrationBridge()
      .listWorkspaceRulesAndSkills(activeWorkspace)
      .then((result) => {
        if (active) setSkills(result.skills);
      })
      .catch(() => {
        if (active) setSkills([]);
      });
    return () => {
      active = false;
    };
  }, [activeWorkspace]);

  const sendSteer = (immediate = false): void => {
    if (!draft.trim() || busy) return;
    onSend(draft, contextChips, immediate, () => {
      if (!mountedRef.current) return;
      setDraft('');
      setContextChips([]);
    });
  };

  const focusInputAt = (position: number): void => {
    if (focusRafRef.current !== null) window.cancelAnimationFrame(focusRafRef.current);
    focusRafRef.current = window.requestAnimationFrame(() => {
      focusRafRef.current = null;
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(position, position);
    });
  };

  return (
    <div
      className="shrink-0 bg-void px-6 pb-3.5 pt-1"
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes(BRAIN_FILE_DRAG_MIME)) {
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
          if (!dragActive) setDragActive(true);
        }
      }}
      onDragLeave={() => {
        setDragActive(false);
      }}
      onDrop={(event) => {
        const rel = event.dataTransfer.getData(BRAIN_FILE_DRAG_MIME);
        setDragActive(false);
        if (!rel) return;
        event.preventDefault();
        setContextChips((prev) => addContextChip(prev, makeFileChip(rel)));
      }}
    >
      <div className="relative mx-auto flex w-full max-w-[46rem] flex-col gap-2">
        {queuedPrompts.length > 0 && (
          <div
            className="flex flex-wrap items-center gap-1.5 px-1"
            aria-label="Queued next prompts"
          >
            <span className="text-[10px] font-medium uppercase tracking-wider text-ink-faint">
              Queued next
            </span>
            {queuedPrompts.map((prompt, index) => (
              <span
                key={prompt.id}
                className="inline-flex max-w-full items-center gap-1 rounded-full border border-soft bg-raised px-2 py-0.5 text-2xs text-ink-lo"
              >
                <span className="font-mono text-accent">{String(index + 1)}</span>
                <span className="max-w-80 truncate">{prompt.text}</span>
                <button
                  type="button"
                  aria-label={`Cancel queued prompt ${String(index + 1)}`}
                  onClick={() => {
                    onCancelQueuedPrompt(prompt.id);
                  }}
                  className="text-ink-faint hover:text-ink-hi"
                >
                  <X size={10} aria-hidden />
                </button>
              </span>
            ))}
          </div>
        )}
        {contextChips.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 px-1">
            {contextChips.map((chip) => (
              <span
                key={chip.id}
                className="inline-flex max-w-56 items-center gap-1 rounded-full border border-accent/35 bg-accent/10 px-2 py-0.5 font-mono text-[11px] text-ink-hi"
              >
                <span className="truncate">{chipLabel(chip)}</span>
                <button
                  type="button"
                  aria-label={`Remove ${chipLabel(chip)}`}
                  onClick={() => {
                    setContextChips((prev) => prev.filter((item) => item.id !== chip.id));
                  }}
                  className="text-ink-faint hover:text-ink-hi"
                >
                  <X size={10} aria-hidden />
                </button>
              </span>
            ))}
          </div>
        )}

        <SkillSlashPopover
          open={!skillPickerDismissed && draft.startsWith('/')}
          query={draft.split('\n')[0] ?? ''}
          skills={skills}
          onClose={() => {
            setSkillPickerDismissed(true);
          }}
          onSelect={(skill) => {
            setDraft(`/${skill.name} `);
            setSkillPickerDismissed(true);
            focusInputAt(skill.name.length + 2);
          }}
          className="absolute bottom-[calc(100%+0.5rem)] left-0"
        />
        <div
          className={cx(
            'flex items-end gap-2.5 rounded-2xl border bg-raised/70 px-4 py-2.5 transition-colors focus-within:border-ink-faint/70',
            dragActive ? 'border-accent bg-accent/8' : 'border-soft/70',
          )}
        >
          {viewMode === 'cli' && (
            <span
              className="pb-1 font-mono text-sm font-semibold text-accent select-none"
              aria-hidden
            >
              ❯
            </span>
          )}
          <textarea
            ref={inputRef}
            title={
              isWorking
                ? 'Enter queues the next turn. ⌘Enter/Ctrl+Enter steers the active turn.'
                : 'Send a follow-up turn.'
            }
            rows={1}
            value={draft}
            onChange={(event) => {
              setSkillPickerDismissed(false);
              setDraft(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                sendSteer(event.metaKey || event.ctrlKey);
              }
            }}
            placeholder={
              viewMode === 'cli'
                ? `Send CLI turn to ${agentInfo?.binary ?? task?.agentId ?? 'agent'}…`
                : 'Reply…'
            }
            className={cx(
              'max-h-40 min-w-0 flex-1 resize-none bg-transparent py-1 text-ink-hi placeholder:text-ink-faint focus:outline-none',
              viewMode === 'cli' ? 'font-mono text-xs' : 'font-sans text-[14.5px] leading-relaxed',
            )}
          />
          <button
            type="button"
            aria-label={isWorking ? 'Queue reply for next turn' : 'Send reply'}
            disabled={busy || !draft.trim()}
            onClick={() => {
              sendSteer();
            }}
            className={cx(
              'grid size-7.5 shrink-0 place-items-center rounded-lg transition-colors',
              draft.trim() && !busy
                ? 'bg-ink-hi text-void hover:opacity-90'
                : 'text-ink-faint/60 hover:text-ink-lo disabled:opacity-45',
            )}
          >
            {busy ? (
              <Loader2 size={14} className="animate-spin" aria-hidden />
            ) : (
              <CornerDownLeft size={14} aria-hidden />
            )}
          </button>
        </div>

        <div className="flex items-center justify-between gap-3 px-1.5 font-sans text-xs text-ink-faint">
          <div className="relative flex min-w-0 items-center gap-2.5" ref={presetsRef}>
            <button
              type="button"
              title="Quick follow-up prompts"
              aria-label="Quick follow-up prompts"
              aria-expanded={presetsOpen}
              onClick={() => {
                setPresetsOpen((open) => !open);
              }}
              className="grid size-6 shrink-0 place-items-center rounded-md text-ink-lo transition-colors hover:bg-raised hover:text-ink-hi"
            >
              <Plus size={14} aria-hidden />
            </button>

            {presetsOpen && (
              <div
                role="menu"
                className="absolute bottom-8 left-0 z-30 flex w-60 flex-col gap-0.5 rounded-xl border border-soft/80 bg-base p-1.5 shadow-(--shadow-overlay)"
              >
                {activeWorkspace && (
                  <>
                    <p className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-ink-faint">
                      Attach workspace context
                    </p>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setContextChips((prev) =>
                          addContextChip(prev, { id: 'diff', kind: 'diff' }),
                        );
                        setPresetsOpen(false);
                      }}
                      className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-left text-xs text-ink hover:bg-raised hover:text-ink-hi"
                    >
                      <Hash size={11} className="text-accent" aria-hidden />
                      <span>Attach #diff (git diff)</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setContextChips((prev) => addContextChip(prev, makeRepoMapChip()));
                        setPresetsOpen(false);
                      }}
                      className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-left text-xs text-ink hover:bg-raised hover:text-ink-hi"
                    >
                      <Hash size={11} className="text-accent" aria-hidden />
                      <span>Attach #repomap (ranked symbols)</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setContextChips((prev) =>
                          addContextChip(prev, { id: 'status', kind: 'status' }),
                        );
                        setPresetsOpen(false);
                      }}
                      className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-left text-xs text-ink hover:bg-raised hover:text-ink-hi"
                    >
                      <Hash size={11} className="text-accent" aria-hidden />
                      <span>Attach #status (changed files)</span>
                    </button>
                    <div className="my-1 border-t border-hair/70" />
                  </>
                )}
                <p className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-ink-faint">
                  Quick prompts
                </p>
                {FOLLOW_UP_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setDraft(preset.prompt);
                      setPresetsOpen(false);
                      inputRef.current?.focus();
                    }}
                    className="rounded-lg px-2.5 py-1.5 text-left text-xs text-ink hover:bg-raised hover:text-ink-hi"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            )}

            <span className="inline-flex min-w-0 items-center gap-1 truncate text-[11.5px] text-ink-faint">
              <FolderGit2 size={11} className="shrink-0" aria-hidden />
              <span className="truncate">{repoBasename(repoPath)}</span>
            </span>
            {branchName && (
              <span className="hidden items-center gap-1 truncate font-mono text-[11px] text-ink-faint sm:inline-flex">
                <GitBranch size={10} className="shrink-0" aria-hidden />
                <span className="max-w-28 truncate">{branchName}</span>
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-3 text-[12px]">
            <span className="inline-flex items-center gap-1.5 text-ink-lo">
              {task && <ProviderIcon provider={task.agentId} size={12} />}
              <span className="font-medium text-ink-hi/90">
                {task?.model || agentInfo?.label || task?.agentId}
              </span>
            </span>

            {task && (
              <select
                aria-label="Session permission level"
                title="Agent permission level (applied on next turn)"
                disabled={busy}
                value={task.permissionMode}
                onChange={(event) => {
                  onChangePermission(event.target.value as OrchPermissionMode);
                }}
                className="cursor-pointer rounded-md bg-transparent px-1 py-0.5 text-[12px] text-ink-lo transition-colors hover:text-ink-hi focus:outline-none"
              >
                {PERMISSION_CHOICES.map((permission) => (
                  <option key={permission.id} value={permission.id} className="bg-base text-ink-hi">
                    {permission.shortLabel}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});
