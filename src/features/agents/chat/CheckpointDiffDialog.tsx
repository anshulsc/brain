import { useEffect, useState } from 'react';
import { Copy, Loader2, X } from 'lucide-react';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import type { OrchCheckpoint } from '@/core/desktop/orchestrationBridge';
import { checkpointDiffRange, getCheckpointDiff, type OrchCheckpointDiff } from './checkpointDiff';
import { CheckpointDiffView } from './CheckpointDiffView';

interface DialogState {
  checkpointId: string;
  result: OrchCheckpointDiff | null;
  error: string | null;
}

export default function CheckpointDiffDialog({
  checkpoint,
  onClose,
}: {
  checkpoint: OrchCheckpoint;
  onClose: () => void;
}) {
  const [state, setState] = useState<DialogState>({ checkpointId: '', result: null, error: null });
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    void getCheckpointDiff(checkpoint.id).then(
      (result) => {
        if (active) setState({ checkpointId: checkpoint.id, result, error: null });
      },
      (error: unknown) => {
        if (active) {
          setState({
            checkpointId: checkpoint.id,
            result: null,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      },
    );
    return () => { active = false; };
  }, [checkpoint.id]);

  const current = state.checkpointId === checkpoint.id ? state : null;
  const result = current?.result ?? null;

  return (
    <Dialog
      open
      onClose={onClose}
      title="Turn checkpoint diff"
      wide
      heading={(
        <span className="block truncate text-sm font-medium text-ink-hi">
          {checkpoint.label || 'Turn checkpoint'} · {checkpointDiffRange({ fromSha: checkpoint.commitSha, toSha: result?.toSha ?? null })}
        </span>
      )}
      headerExtra={(
        <button type="button" aria-label="Close checkpoint diff" onClick={onClose} className="grid size-7 place-items-center rounded-md text-ink-faint hover:bg-raised hover:text-ink-hi">
          <X size={14} aria-hidden />
        </button>
      )}
      footer={result ? (
        <>
          <span className="mr-auto font-mono text-2xs text-ink-faint">
            {String(result.filesChanged)} files · <span className="text-positive">+{String(result.insertions)}</span>{' '}
            <span className="text-negative">-{String(result.deletions)}</span>
          </span>
          <Button
            variant="ghost"
            onClick={() => {
              void navigator.clipboard.writeText(result.diff).then(() => {
                setCopied(true);
                window.setTimeout(() => { setCopied(false); }, 1400);
              }).catch(() => undefined);
            }}
          >
            <Copy size={12} aria-hidden /> {copied ? 'Copied' : 'Copy diff'}
          </Button>
        </>
      ) : undefined}
    >
      {!current ? (
        <div className="flex min-h-56 items-center justify-center gap-2 text-xs text-ink-faint">
          <Loader2 size={15} className="animate-spin" aria-hidden /> Loading checkpoint diff…
        </div>
      ) : current.error ? (
        <p role="alert" className="rounded-sm border border-negative/30 bg-negative/5 p-3 text-xs text-negative">{current.error}</p>
      ) : result ? (
        <div className="flex flex-col gap-3">
          <div className="font-mono text-2xs text-ink-faint">
            Changes since checkpoint <span className="text-ink-lo">{checkpoint.commitSha.slice(0, 12)}</span>
          </div>
          {result.truncated && (
            <p role="status" className="rounded-sm bg-warning/10 px-3 py-2 text-2xs text-warning">
              Large diff truncated at 120,000 characters. Use Git for the complete patch.
            </p>
          )}
          {result.stat && <pre className="overflow-x-auto rounded-sm bg-inset p-2 font-mono text-2xs text-ink-faint">{result.stat}</pre>}
          <CheckpointDiffView result={result} />
        </div>
      ) : null}
    </Dialog>
  );
}
