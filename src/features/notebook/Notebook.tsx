import { useEffect, useMemo, useState } from 'react';
import { BookOpen } from 'lucide-react';

import { Button } from '@/components/ui/Button';
import { NotebookShareDialog } from '@/features/sharing/NotebookShareDialog';
import { me } from '@/core/data/firebase';
import { notebookLinkForName, rememberNotebookLink } from '@/core/data/notebookSync';
import { useEdges, useNodes, useOwnedNotebooks, useSharedNotebooks } from '@/core/data/queries';
import { useCreateEdge, useCreateNode, useUpdateNode } from '@/core/data/mutations';
import { diffWikilinkEdges } from '@/core/domain/wikilinks';
import { useUi } from '@/core/state/ui';
import { haptic, toastError } from '@/core/state/toast';
import type { NotebookAdapter } from './adapter';
import { cloudNotebookAdapter } from './cloudAdapter';
import { EditorPane } from './EditorPane';
import { NoteList } from './NoteList';
import { useNotebook } from './useNotebook';
import { noteTitle, validateNote } from './markdown';
import './notebook.css';

export interface NotebookProps {
  /** Opens this note after the initial index load. Defaults to the most recently updated note. */
  initialNoteName?: string;
  /** Defaults to assistantBridge().notes; injectable for previews and tests. */
  adapter?: NotebookAdapter;
  className?: string;
  active?: boolean;
}

declare global {
  interface Window {
    brainNotebookFlush?: () => Promise<boolean>;
  }
}

export function Notebook({ initialNoteName, adapter, className, active = true }: NotebookProps) {
  const { data: nodes } = useNodes();
  const { data: edges } = useEdges();
  const createNode = useCreateNode();
  const updateNode = useUpdateNode();
  const createEdge = useCreateEdge();
  const syncedAdapter = useMemo(() => cloudNotebookAdapter(adapter), [adapter]);
  const {
    state,
    refresh,
    load,
    edit,
    setEditorError,
    flush,
    flushAll,
    open,
    create,
    remove,
    rename,
    exportNote,
    reveal,
  } = useNotebook(syncedAdapter, initialNoteName);
  const [showMobileList, setShowMobileList] = useState(false);
  const request = useUi((state) => state.notebookRequest);
  const clearRequest = useUi((state) => state.clearNotebookRequest);
  const [sharing, setSharing] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [, setShareVersion] = useState(0);
  const owned = useOwnedNotebooks();
  const incoming = useSharedNotebooks();
  const selectedName = state.selected;
  const selected = selectedName ? state.documents[selectedName] : undefined;
  const link = useMemo(
    () => selectedName ? notebookLinkForName(me().uid, selectedName) : null,
    [selectedName],
  );
  const cloud = link?.ownerUid === me().uid
    ? owned.data.find((notebook) => notebook.id === link.cloudId) ?? null
    : null;
  const incomingCloud = link
    ? incoming.data.find((notebook) => notebook.id === link.cloudId) ?? null
    : null;
  const readOnly = Boolean(
    link && link.ownerUid !== me().uid && !incomingCloud?.editors.includes(me().uid),
  );
  const publishedNode = useMemo(
    () =>
      nodes.find(
        (node) => node.type === 'note' && node.fields.localNotebookName === selectedName,
      ) ?? null,
    [nodes, selectedName],
  );

  useEffect(() => {
    window.brainNotebookFlush = flushAll;
    return () => {
      if (window.brainNotebookFlush === flushAll) delete window.brainNotebookFlush;
    };
  }, [flushAll]);

  useEffect(() => {
    const save = (event: KeyboardEvent) => {
      if (
        !active ||
        readOnly ||
        event.key.toLowerCase() !== 's' ||
        (!event.metaKey && !event.ctrlKey) ||
        !state.selected
      )
        return;
      event.preventDefault();
      void flush(state.selected);
    };
    window.addEventListener('keydown', save, true);
    return () => {
      window.removeEventListener('keydown', save, true);
    };
  }, [active, flush, readOnly, state.selected]);

  const openNote = (name: string) => {
    open(name);
    setShowMobileList(false);
  };

  const createNote = () => {
    create();
    setShowMobileList(false);
  };

  const publishToGraph = async () => {
    if (!selectedName || !selected || readOnly) return;
    const validationError = validateNote(selected.content);
    if (validationError) {
      toastError(validationError);
      return;
    }
    setPublishing(true);
    let graphId: string;
    let noteSynced = false;
    try {
      const content = selected.content;
      await flush(selectedName);
      if (publishedNode) {
        graphId = publishedNode.id;
        await updateNode.mutateAsync({
          id: graphId,
          type: publishedNode.type,
          expectedUpdatedAt: publishedNode.updatedAt,
          patch: {
            title: noteTitle(content, 'Untitled note'),
            body: content,
            fields: { ...publishedNode.fields, localNotebookName: selectedName },
          },
        });
      } else {
        graphId = await createNode.mutateAsync({
          type: 'note',
          title: noteTitle(content, 'Untitled note'),
          areas: ['learning'],
          tags: ['notebook'],
          body: content,
          fields: { localNotebookName: selectedName },
        });
      }
      noteSynced = true;
      const edgeDiff = diffWikilinkEdges(graphId, content, nodes, edges);
      await Promise.all(edgeDiff.toCreate.map((edge) => createEdge.mutateAsync(edge)));
      haptic();
    } catch {
      toastError(
        noteSynced
          ? 'The Graph note synced, but one or more wikilink edges could not sync.'
          : 'Could not publish this note to the Knowledge Graph.',
      );
    } finally {
      setPublishing(false);
    }
  };

  useEffect(() => {
    if (!request) return;
    void refresh().then(() => {
      open(request.name);
      clearRequest();
    });
  }, [clearRequest, open, refresh, request]);

  return (
    <div
      data-notebook-dirty={Object.values(state.documents).some(
        (document) => document.content !== document.savedContent,
      ) ? 'true' : 'false'}
      className={[
        'brain-notebook',
        selected && !showMobileList ? 'is-reading' : '',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <NoteList
        state={state}
        onOpen={openNote}
        onCreate={createNote}
        onRefresh={() => {
          void refresh();
        }}
        onReveal={() => {
          void reveal();
        }}
      />
      {selectedName && selected ? (
        <EditorPane
          key={selectedName}
          name={selectedName}
          document={selected}
          nodes={nodes}
          onShowNotes={() => {
            setShowMobileList(true);
          }}
          onChange={(content) => {
            edit(selectedName, content);
          }}
          onEditorError={(error) => {
            setEditorError(selectedName, error);
          }}
          onRetry={() => {
            void load(selectedName);
          }}
          onFlush={() => {
            void flush(selectedName);
          }}
          onRemove={() => remove(selectedName)}
          onRename={(nextName) => rename(selectedName, nextName)}
          onExport={(format) => exportNote(selectedName, format)}
          onPublish={
            readOnly
              ? undefined
              : () => {
                  void publishToGraph();
                }
          }
          published={publishedNode !== null}
          publishing={publishing}
          onShare={
            link && link.ownerUid !== me().uid
              ? undefined
              : () => {
                  if (link?.ownerUid === me().uid && !cloud && !owned.hydrated) return;
                  setSharing(true);
                }
          }
          shared={link !== null}
          readOnly={readOnly}
        />
      ) : (
        <main className="notebook-welcome">
          <BookOpen size={27} strokeWidth={1.25} aria-hidden />
          <p>A quiet place for thoughts that should last.</p>
          <span>Rendered when you want it. Plain Markdown underneath, always.</span>
          <Button variant="quiet" onClick={createNote}>
            Start a note
          </Button>
        </main>
      )}
      {sharing && selectedName && selected?.savedContent !== null && selected && (
        <NotebookShareDialog
          name={selectedName}
          content={selected.savedContent}
          notebook={cloud}
          onShared={(cloudId) => {
            rememberNotebookLink({
              accountUid: me().uid,
              cloudId,
              ownerUid: me().uid,
              localName: selectedName,
              revision: cloud?.revision ?? 1,
            });
            setShareVersion((version) => version + 1);
          }}
          onClose={() => {
            setSharing(false);
          }}
        />
      )}
    </div>
  );
}
