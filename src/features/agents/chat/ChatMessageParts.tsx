import { lazy, Suspense, useState } from 'react';
import {
  BookmarkPlus,
  Check,
  CheckCircle2,
  Copy,
  FileCode2,
  FileDiff,
  FilePenLine,
  Globe,
  History,
  Loader2,
  Search,
  Sparkles,
  Terminal,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';

import { Markdown } from '@/components/Markdown';
import { Fold, FoldChevron } from '@/components/ui/Fold';
import type { OrchCheckpoint, OrchVerificationState } from '@/core/desktop/orchestrationBridge';
import { cx } from '@/core/utils/cx';
import type { AgentStreamItem } from '../cli/terminalAnsi';
import {
  formatToolVerb,
  looksLikeWorkspacePath,
  summarizeToolSteps,
  type PairedToolStep,
} from './streamBlocks';

const CheckpointDiffDialog = lazy(() => import('./CheckpointDiffDialog'));

const TOOL_ICON: Record<NonNullable<AgentStreamItem['toolCategory']>, typeof Terminal> = {
  shell: Terminal,
  edit: FilePenLine,
  read: FileCode2,
  search: Search,
  web: Globe,
  agent: Sparkles,
  other: Wrench,
};

export function UserTurnBubble({
  text,
  checkpoint,
  busy,
  onRestoreCheckpoint,
  onRemember,
}: {
  text: string;
  checkpoint?: OrchCheckpoint;
  busy?: boolean;
  onRestoreCheckpoint?: (checkpointId: string) => void;
  onRemember?: (text: string) => void;
}) {
  const [contextOpen, setContextOpen] = useState(false);
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);
  const brainMarker = '\n\n## Attached Brain Context\n\n';
  const wsMarker = '\n\n## Attached Workspace Context\n\n';
  const brainIdx = text.indexOf(brainMarker);
  const wsIdx = text.indexOf(wsMarker);
  const splitIdx =
    brainIdx >= 0 && wsIdx >= 0
      ? Math.min(brainIdx, wsIdx)
      : brainIdx >= 0
        ? brainIdx
        : wsIdx;
  const mainText = splitIdx >= 0 ? text.slice(0, splitIdx) : text;
  const attachedContext = splitIdx >= 0 ? text.slice(splitIdx).trim() : null;
  const contextLabel =
    brainIdx >= 0 && wsIdx >= 0
      ? 'Attached Brain & workspace context'
      : wsIdx >= 0
        ? 'Attached workspace context'
        : 'Attached Brain context';

  return (
    <div className="surface from-below group/turn flex w-full flex-col items-end gap-1">
      <div className="flex max-w-[78%] flex-col gap-2 rounded-2xl bg-raised/90 px-4 py-3 font-sans text-[14.5px] leading-[1.58] text-ink-hi">
        <p className="whitespace-pre-wrap break-words">{mainText}</p>
        {attachedContext && (
          <div className="border-t border-hair/70 pt-2">
            <button
              type="button"
              onClick={() => { setContextOpen((v) => !v); }}
              className="inline-flex items-center gap-1 text-2xs text-ink-lo hover:text-ink-hi"
            >
              <FoldChevron open={contextOpen} size={11} />
              <span>{contextLabel}</span>
            </button>
            <Fold open={contextOpen}>
              <div className="mt-2 max-h-52 overflow-y-auto rounded-lg border border-hair/70 bg-void/70 p-2.5 text-xs">
                <Markdown source={attachedContext} />
              </div>
            </Fold>
          </div>
        )}
      </div>

      {onRemember && (
        <button
          type="button"
          title="Save this correction for future workers"
          onClick={() => { onRemember(mainText); }}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-sans text-[11px] text-ink-faint opacity-0 transition-opacity hover:bg-raised hover:text-ink-hi focus-visible:opacity-100 group-hover/turn:opacity-100"
        >
          <BookmarkPlus size={11} aria-hidden /> Remember as Rule
        </button>
      )}

      {checkpoint && (
        <div className="flex items-center gap-1.5 font-sans text-[11px] text-ink-faint">
          <button
            type="button"
            title={`View changes since git checkpoint ${checkpoint.commitSha.slice(0, 7)}`}
            onClick={() => { setDiffOpen(true); }}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 opacity-0 transition-opacity hover:bg-raised hover:text-ink-hi focus-visible:opacity-100 group-hover/turn:opacity-100"
          >
            <FileDiff size={11} aria-hidden />
            <span>View Turn Diff</span>
          </button>
          {onRestoreCheckpoint && (confirmRestore ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-soft/80 bg-raised/95 px-2.5 py-0.5 text-ink-hi">
              <span>Revert files to before this turn?</span>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setConfirmRestore(false);
                  onRestoreCheckpoint(checkpoint.id);
                }}
                className="rounded-xs bg-ink-hi px-1.5 py-0.25 text-[10.5px] font-medium text-void hover:opacity-90 disabled:opacity-50"
              >
                Restore
              </button>
              <button
                type="button"
                aria-label="Cancel checkpoint restore"
                onClick={() => { setConfirmRestore(false); }}
                className="grid size-4 place-items-center rounded-xs text-ink-faint hover:text-ink-hi"
              >
                <X size={11} aria-hidden />
              </button>
            </span>
          ) : (
            <button
              type="button"
              disabled={busy}
              title={`Restore git checkpoint (${checkpoint.commitSha.slice(0, 7)}) from before this turn`}
              onClick={() => { setConfirmRestore(true); }}
              className={cx(
                'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 transition-opacity hover:bg-raised hover:text-ink-hi disabled:opacity-40',
                checkpoint.restoredAt
                  ? 'opacity-85 text-ink-lo'
                  : 'opacity-0 group-hover/turn:opacity-100 focus-visible:opacity-100',
              )}
            >
              <History size={11} aria-hidden />
              <span>{checkpoint.restoredAt ? 'Restored checkpoint · restore again' : 'Restore checkpoint'}</span>
            </button>
          ))}
        </div>
      )}
      {checkpoint && diffOpen && (
        <Suspense fallback={null}>
          <CheckpointDiffDialog checkpoint={checkpoint} onClose={() => { setDiffOpen(false); }} />
        </Suspense>
      )}
    </div>
  );
}

/** Quiet collapsible deterministic verification summary card inside a turn. */
export function VerificationDisclosure({
  verification,
  messageBody,
}: {
  verification?: OrchVerificationState;
  messageBody?: string;
}) {
  const [open, setOpen] = useState(verification?.status === 'failed');

  if (verification) {
    const running = verification.status === 'running';
    const passed = verification.status === 'passed';
    const passCount = verification.checks.filter((c) => c.passed).length;
    const total = verification.checks.length;
    const label = running
      ? `Running verification checks (attempt ${String(verification.attempt)}/${String(verification.maxAttempts)})…`
      : passed
        ? `Verified ${String(passCount)}/${String(total)} ${total === 1 ? 'check' : 'checks'} (attempt ${String(verification.attempt)}/${String(verification.maxAttempts)})`
        : `Verification failed (attempt ${String(verification.attempt)}/${String(verification.maxAttempts)})`;

    return (
      <div className="flex flex-col font-sans">
        <button
          type="button"
          aria-expanded={open}
          disabled={running && total === 0}
          onClick={() => { setOpen((v) => !v); }}
          className="inline-flex w-fit max-w-full items-center gap-1.5 py-0.5 text-left text-[12.5px] text-ink-lo transition-colors hover:text-ink-hi disabled:cursor-default"
        >
          {running ? (
            <Loader2 size={12} className="shrink-0 animate-spin text-accent" aria-hidden />
          ) : passed ? (
            <CheckCircle2 size={12} className="shrink-0 text-positive" aria-hidden />
          ) : (
            <XCircle size={12} className="shrink-0 text-negative" aria-hidden />
          )}
          <span className="truncate">{label}</span>
          {total > 0 && <FoldChevron open={open} />}
        </button>

        <Fold open={open}>
          <div className="mt-1.5 ml-1 flex flex-col gap-1.5 border-l border-hair/75 pl-3.5 py-0.5">
            {verification.checks.map((check) => (
              <div key={`${check.name}-${check.command}`} className="flex flex-col gap-1">
                <div className="flex items-center gap-2 font-mono text-[11.5px]">
                  <span className={check.passed ? 'text-positive' : 'text-negative'}>
                    {check.passed ? 'PASS' : 'FAIL'}
                  </span>
                  <span className="text-ink-hi">{check.name}</span>
                  <span className="truncate text-ink-faint">{check.command}</span>
                  <span className="ml-auto shrink-0 text-ink-faint tnum">
                    {(check.durationMs / 1000).toFixed(1)}s
                  </span>
                </div>
                {!check.passed && check.outputTail.trim() && (
                  <pre className="max-h-48 overflow-auto rounded-lg border border-soft/70 bg-raised/70 px-3 py-2 font-mono text-[11px] leading-relaxed text-negative/90 whitespace-pre-wrap break-words">
                    {check.outputTail}
                  </pre>
                )}
              </div>
            ))}
          </div>
        </Fold>
      </div>
    );
  }

  if (!messageBody?.trim()) return null;
  const firstLine = messageBody.split('\n')[0]?.trim() || 'Verification log';
  return (
    <div className="flex flex-col font-sans">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => { setOpen((v) => !v); }}
        className="inline-flex w-fit max-w-full items-center gap-1.5 py-0.5 text-left text-[12.5px] text-ink-faint transition-colors hover:text-ink-lo"
      >
        <XCircle size={12} className="shrink-0 text-warning" aria-hidden />
        <span className="truncate">{firstLine}</span>
        <FoldChevron open={open} size={12} />
      </button>
      <Fold open={open}>
        <pre className="mt-1.5 ml-1 max-h-48 overflow-auto rounded-lg border border-hair/75 bg-inset/60 px-3 py-2 font-mono text-[11px] leading-relaxed text-ink-lo whitespace-pre-wrap break-words">
          {messageBody}
        </pre>
      </Fold>
    </div>
  );
}

/** Whisper-quiet collapsible reasoning summary line. */
export function ReasoningDisclosure({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const firstSentence = text
    .split(/\n+/)[0]
    ?.replace(/^#+\s*/, '')
    .trim();
  const preview =
    firstSentence && firstSentence.length > 0
      ? firstSentence.length > 96
        ? `${firstSentence.slice(0, 93)}…`
        : firstSentence
      : 'Thought process';

  return (
    <div className="flex flex-col font-sans">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => { setOpen((v) => !v); }}
        className="group/reason inline-flex w-fit max-w-full items-center gap-1.5 py-0.5 text-left text-[13px] text-ink-faint transition-colors hover:text-ink-lo"
      >
        <span className="truncate">{preview}</span>
        <FoldChevron open={open} size={13} className="opacity-60 group-hover/reason:opacity-100" />
      </button>
      <Fold open={open}>
        <div className="mt-1.5 ml-1 border-l border-hair/75 pl-3.5 py-0.5 text-[13px] leading-relaxed text-ink-lo whitespace-pre-wrap break-words">
          {text}
        </div>
      </Fold>
    </div>
  );
}

function ToolStepRow({
  step,
  onOpenFile,
}: {
  step: PairedToolStep;
  onOpenFile?: (relPath: string, jumpLine?: number) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const Icon = TOOL_ICON[step.category];
  const verb = formatToolVerb(step.category, step.toolName, step.running);
  const hasOutput = Boolean(step.output && step.output.trim().length > 0);
  const canOpenTarget =
    Boolean(onOpenFile) &&
    (step.category === 'read' || step.category === 'edit') &&
    looksLikeWorkspacePath(step.target);

  return (
    <div className="flex flex-col font-sans">
      <div className="flex items-center gap-2 py-0.5 text-[12.5px]">
        <span
          aria-hidden
          className={cx(
            'size-1.5 shrink-0 rounded-full',
            step.running
              ? 'animate-pulse bg-ink-lo'
              : step.isError
                ? 'bg-negative/85'
                : 'bg-ink-faint/60',
          )}
        />
        <Icon size={12} className="shrink-0 text-ink-faint/80" aria-hidden />
        <span className={cx('shrink-0', step.isError ? 'text-negative/90' : 'text-ink-lo')}>
          {verb}
        </span>

        {step.target && (
          canOpenTarget && onOpenFile ? (
            <button
              type="button"
              onClick={() => { onOpenFile(step.target.trim()); }}
              title={`Open ${step.target.trim()} in editor`}
              className="min-w-0 truncate rounded-[4px] bg-raised/85 px-1.5 py-0.25 font-mono text-[11px] text-ink-hi/90 transition-colors hover:bg-soft/75 hover:underline underline-offset-2"
            >
              {step.target}
            </button>
          ) : (
            <span
              title={step.target}
              className="min-w-0 flex-1 truncate font-mono text-[11px] text-ink-faint"
            >
              {step.category === 'shell' ? `$ ${step.target}` : step.target}
            </span>
          )
        )}

        {hasOutput && (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => { setExpanded((v) => !v); }}
            className={cx(
              'ml-auto inline-flex shrink-0 items-center gap-0.5 rounded-xs px-1.5 py-0.25 text-[11px] transition-colors hover:bg-raised',
              step.isError ? 'text-negative/85 hover:text-negative' : 'text-ink-faint hover:text-ink-hi',
            )}
          >
            <FoldChevron open={expanded} size={11} />
            <span>{step.isError ? 'error' : 'output'}</span>
          </button>
        )}
      </div>

      {hasOutput && (
        <Fold open={expanded}>
          <pre
            className={cx(
              'my-1.5 ml-3.5 max-h-56 overflow-auto rounded-lg border px-3 py-2 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap break-words',
              step.isError
                ? 'border-soft/70 bg-raised/70 text-negative/90'
                : 'border-hair/75 bg-inset/60 text-ink-lo',
            )}
          >
            {step.output}
          </pre>
        </Fold>
      )}
    </div>
  );
}

/** Subtle collapsible tool & agent call summary line. */
export function ToolRunBlock({
  steps,
  onOpenFile,
}: {
  steps: readonly PairedToolStep[];
  onOpenFile?: (relPath: string, jumpLine?: number) => void;
}) {
  const hasRunning = steps.some((s) => s.running);
  const errorCount = steps.filter((s) => s.isError).length;
  const [open, setOpen] = useState(hasRunning);
  const summary = summarizeToolSteps(steps);

  return (
    <div className="flex flex-col font-sans">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => { setOpen((v) => !v); }}
        className="group/tools inline-flex w-fit max-w-full items-center gap-2 py-0.5 text-left text-[13px] text-ink-faint transition-colors hover:text-ink-lo"
      >
        {hasRunning ? (
          <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-ink-lo" aria-hidden />
        ) : errorCount > 0 ? (
          <span className="size-1.5 shrink-0 rounded-full bg-negative/85" aria-hidden />
        ) : null}
        <span className="truncate">{summary}</span>
        {errorCount > 0 && (
          <span className="shrink-0 text-[11.5px] text-negative/85">
            · {String(errorCount)} {errorCount === 1 ? 'issue' : 'issues'}
          </span>
        )}
        <FoldChevron open={open} size={13} className="opacity-60 group-hover/tools:opacity-100" />
      </button>

      <Fold open={open}>
        <div className="mt-1.5 ml-1 border-l border-hair/75 pl-3.5 py-0.5 space-y-1">
          {steps.map((step) => (
            <ToolStepRow
              key={step.id}
              step={step}
              {...(onOpenFile ? { onOpenFile } : {})}
            />
          ))}
        </div>
      </Fold>
    </div>
  );
}

/** Calm dark surface notice card for errors / rate limits. */
export function SubtleNoticeCard({
  message,
  tone = 'error',
  actionLabel,
  onAction,
}: {
  message: string;
  tone?: 'error' | 'warn';
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div
      role="status"
      className="flex items-center justify-between gap-4 rounded-xl border border-soft/75 bg-raised/80 px-4 py-3 font-sans text-[13px] leading-relaxed text-ink-hi"
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <span
          aria-hidden
          className={cx(
            'mt-1.75 size-1.5 shrink-0 rounded-full',
            tone === 'warn' ? 'bg-warning/90' : 'bg-negative/90',
          )}
        />
        <span className="min-w-0 whitespace-pre-wrap break-words text-ink/95">{message}</span>
      </div>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          className="shrink-0 rounded-lg border border-soft/80 bg-base/80 px-3 py-1.5 text-xs font-medium text-ink-hi transition-colors hover:bg-soft/45"
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}

/** Quiet bottom action icon bar under completed replies. */
export function ReplyActionBar({
  copyText,
  usageMeta,
  onSaveAsNode,
  onSwitchToCli,
}: {
  copyText: string;
  usageMeta?: string;
  onSaveAsNode?: () => void;
  onSwitchToCli?: () => void;
}) {
  const [copied, setCopied] = useState(false);

  return (
    <div className="mt-0.5 flex flex-wrap items-center justify-between gap-2 pt-1 font-sans text-2xs text-ink-faint/80">
      <div className="flex items-center gap-0.5">
        {copyText.trim() && (
          <button
            type="button"
            title={copied ? 'Copied' : 'Copy response'}
            aria-label="Copy response"
            onClick={() => {
              void navigator.clipboard.writeText(copyText).then(() => {
                setCopied(true);
                window.setTimeout(() => { setCopied(false); }, 1400);
              }).catch(() => undefined);
            }}
            className="grid size-7 place-items-center rounded-md text-ink-faint transition-colors hover:bg-raised hover:text-ink-hi"
          >
            {copied ? <Check size={13} className="text-positive" aria-hidden /> : <Copy size={13} aria-hidden />}
          </button>
        )}
        {onSaveAsNode && (
          <button
            type="button"
            title="Save reply as Brain Node"
            aria-label="Save reply as Brain Node"
            onClick={onSaveAsNode}
            className="grid size-7 place-items-center rounded-md text-ink-faint transition-colors hover:bg-raised hover:text-ink-hi"
          >
            <BookmarkPlus size={13} aria-hidden />
          </button>
        )}
        {onSwitchToCli && (
          <button
            type="button"
            title="Inspect CLI stream"
            aria-label="Inspect CLI stream"
            onClick={onSwitchToCli}
            className="grid size-7 place-items-center rounded-md text-ink-faint transition-colors hover:bg-raised hover:text-ink-hi"
          >
            <Terminal size={13} aria-hidden />
          </button>
        )}
      </div>

      {usageMeta && (
        <span className="font-mono text-[10.5px] text-ink-faint/65">{usageMeta}</span>
      )}
    </div>
  );
}
