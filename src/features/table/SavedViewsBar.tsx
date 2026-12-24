import { useState } from 'react';
import { Bookmark, Trash2, X } from 'lucide-react';

import { Button, IconButton } from '@/components/ui/Button';
import { Input } from '@/components/ui/Field';
import type { SavedView } from '@/core/data/config';
import { toastError } from '@/core/state/toast';

export default function SavedViewsBar({
  views,
  onApply,
  onSave,
  onDelete,
}: {
  views: readonly SavedView[];
  onApply: (view: SavedView) => void;
  onSave: (name: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const clean = name.trim();
    if (!clean) return;
    setBusy(true);
    try {
      await onSave(clean);
      setName('');
      setNaming(false);
    } catch {
      toastError('Could not save that view');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5" aria-label="Saved views">
      {views.map((view) => (
        <span key={view.id} className="group inline-flex items-center rounded-xs border border-hair bg-base">
          <button
            type="button"
            onClick={() => { onApply(view); }}
            className="h-7 max-w-44 truncate px-2.5 text-2xs text-ink transition-colors hover:bg-raised hover:text-ink-hi"
            title={`Apply ${view.name}`}
          >
            {view.name}
          </button>
          <IconButton
            label={`Delete saved view ${view.name}`}
            size="sm"
            className="size-6 opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
            onClick={() => { void onDelete(view.id).catch(() => { toastError('Could not delete that view'); }); }}
          >
            <Trash2 size={11} strokeWidth={1.5} />
          </IconButton>
        </span>
      ))}
      {naming ? (
        <form
          className="flex items-center gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <Input
            value={name}
            onChange={(event) => { setName(event.target.value); }}
            aria-label="Saved view name"
            placeholder="Name this view"
            className="h-7 w-40 text-2xs"
            maxLength={80}
            data-autofocus
          />
          <Button size="sm" type="submit" variant="accent" disabled={!name.trim() || busy}>Save</Button>
          <IconButton label="Cancel saved view" size="sm" onClick={() => { setNaming(false); setName(''); }}>
            <X size={12} />
          </IconButton>
        </form>
      ) : (
        <Button size="sm" variant="ghost" onClick={() => { setNaming(true); }}>
          <Bookmark size={12} strokeWidth={1.5} /> Save view
        </Button>
      )}
    </div>
  );
}
