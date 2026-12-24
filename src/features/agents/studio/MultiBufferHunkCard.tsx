import { useState } from 'react';
import {
  BookMarked,
  Check,
  Loader2,
  MessageSquarePlus,
  Pencil,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';

import { cx } from '@/core/utils/cx';
import type { DiffReviewComment } from './diffComments';
import { hunkEditorText, type MultiBufferHunk } from './multibuffer';

interface HunkIssue {
  hunkId: string;
  message: string;
  conflict: boolean;
}

function CommentComposer({ onCancel, onSave }: {
  onCancel: () => void;
  onSave: (body: string) => void;
}) {
  const [draft, setDraft] = useState('');
  return (
    <div className="flex flex-col gap-2 border-t border-hair bg-base/70 p-3">
      <textarea
        autoFocus
        rows={2}
        value={draft}
        aria-label="Hunk review comment"
        placeholder="Comment on this hunk…"
        onChange={(event) => { setDraft(event.target.value); }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onCancel();
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && draft.trim()) {
            event.preventDefault();
            onSave(draft.trim());
          }
        }}
        className="resize-none rounded-md border border-hair bg-inset px-2.5 py-2 font-sans text-xs text-ink-hi placeholder:text-ink-faint focus:border-soft focus:outline-none"
      />
      <div className="flex justify-end gap-1.5 font-sans text-2xs">
        <button type="button" onClick={onCancel} className="rounded-md px-2 py-1 text-ink-lo hover:bg-raised">Cancel</button>
        <button
          type="button"
          disabled={!draft.trim()}
          onClick={() => { onSave(draft.trim()); }}
          className="rounded-md bg-ink-hi px-2.5 py-1 font-medium text-void disabled:opacity-40"
        >
          Add comment
        </button>
      </div>
    </div>
  );
}

export function MultiBufferHunkCard({
  hunk,
  accepted,
  busy,
  editing,
  issue,
  comments,
  onEdit,
  onCancelEdit,
  onSave,
  onAccept,
  onRevert,
  onAddComment,
  onRemoveComment,
  onRememberComment,
  onReload,
}: {
  hunk: MultiBufferHunk;
  accepted: boolean;
  busy: boolean;
  editing: boolean;
  issue: HunkIssue | null;
  comments: readonly DiffReviewComment[];
  onEdit: () => void;
  onCancelEdit: () => void;
  onSave: (text: string) => void;
  onAccept: () => void;
  onRevert: () => void;
  onAddComment: (body: string) => void;
  onRemoveComment: (id: string) => void;
  onRememberComment: (comment: DiffReviewComment) => void;
  onReload: () => void;
}) {
  const [draft, setDraft] = useState(hunkEditorText(hunk));
  const [commenting, setCommenting] = useState(false);

  return (
    <section className="overflow-hidden rounded-sm border border-hair bg-inset" data-hunk-id={hunk.id}>
      <div className="flex min-h-8 flex-wrap items-center gap-1 border-b border-hair bg-base/70 px-2 py-1 font-sans text-2xs">
        <span className="mr-1 font-mono text-[10.5px] text-accent">{hunk.header}</span>
        {accepted && (
          <span className="inline-flex items-center gap-1 rounded-full bg-positive/10 px-1.5 py-0.5 text-positive">
            <Check size={10} aria-hidden /> Accepted
          </span>
        )}
        <div className="ml-auto flex items-center gap-0.5">
          <button
            type="button"
            disabled={busy}
            onClick={editing ? onCancelEdit : onEdit}
            className="inline-flex h-6 items-center gap-1 rounded-xs px-1.5 text-ink-lo hover:bg-raised hover:text-ink-hi disabled:opacity-40"
          >
            {editing ? <X size={11} aria-hidden /> : <Pencil size={11} aria-hidden />}
            {editing ? 'Cancel' : 'Edit'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onRevert}
            className="inline-flex h-6 items-center gap-1 rounded-xs px-1.5 text-ink-lo hover:bg-raised hover:text-negative disabled:opacity-40"
          >
            <RotateCcw size={11} aria-hidden /> Revert
          </button>
          <button
            type="button"
            disabled={busy}
            aria-pressed={accepted}
            onClick={onAccept}
            className={cx(
              'inline-flex h-6 items-center gap-1 rounded-xs px-1.5 hover:bg-raised disabled:opacity-40',
              accepted ? 'text-positive' : 'text-ink-lo hover:text-ink-hi',
            )}
          >
            <Check size={11} aria-hidden /> {accepted ? 'Unaccept' : 'Accept'}
          </button>
          <button
            type="button"
            aria-label={`Comment on hunk ${hunk.header}`}
            onClick={() => { setCommenting((open) => !open); }}
            className="grid size-6 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-accent"
          >
            <MessageSquarePlus size={11} aria-hidden />
          </button>
        </div>
      </div>

      {editing ? (
        <div className="flex flex-col gap-2 p-2">
          <textarea
            autoFocus
            aria-label={`Edit hunk ${hunk.filePath}`}
            value={draft}
            onChange={(event) => { setDraft(event.target.value); }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') onCancelEdit();
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                onSave(draft);
              }
            }}
            spellCheck={false}
            rows={Math.max(4, Math.min(24, draft.split('\n').length + 1))}
            className="w-full resize-y rounded-sm border border-soft bg-void px-3 py-2 font-mono text-xs leading-5 text-ink-hi focus:border-accent focus:outline-none"
          />
          <div className="flex items-center justify-between font-sans text-2xs text-ink-faint">
            <span>Context and added lines are editable · ⌘↵ to save</span>
            <button
              type="button"
              disabled={busy}
              onClick={() => { onSave(draft); }}
              className="inline-flex items-center gap-1 rounded-md bg-ink-hi px-2.5 py-1 font-medium text-void disabled:opacity-40"
            >
              {busy && <Loader2 size={10} className="animate-spin" aria-hidden />} Save hunk
            </button>
          </div>
        </div>
      ) : (
        <div className="overflow-x-auto">
          {hunk.lines.map((line) => (
            <div
              key={line.key}
              className={cx(
                'flex min-w-max font-mono text-xs leading-5',
                line.kind === 'add' && 'bg-positive/10 text-positive',
                line.kind === 'del' && 'bg-negative/10 text-negative',
                line.kind === 'context' && 'text-ink-lo',
              )}
            >
              <span className="w-10 shrink-0 border-r border-hair/50 pr-1.5 text-right text-[10px] text-ink-faint tnum">
                {line.kind === 'del' ? line.oldLine : line.newLine}
              </span>
              <span className="px-2.5 whitespace-pre">{line.text || ' '}</span>
            </div>
          ))}
        </div>
      )}

      {issue && (
        <div role="alert" className="flex items-center justify-between gap-3 border-t border-negative/30 bg-negative/5 px-3 py-2 font-sans text-2xs text-negative">
          <span>{issue.message}</span>
          {issue.conflict && (
            <button type="button" onClick={onReload} className="shrink-0 rounded-xs bg-negative/10 px-2 py-1 hover:bg-negative/20">
              Reload disk & diff
            </button>
          )}
        </div>
      )}

      {comments.map((comment) => (
        <div key={comment.id} className="flex items-start gap-2 border-t border-accent/25 bg-raised/70 px-3 py-2 font-sans text-xs">
          <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-ink">{comment.body}</p>
          <button type="button" aria-label="Remember review comment as workspace rule" onClick={() => { onRememberComment(comment); }} className="grid size-5 place-items-center text-ink-faint hover:text-accent">
            <BookMarked size={11} aria-hidden />
          </button>
          <button type="button" aria-label="Remove review comment" onClick={() => { onRemoveComment(comment.id); }} className="grid size-5 place-items-center text-ink-faint hover:text-negative">
            <Trash2 size={11} aria-hidden />
          </button>
        </div>
      ))}

      {commenting && (
        <CommentComposer
          onCancel={() => { setCommenting(false); }}
          onSave={(body) => {
            onAddComment(body);
            setCommenting(false);
          }}
        />
      )}
    </section>
  );
}
