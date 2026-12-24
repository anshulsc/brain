import { useState } from 'react';
import { AlertTriangle, FileCode2, Minus, Plus, RotateCcw } from 'lucide-react';

import { IconButton } from '@/components/ui/Button';
import type { GitFileStatusEntry, GitStatusDetailed } from './gitWorkbenchModel';

interface FileRowProps {
  entry: GitFileStatusEntry;
  action: 'stage' | 'unstage' | 'discard' | 'open';
  disabled: boolean;
  onStage: (path: string) => void;
  onUnstage: (path: string) => void;
  onDiscard: (path: string) => Promise<void>;
  onOpenFile?: ((path: string, line?: number) => void) | undefined;
}

function FileRow({
  entry,
  action,
  disabled,
  onStage,
  onUnstage,
  onDiscard,
  onOpenFile,
}: FileRowProps) {
  const [confirming, setConfirming] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const code = `${entry.indexStatus}${entry.worktreeStatus}`.trim();

  const discard = async (): Promise<void> => {
    setDiscarding(true);
    try {
      await onDiscard(entry.path);
      setConfirming(false);
    } finally {
      setDiscarding(false);
    }
  };

  return (
    <li className="rounded-xs border border-transparent px-2 py-1.5 hover:border-hair hover:bg-base">
      <div className="flex min-w-0 items-center gap-2">
        <span className="w-6 shrink-0 font-mono text-2xs text-warning">{code || '??'}</span>
        <FileCode2 size={12} className="shrink-0 text-ink-faint" aria-hidden />
        <button
          type="button"
          className="min-w-0 flex-1 truncate text-left font-mono text-2xs text-ink hover:text-ink-hi disabled:cursor-default"
          disabled={!onOpenFile}
          onClick={() => { onOpenFile?.(entry.path); }}
          title={entry.originalPath ? `${entry.originalPath} → ${entry.path}` : entry.path}
        >
          {entry.path}
        </button>
        {action === 'stage' && (
          <IconButton label={`Stage ${entry.path}`} size="sm" disabled={disabled} onClick={() => { onStage(entry.path); }}>
            <Plus size={13} aria-hidden />
          </IconButton>
        )}
        {action === 'unstage' && (
          <IconButton label={`Unstage ${entry.path}`} size="sm" disabled={disabled} onClick={() => { onUnstage(entry.path); }}>
            <Minus size={13} aria-hidden />
          </IconButton>
        )}
        {action === 'discard' && (
          <IconButton
            label={`Discard changes in ${entry.path}`}
            size="sm"
            disabled={disabled}
            className="hover:text-negative"
            onClick={() => { setConfirming(true); }}
          >
            <RotateCcw size={13} aria-hidden />
          </IconButton>
        )}
      </div>
      {confirming && (
        <div className="mt-2 rounded-xs border border-negative/30 bg-negative/5 p-2 text-2xs text-ink-lo">
          <p>A hidden Git checkpoint will be created before discarding {entry.path}.</p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              disabled={discarding || disabled}
              onClick={() => { void discard(); }}
              className="rounded-xs bg-negative px-2 py-1 font-medium text-void disabled:opacity-40"
            >
              {discarding ? 'Backing up…' : 'Confirm discard'}
            </button>
            <button
              type="button"
              disabled={discarding}
              onClick={() => { setConfirming(false); }}
              className="rounded-xs px-2 py-1 text-ink-lo hover:bg-raised hover:text-ink-hi"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

interface SectionProps extends Omit<FileRowProps, 'entry' | 'action'> {
  title: string;
  entries: GitFileStatusEntry[];
  action: FileRowProps['action'];
}

function FileSection({ title, entries, action, ...rowProps }: SectionProps) {
  if (entries.length === 0) return null;
  return (
    <section>
      <h3 className="mb-1 px-2 text-[10px] font-medium uppercase tracking-wider text-ink-faint">
        {title} · {String(entries.length)}
      </h3>
      <ul className="space-y-0.5">
        {entries.map((entry) => (
          <FileRow key={`${action}:${entry.path}`} entry={entry} action={action} {...rowProps} />
        ))}
      </ul>
    </section>
  );
}

interface GitWorkbenchFilesProps extends Omit<SectionProps, 'title' | 'entries' | 'action'> {
  status: GitStatusDetailed;
}

export function GitWorkbenchFiles({ status, ...rowProps }: GitWorkbenchFilesProps) {
  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
      {status.conflicted.length > 0 && (
        <div className="flex items-start gap-2 rounded-xs border border-negative/30 bg-negative/5 p-2.5 text-2xs text-negative">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden />
          <p>Resolve merge conflicts in the editor before staging or committing these paths.</p>
        </div>
      )}
      <FileSection title="Conflicts" entries={status.conflicted} action="open" {...rowProps} />
      <FileSection title="Staged" entries={status.staged} action="unstage" {...rowProps} />
      <FileSection title="Unstaged" entries={status.unstaged} action="stage" {...rowProps} />
      <FileSection title="Untracked" entries={status.untracked} action="stage" {...rowProps} />
      {(status.unstaged.length > 0 || status.untracked.length > 0) && (
        <section>
          <h3 className="mb-1 px-2 text-[10px] font-medium uppercase tracking-wider text-ink-faint">Destructive actions</h3>
          <ul className="space-y-0.5">
            {[...status.unstaged, ...status.untracked].map((entry) => (
              <FileRow key={`discard:${entry.path}`} entry={entry} action="discard" {...rowProps} />
            ))}
          </ul>
        </section>
      )}
      {status.clean && (
        <div className="rounded-xs border border-hair bg-inset p-5 text-center text-xs text-ink-faint">
          Working tree clean.
        </div>
      )}
    </div>
  );
}
