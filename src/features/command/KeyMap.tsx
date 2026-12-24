import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';

import { Dialog } from '@/components/ui/Dialog';
import { ShortcutCombo } from '@/components/ui/Chip';
import { KEY_GROUPS, KEYMAP_NOTE } from '@/core/utils/keymap';

/**
 * The `?` overlay — searchable and card-grouped in Orca's quiet monochrome style.
 * Renders `KEY_GROUPS` directly so documentation never drifts from real bindings.
 */
export function KeyMap({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  return (
    <Dialog open wide onClose={onClose} title="Keyboard shortcuts">
      <KeyMapBody />
    </Dialog>
  );
}

function KeyMapBody() {
  const [query, setQuery] = useState('');
  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return KEY_GROUPS;
    return KEY_GROUPS.map((group) => ({
      ...group,
      bindings: group.bindings.filter(
        (b) =>
          b.label.toLowerCase().includes(q) ||
          b.keys.some((k) => k.toLowerCase().includes(q)),
      ),
    })).filter((g) => g.bindings.length > 0);
  }, [query]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2 rounded-sm border border-hair bg-inset px-2.5 h-9 focus-within:border-soft">
        <Search size={13} className="shrink-0 text-ink-faint" aria-hidden />
        <input
          type="text"
          data-autofocus
          value={query}
          onChange={(e) => { setQuery(e.target.value); }}
          placeholder="Filter shortcuts…"
          aria-label="Filter keyboard shortcuts"
          className="min-w-0 flex-1 bg-transparent text-xs text-ink-hi placeholder:text-ink-faint focus:outline-none"
        />
      </div>

      {filteredGroups.length === 0 ? (
        <p className="py-6 text-center text-xs text-ink-faint">No matching shortcuts.</p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {filteredGroups.map((group) => (
            <section key={group.title} className="flex flex-col gap-1.5">
              <h3 className="px-0.5 text-2xs font-semibold uppercase tracking-wider text-ink-faint">
                {group.title}
              </h3>
              <ul className="divide-y divide-hair rounded-md border border-hair bg-inset/50">
                {group.bindings.map((b) => (
                  <li key={b.label} className="flex items-center justify-between gap-3 px-3 py-2">
                    <span className="truncate text-xs text-ink">{b.label}</span>
                    <ShortcutCombo keys={b.keys} compact />
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
      <p className="text-2xs text-ink-faint">{KEYMAP_NOTE}</p>
    </div>
  );
}
