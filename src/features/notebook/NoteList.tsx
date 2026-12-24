import { format } from 'date-fns';
import { BookOpen, FilePlus2, FileText, FolderOpen } from 'lucide-react';

import { IconButton } from '@/components/ui/Button';
import { Empty, ErrorState, SkeletonRows } from '@/components/ui/Feedback';
import type { NotebookNote } from './adapter';
import { noteTitle } from './markdown';
import type { NoteDocument, NotebookState } from './notebookState';

interface NoteListProps {
  state: NotebookState;
  onOpen: (name: string) => void;
  onCreate: () => void;
  onRefresh: () => void;
  onReveal: () => void;
}

function rows(notes: NotebookNote[], documents: Record<string, NoteDocument>): NotebookNote[] {
  const persisted = new Set(notes.map((note) => note.name));
  const drafts = Object.entries(documents)
    .filter(([name, document]) => !persisted.has(name) && document.savedContent === null)
    .map(([name, document]) => ({
      name,
      title: noteTitle(document.content, 'Untitled note'),
      chars: document.content.length,
      updatedAt: 0,
    }));
  return [...drafts.reverse(), ...notes];
}

export function NoteList({ state, onOpen, onCreate, onRefresh, onReveal }: NoteListProps) {
  const notes = rows(state.notes, state.documents);
  return (
    <aside className="notebook-sidebar" aria-label="Notebook notes">
      <header className="notebook-sidebar-header">
        <div>
          <p className="notebook-eyebrow">BRAIN / LOCAL</p>
          <h1>Notebook</h1>
        </div>
        <IconButton label="New note" onClick={onCreate}>
          <FilePlus2 size={17} strokeWidth={1.5} />
        </IconButton>
      </header>
      <div className="notebook-list-tools">
        <span>
          {state.listStatus === 'ready'
            ? `${String(notes.length)} ${notes.length === 1 ? 'note' : 'notes'}`
            : 'Markdown, close at hand'}
        </span>
        <IconButton label="Show notebook folder in Finder" size="sm" onClick={onReveal}>
          <FolderOpen size={15} strokeWidth={1.5} />
        </IconButton>
      </div>
      {state.actionError && (
        <p className="notebook-inline-error" role="alert">
          {state.actionError}
        </p>
      )}
      <div className="notebook-list-scroll">
        {state.listStatus === 'loading' && notes.length === 0 ? (
          <SkeletonRows rows={7} />
        ) : state.listStatus === 'error' && notes.length === 0 ? (
          <ErrorState
            message={state.listError ?? 'The notebook could not be opened.'}
            onRetry={onRefresh}
          />
        ) : notes.length === 0 ? (
          <Empty
            icon={<BookOpen />}
            title="A blank page, when you need it."
            action={
              <button type="button" className="notebook-text-action" onClick={onCreate}>
                Write your first note
              </button>
            }
          />
        ) : (
          <ul className="notebook-note-list">
            {notes.map((note) => {
              const document = state.documents[note.name];
              const dirty = document && document.content !== document.savedContent;
              return (
                <li key={note.name}>
                  <button
                    type="button"
                    className="notebook-note-row"
                    aria-current={state.selected === note.name ? 'page' : undefined}
                    onClick={() => {
                      onOpen(note.name);
                    }}
                  >
                    <FileText
                      className="notebook-note-icon"
                      size={15}
                      strokeWidth={1.5}
                      aria-hidden
                    />
                    <span className="notebook-note-copy">
                      <span className="notebook-note-title">
                        {document
                          ? noteTitle(document.content, note.title || note.name)
                          : note.title || note.name}
                      </span>
                      <span className="notebook-note-meta">
                        {document?.saveStatus === 'error'
                          ? 'Needs attention'
                          : dirty || document?.savedContent === null
                            ? 'Unsaved draft'
                            : format(note.updatedAt, 'd MMM')}
                      </span>
                    </span>
                    {(dirty || document?.saveStatus === 'error') && (
                      <span
                        className={
                          document.saveStatus === 'error'
                            ? 'notebook-dirty is-error'
                            : 'notebook-dirty'
                        }
                        aria-label={
                          document.saveStatus === 'error' ? 'Save failed' : 'Unsaved changes'
                        }
                      />
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <footer className="notebook-sidebar-footer">
        Plain Markdown files · private until you share them
      </footer>
    </aside>
  );
}
