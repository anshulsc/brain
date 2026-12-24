import { useCallback, useEffect, useRef, useState } from 'react';
import type { CliAgentId } from '@shared/ipc/cli';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  GitBranch,
  GitCommitHorizontal,
  Loader2,
  Plus,
  RefreshCw,
} from 'lucide-react';

import { Button, IconButton } from '@/components/ui/Button';
import { cx } from '@/core/utils/cx';
import { BugBotReviewPanel } from './BugBotReviewPanel';
import { GitWorkbenchFiles } from './GitWorkbenchFiles';
import { GitWorkbenchGitHub } from './GitWorkbenchGitHub';
import { repoBasename } from './agentMeta';
import type {
  GhAuthStatus,
  GitBranchInfo,
  GitPrStatus,
  GitStatusDetailed,
  GitWorkbenchApi,
} from './gitWorkbenchModel';

export interface GitWorkbenchPaneProps {
  workspacePath: string;
  api: GitWorkbenchApi;
  authorAgentId?: CliAgentId;
  onOpenFile?: (path: string, line?: number) => void;
  onSendToAgent: (prompt: string) => Promise<void> | void;
}

export default function GitWorkbenchPane({
  workspacePath,
  api,
  authorAgentId,
  onOpenFile,
  onSendToAgent,
}: GitWorkbenchPaneProps) {
  const [status, setStatus] = useState<GitStatusDetailed | null>(null);
  const [branches, setBranches] = useState<GitBranchInfo[]>([]);
  const [auth, setAuth] = useState<GhAuthStatus | null>(null);
  const [pullRequest, setPullRequest] = useState<GitPrStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [commitMessage, setCommitMessage] = useState('');
  const [branchName, setBranchName] = useState('');
  const [startPoint, setStartPoint] = useState('');
  const [stashMessage, setStashMessage] = useState('');
  const [includeUntracked, setIncludeUntracked] = useState(true);
  const requestVersion = useRef(0);

  const refreshGit = useCallback(async (): Promise<void> => {
    const version = ++requestVersion.current;
    setLoading(true);
    setError(null);
    try {
      const nextStatus = await api.gitStatusDetailed(workspacePath);
      const nextBranches = nextStatus.isGitRepo ? await api.listBranches(workspacePath) : [];
      if (version !== requestVersion.current) return;
      setStatus(nextStatus);
      setBranches(nextBranches);
    } catch (reason) {
      if (version === requestVersion.current) {
        setError(reason instanceof Error ? reason.message : 'Could not read Git status.');
      }
    } finally {
      if (version === requestVersion.current) setLoading(false);
    }
  }, [api, workspacePath]);

  const refreshGitHub = useCallback(async (): Promise<void> => {
    setError(null);
    try {
      const [nextAuth, nextPr] = await Promise.all([
        api.checkGhAuth(workspacePath),
        api.getPrStatus(workspacePath),
      ]);
      setAuth(nextAuth);
      setPullRequest(nextPr);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not read GitHub status.');
    }
  }, [api, workspacePath]);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) {
        void refreshGit();
        void refreshGitHub();
      }
    });
    return () => { active = false; };
  }, [refreshGit, refreshGitHub]);

  const mutate = async (key: string, action: () => Promise<string | null>): Promise<void> => {
    if (busy) return;
    setBusy(key);
    setMessage(null);
    setError(null);
    try {
      const resultMessage = await action();
      if (resultMessage) setMessage(resultMessage);
      await refreshGit();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Git operation failed.');
    } finally {
      setBusy(null);
    }
  };

  const createBranch = async (): Promise<void> => {
    if (!branchName.trim()) return;
    await mutate('create-branch', async () => {
      const result = await api.createBranch(
        workspacePath,
        branchName,
        ...(startPoint.trim() ? [startPoint.trim()] as const : []),
      );
      setBranchName('');
      setStartPoint('');
      return `Created and checked out ${result.branch}.`;
    });
  };

  const stashPop = async (): Promise<void> => {
    await mutate('stash-pop', async () => (await api.stashPop(workspacePath)).summary);
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-void text-ink">
      <header className="flex min-h-10 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-hair bg-base/70 px-3.5 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <GitBranch size={14} className="shrink-0 text-accent" aria-hidden />
          <span className="truncate text-xs font-medium text-ink-hi">{repoBasename(workspacePath)}</span>
          {status?.branch && <span className="font-mono text-2xs text-ink-faint">{status.branch}</span>}
          {status && (status.ahead > 0 || status.behind > 0) && (
            <span className="font-mono text-2xs text-ink-faint">↑{String(status.ahead)} ↓{String(status.behind)}</span>
          )}
        </div>
        <IconButton label="Refresh Git workbench" size="sm" disabled={loading} onClick={() => { void refreshGit(); void refreshGitHub(); }}>
          <RefreshCw size={13} className={cx(loading && 'animate-spin')} aria-hidden />
        </IconButton>
      </header>

      {error && <div role="alert" className="shrink-0 border-b border-negative/25 bg-negative/5 px-3.5 py-2 text-2xs text-negative">{error}</div>}
      {message && <div className="shrink-0 border-b border-positive/25 bg-positive/5 px-3.5 py-2 text-2xs text-positive">{message}</div>}

      {loading && !status ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-xs text-ink-faint">
          <Loader2 size={14} className="animate-spin" aria-hidden /> Loading repository…
        </div>
      ) : !status?.isGitRepo ? (
        <div className="flex flex-1 items-center justify-center p-6 text-center text-xs text-ink-faint">
          This workspace is not a Git repository.
        </div>
      ) : (
        <>
          <div className="grid min-h-0 flex-1 lg:grid-cols-[minmax(0,1fr)_300px]">
            <div className="flex min-h-0 min-w-0 flex-col border-b border-hair lg:border-r lg:border-b-0">
              <GitWorkbenchFiles
                status={status}
                disabled={busy !== null}
                onStage={(path) => { void mutate(`stage:${path}`, () => api.stageFiles(workspacePath, [path]).then(() => null)); }}
                onUnstage={(path) => { void mutate(`unstage:${path}`, () => api.unstageFiles(workspacePath, [path]).then(() => null)); }}
                onDiscard={async (path) => {
                  await mutate(`discard:${path}`, async () => {
                    const result = await api.discardFile(workspacePath, path);
                    return `Discarded ${path}; backup ${result.backupCheckpoint.refName}.`;
                  });
                }}
                {...(onOpenFile ? { onOpenFile } : {})}
              />

              <div className="shrink-0 border-t border-hair p-3">
                <label htmlFor="git-commit-message" className="text-[10px] font-medium uppercase tracking-wider text-ink-faint">
                  Commit staged changes
                </label>
                <textarea
                  id="git-commit-message"
                  value={commitMessage}
                  onChange={(event) => { setCommitMessage(event.target.value); }}
                  rows={3}
                  placeholder="feat: describe the staged change"
                  className="mt-1.5 w-full resize-y rounded-xs border border-hair bg-inset p-2 font-mono text-2xs text-ink-hi outline-none placeholder:text-ink-faint focus:border-accent"
                />
                <div className="mt-2 flex items-center justify-between gap-2">
                  <span className="text-2xs text-ink-faint">{String(status.staged.length)} staged paths</span>
                  <Button
                    size="sm"
                    variant="accent"
                    disabled={busy !== null || !commitMessage.trim() || status.staged.length === 0}
                    onClick={() => {
                      void mutate('commit', async () => {
                        const result = await api.commitChanges(workspacePath, commitMessage);
                        setCommitMessage('');
                        return `${result.summary} (${result.commitSha.slice(0, 7)})`;
                      });
                    }}
                  >
                    <GitCommitHorizontal size={12} aria-hidden /> Commit
                  </Button>
                </div>
              </div>
            </div>

            <aside className="min-h-0 space-y-5 overflow-y-auto p-3">
              <section>
                <h2 className="text-[10px] font-medium uppercase tracking-wider text-ink-faint">Branches</h2>
                <select
                  aria-label="Current branch"
                  value={status.branch ?? ''}
                  disabled={busy !== null}
                  onChange={(event) => {
                    if (event.target.value && event.target.value !== status.branch) {
                      void mutate('checkout', () => api.checkoutBranch(workspacePath, event.target.value).then((result) => `Checked out ${result.branch}.`));
                    }
                  }}
                  className="mt-1.5 h-8 w-full rounded-xs border border-hair bg-inset px-2 font-mono text-2xs text-ink-hi outline-none focus:border-accent"
                >
                  {!status.branch && <option value="">Detached HEAD</option>}
                  {branches.map((branch) => <option key={branch.name} value={branch.name}>{branch.name}</option>)}
                </select>
                <div className="mt-2 space-y-1.5">
                  <input
                    value={branchName}
                    onChange={(event) => { setBranchName(event.target.value); }}
                    aria-label="New branch name"
                    placeholder="feature/new-branch"
                    className="h-7 w-full rounded-xs border border-hair bg-inset px-2 font-mono text-2xs text-ink outline-none placeholder:text-ink-faint focus:border-accent"
                  />
                  <input
                    value={startPoint}
                    onChange={(event) => { setStartPoint(event.target.value); }}
                    aria-label="New branch start point"
                    placeholder="Start point (optional)"
                    className="h-7 w-full rounded-xs border border-hair bg-inset px-2 font-mono text-2xs text-ink outline-none placeholder:text-ink-faint focus:border-accent"
                  />
                  <Button size="sm" variant="quiet" disabled={busy !== null || !branchName.trim()} onClick={() => { void createBranch(); }}>
                  <Plus size={11} aria-hidden /> Create & checkout
                  </Button>
                </div>
              </section>

              <section>
                <h2 className="text-[10px] font-medium uppercase tracking-wider text-ink-faint">Stash</h2>
                <input
                  value={stashMessage}
                  onChange={(event) => { setStashMessage(event.target.value); }}
                  aria-label="Stash message"
                  placeholder="Work in progress"
                  className="mt-1.5 h-7 w-full rounded-xs border border-hair bg-inset px-2 text-2xs text-ink outline-none placeholder:text-ink-faint focus:border-accent"
                />
                <label className="mt-2 flex items-center gap-1.5 text-2xs text-ink-lo">
                  <input type="checkbox" checked={includeUntracked} onChange={(event) => { setIncludeUntracked(event.target.checked); }} />
                  Include untracked files
                </label>
                <div className="mt-2 flex gap-1.5">
                  <Button
                    size="sm"
                    variant="quiet"
                    disabled={busy !== null || status.clean}
                    onClick={() => {
                      void mutate('stash-push', async () => {
                        const result = await api.stashPush(workspacePath, {
                          ...(stashMessage.trim() ? { message: stashMessage.trim() } : {}),
                          includeUntracked,
                        });
                        setStashMessage('');
                        return result.summary;
                      });
                    }}
                  >
                    <ArrowDownToLine size={11} aria-hidden /> Push
                  </Button>
                  <Button size="sm" variant="quiet" disabled={busy !== null} onClick={() => { void stashPop(); }}>
                    <ArrowUpFromLine size={11} aria-hidden /> Pop latest
                  </Button>
                </div>
              </section>
            </aside>
          </div>

          <div className="grid shrink-0 xl:grid-cols-2">
            <BugBotReviewPanel
              workspacePath={workspacePath}
              api={api}
              {...(authorAgentId ? { authorAgentId } : {})}
              {...(onOpenFile ? { onOpenFile } : {})}
              onSendToAgent={onSendToAgent}
            />
            <GitWorkbenchGitHub
              workspacePath={workspacePath}
              api={api}
              auth={auth}
              pullRequest={pullRequest}
              onRefresh={refreshGitHub}
              onSendToAgent={onSendToAgent}
            />
          </div>
        </>
      )}
    </div>
  );
}
