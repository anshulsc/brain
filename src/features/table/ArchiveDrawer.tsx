import { useMemo, useState } from 'react';
import { ArchiveRestore, RotateCcw, Trash2, X } from 'lucide-react';

import { Button, IconButton } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Empty, ErrorState, SkeletonRows } from '@/components/ui/Feedback';
import { useNodes } from '@/core/data/queries';
import { bulkArchive, useArchiveNode, useHardDeleteNode } from '@/core/data/mutations';
import { toastError, toastUndo } from '@/core/state/toast';
import type { BrainNode } from '@/types/node';

export default function ArchiveDrawer({ onClose }: { onClose: () => void }) {
  const nodes = useNodes({ includeArchived: true });
  const restore = useArchiveNode();
  const hardDelete = useHardDeleteNode();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<BrainNode | null>(null);
  const [typedTitle, setTypedTitle] = useState('');
  const archived = useMemo(() => nodes.data.filter((node) => node.archived), [nodes.data]);

  const toggle = (id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const restoreNodes = async (items: readonly BrainNode[], message: string) => {
    setBusy(true);
    try {
      await bulkArchive(items.map((node) => node.id), false);
      setSelected(new Set());
      toastUndo(message, () => {
        bulkArchive(items.map((node) => node.id), true).catch(() => {
          toastError('Could not undo the restore');
        });
      });
    } catch {
      toastError('Could not restore from the archive');
    } finally {
      setBusy(false);
    }
  };

  const restoreOne = (node: BrainNode) => {
    restore.mutate({ id: node.id, archived: false }, {
      onSuccess: () => {
        toastUndo(`Restored ${node.title}`, () => {
          restore.mutate({ id: node.id, archived: true }, {
            onError: () => { toastError('Could not undo the restore'); },
          });
        });
      },
      onError: () => { toastError(`Could not restore ${node.title}`); },
    });
  };

  const confirmDelete = async () => {
    if (!deleteTarget || typedTitle !== deleteTarget.title) return;
    try {
      await hardDelete.mutateAsync(deleteTarget.id);
      setDeleteTarget(null);
      setTypedTitle('');
    } catch {
      toastError('Could not permanently delete that node');
    }
  };

  const selectedArchived = archived.filter((node) => selected.has(node.id));

  return (
    <Dialog
      open
      variant="panel"
      title={`Archive · ${String(archived.length)}`}
      onClose={onClose}
      headerExtra={
        <IconButton label="Close archive" size="sm" onClick={onClose}>
          <X size={15} strokeWidth={1.5} />
        </IconButton>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-xs text-ink-faint">
          Restored nodes return to the Library. Permanent deletion also removes their edges and cannot be undone.
        </p>
        {selectedArchived.length > 0 && (
          <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border border-hair bg-raised p-2">
            <span className="text-xs text-ink-hi tnum">{selectedArchived.length} selected</span>
            <Button
              size="sm"
              variant="accent"
              disabled={busy}
              onClick={() => { void restoreNodes(selectedArchived, `Restored ${String(selectedArchived.length)} nodes`); }}
            >
              <ArchiveRestore size={12} /> Restore selected
            </Button>
          </div>
        )}
        {nodes.error ? (
          <ErrorState message={nodes.error.message} />
        ) : !nodes.hydrated ? (
          <SkeletonRows rows={8} />
        ) : archived.length === 0 ? (
          <Empty icon={<ArchiveRestore strokeWidth={1.5} />} title="The archive is empty." />
        ) : (
          <ul className="flex flex-col divide-y divide-hair border-y border-hair">
            {archived.map((node) => (
              <li key={node.id} className="flex items-center gap-3 py-3">
                <input
                  type="checkbox"
                  checked={selected.has(node.id)}
                  onChange={() => { toggle(node.id); }}
                  aria-label={`Select ${node.title}`}
                  className="size-4 accent-accent"
                />
                <div className="min-w-0 grow">
                  <p className="truncate text-sm text-ink-hi">{node.title}</p>
                  <p className="truncate text-2xs text-ink-faint">
                    {node.type.replace(/_/g, ' ')}{node.status ? ` · ${node.status.replace(/_/g, ' ')}` : ''}
                  </p>
                </div>
                <IconButton label={`Restore ${node.title}`} size="sm" onClick={() => { restoreOne(node); }}>
                  <RotateCcw size={13} strokeWidth={1.5} />
                </IconButton>
                <IconButton
                  label={`Permanently delete ${node.title}`}
                  size="sm"
                  className="text-negative"
                  onClick={() => { setDeleteTarget(node); setTypedTitle(''); }}
                >
                  <Trash2 size={13} strokeWidth={1.5} />
                </IconButton>
              </li>
            ))}
          </ul>
        )}

        {deleteTarget && (
          <section className="flex flex-col gap-3 border border-negative/40 bg-negative/5 p-4" aria-label="Confirm permanent deletion">
            <h3 className="text-sm text-ink-hi">Permanently delete “{deleteTarget.title}”?</h3>
            <p className="text-xs text-ink">Type its full title to confirm. This cannot be undone.</p>
            <input
              value={typedTitle}
              onChange={(event) => { setTypedTitle(event.target.value); }}
              aria-label={`Type ${deleteTarget.title} to confirm deletion`}
              className="h-9 border border-hair bg-inset px-2.5 text-sm text-ink-hi outline-none focus:border-negative"
              autoComplete="off"
              data-autofocus
            />
            <div className="flex gap-2">
              <Button
                variant="danger"
                size="sm"
                disabled={typedTitle !== deleteTarget.title || hardDelete.isPending}
                onClick={() => { void confirmDelete(); }}
              >
                {hardDelete.isPending ? 'Deleting…' : 'Permanently delete'}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => { setDeleteTarget(null); setTypedTitle(''); }}>Cancel</Button>
            </div>
          </section>
        )}
      </div>
    </Dialog>
  );
}
