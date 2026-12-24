import { useState } from 'react';
import type { CliAgentId } from '@shared/ipc/cli';
import { AlertCircle, Loader2, ScanSearch, Send, ShieldCheck, X } from 'lucide-react';

import { Button } from '@/components/ui/Button';
import { cx } from '@/core/utils/cx';
import {
  formatBugBotFindingPrompt,
  type BugBotFinding,
  type BugBotReviewResult,
  type GitWorkbenchApi,
} from './gitWorkbenchModel';

interface ReviewState {
  workspacePath: string;
  result: BugBotReviewResult;
  dismissed: ReadonlySet<string>;
}

interface BugBotReviewPanelProps {
  workspacePath: string;
  api: GitWorkbenchApi;
  authorAgentId?: CliAgentId | undefined;
  onOpenFile?: ((path: string, line?: number) => void) | undefined;
  onSendToAgent: (prompt: string) => Promise<void> | void;
}

function findingId(finding: BugBotFinding): string {
  return `${finding.file}:${String(finding.line)}:${finding.title}`;
}

function severityClass(severity: BugBotFinding['severity']): string {
  if (severity === 'critical' || severity === 'high') return 'border-negative/30 text-negative';
  if (severity === 'medium') return 'border-warning/30 text-warning';
  return 'border-hair text-ink-faint';
}

export function BugBotReviewPanel({
  workspacePath,
  api,
  authorAgentId,
  onOpenFile,
  onSendToAgent,
}: BugBotReviewPanelProps) {
  const [review, setReview] = useState<ReviewState | null>(null);
  const [running, setRunning] = useState(false);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const current = review?.workspacePath === workspacePath ? review : null;
  const findings = current?.result.findings.filter((finding) => !current.dismissed.has(findingId(finding))) ?? [];

  const runReview = async (): Promise<void> => {
    if (running) return;
    setRunning(true);
    setError(null);
    try {
      const result = await api.runBugBotReview({
        workspacePath,
        ...(authorAgentId ? { authorAgentId } : {}),
      });
      setReview({ workspacePath, result, dismissed: new Set() });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'BugBot review failed.');
    } finally {
      setRunning(false);
    }
  };

  const dismiss = (id: string): void => {
    setReview((previous) => {
      if (!previous || previous.workspacePath !== workspacePath) return previous;
      return { ...previous, dismissed: new Set([...previous.dismissed, id]) };
    });
  };

  const send = async (finding: BugBotFinding): Promise<void> => {
    const id = findingId(finding);
    if (sendingId) return;
    setSendingId(id);
    setError(null);
    try {
      await onSendToAgent(formatBugBotFindingPrompt(finding));
      dismiss(id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not send finding to the agent.');
    } finally {
      setSendingId(null);
    }
  };

  return (
    <section className="flex min-h-0 flex-col border-t border-hair">
      <div className="flex items-center justify-between gap-3 px-3 py-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-medium text-ink-hi">
            <ScanSearch size={13} className="text-accent" aria-hidden />
            BugBot independent review
          </div>
          <p className="mt-0.5 flex items-center gap-1 text-2xs text-ink-faint">
            <ShieldCheck size={10} aria-hidden />
            Separate agent · read-only · strict JSON findings
          </p>
        </div>
        <Button size="sm" variant="quiet" disabled={running} onClick={() => { void runReview(); }}>
          {running ? <Loader2 size={12} className="animate-spin" aria-hidden /> : <ScanSearch size={12} aria-hidden />}
          {running ? 'Reviewing…' : current ? 'Run again' : 'Run BugBot'}
        </Button>
      </div>

      {error && (
        <div role="alert" className="mx-3 mb-2 flex items-start gap-2 rounded-xs border border-negative/30 bg-negative/5 p-2 text-2xs text-negative">
          <AlertCircle size={12} className="mt-0.5 shrink-0" aria-hidden />
          {error}
        </div>
      )}

      {current && (
        <div className="max-h-96 overflow-y-auto px-3 pb-3">
          <p className="mb-2 text-2xs text-ink-faint">
            Reviewed by {current.result.reviewerAgentId}{current.result.reviewerModel ? ` / ${current.result.reviewerModel}` : ''}
            {current.result.diffTruncated ? ' · diff truncated at 80,000 characters' : ''}
          </p>
          {findings.length === 0 ? (
            <div className="rounded-xs border border-positive/25 bg-positive/5 p-3 text-2xs text-positive">
              No open BugBot findings.
            </div>
          ) : (
            <ul className="space-y-2">
              {findings.map((finding) => {
                const id = findingId(finding);
                return (
                  <li key={id} className="rounded-xs border border-hair bg-inset p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <span className={cx('mr-2 inline-block rounded-xs border px-1.5 py-0.5 font-mono text-[10px] uppercase', severityClass(finding.severity))}>
                          {finding.severity}
                        </span>
                        <span className="text-xs font-medium text-ink-hi">{finding.title}</span>
                      </div>
                      <button
                        type="button"
                        aria-label={`Dismiss ${finding.title}`}
                        onClick={() => { dismiss(id); }}
                        className="shrink-0 rounded-xs p-1 text-ink-faint hover:bg-raised hover:text-ink-hi"
                      >
                        <X size={12} aria-hidden />
                      </button>
                    </div>
                    <button
                      type="button"
                      disabled={!onOpenFile}
                      onClick={() => { onOpenFile?.(finding.file, finding.line); }}
                      className="mt-1.5 font-mono text-2xs text-accent hover:underline disabled:cursor-default disabled:no-underline"
                    >
                      {finding.file}:{String(finding.line)}
                    </button>
                    <p className="mt-2 whitespace-pre-wrap text-2xs leading-relaxed text-ink-lo">{finding.explanation}</p>
                    {finding.suggestedFix && (
                      <p className="mt-2 whitespace-pre-wrap rounded-xs bg-base p-2 text-2xs text-ink">
                        Suggested fix: {finding.suggestedFix}
                      </p>
                    )}
                    <Button
                      size="sm"
                      variant="quiet"
                      className="mt-2"
                      disabled={sendingId !== null}
                      onClick={() => { void send(finding); }}
                    >
                      {sendingId === id ? <Loader2 size={11} className="animate-spin" aria-hidden /> : <Send size={11} aria-hidden />}
                      Send finding to agent
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
