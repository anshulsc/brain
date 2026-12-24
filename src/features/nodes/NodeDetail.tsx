import { useState } from 'react';
import { Archive, ArchiveRestore, Maximize2, Minimize2, Trash2, Users, X } from 'lucide-react';

import { Dialog } from '@/components/ui/Dialog';
import { Button, IconButton } from '@/components/ui/Button';
import { Input } from '@/components/ui/Field';
import { Empty, ErrorState, Skeleton } from '@/components/ui/Feedback';
import { NodeView } from './NodeView';
import { NodeEditor } from './NodeEditor';
import { ShareDialog } from '@/features/sharing/ShareDialog';
import { me } from '@/core/data/firebase';
import { foreignOwner } from '@/core/data/firestore';
import { isShareable, roleOf } from '@/core/domain/sharing';
import { useEdges, useEvents, useMembers, useNode, useNodes } from '@/core/data/queries';
import { eventWindowStart } from '@/core/domain/events';
import { useArchiveNode, useHardDeleteNode } from '@/core/data/mutations';
import { downloadExport } from '@/core/data/export';
import { haptic, toastError, toastUndo } from '@/core/state/toast';
import { TYPE_META } from '@/core/domain/nodeMeta';
import { useUi } from '@/core/state/ui';
import { useIsDesktop } from '@/hooks/useIsDesktop';

/**
 * The detail surface. A right panel on desktop, a full-height sheet on mobile
 * (DESIGN.md §6), mounted once at the shell so any row, chip or graph node in
 * the app opens it with a single `openNode(id)`.
 */
export function NodeDetailHost() {
  const openNodeId = useUi((s) => s.openNodeId);
  const openInEdit = useUi((s) => s.openInEdit);

  if (!openNodeId) return null;
  // Keyed on the id: opening a second node from an edge chip remounts the panel
  // rather than leaving the previous node's edit mode and draft behind.
  return <Panel key={openNodeId} nodeId={openNodeId} startInEdit={openInEdit} />;
}

function Panel({ nodeId, startInEdit }: { nodeId: string; startInEdit: boolean }) {
  const closeNode = useUi((s) => s.closeNode);
  const desktop = useIsDesktop();

  const node = useNode(nodeId);
  // Both lists are already open elsewhere in the app; subscribing here reuses
  // the same cache entry rather than opening a second listener.
  const edges = useEdges();
  const allNodes = useNodes();
  const events = useEvents({ since: eventWindowStart() });

  // Someone else's node, shared with this account (ADR 0007): what it may do
  // here is its role, and everything that belongs to the owner alone is hidden.
  const ownerUid = foreignOwner(nodeId);
  const members = useMembers();
  const access = !ownerUid ? 'own' : node.data && roleOf(node.data, me().uid) === 'edit' ? 'edit' : 'view';

  const [editing, setEditing] = useState(startInEdit && !ownerUid);
  const [expanded, setExpanded] = useState(startInEdit && !ownerUid);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [sharing, setSharing] = useState(false);

  const openEditor = () => {
    setExpanded(true);
    setEditing(true);
  };

  const archive = useArchiveNode();
  const hardDelete = useHardDeleteNode();

  const doc = node.data;
  const title = doc ? TYPE_META[doc.type].label : 'Node';

  return (
    <Dialog
      open
      onClose={closeNode}
      title={title}
      variant={desktop ? 'inspector' : 'sheet'}
      wide={desktop && expanded}
      heading={
        doc ? (
          <div className="flex min-w-0 items-center gap-3">
            <span className="truncate text-2xs uppercase tracking-[0.14em] text-ink-lo">
              {title}
            </span>
            <div
              className={`glide relative items-center rounded-xs border border-hair p-0.5 ${access === 'view' ? 'hidden' : 'flex'}`}
              aria-label="Node editor mode"
            >
              <button
                type="button"
                aria-pressed={!editing}
                onClick={() => {
                  setEditing(false);
                }}
                className={`h-6 rounded-xs px-2 text-2xs ${!editing ? 'bg-raised text-ink-hi' : 'text-ink-faint hover:text-ink'}`}
              >
                Read
              </button>
              <button
                type="button"
                aria-pressed={editing}
                onClick={openEditor}
                className={`h-6 rounded-xs px-2 text-2xs ${editing ? 'bg-raised text-ink-hi' : 'text-ink-faint hover:text-ink'}`}
              >
                Edit
              </button>
            </div>
          </div>
        ) : undefined
      }
      headerExtra={
        doc && (
          <div className="flex items-center gap-1">
            {desktop && (
              <IconButton
                label={expanded ? 'Use compact inspector' : 'Expand node editor'}
                size="sm"
                onClick={() => {
                  setExpanded(!expanded);
                }}
              >
                {expanded ? (
                  <Minimize2 size={14} strokeWidth={1.5} />
                ) : (
                  <Maximize2 size={14} strokeWidth={1.5} />
                )}
              </IconButton>
            )}
            {access === 'own' && isShareable(doc.type) && (
              <IconButton
                label={doc.readers?.length ? `Shared with ${String(doc.readers.length)}` : 'Share'}
                size="sm"
                className={doc.readers?.length ? 'text-accent' : undefined}
                onClick={() => {
                  setSharing(true);
                }}
              >
                <Users size={14} strokeWidth={1.5} />
              </IconButton>
            )}
            {access === 'own' && (
            <IconButton
              label={doc.archived ? 'Restore' : 'Archive'}
              size="sm"
              onClick={() => {
                const next = !doc.archived;
                archive.mutate(
                  { id: doc.id, archived: next },
                  {
                    onSuccess: () => {
                      haptic();
                      toastUndo(next ? 'Archived' : 'Restored', () => {
                        archive.mutate({ id: doc.id, archived: !next });
                      });
                    },
                    onError: () => {
                      toastError('Could not archive');
                    },
                  },
                );
              }}
            >
              {doc.archived ? (
                <ArchiveRestore size={14} strokeWidth={1.5} />
              ) : (
                <Archive size={14} strokeWidth={1.5} />
              )}
            </IconButton>
            )}
            {access === 'own' && (
            <IconButton
              label="Delete permanently"
              size="sm"
              className="hover:text-negative"
              onClick={() => {
                setConfirmingDelete(true);
              }}
            >
              <Trash2 size={14} strokeWidth={1.5} />
            </IconButton>
            )}
            <IconButton label="Close" size="sm" onClick={closeNode}>
              <X size={15} strokeWidth={1.5} />
            </IconButton>
          </div>
        )
      }
    >
      {node.error ? (
        <ErrorState message={node.error.message} />
      ) : !node.hydrated ? (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-6 w-2/3" />
          <Skeleton className="h-3 w-1/3" />
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-3 w-5/6" />
        </div>
      ) : !doc ? (
        <Empty title={ownerUid ? 'That is no longer shared with you.' : 'That node is gone.'} />
      ) : confirmingDelete ? (
        <HardDeleteConfirm
          title={doc.title}
          onCancel={() => {
            setConfirmingDelete(false);
          }}
          onConfirm={() => {
            hardDelete.mutate(doc.id, {
              onSuccess: () => {
                closeNode();
              },
              onError: () => {
                toastError('Could not delete');
              },
            });
          }}
          pending={hardDelete.isPending}
        />
      ) : editing ? (
        <NodeEditor
          key={doc.id}
          node={doc}
          onDone={() => {
            setEditing(false);
          }}
        />
      ) : (
        <NodeView
          node={doc}
          edges={edges.data}
          nodes={allNodes.data}
          events={events.data}
          onEdit={openEditor}
          access={access}
          {...(ownerUid
            ? {
                owner: {
                  uid: ownerUid,
                  username:
                    members.data.find((member) => member.id === ownerUid)?.username ?? 'someone',
                },
              }
            : {})}
        />
      )}
      {sharing && doc && (
        <ShareDialog
          nodes={[doc]}
          onClose={() => {
            setSharing(false);
          }}
        />
      )}
    </Dialog>
  );
}

/**
 * Hard delete is the one irreversible action in the app, so it asks for the
 * title back and offers an export first (CLAUDE.md §Data — "anything that deletes
 * in bulk needs a confirmation and an export first"; one node is not bulk, but
 * the export is one click and there is no undo behind this button).
 */
function HardDeleteConfirm({
  title,
  onCancel,
  onConfirm,
  pending,
}: {
  title: string;
  onCancel: () => void;
  onConfirm: () => void;
  pending: boolean;
}) {
  const [typed, setTyped] = useState('');
  const matches = typed.trim() === title.trim();

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <h3 className="font-display text-lg text-ink-hi">Delete permanently?</h3>
        <p className="text-sm text-ink-lo prose-col">
          This removes the node and every edge touching it in one batch, and cannot be undone.
          Archiving keeps it out of every list without destroying anything.
        </p>
      </div>

      <label className="flex flex-col gap-1.5">
        <span className="text-2xs uppercase tracking-[0.14em] text-ink-lo">
          Type the title to confirm
        </span>
        <span className="text-xs text-ink-faint font-mono break-words">{title}</span>
        <Input
          value={typed}
          autoComplete="off"
          onChange={(e) => {
            setTyped(e.target.value);
          }}
        />
      </label>

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="danger" disabled={!matches || pending} onClick={onConfirm}>
          {pending ? 'Deleting…' : 'Delete forever'}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto"
          onClick={() => {
            downloadExport().catch(() => {
              toastError('Export failed');
            });
          }}
        >
          Export everything first
        </Button>
      </div>
    </div>
  );
}
