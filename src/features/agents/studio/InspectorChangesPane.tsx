import { useMemo, useState } from 'react';
import { Check, Copy, MessageSquarePlus, RefreshCw } from 'lucide-react';

import type { OrchDiffSnapshot } from '@/core/desktop/orchestrationBridge';
import { cx } from '@/core/utils/cx';
import { parseDiffSummary } from './agentMeta';

function gitCodeColor(code: string): string {
  if (code.includes('A') || code === '??') return 'text-positive';
  if (code.includes('D')) return 'text-negative';
  return 'text-warning';
}

export function InspectorChangesPane({
  diff,
  onRefresh,
  onOpenFile,
  onOpenReviewDiff,
}: {
  diff: OrchDiffSnapshot | null;
  onRefresh: () => void;
  onOpenFile?: (relPath: string) => void;
  onOpenReviewDiff?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const summary = useMemo(
    () => parseDiffSummary(diff?.diff ?? '', diff?.status ?? ''),
    [diff?.diff, diff?.status],
  );

  const copyDiff = (): void => {
    if (!diff?.diff) return;
    void navigator.clipboard.writeText(diff.diff).then(() => {
      setCopied(true);
      window.setTimeout(() => { setCopied(false); }, 1400);
    }).catch(() => undefined);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-mono text-2xs text-ink-lo">
          <span>{String(summary.files.length)} changed</span>
          {(summary.added > 0 || summary.removed > 0) && (
            <span>
              <span className="text-positive">+{String(summary.added)}</span>{' '}
              <span className="text-negative">-{String(summary.removed)}</span>
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {diff?.diff && onOpenReviewDiff && (
            <button
              type="button"
              title="Open full diff view to leave inline review comments"
              onClick={onOpenReviewDiff}
              className="inline-flex items-center gap-1 rounded-xs px-1.5 py-1 text-2xs text-accent hover:bg-raised"
            >
              <MessageSquarePlus size={11} aria-hidden />
              <span>Review</span>
            </button>
          )}
          {diff?.diff && (
            <button
              type="button"
              onClick={copyDiff}
              className="inline-flex items-center gap-1 rounded-xs px-1.5 py-1 text-2xs text-ink-faint hover:bg-raised hover:text-ink-hi"
            >
              {copied ? <Check size={11} aria-hidden /> : <Copy size={11} aria-hidden />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          )}
          <button
            type="button"
            aria-label="Refresh changes"
            onClick={onRefresh}
            className="grid size-6 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi"
          >
            <RefreshCw size={12} aria-hidden />
          </button>
        </div>
      </div>

      {summary.files.length > 0 && (
        <ul className="flex flex-col gap-0.5 rounded-sm border border-hair bg-inset p-1.5">
          {summary.files.map((entry) => (
            <li key={entry.path}>
              <button
                type="button"
                disabled={!onOpenFile}
                onClick={() => { onOpenFile?.(entry.path); }}
                className="flex w-full items-center gap-2 rounded-xs px-1.5 py-1 text-left font-mono text-2xs text-ink transition-colors hover:bg-raised disabled:cursor-default disabled:hover:bg-transparent"
              >
                <span className={cx('w-4 shrink-0 text-center font-semibold', gitCodeColor(entry.code))}>
                  {entry.code}
                </span>
                <span className="min-w-0 flex-1 truncate">{entry.path}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <pre className="overflow-x-auto rounded-sm border border-hair bg-void p-2.5 font-mono text-2xs leading-relaxed">
        {diff?.diff ? (
          diff.diff.split('\n').map((line, i) => (
            <span
              key={i}
              className={cx(
                'block px-1',
                line.startsWith('+') && !line.startsWith('+++')
                  ? 'bg-positive/12 text-positive'
                  : line.startsWith('-') && !line.startsWith('---')
                    ? 'bg-negative/12 text-negative'
                    : line.startsWith('@@')
                      ? 'bg-accent/12 text-accent'
                      : 'text-ink-lo',
              )}
            >
              {line}
            </span>
          ))
        ) : (
          <span className="text-ink-faint">Working tree clean — no diff against HEAD.</span>
        )}
      </pre>
    </div>
  );
}
