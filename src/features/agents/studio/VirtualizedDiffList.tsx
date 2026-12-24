import { useMemo, useState } from 'react';
import { BookMarked, FileCode2, MessageSquarePlus, Trash2, X } from 'lucide-react';

import { VirtualList } from '@/components/ui/VirtualList';
import { cx } from '@/core/utils/cx';
import type { DiffReviewComment, ParsedDiffFile, ParsedDiffLine } from './diffComments';

interface ComposerTarget {
  lineKey: string;
  filePath: string;
  lineNumber: number;
  side: 'new' | 'old';
  lineText: string;
  hunkHeader: string;
}

interface DiffRow {
  key: string;
  file: ParsedDiffFile;
  line: ParsedDiffLine | null;
}

function DiffCommentComposer({ target, onCancel, onSave }: {
  target: ComposerTarget;
  onCancel: () => void;
  onSave: (body: string) => void;
}) {
  const [draft, setDraft] = useState('');
  const save = (): void => {
    if (draft.trim()) onSave(draft.trim());
  };
  return (
    <div className="mx-3 my-1.5 flex flex-col gap-2 rounded-lg border border-soft bg-base p-2.5 font-sans">
      <div className="flex items-center justify-between text-[11px] text-ink-lo">
        <span className="font-mono">Comment on {target.filePath}:{String(target.lineNumber)}</span>
        <button type="button" aria-label="Cancel comment" onClick={onCancel} className="grid size-5 place-items-center rounded-xs text-ink-faint hover:text-ink-hi">
          <X size={12} aria-hidden />
        </button>
      </div>
      <textarea
        autoFocus rows={2} value={draft}
        onChange={(event) => { setDraft(event.target.value); }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onCancel();
          else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            save();
          }
        }}
        placeholder="Describe what the agent should change on this line… (⌘↵ to save)"
        className="w-full resize-none rounded-md border border-hair bg-inset px-2.5 py-1.5 text-xs text-ink-hi placeholder:text-ink-faint focus:border-soft focus:outline-none"
      />
      <div className="flex items-center justify-end gap-1.5">
        <button type="button" onClick={onCancel} className="rounded-md px-2 py-1 text-2xs text-ink-lo hover:bg-raised hover:text-ink-hi">Cancel</button>
        <button type="button" disabled={!draft.trim()} onClick={save} className="rounded-md bg-ink-hi px-2.5 py-1 text-2xs font-medium text-void hover:opacity-90 disabled:opacity-40">Add comment</button>
      </div>
    </div>
  );
}

export function VirtualizedDiffList({
  files,
  comments,
  commentsByAnchor,
  onOpenFile,
  onAddComment,
  onRemoveComment,
  onRememberComment,
}: {
  files: readonly ParsedDiffFile[];
  comments: readonly DiffReviewComment[];
  commentsByAnchor: ReadonlyMap<string, DiffReviewComment[]>;
  onOpenFile: (path: string) => void;
  onAddComment: (comment: DiffReviewComment) => void;
  onRemoveComment: (id: string) => void;
  onRememberComment: (comment: DiffReviewComment) => void;
}) {
  const [composer, setComposer] = useState<ComposerTarget | null>(null);
  const rows = useMemo(() => files.flatMap((file): DiffRow[] => [
    { key: `${file.filePath}:header`, file, line: null },
    ...file.lines.map((line) => ({ key: line.key, file, line })),
  ]), [files]);

  const openComposer = (filePath: string, line: ParsedDiffLine): void => {
    const side: 'new' | 'old' = line.kind === 'del' ? 'old' : 'new';
    const lineNumber = side === 'old' ? line.oldLine : line.newLine;
    if (lineNumber === null) return;
    setComposer({ lineKey: line.key, filePath, lineNumber, side, lineText: line.text, hunkHeader: line.hunkHeader });
  };

  return (
    <VirtualList
      className="min-h-0 flex-1 overflow-y-auto"
      items={rows}
      estimatedRowHeight={24}
      getKey={(row) => row.key}
    >
      {(row) => {
        const { file, line } = row;
        if (!line) {
          return (
            <div className="flex items-center justify-between gap-2 rounded-t-sm border border-hair bg-base/70 px-3 py-1.5 font-mono text-2xs">
              <button type="button" onClick={() => { onOpenFile(file.filePath); }} className="inline-flex min-w-0 items-center gap-1.5 text-ink-hi hover:underline">
                <FileCode2 size={12} className="shrink-0 text-ink-faint" aria-hidden />
                <span className="truncate">{file.filePath}</span>
              </button>
              <span className="shrink-0"><span className="text-positive">+{String(file.added)}</span>{' '}<span className="text-negative">-{String(file.removed)}</span></span>
            </div>
          );
        }
        const commentable = (line.kind === 'add' || line.kind === 'del' || line.kind === 'context') && (line.newLine !== null || line.oldLine !== null);
        const side: 'new' | 'old' = line.kind === 'del' ? 'old' : 'new';
        const lineNum = side === 'old' ? line.oldLine : line.newLine;
        const anchor = lineNum !== null ? `${file.filePath}:${side}:${String(lineNum)}` : '';
        const lineComments = anchor ? (commentsByAnchor.get(anchor) ?? []) : [];
        return (
          <div className="border-x border-hair bg-inset">
            <div className={cx('group/line flex items-stretch', line.kind === 'add' ? 'bg-positive/10 text-positive' : line.kind === 'del' ? 'bg-negative/10 text-negative' : line.kind === 'hunk' ? 'bg-accent/10 text-accent' : 'text-ink-lo')}>
              <div className="flex w-20 shrink-0 select-none items-center justify-end gap-1 border-r border-hair/60 pr-2 text-[10.5px] text-ink-faint">
                {commentable && (
                  <button type="button" title="Add review comment" aria-label={`Comment on ${file.filePath} line ${String(lineNum ?? '')}`} onClick={() => { openComposer(file.filePath, line); }} className="mr-auto ml-1 grid size-4 place-items-center rounded-xs text-accent opacity-0 transition-opacity hover:bg-raised group-hover/line:opacity-100 focus-visible:opacity-100">
                    <MessageSquarePlus size={11} aria-hidden />
                  </button>
                )}
                <span className="w-6 text-right tnum">{line.oldLine ?? ''}</span>
                <span className="w-6 text-right tnum">{line.newLine ?? ''}</span>
              </div>
              <button type="button" disabled={!commentable} onClick={() => { if (commentable) openComposer(file.filePath, line); }} className="min-w-0 flex-1 px-2.5 text-left font-mono text-xs leading-5 whitespace-pre disabled:cursor-default">{line.text || ' '}</button>
            </div>
            {lineComments.map((comment) => (
              <div key={comment.id} className="mx-3 my-1.5 flex items-start justify-between gap-2 rounded-lg border border-accent/35 bg-raised/90 px-3 py-2 text-xs text-ink-hi">
                <div className="min-w-0 flex-1"><p className="mb-0.5 font-mono text-[10.5px] text-accent">{comment.filePath}:{String(comment.lineNumber)}{comment.side === 'old' ? ' (removed)' : ''}</p><p className="whitespace-pre-wrap break-words text-ink">{comment.body}</p></div>
                <button type="button" aria-label="Remember review comment as workspace rule" onClick={() => { onRememberComment(comment); }} className="grid size-5 shrink-0 place-items-center rounded-xs text-ink-faint hover:bg-base hover:text-accent"><BookMarked size={11} aria-hidden /></button>
                <button type="button" aria-label="Remove review comment" onClick={() => { onRemoveComment(comment.id); }} className="grid size-5 shrink-0 place-items-center rounded-xs text-ink-faint hover:bg-base hover:text-negative"><Trash2 size={11} aria-hidden /></button>
              </div>
            ))}
            {composer?.lineKey === line.key && (
              <DiffCommentComposer
                target={composer}
                onCancel={() => { setComposer(null); }}
                onSave={(body) => {
                  onAddComment({ ...composer, body, id: `cmt_${String(Date.now())}_${String(comments.length)}` });
                  setComposer(null);
                }}
              />
            )}
          </div>
        );
      }}
    </VirtualList>
  );
}
