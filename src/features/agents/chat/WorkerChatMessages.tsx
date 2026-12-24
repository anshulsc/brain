import { useMemo, useState } from 'react';
import { Check, ShieldAlert, X } from 'lucide-react';

import { Markdown } from '@/components/Markdown';
import { BrandMark } from '@/components/icons/BrandMark';
import { Fold, FoldChevron } from '@/components/ui/Fold';
import { PaneErrorBoundary } from '@/components/ui/PaneErrorBoundary';
import type { AiCliAgentInfo } from '@/core/desktop/aiBridge';
import type {
  OrchCheckpoint,
  OrchDispatch,
  OrchMessage,
  OrchRunDetail,
  OrchTask,
} from '@/core/desktop/orchestrationBridge';
import type { parseAgentStreamEvents } from '../cli/terminalAnsi';
import { TerminalOutputView } from '../cli/TerminalOutputView';
import {
  ReasoningDisclosure,
  ReplyActionBar,
  SubtleNoticeCard,
  ToolRunBlock,
  UserTurnBubble,
  VerificationDisclosure,
} from './ChatMessageParts';
import { RememberRuleModal } from '../studio/RuleSkillPopover';
import { ChatVisualFrame } from './ChatVisualFrame';
import { extractVisualDirectives } from './visualDirectives';
import {
  buildConversationTurns,
  buildStreamBlocks,
  cleanDuplicateLead,
  deriveLiveActivityLabel,
  isDuplicateText,
  type StreamBlock,
} from './streamBlocks';

function AssistantReplyBody({
  source,
  dispatchId,
  onOpenFile,
}: {
  source: string;
  dispatchId: string | null;
  onOpenFile?: (relPath: string, jumpLine?: number) => void;
}) {
  const { cleanMarkdown, visuals } = useMemo(() => extractVisualDirectives(source), [source]);
  return (
    <div className="surface flex flex-col gap-2">
      {cleanMarkdown && (
        <Markdown source={cleanMarkdown} variant="claude" {...(onOpenFile ? { onOpenFile } : {})} />
      )}
      {dispatchId &&
        visuals.map((visual, idx) => (
          <PaneErrorBoundary
            key={`${visual.file}-${String(idx)}`}
            title={visual.title}
            resetKey={visual.file}
          >
            <ChatVisualFrame dispatchId={dispatchId} directive={visual} />
          </PaneErrorBoundary>
        ))}
    </div>
  );
}

interface Props {
  task: OrchTask;
  dispatch: OrchDispatch | null;
  agentInfo: AiCliAgentInfo | null;
  output: string;
  parsed: ReturnType<typeof parseAgentStreamEvents>;
  activityBlocks?: readonly StreamBlock[];
  workspacePath: string | null;
  pendingGates: readonly OrchRunDetail['gates'][number][];
  messages: readonly OrchMessage[];
  checkpoints?: readonly OrchCheckpoint[];
  busy: boolean;
  error: string | null;
  onResolveGate: (gateId: string, approve: boolean) => void;
  onRestoreCheckpoint?: (checkpointId: string) => void;
  onSwitchToCli: () => void;
  onSaveAsNode?: () => void;
  onOpenFile?: (relPath: string, jumpLine?: number) => void;
}

export function WorkerChatMessages({
  task,
  dispatch,
  agentInfo,
  output,
  parsed,
  activityBlocks = [],
  workspacePath,
  pendingGates,
  messages,
  checkpoints = [],
  busy,
  error,
  onResolveGate,
  onRestoreCheckpoint,
  onSwitchToCli,
  onSaveAsNode,
  onOpenFile,
}: Props) {
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [rememberText, setRememberText] = useState<string | null>(null);

  const checkpointByTurn = useMemo(() => {
    const map = new Map<number, OrchCheckpoint>();
    for (const cp of checkpoints) {
      if (cp.turnIndex >= 0) map.set(cp.turnIndex, cp);
    }
    return map;
  }, [checkpoints]);

  const activeStatus = dispatch?.status ?? task.status;
  const isWorking =
    activeStatus === 'running' || activeStatus === 'starting' || activeStatus === 'dispatched';
  const agentLabel = agentInfo?.label ?? task.agentId;

  const tailBlocks = useMemo(
    () => buildStreamBlocks(parsed.items, isWorking),
    [isWorking, parsed.items],
  );
  const streamBlocks = activityBlocks.length > 0 ? activityBlocks : tailBlocks;
  const turns = useMemo(() => buildConversationTurns(task.spec, messages), [messages, task.spec]);

  const streamAssistantText = useMemo(
    () =>
      streamBlocks
        .filter((b): b is Extract<StreamBlock, { kind: 'assistant' }> => b.kind === 'assistant')
        .map((b) => b.text)
        .join('\n\n')
        .trim(),
    [streamBlocks],
  );

  const streamUsageMeta = useMemo(() => {
    const usage = streamBlocks.findLast(
      (b): b is Extract<StreamBlock, { kind: 'usage' }> => b.kind === 'usage',
    );
    return usage?.meta;
  }, [streamBlocks]);

  const rawFallbackText = useMemo(() => {
    if (parsed.isStructured) {
      return parsed.items
        .filter((i) => i.kind === 'raw' && i.meta !== 'stderr' && i.title.trim())
        .map((i) => i.title)
        .join('\n')
        .trim();
    }
    return output.trim();
  }, [output, parsed.isStructured, parsed.items]);

  const liveActivityLabel = useMemo(
    () => deriveLiveActivityLabel(streamBlocks, agentLabel),
    [agentLabel, streamBlocks],
  );

  return (
    <div className="mx-auto flex w-full max-w-[46rem] flex-col gap-8 pb-8">
      {turns.map((turn, turnIndex) => {
        const isLastTurn = turnIndex === turns.length - 1;
        const turnCheckpoint = checkpointByTurn.get(turnIndex);
        const persistedReplyText = cleanDuplicateLead(
          turn.replies
            .map((r) => cleanDuplicateLead(r.body))
            .filter(Boolean)
            .join('\n\n'),
        );
        const effectivePersistedReply =
          persistedReplyText ||
          (isLastTurn && !isWorking && task.summary?.trim()
            ? cleanDuplicateLead(task.summary)
            : '');

        if (!isLastTurn) {
          return (
            <div key={turn.id} className="flex flex-col gap-6">
              <UserTurnBubble
                text={turn.userPrompt}
                busy={busy}
                onRemember={setRememberText}
                {...(turnCheckpoint ? { checkpoint: turnCheckpoint } : {})}
                {...(onRestoreCheckpoint ? { onRestoreCheckpoint } : {})}
              />

              {(effectivePersistedReply ||
                turn.questions.length > 0 ||
                turn.escalations.length > 0 ||
                turn.verifications.length > 0) && (
                <article className="flex flex-col gap-3">
                  {turn.questions.map((q) => (
                    <div key={q.id}>
                      <Markdown
                        source={cleanDuplicateLead(q.body)}
                        variant="claude"
                        {...(onOpenFile ? { onOpenFile } : {})}
                      />
                    </div>
                  ))}

                  {turn.answers.map((ans) => (
                    <div
                      key={ans.id}
                      className="inline-flex w-fit items-center gap-1.5 rounded-full border border-hair bg-raised/70 px-3 py-1 font-sans text-xs text-ink-lo"
                    >
                      <Check size={12} className="text-positive" aria-hidden />
                      <span>
                        {ans.subject}: {ans.body}
                      </span>
                    </div>
                  ))}

                  {turn.verifications.map((ver) => (
                    <VerificationDisclosure key={ver.id} messageBody={ver.body} />
                  ))}

                  {effectivePersistedReply && (
                    <div>
                      <AssistantReplyBody
                        source={effectivePersistedReply}
                        dispatchId={dispatch?.id ?? null}
                        {...(onOpenFile ? { onOpenFile } : {})}
                      />
                      <ReplyActionBar
                        copyText={effectivePersistedReply}
                        {...(onSaveAsNode ? { onSaveAsNode } : {})}
                      />
                    </div>
                  )}

                  {turn.escalations.map((esc) => (
                    <SubtleNoticeCard
                      key={esc.id}
                      message={esc.body}
                      tone="error"
                      actionLabel="Inspect CLI"
                      onAction={onSwitchToCli}
                    />
                  ))}
                </article>
              )}
            </div>
          );
        }

        const showPersistedAfterStream =
          Boolean(effectivePersistedReply) &&
          (!streamAssistantText || !isDuplicateText(streamAssistantText, effectivePersistedReply));
        const showRawFallback =
          !streamAssistantText &&
          !effectivePersistedReply &&
          Boolean(rawFallbackText) &&
          streamBlocks.every((b) => b.kind !== 'error');
        const copyableReply = [
          streamAssistantText,
          showPersistedAfterStream ? effectivePersistedReply : '',
          showRawFallback ? rawFallbackText : '',
        ]
          .filter(Boolean)
          .join('\n\n')
          .trim();
        const hasAnyVisibleContent =
          streamBlocks.some((b) => b.kind !== 'usage') ||
          Boolean(effectivePersistedReply) ||
          showRawFallback ||
          turn.questions.length > 0 ||
          turn.escalations.length > 0;

        return (
          <div key={turn.id} className="flex flex-col gap-6">
            <UserTurnBubble
              text={turn.userPrompt}
              busy={busy}
              onRemember={setRememberText}
              {...(turnCheckpoint ? { checkpoint: turnCheckpoint } : {})}
              {...(onRestoreCheckpoint ? { onRestoreCheckpoint } : {})}
            />

            {pendingGates.map((gate) => (
              <section
                key={gate.id}
                aria-label="Approval gate"
                className="surface from-below flex flex-col gap-3 rounded-xl border border-soft/75 bg-raised/85 px-4 py-3.5 font-sans"
              >
                <div className="flex items-center gap-2 text-xs font-medium text-ink-hi">
                  <ShieldAlert size={14} className="shrink-0 text-warning" aria-hidden />
                  <span>Permission approval requested</span>
                </div>
                <p className="text-[13.5px] leading-relaxed text-ink">{gate.question}</p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      onResolveGate(gate.id, true);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-ink-hi px-3 py-1.5 text-xs font-medium text-void hover:opacity-90 disabled:opacity-50"
                  >
                    <Check size={12} aria-hidden /> Approve
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      onResolveGate(gate.id, false);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-soft/80 px-3 py-1.5 text-xs text-ink-lo hover:bg-base hover:text-ink-hi disabled:opacity-50"
                  >
                    <X size={12} aria-hidden /> Decline
                  </button>
                </div>
              </section>
            ))}

            <article className="flex flex-col gap-3">
              {(parsed.isStructured || activityBlocks.length > 0) && streamBlocks.length > 0 && (
                <div className="flex flex-col gap-3">
                  {streamBlocks.map((block) => {
                    if (block.kind === 'thinking') {
                      return <ReasoningDisclosure key={block.id} text={block.text} />;
                    }
                    if (block.kind === 'tools') {
                      return (
                        <ToolRunBlock
                          key={block.id}
                          steps={block.steps}
                          {...(onOpenFile ? { onOpenFile } : {})}
                        />
                      );
                    }
                    if (block.kind === 'assistant') {
                      return (
                        <div key={block.id}>
                          <AssistantReplyBody
                            source={cleanDuplicateLead(block.text)}
                            dispatchId={dispatch?.id ?? null}
                            {...(onOpenFile ? { onOpenFile } : {})}
                          />
                        </div>
                      );
                    }
                    if (block.kind === 'error') {
                      return (
                        <SubtleNoticeCard
                          key={block.id}
                          message={block.body ? `${block.title} — ${block.body}` : block.title}
                          tone={
                            /rate|limit|quota|credit/i.test(`${block.title} ${block.body ?? ''}`)
                              ? 'warn'
                              : 'error'
                          }
                          actionLabel="Inspect CLI"
                          onAction={onSwitchToCli}
                        />
                      );
                    }
                    return null;
                  })}
                </div>
              )}

              {showPersistedAfterStream && (
                <div>
                  <AssistantReplyBody
                    source={effectivePersistedReply}
                    dispatchId={dispatch?.id ?? null}
                    {...(onOpenFile ? { onOpenFile } : {})}
                  />
                </div>
              )}

              {showRawFallback && (
                <div>
                  <Markdown
                    source={rawFallbackText}
                    variant="claude"
                    {...(onOpenFile ? { onOpenFile } : {})}
                  />
                </div>
              )}

              {turn.questions.map((q) => (
                <div key={q.id}>
                  <Markdown
                    source={cleanDuplicateLead(q.body)}
                    variant="claude"
                    {...(onOpenFile ? { onOpenFile } : {})}
                  />
                </div>
              ))}

              {turn.answers.map((ans) => (
                <div
                  key={ans.id}
                  className="inline-flex w-fit items-center gap-1.5 rounded-full border border-hair bg-raised/70 px-3 py-1 font-sans text-xs text-ink-lo"
                >
                  <Check size={12} className="text-positive" aria-hidden />
                  <span>
                    {ans.subject}: {ans.body}
                  </span>
                </div>
              ))}

              {turn.verifications.map((ver) => (
                <VerificationDisclosure key={ver.id} messageBody={ver.body} />
              ))}

              {dispatch?.verification && dispatch.verification.status !== 'idle' && (
                <VerificationDisclosure verification={dispatch.verification} />
              )}

              {turn.escalations.map((esc) => (
                <SubtleNoticeCard
                  key={esc.id}
                  message={esc.body}
                  tone={/rate|limit|quota|credit/i.test(esc.body) ? 'warn' : 'error'}
                  actionLabel="Inspect CLI"
                  onAction={onSwitchToCli}
                />
              ))}

              {isWorking && (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex items-center gap-2 py-1 font-sans text-[13px] text-ink-faint"
                >
                  <BrandMark className="h-4 w-auto" thinking />
                  <span className="min-w-0 truncate">{liveActivityLabel}</span>
                </div>
              )}

              {!isWorking && !hasAnyVisibleContent && (
                <SubtleNoticeCard
                  message={
                    dispatch
                      ? 'This turn completed without text output.'
                      : 'Queued — waiting on upstream tasks.'
                  }
                  tone="warn"
                  {...(dispatch ? { actionLabel: 'Inspect CLI', onAction: onSwitchToCli } : {})}
                />
              )}

              {task.evidence &&
                task.evidence.trim().length > 0 &&
                !isDuplicateText(copyableReply, task.evidence) && (
                  <div className="pt-0.5 font-sans">
                    <button
                      type="button"
                      aria-expanded={evidenceOpen}
                      onClick={() => {
                        setEvidenceOpen((v) => !v);
                      }}
                      className="inline-flex items-center gap-1.5 py-0.5 text-[12.5px] text-ink-faint transition-colors hover:text-ink-lo"
                    >
                      <FoldChevron open={evidenceOpen} />
                      <span>
                        {task.evidence.trimStart().startsWith('diff --git')
                          ? 'Workspace diff snapshot'
                          : 'Verification evidence'}
                      </span>
                    </button>
                    <Fold open={evidenceOpen}>
                      <div className="mt-1.5">
                        <TerminalOutputView
                          output={task.evidence}
                          label="Verification evidence"
                          maxHeightClass="max-h-72"
                        />
                      </div>
                    </Fold>
                  </div>
                )}

              {!isWorking && (copyableReply || streamUsageMeta) && (
                <ReplyActionBar
                  copyText={copyableReply}
                  {...(streamUsageMeta !== undefined ? { usageMeta: streamUsageMeta } : {})}
                  {...(onSaveAsNode ? { onSaveAsNode } : {})}
                  onSwitchToCli={onSwitchToCli}
                />
              )}
            </article>
          </div>
        );
      })}

      <RememberRuleModal
        open={rememberText !== null}
        workspacePath={workspacePath}
        initialBody={rememberText ?? ''}
        initialName="Agent correction"
        onClose={() => {
          setRememberText(null);
        }}
      />

      {error && (
        <SubtleNoticeCard
          message={error}
          tone="error"
          actionLabel="Inspect CLI"
          onAction={onSwitchToCli}
        />
      )}
    </div>
  );
}
