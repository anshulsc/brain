import { useState } from 'react';
import { FileText } from 'lucide-react';

import { useAddSharedNote, useCreateLinkedNode } from '@/core/data/mutations';
import { useSharedNodes } from '@/core/data/queries';
import { toastError } from '@/core/state/toast';
import { openNode } from '@/core/state/ui';
import type { Edge } from '@/types/edge';
import type { BrainNode } from '@/types/node';

/**
 * The notes in a project: the part of a project that is shared with it
 * (ADR 0007). The owner and the people it is shared with see the same list.
 */
function NoteList({
  project,
  notes,
  onAdd,
}: {
  project: BrainNode;
  notes: readonly BrainNode[];
  /** Absent for someone who can only view. */
  onAdd?: (title: string) => void;
}) {
  const [draft, setDraft] = useState('');
  if (notes.length === 0 && !onAdd) return null;
  return (
    <section aria-labelledby="project-notes-h" className="flex flex-col gap-3">
      <h3
        id="project-notes-h"
        className="border-b border-hair pb-2 text-2xs uppercase tracking-[0.14em] text-ink-lo"
      >
        Notes in this project
      </h3>
      {notes.length > 0 && (
        <ul className="flex flex-col">
          {notes.map((note) => (
            <li key={note.id}>
              <button
                type="button"
                onClick={() => {
                  openNode(note.id);
                }}
                className="-mx-2 flex min-h-8 w-[calc(100%+1rem)] items-center gap-2.5 rounded-xs px-2 text-left text-sm text-ink-hi hover:bg-raised"
              >
                <FileText size={13} strokeWidth={1.5} className="shrink-0 text-ink-faint" aria-hidden />
                <span className="truncate">{note.title}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {onAdd && (
        <input
          value={draft}
          aria-label={`Add a note to ${project.title}`}
          placeholder="Add a note, then Enter"
          onChange={(event) => {
            setDraft(event.target.value);
          }}
          onKeyDown={(event) => {
            const title = draft.trim();
            if (event.key !== 'Enter' || !title) return;
            event.preventDefault();
            setDraft('');
            onAdd(title);
          }}
          className="-mx-2 h-8 rounded-xs px-2 text-sm text-ink-hi outline-none placeholder:text-ink-faint hover:bg-raised focus:bg-raised focus-visible:outline-none"
        />
      )}
    </section>
  );
}

const failed = (title: string) => () => {
  toastError(`Could not add “${title}”`);
};

/** In the signed-in account's own project: the notes linked to it by an edge. */
export function OwnProjectNotes({
  project,
  nodes,
  edges,
}: {
  project: BrainNode;
  nodes: readonly BrainNode[];
  edges: readonly Edge[];
}) {
  const add = useCreateLinkedNode();
  const linked = new Set(
    edges.flatMap((edge) =>
      edge.from === project.id ? [edge.to] : edge.to === project.id ? [edge.from] : [],
    ),
  );
  return (
    <NoteList
      project={project}
      notes={nodes.filter((node) => node.type === 'note' && linked.has(node.id))}
      onAdd={(title) => {
        add.mutate(
          { node: { type: 'note', title, areas: project.areas }, to: project.id, rel: 'about' },
          { onError: failed(title) },
        );
      }}
    />
  );
}

/** In a project someone else shared: the notes that came with it. */
export function SharedProjectNotes({
  project,
  ownerUid,
  canAdd,
}: {
  project: BrainNode;
  ownerUid: string;
  canAdd: boolean;
}) {
  const shared = useSharedNodes();
  const add = useAddSharedNote();
  return (
    <NoteList
      project={project}
      notes={shared.data.filter(
        (node) => node.type === 'note' && node.sharedVia === project.id && node.ownerUid === ownerUid,
      )}
      {...(canAdd
        ? {
            onAdd: (title: string) => {
              add.mutate({ project, ownerUid, title }, { onError: failed(title) });
            },
          }
        : {})}
    />
  );
}
