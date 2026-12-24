import { useEffect, useState } from 'react';
import { Loader2, X } from 'lucide-react';

import { Markdown } from '@/components/Markdown';
import { IconButton } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { orchestrationBridge, type OrchVaultEntryDetail } from '@/core/desktop/orchestrationBridge';
import { vaultTranscriptMarkdown } from './searchSources';

export function VaultSessionDialog({ entryId, onClose }: { entryId: string; onClose: () => void }) {
  const [state, setState] = useState<{
    entryId: string;
    detail: OrchVaultEntryDetail | null;
    error: string | null;
  }>({ entryId: '', detail: null, error: null });

  useEffect(() => {
    let active = true;
    void orchestrationBridge()
      .getVaultEntry(entryId)
      .then(
        (detail) => {
          if (active) {
            setState({
              entryId,
              detail,
              error: detail ? null : 'This session transcript is no longer available.',
            });
          }
        },
        (error: unknown) => {
          if (active) {
            setState({
              entryId,
              detail: null,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        },
      );
    return () => {
      active = false;
    };
  }, [entryId]);

  const current = state.entryId === entryId ? state : null;
  const detail = current?.detail ?? null;

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={detail?.title ?? 'AI session transcript'}
      heading={
        <span className="block truncate text-sm font-medium text-ink-hi">
          {detail?.title ?? 'AI session transcript'}
        </span>
      }
      headerExtra={
        <IconButton label="Close session transcript" size="sm" onClick={onClose}>
          <X size={14} aria-hidden />
        </IconButton>
      }
    >
      {!current ? (
        <div className="flex min-h-56 items-center justify-center gap-2 text-xs text-ink-faint">
          <Loader2 size={15} className="animate-spin" aria-hidden /> Loading full transcript…
        </div>
      ) : current.error ? (
        <p
          role="alert"
          className="rounded-sm border border-negative/30 bg-negative/5 p-3 text-xs text-negative"
        >
          {current.error}
        </p>
      ) : detail ? (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-2xs text-ink-faint">
            <span>
              {detail.agentId} · {String(detail.messageCount)} messages
            </span>
            <span>{detail.source === 'brain' ? 'Brain session' : 'Local CLI session'}</span>
          </div>
          {detail.truncated && (
            <p className="text-2xs text-warning">
              Showing the locally available transcript prefix.
            </p>
          )}
          <Markdown source={vaultTranscriptMarkdown(detail)} variant="document" />
        </div>
      ) : null}
    </Dialog>
  );
}
