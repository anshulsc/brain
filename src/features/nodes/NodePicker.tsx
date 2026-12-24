import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';

import { Input } from '@/components/ui/Field';
import { AreaDot } from '@/components/ui/Chip';
import { TYPE_META } from '@/core/domain/nodeMeta';
import { cx } from '@/core/utils/cx';
import type { BrainNode } from '@/types/node';

/**
 * Search-and-pick over every node. Keyboard first: type, arrow, Enter. This is
 * the only way to make a link, so it has to be quicker than remembering an id.
 *
 * Matching is a plain substring scan over title, summary and tags rather than
 * Fuse — at 141 nodes (5,000 in the budget) the difference is unmeasurable, and
 * an exact prefix ranks first here, which fuzzy scoring tends to bury.
 */
export function NodePicker({
  nodes,
  exclude,
  onPick,
  placeholder = 'Search for a node…',
  autoFocus = false,
}: {
  nodes: BrainNode[];
  /** Ids already linked, plus the node itself — shown greyed, not hidden, so
   *  "why can't I find it" has an answer on screen. */
  exclude?: ReadonlySet<string>;
  onPick: (node: BrainNode) => void;
  placeholder?: string;
  autoFocus?: boolean;
}) {
  const [q, setQ] = useState('');
  const [cursor, setCursor] = useState(0);

  const results = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return nodes.slice(0, 8);
    const scored: { node: BrainNode; score: number }[] = [];
    for (const n of nodes) {
      const title = n.title.toLowerCase();
      let score = -1;
      if (title.startsWith(needle)) score = 0;
      else if (title.includes(needle)) score = 1;
      else if (n.tags.some((t) => t.toLowerCase().includes(needle))) score = 2;
      else if (n.summary?.toLowerCase().includes(needle)) score = 3;
      if (score >= 0) scored.push({ node: n, score });
    }
    scored.sort((a, b) => a.score - b.score || a.node.title.length - b.node.title.length);
    return scored.slice(0, 12).map((s) => s.node);
  }, [nodes, q]);

  const clamped = Math.min(cursor, Math.max(0, results.length - 1));

  return (
    <div className="flex flex-col gap-2">
      <div className="relative">
        <Search
          size={14}
          strokeWidth={1.5}
          aria-hidden
          className="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-faint pointer-events-none"
        />
        <Input
          value={q}
          // Autofocus is right here and nowhere else: the picker only mounts in
          // response to a click on "Link", and typing is the point of it.
          autoFocus={autoFocus}
          placeholder={placeholder}
          aria-label="Search nodes"
          className="pl-8"
          onChange={(e) => {
            setQ(e.target.value);
            setCursor(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setCursor((c) => Math.min(c + 1, results.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setCursor((c) => Math.max(c - 1, 0));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              const picked = results[clamped];
              if (picked && !exclude?.has(picked.id)) {
                onPick(picked);
                setQ('');
              }
            }
          }}
        />
      </div>

      <ul className="flex flex-col max-h-56 overflow-y-auto">
        {results.length === 0 && (
          <li className="text-2xs text-ink-faint py-2">Nothing matches that.</li>
        )}
        {results.map((n, i) => {
          const { icon: Icon } = TYPE_META[n.type];
          const disabled = exclude?.has(n.id) ?? false;
          return (
            <li key={n.id}>
              <button
                type="button"
                disabled={disabled}
                onMouseEnter={() => {
                  setCursor(i);
                }}
                onClick={() => {
                  onPick(n);
                  setQ('');
                }}
                className={cx(
                  'w-full flex items-center gap-2.5 min-h-8 px-2 -mx-2 rounded-xs text-left',
                  'transition-colors duration-(--duration-micro)',
                  disabled && 'opacity-35 cursor-not-allowed',
                  !disabled && i === clamped && 'bg-raised',
                )}
              >
                <Icon size={13} strokeWidth={1.5} className="shrink-0 text-ink-faint" aria-hidden />
                {n.areas[0] && <AreaDot area={n.areas[0]} size={5} />}
                <span className="truncate text-xs text-ink-hi grow">{n.title}</span>
                <span className="shrink-0 text-2xs text-ink-faint">
                  {disabled ? 'linked' : TYPE_META[n.type].label}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
