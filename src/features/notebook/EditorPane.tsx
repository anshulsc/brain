import { lazy, Suspense, useState, type SyntheticEvent } from 'react';
import { CloudUpload, Download, PanelLeft, Pencil, Save, Trash2, Users } from 'lucide-react';

import { noteErrorCode, type AiNoteExportFormat } from '@/core/desktop/aiBridge';

import { Button, IconButton } from '@/components/ui/Button';
import { ErrorState } from '@/components/ui/Feedback';
import { EditorBoundary } from './EditorBoundary';
import { EditorLoading } from './EditorLoading';
import { MAX_NOTE_CHARS, noteTitle } from './markdown';
import type { NoteDocument } from './notebookState';
import type { BrainNode } from '@/types/node';

const MarkdownEditor = lazy(() => import('./RichMarkdownEditor'));

interface EditorPaneProps {
  name: string;
  document: NoteDocument;
  nodes: readonly BrainNode[];
  onShowNotes: () => void;
  onChange: (content: string) => void;
  onEditorError: (error: string | null) => void;
  onRetry: () => void;
  onFlush: () => void;
  onRemove: () => Promise<boolean>;
  onRename: (nextName: string) => Promise<boolean>;
  onExport: (format: AiNoteExportFormat) => Promise<string | null>;
  onPublish?: (() => void) | undefined;
  published?: boolean;
  publishing?: boolean;
  /** Undefined for a copy owned by someone else. */
  onShare?: (() => void) | undefined;
  shared?: boolean;
  readOnly?: boolean;
}

function statusLabel(document: NoteDocument): string {
  if (document.saveStatus === 'error') return 'Needs attention';
  if (document.saveStatus === 'saving') return 'Saving…';
  if (document.savedContent === null && document.content.length === 0) return 'Local draft';
  if (document.content !== document.savedContent) return 'Unsaved changes';
  return 'Saved';
}

export function EditorPane({
  name,
  document,
  nodes,
  onShowNotes,
  onChange,
  onEditorError,
  onRetry,
  onFlush,
  onRemove,
  onRename,
  onExport,
  onPublish,
  published = false,
  publishing = false,
  onShare,
  shared = false,
  readOnly = false,
}: EditorPaneProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [nextName, setNextName] = useState(name);
  const [exporting, setExporting] = useState(false);
  const [confirmReload, setConfirmReload] = useState(false);
  const [copied, setCopied] = useState(false);

  const rename = async (event: SyntheticEvent) => {
    event.preventDefault();
    if (await onRename(nextName)) setRenaming(false);
  };

  const exportNote = async (format: AiNoteExportFormat) => {
    setExporting(true);
    await onExport(format);
    setExporting(false);
  };

  const remove = async () => {
    setDeleting(true);
    const removed = await onRemove();
    setDeleting(false);
    if (removed) setConfirmDelete(false);
  };

  return (
    <section
      className="notebook-document"
      aria-label={`Editing ${noteTitle(document.content, name)}`}
    >
      <header className="notebook-document-header">
        <IconButton label="Show notes" className="notebook-show-notes" onClick={onShowNotes}>
          <PanelLeft size={17} strokeWidth={1.5} />
        </IconButton>
        {renaming ? (
          <form
            className="notebook-rename-form"
            onSubmit={(event) => {
              void rename(event);
            }}
          >
            <input
              aria-label="Note file name"
              value={nextName}
              onChange={(event) => {
                setNextName(event.target.value.toLowerCase());
              }}
              pattern="[a-z0-9][a-z0-9-]{0,47}"
              maxLength={48}
              required
              autoFocus
            />
            <Button size="sm" type="submit">
              Rename
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setRenaming(false);
                setNextName(name);
              }}
            >
              Cancel
            </Button>
          </form>
        ) : (
          <div className="notebook-document-heading">
            <h2>{noteTitle(document.content, 'Untitled note')}</h2>
            <span>{name}.md</span>
          </div>
        )}
        <span className={`notebook-save-status is-${document.saveStatus}`} aria-live="polite">
          {readOnly ? 'View only' : statusLabel(document)}
        </span>
        <IconButton
          label={document.revision === null ? 'Save before renaming' : 'Rename note'}
          onClick={() => {
            setRenaming(true);
          }}
          disabled={readOnly || document.revision === null || document.saveStatus === 'saving'}
        >
          <Pencil size={15} strokeWidth={1.5} />
        </IconButton>
        <label className="notebook-export">
          <Download size={15} strokeWidth={1.5} aria-hidden />
          <select
            aria-label="Export note"
            value=""
            disabled={exporting || document.loadStatus !== 'ready'}
            onChange={(event) => {
              void exportNote(event.target.value as AiNoteExportFormat);
            }}
          >
            <option value="" disabled>
              {exporting ? 'Exporting…' : 'Export'}
            </option>
            <option value="markdown">Markdown (.md)</option>
            <option value="html">HTML (.html)</option>
            <option value="text">Plain text (.txt)</option>
            <option value="pdf">PDF (.pdf)</option>
            <option value="docx">Word (.docx)</option>
          </select>
        </label>
        {onPublish && (
          <IconButton
            label={publishing ? 'Syncing to Knowledge Graph' : published ? 'Sync to Knowledge Graph' : 'Publish to Knowledge Graph'}
            onClick={onPublish}
            disabled={publishing || document.loadStatus !== 'ready'}
            className={published ? 'text-accent' : undefined}
          >
            <CloudUpload size={16} strokeWidth={1.5} />
          </IconButton>
        )}
        {onShare && (
          <IconButton
            label={shared ? 'Change notebook sharing' : 'Share notebook'}
            onClick={onShare}
            disabled={
              document.loadStatus !== 'ready' ||
              document.saveStatus === 'saving' ||
              document.content !== document.savedContent ||
              document.revision === null
            }
          >
            <Users size={16} strokeWidth={1.5} />
          </IconButton>
        )}
        <IconButton
          label="Save note (Command S)"
          onClick={onFlush}
          disabled={
            readOnly ||
            document.loadStatus !== 'ready' ||
            document.saveStatus === 'saving' ||
            document.content === document.savedContent
          }
        >
          <Save size={16} strokeWidth={1.5} />
        </IconButton>
        <IconButton
          label="Delete note"
          onClick={() => {
            setConfirmDelete(true);
          }}
          disabled={document.saveStatus === 'saving' || deleting}
        >
          <Trash2 size={16} strokeWidth={1.5} />
        </IconButton>
      </header>

      {confirmDelete && (
        <div className="notebook-delete-confirm" role="alert">
          <div>
            <strong>Delete this note permanently?</strong>
            <span>This removes the Markdown file from this Mac. It cannot be undone.</span>
          </div>
          <div className="notebook-delete-actions">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setConfirmDelete(false);
              }}
            >
              Keep note
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={deleting}
              onClick={() => {
                void remove();
              }}
            >
              {deleting ? 'Deleting…' : 'Delete note'}
            </Button>
          </div>
        </div>
      )}

      {confirmReload && (
        <div className="notebook-delete-confirm" role="alert">
          <div>
            <strong>Replace your draft with the latest file?</strong>
            <span>
              Your unsaved changes will be discarded. Copy the draft first if you need to merge it
              by hand.
            </span>
          </div>
          <div className="notebook-delete-actions">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setConfirmReload(false);
              }}
            >
              Keep my draft
            </Button>
            <Button
              size="sm"
              variant="danger"
              onClick={() => {
                setConfirmReload(false);
                onRetry();
              }}
            >
              Discard and reload
            </Button>
          </div>
        </div>
      )}

      {document.loadStatus === 'loading' ? (
        <div className="notebook-editor-scroll">
          <EditorLoading />
        </div>
      ) : document.loadStatus === 'error' ? (
        <ErrorState message={document.error ?? 'This note could not be read.'} onRetry={onRetry} />
      ) : (
        <>
          {document.editorError && (
            <p className="notebook-parse-error" role="alert">
              Markdown rendering failed: {document.editorError} Use Source to repair it.
            </p>
          )}
          <div className="notebook-editor-scroll">
            <EditorBoundary key={name} content={document.content} onChange={onChange}>
              <Suspense fallback={<EditorLoading />}>
                <MarkdownEditor
                  name={name}
                  markdown={document.content}
                  isNew={document.savedContent === null}
                  nodes={nodes}
                  readOnly={readOnly}
                  onChange={onChange}
                  onError={onEditorError}
                />
              </Suspense>
            </EditorBoundary>
          </div>
          <footer className="notebook-document-footer">
            <span
              className={
                document.content.length > MAX_NOTE_CHARS
                  ? 'notebook-char-count is-over'
                  : 'notebook-char-count'
              }
            >
              {document.content.length.toLocaleString()} / {MAX_NOTE_CHARS.toLocaleString()}{' '}
              characters
            </span>
            <span>
              Markdown <kbd>⌘</kbd>
              <kbd>S</kbd> to save
            </span>
          </footer>
          {document.error && (
            <div className="notebook-save-error" role="alert">
              <p>{document.error}</p>
              {(noteErrorCode(document.error) === 'NOTE_REVISION_CONFLICT' ||
                document.error.includes('newer version')) && (
                <div className="flex flex-wrap gap-2 pt-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      void navigator.clipboard.writeText(document.content).then(() => {
                        setCopied(true);
                      });
                    }}
                  >
                    {copied ? 'Draft copied' : 'Copy my draft'}
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => {
                      setConfirmReload(true);
                    }}
                  >
                    Recover the latest file…
                  </Button>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
