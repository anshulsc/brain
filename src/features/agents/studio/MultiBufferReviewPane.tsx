import { useEffect, useMemo, useRef, useState } from 'react';
import { FileCode2, Loader2 } from 'lucide-react';

import { orchestrationBridge } from '@/core/desktop/orchestrationBridge';
import type { DiffReviewComment, ParsedDiffFile } from './diffComments';
import { MultiBufferHunkCard } from './MultiBufferHunkCard';
import {
  collectMultiBufferFiles,
  hunkEditorText,
  replaceHunkInContent,
  revertHunkInContent,
  saveMultiBufferContent,
  type MultiBufferHunk,
  type MultiBufferWriter,
} from './multibuffer';

interface LoadedFile {
  content: string;
  mtimeMs: number | null;
  binary: boolean;
  truncated: boolean;
  error: string | null;
}

interface LoadState {
  key: string;
  files: Record<string, LoadedFile>;
}

interface Props {
  workspacePath: string;
  files: readonly ParsedDiffFile[];
  comments: readonly DiffReviewComment[];
  acceptedHunks: ReadonlySet<string>;
  onAcceptHunk: (hunkId: string) => void;
  onOpenFile: (relPath: string, jumpLine?: number) => void;
  onAddComment: (comment: DiffReviewComment) => void;
  onRemoveComment: (id: string) => void;
  onRememberComment: (comment: DiffReviewComment) => void;
  onChanged: () => Promise<void> | void;
}

function unavailableFile(message: string): LoadedFile {
  return { content: '', mtimeMs: null, binary: false, truncated: false, error: message };
}

export default function MultiBufferReviewPane({
  workspacePath,
  files,
  comments,
  acceptedHunks,
  onAcceptHunk,
  onOpenFile,
  onAddComment,
  onRemoveComment,
  onRememberComment,
  onChanged,
}: Props) {
  const multiFiles = useMemo(() => collectMultiBufferFiles(files), [files]);
  const loadKey = useMemo(
    () => `${workspacePath}:${JSON.stringify(multiFiles.map((file) => file.hunks.map((hunk) => [hunk.id, hunk.currentLines])))}`,
    [multiFiles, workspacePath],
  );
  const [loadState, setLoadState] = useState<LoadState>({ key: '', files: {} });
  const [reloadNonce, setReloadNonce] = useState(0);
  const [editingHunk, setEditingHunk] = useState<string | null>(null);
  const [busyPath, setBusyPath] = useState<string | null>(null);
  const [issue, setIssue] = useState<{ hunkId: string; message: string; conflict: boolean } | null>(null);
  const commentSequence = useRef(0);

  const writer = useMemo<MultiBufferWriter>(() => ({
    read: (workspace, path) => orchestrationBridge().readWorkspaceFile(workspace, path),
    write: (workspace, path, content, expectedMtimeMs) => (
      expectedMtimeMs === undefined
        ? orchestrationBridge().writeWorkspaceFile(workspace, path, content)
        : orchestrationBridge().writeWorkspaceFile(workspace, path, content, expectedMtimeMs)
    ),
    create: (workspace, path) => orchestrationBridge().createEntry(workspace, path, 'file'),
  }), []);

  useEffect(() => {
    let active = true;
    void Promise.all(multiFiles.map(async (file): Promise<[string, LoadedFile]> => {
      try {
        const loaded = await writer.read(workspacePath, file.filePath);
        if (!loaded) {
          return [file.filePath, {
            content: '',
            mtimeMs: null,
            binary: false,
            truncated: false,
            error: null,
          }];
        }
        return [file.filePath, {
          content: loaded.content,
          mtimeMs: loaded.mtimeMs,
          binary: loaded.binary,
          truncated: loaded.truncated,
          error: null,
        }];
      } catch (error) {
        return [file.filePath, unavailableFile(error instanceof Error ? error.message : String(error))];
      }
    })).then((entries) => {
      if (active) setLoadState({ key: loadKey, files: Object.fromEntries(entries) });
    });
    return () => { active = false; };
  }, [loadKey, multiFiles, reloadNonce, workspacePath, writer]);

  const loadedFiles = loadState.key === loadKey ? loadState.files : {};

  const saveHunk = async (hunk: MultiBufferHunk, replacement: string, revert: boolean): Promise<void> => {
    const loaded = loadedFiles[hunk.filePath];
    if (!loaded || loaded.error || loaded.binary || loaded.truncated || busyPath) return;
    setBusyPath(hunk.filePath);
    setIssue(null);
    try {
      const nextContent = revert
        ? revertHunkInContent(loaded.content, hunk)
        : replaceHunkInContent(loaded.content, hunk, replacement);
      const result = await saveMultiBufferContent({
        writer,
        workspacePath,
        filePath: hunk.filePath,
        content: nextContent,
        expectedMtimeMs: loaded.mtimeMs,
      });
      if (!result.saved) {
        setIssue({
          hunkId: hunk.id,
          conflict: true,
          message: `Save blocked: ${hunk.filePath} changed on disk (mtime ${String(Math.round(result.diskMtimeMs))}). Your draft was not overwritten.`,
        });
        return;
      }
      setLoadState((previous) => ({
        ...previous,
        files: {
          ...previous.files,
          [hunk.filePath]: { ...loaded, content: nextContent, mtimeMs: result.mtimeMs },
        },
      }));
      setEditingHunk(null);
      if (acceptedHunks.has(hunk.id)) onAcceptHunk(hunk.id);
      await onChanged();
    } catch (error) {
      setIssue({
        hunkId: hunk.id,
        conflict: false,
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusyPath(null);
    }
  };

  const addHunkComment = (hunk: MultiBufferHunk, body: string): void => {
    commentSequence.current += 1;
    onAddComment({
      id: `cmt_hunk_${String(commentSequence.current)}`,
      filePath: hunk.filePath,
      lineNumber: Math.max(1, hunk.newStart),
      side: 'new',
      lineText: hunkEditorText(hunk).split('\n')[0] ?? hunk.header,
      hunkHeader: hunk.header,
      body,
    });
  };

  return (
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1" aria-label="Editable multi-buffer review">
      {multiFiles.map((file) => {
        const loaded = loadedFiles[file.filePath];
        return (
          <article key={file.filePath} className="flex flex-col gap-1.5">
            <header className="flex items-center gap-2 px-1 font-mono text-2xs">
              <button
                type="button"
                onClick={() => { onOpenFile(file.filePath, file.hunks[0]?.newStart); }}
                className="inline-flex min-w-0 items-center gap-1.5 text-ink-hi hover:underline"
              >
                <FileCode2 size={12} className="shrink-0 text-ink-faint" aria-hidden />
                <span className="truncate">{file.filePath}</span>
              </button>
              <span className="shrink-0"><span className="text-positive">+{String(file.added)}</span>{' '}<span className="text-negative">-{String(file.removed)}</span></span>
              {loaded?.error && <span className="truncate text-negative">{loaded.error}</span>}
              {loaded?.binary && <span className="text-warning">Binary files cannot be edited inline.</span>}
              {loaded?.truncated && <span className="text-warning">File is too large for safe inline editing.</span>}
              {!loaded && <Loader2 size={11} className="animate-spin text-ink-faint" aria-label="Loading file" />}
            </header>
            {file.hunks.map((hunk) => (
              <MultiBufferHunkCard
                key={`${hunk.id}:${hunkEditorText(hunk)}`}
                hunk={hunk}
                accepted={acceptedHunks.has(hunk.id)}
                busy={busyPath === file.filePath}
                editing={editingHunk === hunk.id}
                issue={issue?.hunkId === hunk.id ? issue : null}
                comments={comments.filter((comment) => comment.filePath === hunk.filePath && comment.hunkHeader === hunk.header)}
                onEdit={() => { setEditingHunk(hunk.id); setIssue(null); }}
                onCancelEdit={() => { setEditingHunk(null); }}
                onSave={(text) => { void saveHunk(hunk, text, false); }}
                onAccept={() => { onAcceptHunk(hunk.id); }}
                onRevert={() => { void saveHunk(hunk, '', true); }}
                onAddComment={(body) => { addHunkComment(hunk, body); }}
                onRemoveComment={onRemoveComment}
                onRememberComment={onRememberComment}
                onReload={() => {
                  setEditingHunk(null);
                  setIssue(null);
                  setReloadNonce((nonce) => nonce + 1);
                  void onChanged();
                }}
              />
            ))}
          </article>
        );
      })}
    </div>
  );
}
