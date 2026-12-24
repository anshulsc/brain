import { useSyncExternalStore } from 'react';

import { cx } from '@/core/utils/cx';
import type { MenuApi } from './WikilinkEditor';

export function WikilinkEditorPopover({ api }: { api: MenuApi }) {
  const state = useSyncExternalStore(api.subscribe, api.getSnapshot, api.getSnapshot);
  if (!state) return null;
  return (
    <ul
      role="listbox"
      aria-label="Link to a Brain node"
      className="glass absolute left-8 top-12 z-40 max-h-64 w-80 overflow-y-auto rounded-sm border border-soft bg-base p-1 shadow-(--shadow-overlay)"
    >
      {state.candidates.map((target, index) => (
        <li key={target.id} role="option" aria-selected={index === state.activeIndex}>
          <button
            type="button"
            onMouseDown={(event) => {
              event.preventDefault();
              api.choose(target.title);
            }}
            className={cx(
              'flex w-full items-center justify-between gap-3 rounded-xs px-2.5 py-2 text-left',
              index === state.activeIndex
                ? 'bg-raised text-ink-hi'
                : 'text-ink hover:bg-raised/60',
            )}
          >
            <span className="truncate text-xs">{target.title}</span>
            <span className="shrink-0 font-mono text-2xs uppercase text-ink-faint">
              {target.type}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
