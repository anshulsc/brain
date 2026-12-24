import { useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';

import { useNodes } from '@/core/data/queries';
import { GardenIcon } from '@/components/icons/NavIcons';
import { Empty, ErrorState, Skeleton } from '@/components/ui/Feedback';
import { ToggleChip } from '@/components/ui/Chip';
import { Button } from '@/components/ui/Button';
import { PaneErrorBoundary } from '@/components/ui/PaneErrorBoundary';
import { GardenCanvas } from '@/features/garden/GardenCanvas';
import { buildGarden } from '@/core/domain/garden';
import { AREA_LABEL } from '@/core/domain/areas';
import { TYPE_META, TYPE_ORDER } from '@/core/domain/nodeMeta';
import { formatDate } from '@/core/utils/dates';
import { openNewNode, openNode } from '@/core/state/ui';
import type { NodeType } from '@/types/node';

/**
 * The garden. The same nodes as the graph, on the ground and in time.
 *
 * The graph answers "what is this connected to". This answers the two
 * questions a graph cannot: *how much is here*, and *when did it arrive*. One
 * tree per life area, sized by what has been put into it, each node hanging
 * from a tip whose position on the branch is its age — so a glance says which
 * part of a life has been watered and which is a sprig, and the scrubber
 * replays how it got that way.
 *
 * Filters dim rather than remove, and nothing is ever regrown to match them: a
 * garden whose trees rearrange themselves under a filter is not a place, and
 * the entire value of drawing it this way is that it is the same place every
 * time it is opened.
 */
const prefersStill = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export default function Garden() {
  const nodes = useNodes();

  const [types, setTypes] = useState<NodeType[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const model = useMemo(() => buildGarden(nodes.data), [nodes.data]);

  // `null` means "now". Storing the timestamp instead would strand a scrubber
  // parked at the end one day in the past the moment anything new is captured.
  // `-Infinity` is bare ground: the state the growth animation starts from.
  const [scrub, setScrub] = useState<number | null>(() => (prefersStill() ? null : -Infinity));
  /** Non-null while replaying, holding the date the replay started from. */
  const [replay, setReplay] = useState<{ from: number } | null>(null);
  const grown = useRef(false);

  const counts = useMemo(() => {
    const byType = new Map<NodeType, number>();
    const byTag = new Map<string, number>();
    for (const n of nodes.data) {
      byType.set(n.type, (byType.get(n.type) ?? 0) + 1);
      for (const t of n.tags) byTag.set(t, (byTag.get(t) ?? 0) + 1);
    }
    const top = [...byTag.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 16);
    return { byType, topTags: top };
  }, [nodes.data]);

  /** Empty means no dimming at all — the whole garden at full strength. */
  const lit = useMemo(() => {
    if (types.length === 0 && tags.length === 0) return new Set<string>();
    const set = new Set<string>();
    for (const n of nodes.data) {
      if (types.length && !types.includes(n.type)) continue;
      if (tags.length && !n.tags.some((t) => tags.includes(t))) continue;
      set.add(n.id);
    }
    return set;
  }, [nodes.data, types, tags]);

  const selected = useMemo(() => {
    if (!selectedId) return null;
    return nodes.data.find((n) => n.id === selectedId) ?? null;
  }, [selectedId, nodes.data]);

  /* ── Time ─────────────────────────────────────────────────────────────
     One number, `cut`, and everything dated later is simply not painted.
     Replaying sweeps it; dragging sets it; both go through the same state. */

  const { from, to } = model.range;
  const cut = scrub ?? to;
  const atNow = scrub === null;
  const playing = replay !== null;

  // Grow once when the data first lands, then never again on its own. Same
  // shape of motion as the graph settling: one pass that ends (DESIGN.md §5),
  // not an idle animation to sit and watch.
  useEffect(() => {
    if (!nodes.hydrated || grown.current || model.total === 0) return;
    grown.current = true;
    // Reduced motion started at "now" and stays there — the layout is
    // identical, it simply arrives already grown.
    if (prefersStill()) return;
    const start = performance.now();
    let raf = 0;
    const step = () => {
      const t = Math.min(1, (performance.now() - start) / 1100);
      // Ease out: the last months of a life should not flash past.
      setScrub(t >= 1 ? null : from + (to - from) * (1 - (1 - t) ** 3));
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
    };
  }, [nodes.hydrated, model.total, from, to]);

  useEffect(() => {
    if (!replay) return;
    const start = performance.now();
    let raf = 0;
    const step = () => {
      const elapsed = (performance.now() - start) / 5200;
      const next = replay.from + (to - replay.from) * elapsed;
      if (next >= to) {
        setScrub(null);
        setReplay(null);
        return;
      }
      setScrub(next);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
    };
  }, [replay, to]);

  if (nodes.error) {
    return (
      <div className="px-6 md:px-10 py-10">
        <ErrorState message={nodes.error.message} />
      </div>
    );
  }

  const position = to > from ? Math.max(0, Math.min(1, (cut - from) / (to - from))) : 1;

  return (
    <div className="flex flex-col h-dvh md:h-screen">
      <header className="shrink-0 flex flex-col gap-3 px-4 md:px-6 pt-4 pb-3 border-b border-hair">
        <div className="flex items-baseline gap-3 flex-wrap">
          <h1 className="font-display text-lg leading-none">Garden</h1>
          <p className="text-2xs text-ink-faint tnum">
            {model.total} planted · {model.plots.length} area
            {model.plots.length === 1 ? '' : 's'}
          </p>
          <span className="ml-auto text-2xs text-ink-faint hidden md:block">
            {selected
              ? 'double-click to open · click empty ground to clear'
              : 'oldest near the trunk, newest on the twigs'}
          </span>
        </div>

        {/* Types and tags only. Area needs no filter here — an area *is* a
            tree, and the way to look at one is to look at it. */}
        <div className="flex gap-1.5 overflow-x-auto pb-1 -mb-1">
          {TYPE_ORDER.filter((t) => counts.byType.has(t)).map((t) => (
            <ToggleChip
              key={t}
              on={types.includes(t)}
              count={counts.byType.get(t) ?? 0}
              onClick={() => {
                setTypes((cur) => (cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t]));
              }}
            >
              {TYPE_META[t].plural}
            </ToggleChip>
          ))}
        </div>

        {counts.topTags.length > 0 && (
          <div className="flex gap-1.5 overflow-x-auto pb-1 -mb-1">
            {counts.topTags.map(([tag, n]) => (
              <ToggleChip
                key={tag}
                on={tags.includes(tag)}
                count={n}
                onClick={() => {
                  setTags((cur) =>
                    cur.includes(tag) ? cur.filter((x) => x !== tag) : [...cur, tag],
                  );
                }}
              >
                #{tag}
              </ToggleChip>
            ))}
          </div>
        )}
      </header>

      <div className="relative grow min-h-0">
        {!nodes.hydrated ? (
          <div className="absolute inset-0 grid place-items-center">
            <Skeleton className="size-40 rounded-full" />
          </div>
        ) : model.total === 0 ? (
          <Empty icon={<GardenIcon />} title="Nothing planted yet." action={<Button size="sm" onClick={() => { openNewNode('idea'); }}>Plant an idea</Button>} />
        ) : (
          <PaneErrorBoundary title="Garden canvas">
            <GardenCanvas
              model={model}
              lit={lit}
              cut={cut}
              selectedId={selectedId}
              onSelect={setSelectedId}
              onOpen={openNode}
            />
          </PaneErrorBoundary>
        )}

        {selected && (
          <div className="glass absolute right-3 top-3 w-[min(300px,calc(100%-24px))] rounded-xs border border-hair bg-base/95 backdrop-blur-sm p-3 flex flex-col gap-2">
            <p className="text-sm text-ink-hi">{selected.title}</p>
            <p className="text-2xs text-ink-faint">
              {TYPE_META[selected.type].label}
              {selected.areas[0] ? ` · ${AREA_LABEL[selected.areas[0]]}` : ''} · planted{' '}
              {formatDate(selected.createdAt)}
            </p>
            <button
              type="button"
              onClick={() => {
                openNode(selected.id);
              }}
              className="self-start text-2xs text-accent hover:underline underline-offset-4"
            >
              Open it →
            </button>
          </div>
        )}
      </div>

      {/* The scrubber. The graph's missing time slider, except that here it
          does not dissolve nodes out of range — it un-grows the wood with
          them, which is the only version of this that is not a lie. */}
      {model.total > 0 && (
        <div className="shrink-0 flex items-center gap-3 px-4 md:px-6 h-12 border-t border-hair">
          <Button
            variant="ghost"
            size="sm"
            aria-label={playing ? 'Stop' : 'Replay how it grew'}
            onClick={() => {
              // Replaying from the end means replaying the whole thing.
              setReplay((r) => (r ? null : { from: atNow ? from : cut }));
            }}
          >
            {playing ? <Pause size={13} strokeWidth={1.5} /> : <Play size={13} strokeWidth={1.5} />}
          </Button>
          <input
            type="range"
            min={0}
            max={1000}
            value={Math.round(position * 1000)}
            aria-label="Show the garden as it was"
            className="grow h-1"
            // Tailwind's `accent-*` cannot take a custom property here, and the
            // untinted default is the browser's blue — not Brain's accent
            // (DESIGN.md §2).
            style={{ accentColor: 'var(--color-accent)' }}
            onChange={(e) => {
              setReplay(null);
              const value = Number(e.target.value);
              setScrub(value >= 1000 ? null : from + ((to - from) * value) / 1000);
            }}
          />
          <span className="font-mono text-2xs text-ink-lo tnum w-24 text-right shrink-0">
            {atNow ? 'now' : formatDate(cut)}
          </span>
        </div>
      )}
    </div>
  );
}
