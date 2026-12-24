import { useState } from 'react';
import { Archive, Tag, Users, X } from 'lucide-react';

import { Button, IconButton } from '@/components/ui/Button';
import { AreaPicker } from '@/components/ui/Chip';
import { Input, Select } from '@/components/ui/Field';
import { ShareDialog } from '@/features/sharing/ShareDialog';
import { bulkArchive, bulkPatch } from '@/core/data/mutations';
import { isShareable } from '@/core/domain/sharing';
import { haptic, toastError, toastUndo } from '@/core/state/toast';
import { STATUS_BY_TYPE, type AreaId, type BrainNode, type NodeType } from '@/types/node';

/**
 * Bulk edit (memory/reports/delivery-history.md Phase 4). Appears only when something is selected, and
 * disappears the moment it is not — a permanently visible toolbar of dangerous
 * verbs is how bulk edits happen by accident.
 *
 * Every action here is undoable from the toast, because the whole point of a
 * bulk action is that it touches more rows than can be checked afterwards.
 * Archiving is the only destructive one offered, and it is soft.
 */
type Mode = 'area' | 'status' | 'tag' | null;

export function BulkBar({
  selection,
  type,
  onClear,
}: {
  selection: BrainNode[];
  /** The filtered type, when there is one — status needs its vocabulary. */
  type: NodeType | null;
  onClear: () => void;
}) {
  const [mode, setMode] = useState<Mode>(null);
  const [areas, setAreas] = useState<AreaId[]>([]);
  const [status, setStatus] = useState('');
  const [tag, setTag] = useState('');
  const [busy, setBusy] = useState(false);
  const [sharing, setSharing] = useState(false);

  if (selection.length === 0) return null;
  const n = selection.length;
  const noun = `${String(n)} ${n === 1 ? 'node' : 'nodes'}`;

  /** Snapshot before, apply, and hand the snapshot to the toast's Undo. */
  const run = async (
    label: string,
    apply: () => Promise<void>,
    revert: () => Promise<void>,
  ) => {
    setBusy(true);
    try {
      await apply();
      haptic();
      setMode(null);
      onClear();
      toastUndo(label, () => {
        revert().catch(() => { toastError('Could not undo that'); });
      });
    } catch {
      toastError(`Could not update ${noun}`);
    } finally {
      setBusy(false);
    }
  };

  const setAreasOnAll = () => {
    if (areas.length === 0) return;
    const before = selection.map((s) => ({ id: s.id, type: s.type, areas: s.areas }));
    void run(
      `Set areas on ${noun}`,
      () => bulkPatch(selection.map((s) => ({ id: s.id, patch: { areas } }))),
      () => bulkPatch(before.map((b) => ({ id: b.id, patch: { areas: b.areas } }))),
    );
  };

  const setStatusOnAll = () => {
    if (!status) return;
    const before = selection.map((s) => ({ id: s.id, status: s.status }));
    void run(
      `Set status on ${noun}`,
      () => bulkPatch(selection.map((s) => ({ id: s.id, patch: { status } }))),
      () =>
        bulkPatch(
          before.map((b) => ({ id: b.id, patch: b.status ? { status: b.status } : { status: '' } })),
        ),
    );
  };

  const addTagToAll = () => {
    const clean = tag.trim().toLowerCase();
    if (!clean) return;
    const before = selection.map((s) => ({ id: s.id, tags: s.tags }));
    void run(
      `Tagged ${noun} #${clean}`,
      () =>
        bulkPatch(
          selection.map((s) => ({
            id: s.id,
            patch: { tags: s.tags.includes(clean) ? s.tags : [...s.tags, clean] },
          })),
        ),
      () => bulkPatch(before.map((b) => ({ id: b.id, patch: { tags: b.tags } }))),
    );
  };

  const archiveAll = () => {
    const ids = selection.map((s) => s.id);
    void run(
      `Archived ${noun}`,
      () => bulkArchive(ids, true),
      () => bulkArchive(ids, false),
    );
  };

  const statuses = type ? STATUS_BY_TYPE[type] : [];

  return (
    <div className="sticky bottom-0 z-20 -mx-6 md:mx-0 px-6 md:px-4 py-3 bg-base/95 backdrop-blur-sm border-t border-hair flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-ink-hi tnum">{noun} selected</span>

        <div className="flex flex-wrap items-center gap-1.5 ml-auto">
          <Button size="sm" onClick={() => { setMode(mode === 'area' ? null : 'area'); }}>
            Set area
          </Button>
          {statuses.length > 0 && (
            <Button size="sm" onClick={() => { setMode(mode === 'status' ? null : 'status'); }}>
              Set status
            </Button>
          )}
          <Button size="sm" onClick={() => { setMode(mode === 'tag' ? null : 'tag'); }}>
            <Tag size={11} strokeWidth={1.5} />
            Add tag
          </Button>
          {selection.every((node) => isShareable(node.type)) && (
            <Button size="sm" onClick={() => { setSharing(true); }}>
              <Users size={11} strokeWidth={1.5} />
              Share
            </Button>
          )}
          <Button size="sm" variant="danger" disabled={busy} onClick={archiveAll}>
            <Archive size={11} strokeWidth={1.5} />
            Archive
          </Button>
          <IconButton label="Clear selection" size="sm" onClick={onClear}>
            <X size={13} strokeWidth={1.5} />
          </IconButton>
        </div>
      </div>

      {mode === 'area' && (
        <div className="flex flex-wrap items-center gap-3">
          <AreaPicker value={areas} onChange={setAreas} />
          <Button size="sm" variant="accent" disabled={areas.length === 0 || busy} onClick={setAreasOnAll}>
            Replace areas on {noun}
          </Button>
        </div>
      )}

      {mode === 'status' && (
        <div className="flex items-center gap-2 max-w-sm">
          <Select
            options={statuses}
            placeholder="—"
            value={status}
            aria-label="Status"
            className="h-8"
            onChange={(e) => { setStatus(e.target.value); }}
          />
          <Button size="sm" variant="accent" disabled={!status || busy} onClick={setStatusOnAll}>
            Apply
          </Button>
        </div>
      )}

      {mode === 'tag' && (
        <div className="flex items-center gap-2 max-w-sm">
          <Input
            value={tag}
            placeholder="tag-name"
            aria-label="Tag to add"
            className="h-8"
            onChange={(e) => { setTag(e.target.value); }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addTagToAll();
              }
            }}
          />
          <Button size="sm" variant="accent" disabled={!tag.trim() || busy} onClick={addTagToAll}>
            Add
          </Button>
        </div>
      )}

      {sharing && (
        <ShareDialog
          nodes={selection}
          onClose={() => {
            setSharing(false);
          }}
        />
      )}
    </div>
  );
}
