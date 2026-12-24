import { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  GitPullRequest,
  Loader2,
  RefreshCw,
  Send,
  X,
  XCircle,
} from 'lucide-react';

import { Button, IconButton } from '@/components/ui/Button';
import {
  formatFailedCheckPrompt,
  formatPrReviewThreadPrompt,
  type CreatePrInput,
  type FailedCheckLogsResult,
  type GhAuthStatus,
  type GitPrReviewThread,
  type GitPrStatus,
  type GitWorkbenchApi,
} from './gitWorkbenchModel';

interface ImportedThreads {
  workspacePath: string;
  threads: GitPrReviewThread[];
  dismissed: ReadonlySet<string>;
}

interface LoadedLogs extends FailedCheckLogsResult {
  workspacePath: string;
  checkName: string;
}

interface GitWorkbenchGitHubProps {
  workspacePath: string;
  api: GitWorkbenchApi;
  auth: GhAuthStatus | null;
  pullRequest: GitPrStatus | null;
  onRefresh: () => Promise<void>;
  onSendToAgent: (prompt: string) => Promise<void> | void;
}

export function GitWorkbenchGitHub({
  workspacePath,
  api,
  auth,
  pullRequest,
  onRefresh,
  onSendToAgent,
}: GitWorkbenchGitHubProps) {
  const [form, setForm] = useState<CreatePrInput>({ title: '', body: '', draft: false });
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [imported, setImported] = useState<ImportedThreads | null>(null);
  const [logs, setLogs] = useState<LoadedLogs | null>(null);
  const [loadingRunId, setLoadingRunId] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const currentImport = imported?.workspacePath === workspacePath ? imported : null;
  const currentLogs = logs?.workspacePath === workspacePath ? logs : null;
  const unresolvedCount = pullRequest?.reviewThreads.filter((thread) => !thread.isResolved).length ?? 0;

  const create = async (): Promise<void> => {
    if (!form.title.trim() || creating) return;
    setCreating(true);
    setError(null);
    try {
      await api.createPr(workspacePath, {
        title: form.title,
        body: form.body,
        ...(form.draft !== undefined ? { draft: form.draft } : {}),
        ...(form.base?.trim() ? { base: form.base.trim() } : {}),
      });
      setForm({ title: '', body: '', draft: false });
      await onRefresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not create pull request.');
    } finally {
      setCreating(false);
    }
  };

  const importReviews = async (): Promise<void> => {
    setImporting(true);
    setError(null);
    try {
      const threads = await api.getUnresolvedPrReviewThreads(workspacePath);
      setImported({ workspacePath, threads, dismissed: new Set() });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not import review threads.');
    } finally {
      setImporting(false);
    }
  };

  const dismissThread = (id: string): void => {
    setImported((previous) => previous
      ? { ...previous, dismissed: new Set([...previous.dismissed, id]) }
      : previous);
  };

  const sendThread = async (thread: GitPrReviewThread): Promise<void> => {
    if (sending) return;
    setSending(true);
    setError(null);
    try {
      await onSendToAgent(formatPrReviewThreadPrompt(thread));
      dismissThread(thread.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not send review to the agent.');
    } finally {
      setSending(false);
    }
  };

  const loadLogs = async (checkName: string, runId: string): Promise<void> => {
    setLoadingRunId(runId);
    setError(null);
    try {
      const result = await api.fetchFailedCheckLogs(workspacePath, runId);
      setLogs({ ...result, workspacePath, checkName });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not retrieve failed-check logs.');
    } finally {
      setLoadingRunId(null);
    }
  };

  const sendLogs = async (): Promise<void> => {
    if (!currentLogs || sending) return;
    setSending(true);
    setError(null);
    try {
      await onSendToAgent(formatFailedCheckPrompt(currentLogs.checkName, currentLogs.runId, currentLogs.logs));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not send CI logs to the agent.');
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="border-t border-hair p-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-xs font-medium text-ink-hi">
          <GitPullRequest size={13} className="text-accent" aria-hidden />
          GitHub pull request & CI
        </h2>
        <IconButton label="Refresh GitHub status" size="sm" onClick={() => { void onRefresh(); }}>
          <RefreshCw size={12} aria-hidden />
        </IconButton>
      </div>

      {auth && (
        <p className={`mt-2 text-2xs ${auth.authenticated ? 'text-positive' : 'text-warning'}`}>
          {auth.summary}
        </p>
      )}
      {error && (
        <div role="alert" className="mt-2 flex items-start gap-2 rounded-xs border border-negative/30 bg-negative/5 p-2 text-2xs text-negative">
          <AlertCircle size={12} className="mt-0.5 shrink-0" aria-hidden />
          {error}
        </div>
      )}

      {pullRequest ? (
        <div className="mt-3 space-y-3">
          <div>
            <a href={pullRequest.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-hi hover:text-accent">
              #{String(pullRequest.number)} {pullRequest.title}
              <ExternalLink size={11} aria-hidden />
            </a>
            <p className="mt-1 font-mono text-2xs text-ink-faint">
              {pullRequest.state}{pullRequest.isDraft ? ' · draft' : ''} · {pullRequest.headRefName} → {pullRequest.baseRefName}
            </p>
          </div>

          <div>
            <h3 className="mb-1.5 text-[10px] font-medium uppercase tracking-wider text-ink-faint">Checks · {String(pullRequest.checks.length)}</h3>
            {pullRequest.checks.length === 0 ? (
              <p className="text-2xs text-ink-faint">No checks reported.</p>
            ) : (
              <ul className="space-y-1">
                {pullRequest.checks.map((check) => {
                  const failed = !/^(SUCCESS|NEUTRAL|SKIPPED)?$/i.test(check.conclusion);
                  return (
                    <li key={`${check.name}:${check.runId ?? check.detailsUrl}`} className="rounded-xs border border-hair bg-inset p-2">
                      <div className="flex items-center gap-2">
                        {failed ? <XCircle size={12} className="shrink-0 text-negative" aria-hidden /> : <CheckCircle2 size={12} className="shrink-0 text-positive" aria-hidden />}
                        <span className="min-w-0 flex-1 truncate text-2xs text-ink">{check.name}</span>
                        <span className={`font-mono text-[10px] ${failed ? 'text-negative' : 'text-ink-faint'}`}>
                          {check.conclusion || check.status}
                        </span>
                      </div>
                      {failed && check.runId && (
                        <Button size="sm" variant="ghost" className="mt-1" disabled={loadingRunId !== null} onClick={() => { void loadLogs(check.name, check.runId ?? ''); }}>
                          {loadingRunId === check.runId ? <Loader2 size={11} className="animate-spin" aria-hidden /> : <Download size={11} aria-hidden />}
                          Retrieve failed log
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {currentLogs && (
            <div className="rounded-xs border border-hair bg-void p-2">
              <p className="text-2xs text-ink-faint">Run {currentLogs.runId}{currentLogs.truncated ? ' · 32 KiB tail' : ''}</p>
              <pre className="mt-1 max-h-44 overflow-auto whitespace-pre-wrap font-mono text-[10px] text-ink-lo">{currentLogs.logs}</pre>
              <Button size="sm" variant="quiet" className="mt-2" disabled={sending} onClick={() => { void sendLogs(); }}>
                <Send size={11} aria-hidden /> Fix failing CI with agent
              </Button>
            </div>
          )}

          <div>
            <Button size="sm" variant="quiet" disabled={importing || unresolvedCount === 0} onClick={() => { void importReviews(); }}>
              {importing ? <Loader2 size={11} className="animate-spin" aria-hidden /> : <Download size={11} aria-hidden />}
              Import unresolved reviews ({String(unresolvedCount)})
            </Button>
            {currentImport && (
              <ul className="mt-2 space-y-2">
                {currentImport.threads.filter((thread) => !currentImport.dismissed.has(thread.id)).map((thread) => (
                  <li key={thread.id} className="rounded-xs border border-hair bg-inset p-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-mono text-2xs text-accent">{thread.path}{thread.line ? `:${String(thread.line)}` : ''}</span>
                      <button type="button" aria-label={`Dismiss review thread ${thread.id}`} onClick={() => { dismissThread(thread.id); }} className="text-ink-faint hover:text-ink-hi">
                        <X size={12} aria-hidden />
                      </button>
                    </div>
                    {thread.comments.map((comment, index) => (
                      <p key={`${comment.author}:${String(index)}`} className="mt-1.5 whitespace-pre-wrap text-2xs text-ink-lo">
                        <span className="font-medium text-ink">@{comment.author}</span> {comment.body}
                      </p>
                    ))}
                    <Button size="sm" variant="quiet" className="mt-2" disabled={sending} onClick={() => { void sendThread(thread); }}>
                      <Send size={11} aria-hidden /> Send review to agent
                    </Button>
                  </li>
                ))}
                {currentImport.threads.every((thread) => currentImport.dismissed.has(thread.id)) && (
                  <p className="text-2xs text-positive">No open imported review threads.</p>
                )}
              </ul>
            )}
          </div>
        </div>
      ) : auth?.authenticated ? (
        <div className="mt-3 space-y-2">
          <p className="text-2xs text-ink-faint">No pull request found for this branch. Create one with the GitHub CLI.</p>
          <input
            value={form.title}
            onChange={(event) => { setForm((previous) => ({ ...previous, title: event.target.value })); }}
            placeholder="Pull request title"
            aria-label="Pull request title"
            className="h-8 w-full rounded-xs border border-hair bg-inset px-2 text-xs text-ink-hi outline-none placeholder:text-ink-faint focus:border-accent"
          />
          <textarea
            value={form.body}
            onChange={(event) => { setForm((previous) => ({ ...previous, body: event.target.value })); }}
            placeholder="Description"
            aria-label="Pull request description"
            rows={4}
            className="w-full resize-y rounded-xs border border-hair bg-inset p-2 text-xs text-ink-hi outline-none placeholder:text-ink-faint focus:border-accent"
          />
          <div className="flex flex-wrap items-center gap-3">
            <input
              value={form.base ?? ''}
              onChange={(event) => { setForm((previous) => ({ ...previous, base: event.target.value })); }}
              placeholder="Base branch (default)"
              aria-label="Pull request base branch"
              className="h-7 min-w-0 flex-1 rounded-xs border border-hair bg-inset px-2 font-mono text-2xs text-ink outline-none focus:border-accent"
            />
            <label className="flex items-center gap-1.5 text-2xs text-ink-lo">
              <input type="checkbox" checked={form.draft ?? false} onChange={(event) => { setForm((previous) => ({ ...previous, draft: event.target.checked })); }} />
              Draft
            </label>
            <Button size="sm" variant="accent" disabled={!form.title.trim() || creating} onClick={() => { void create(); }}>
              {creating ? <Loader2 size={11} className="animate-spin" aria-hidden /> : <GitPullRequest size={11} aria-hidden />}
              Create PR
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
