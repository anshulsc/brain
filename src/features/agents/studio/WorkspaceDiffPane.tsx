import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  FileCode2,
  Loader2,
  RefreshCw,
  Send,
} from 'lucide-react';

import {
  orchestrationBridge,
  type OrchDiffSnapshot,
} from '@/core/desktop/orchestrationBridge';
import { cx } from '@/core/utils/cx';
import { parseDiffSummary, repoBasename } from './agentMeta';
import { RememberRuleModal } from './RuleSkillPopover';
import { VirtualizedDiffList } from './VirtualizedDiffList';
import {
  formatDiffCommentsPrompt,
  parseUnifiedDiff,
  type DiffReviewComment,
} from './diffComments';

const MultiBufferReviewPane = lazy(() => import('./MultiBufferReviewPane'));

function gitCodeColor(code: string): string {
  if (code.includes('A') || code === '??') return 'text-positive';
  if (code.includes('D')) return 'text-negative';
  return 'text-warning';
}

interface Props {
  workspacePath: string;
  targetAgentLabel?: string | null;
  onOpenFile: (relPath: string, jumpLine?: number) => void;
  onSendReviewComments?: (prompt: string) => Promise<void> | void;
}

export function WorkspaceDiffPane({
  workspacePath,
  targetAgentLabel,
  onOpenFile,
  onSendReviewComments,
}: Props) {
  const [snap, setSnap] = useState<OrchDiffSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);
  const [sending, setSending] = useState(false);
  const [comments, setComments] = useState<DiffReviewComment[]>([]);
  const [rememberComment, setRememberComment] = useState<DiffReviewComment | null>(null);
  const [viewMode, setViewMode] = useState<'unified' | 'multibuffer'>('unified');
  const [acceptedHunks, setAcceptedHunks] = useState<ReadonlySet<string>>(new Set());

  const refresh = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      setSnap(await orchestrationBridge().getWorkspaceDiff(workspacePath));
    } catch {
      setSnap(null);
    } finally {
      setLoading(false);
    }
  }, [workspacePath]);

  useEffect(() => {
    let active = true;
    void orchestrationBridge()
      .getWorkspaceDiff(workspacePath)
      .then((res) => {
        if (active) {
          setSnap(res);
          setLoading(false);
        }
      })
      .catch(() => {
        if (active) {
          setSnap(null);
          setLoading(false);
        }
      });
    return () => { active = false; };
  }, [workspacePath]);

  const summary = useMemo(
    () => parseDiffSummary(snap?.diff ?? '', snap?.status ?? ''),
    [snap?.diff, snap?.status],
  );
  const parsedFiles = useMemo(() => parseUnifiedDiff(snap?.diff ?? ''), [snap?.diff]);

  const commentsByAnchor = useMemo(() => {
    const map = new Map<string, DiffReviewComment[]>();
    for (const c of comments) {
      const anchor = `${c.filePath}:${c.side}:${String(c.lineNumber)}`;
      const list = map.get(anchor) ?? [];
      list.push(c);
      map.set(anchor, list);
    }
    return map;
  }, [comments]);

  const copyAll = (): void => {
    if (!snap?.diff) return;
    void navigator.clipboard.writeText(snap.diff).then(() => {
      setCopied(true);
      window.setTimeout(() => { setCopied(false); }, 1400);
    }).catch(() => undefined);
  };

  const sendAllComments = async (): Promise<void> => {
    if (comments.length === 0 || sending) return;
    const prompt = formatDiffCommentsPrompt(comments);
    if (!onSendReviewComments) {
      void navigator.clipboard.writeText(prompt).catch(() => undefined);
      setCopied(true);
      window.setTimeout(() => { setCopied(false); }, 1400);
      return;
    }
    setSending(true);
    try {
      await onSendReviewComments(prompt);
      setComments([]);
    } finally {
      setSending(false);
    }
  };

  const toggleAcceptedHunk = (hunkId: string): void => {
    setAcceptedHunks((previous) => {
      const next = new Set(previous);
      if (next.has(hunkId)) next.delete(hunkId);
      else next.add(hunkId);
      return next;
    });
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-void">
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-hair bg-base/70 px-3.5">
        <div className="flex min-w-0 items-center gap-2 font-mono text-2xs text-ink-lo">
          <span className="truncate font-medium text-ink-hi">{repoBasename(workspacePath)}</span>
          {snap?.branch && <span className="hidden text-ink-faint sm:inline">· {snap.branch}</span>}
          <span>· {String(summary.files.length)} changed</span>
          {(summary.added > 0 || summary.removed > 0) && (
            <span>
              <span className="text-positive">+{String(summary.added)}</span>{' '}
              <span className="text-negative">-{String(summary.removed)}</span>
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <div className="mr-1 flex rounded-md border border-hair bg-inset p-0.5 font-sans text-2xs" aria-label="Diff view mode">
            <button
              type="button"
              aria-pressed={viewMode === 'unified'}
              onClick={() => { setViewMode('unified'); }}
              className={cx('rounded-xs px-2 py-1', viewMode === 'unified' ? 'bg-raised text-ink-hi' : 'text-ink-faint hover:text-ink-hi')}
            >
              Unified
            </button>
            <button
              type="button"
              aria-pressed={viewMode === 'multibuffer'}
              onClick={() => { setViewMode('multibuffer'); }}
              className={cx('rounded-xs px-2 py-1', viewMode === 'multibuffer' ? 'bg-raised text-ink-hi' : 'text-ink-faint hover:text-ink-hi')}
            >
              Multi-buffer
            </button>
          </div>
          {comments.length > 0 && (
            <>
              <span className="font-mono text-2xs text-accent">
                {String(comments.length)} {comments.length === 1 ? 'note' : 'notes'}
              </span>
              <button
                type="button"
                onClick={() => { setComments([]); }}
                className="inline-flex h-6 items-center rounded-xs px-1.5 text-2xs text-ink-faint hover:bg-raised hover:text-ink-hi"
              >
                Clear
              </button>
              <button
                type="button"
                disabled={sending}
                onClick={() => { void sendAllComments(); }}
                className="inline-flex h-6.5 items-center gap-1 rounded-md bg-ink-hi px-2.5 text-2xs font-medium text-void transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {sending ? (
                  <Loader2 size={11} className="animate-spin" aria-hidden />
                ) : (
                  <Send size={10} aria-hidden />
                )}
                <span>
                  {onSendReviewComments
                    ? targetAgentLabel
                      ? `Send to ${targetAgentLabel}`
                      : 'Send to agent'
                    : 'Copy review'}
                </span>
              </button>
            </>
          )}
          {snap?.diff && (
            <button
              type="button"
              onClick={copyAll}
              className="inline-flex h-6 items-center gap-1 rounded-xs px-2 text-2xs text-ink-lo hover:bg-raised hover:text-ink-hi"
            >
              {copied ? <Check size={11} aria-hidden /> : <Copy size={11} aria-hidden />}
              {copied ? 'Copied' : 'Copy diff'}
            </button>
          )}
          <button
            type="button"
            aria-label="Refresh workspace diff"
            onClick={() => { void refresh(); }}
            className="grid size-6 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi"
          >
            <RefreshCw size={12} className={cx(loading && 'animate-spin')} aria-hidden />
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col p-4">
        {loading ? (
          <div className="flex items-center gap-2 text-xs text-ink-faint">
            <Loader2 size={13} className="animate-spin" aria-hidden /> Loading workspace changes…
          </div>
        ) : (
          <div className="mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col gap-4">
            {summary.files.length > 0 && (
              <div className="max-h-48 shrink-0 overflow-y-auto rounded-sm border border-hair bg-inset p-2">
                <div className="mb-1.5 flex items-center justify-between px-1.5">
                  <p className="text-[10px] font-medium uppercase tracking-wider text-ink-faint">
                    Changed files — click file to edit · click any diff line to add a review comment
                  </p>
                </div>
                <ul className="grid grid-cols-1 gap-0.5 sm:grid-cols-2">
                  {summary.files.map((entry) => (
                    <li key={entry.path}>
                      <button
                        type="button"
                        onClick={() => { onOpenFile(entry.path); }}
                        className="flex w-full items-center gap-2 rounded-xs px-2 py-1 text-left font-mono text-2xs text-ink hover:bg-raised"
                      >
                        <span className={cx('w-4 shrink-0 text-center font-semibold', gitCodeColor(entry.code))}>
                          {entry.code}
                        </span>
                        <FileCode2 size={11} className="shrink-0 text-ink-faint" aria-hidden />
                        <span className="min-w-0 flex-1 truncate">{entry.path}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {parsedFiles.length > 0 ? (
              viewMode === 'multibuffer' ? (
                <Suspense fallback={<div className="flex items-center gap-2 text-xs text-ink-faint"><Loader2 size={13} className="animate-spin" aria-hidden /> Loading editable review…</div>}>
                  <MultiBufferReviewPane
                    workspacePath={workspacePath}
                    files={parsedFiles}
                    comments={comments}
                    acceptedHunks={acceptedHunks}
                    onAcceptHunk={toggleAcceptedHunk}
                    onOpenFile={onOpenFile}
                    onAddComment={(comment) => { setComments((prev) => [...prev, comment]); }}
                    onRemoveComment={(id) => { setComments((prev) => prev.filter((comment) => comment.id !== id)); }}
                    onRememberComment={setRememberComment}
                    onChanged={refresh}
                  />
                </Suspense>
              ) : (
                <VirtualizedDiffList
                  files={parsedFiles}
                  comments={comments}
                  commentsByAnchor={commentsByAnchor}
                  onOpenFile={onOpenFile}
                  onAddComment={(comment) => { setComments((prev) => [...prev, comment]); }}
                  onRemoveComment={(id) => { setComments((prev) => prev.filter((comment) => comment.id !== id)); }}
                  onRememberComment={setRememberComment}
                />
              )
            ) : (
              <div className="rounded-sm border border-hair bg-inset p-4 font-mono text-xs text-ink-faint">
                Working tree clean — no diff against HEAD.
              </div>
            )}
          </div>
        )}
      </div>
      <RememberRuleModal
        open={rememberComment !== null}
        workspacePath={workspacePath}
        initialBody={rememberComment?.body ?? ''}
        initialName={rememberComment ? `Review ${rememberComment.filePath}` : ''}
        initialGlob={rememberComment?.filePath ?? ''}
        onClose={() => { setRememberComment(null); }}
      />
    </div>
  );
}
