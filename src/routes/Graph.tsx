import { useMemo, useState } from 'react';
import { Unlink } from 'lucide-react';

import { useEdges, useMembers, useNodes, useSharedNodes } from '@/core/data/queries';
import { registerForeignNode } from '@/core/data/firestore';
import { GraphIcon } from '@/components/icons/NavIcons';
import { Empty, ErrorState, Skeleton } from '@/components/ui/Feedback';
import { ToggleChip } from '@/components/ui/Chip';
import { IconButton } from '@/components/ui/Button';
import { PaneErrorBoundary } from '@/components/ui/PaneErrorBoundary';
import { ForceGraph } from '@/features/graph/ForceGraph';
import { buildGraph, sharingEdges, type GraphSourceNode } from '@/core/domain/graph';
import { AREA_LABEL } from '@/core/domain/areas';
import { TYPE_META, TYPE_ORDER } from '@/core/domain/nodeMeta';
import { openNode } from '@/core/state/ui';
import { cx } from '@/core/utils/cx';
import { AREA_IDS, type AreaId, type NodeType } from '@/types/node';

/**
 * The graph is a navigation surface, not a picture (CLAUDE.md §Code and UI). So: click
 * to select and dim everything else, double-click to open the node, drag to
 * move it, scroll to zoom, and the filters are live.
 *
 * The orphan drawer is the other half. A second brain fails quietly by
 * accumulating disconnected notes, and the only way that gets fixed is if the
 * disconnected ones are visible; they are listed here, worst first.
 */
export default function Graph() {
  const nodes = useNodes();
  const edges = useEdges();
  const shared = useSharedNodes();
  const members = useMembers();
  const allNodes = useMemo<GraphSourceNode[]>(
    () => [...nodes.data, ...shared.data],
    [nodes.data, shared.data],
  );

  const [areas, setAreas] = useState<AreaId[]>([]);
  const [types, setTypes] = useState<NodeType[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showOrphans, setShowOrphans] = useState(false);

  const visible = useMemo(() => {
    return allNodes.filter((n) => {
      if (areas.length && !n.areas.some((a) => areas.includes(a))) return false;
      if (types.length && !types.includes(n.type)) return false;
      return true;
    });
  }, [allNodes, areas, types]);

  // The model is rebuilt only when the filtered set actually changes — the
  // simulation restarts on a new model, so an unnecessary rebuild is a visible
  // jolt, not just wasted work.
  const graphEdges = useMemo(
    () => [...edges.data, ...sharingEdges(shared.data)],
    [edges.data, shared.data],
  );
  const model = useMemo(() => buildGraph(visible, graphEdges), [visible, graphEdges]);

  /** Selecting a node lights it and its neighbours; everything else drops to
   *  15% (DESIGN.md §8). Nothing selected means no dimming at all. */
  const highlight = useMemo(() => {
    if (!selectedId) return new Set<string>();
    const set = new Set<string>([selectedId]);
    for (const id of model.neighbours.get(selectedId) ?? []) set.add(id);
    return set;
  }, [selectedId, model]);

  const counts = useMemo(() => {
    const byType = new Map<NodeType, number>();
    const byArea = new Map<AreaId, number>();
    for (const n of allNodes) {
      byType.set(n.type, (byType.get(n.type) ?? 0) + 1);
      for (const a of n.areas) byArea.set(a, (byArea.get(a) ?? 0) + 1);
    }
    return { byType, byArea };
  }, [allNodes]);

  const selected = selectedId ? model.nodes.find((n) => n.id === selectedId) : null;
  const openGraphNode = (id: string) => {
    const node = model.nodes.find((candidate) => candidate.id === id);
    if (node?.ownerUid && node.documentId) {
      registerForeignNode(node.ownerUid, node.documentId);
      openNode(node.documentId);
      return;
    }
    openNode(id);
  };

  const ownerName = selected?.ownerUid
    ? members.data.find((member) => member.id === selected.ownerUid)?.username
    : undefined;
  const error = nodes.error ?? edges.error ?? shared.error;
  if (error) {
    return (
      <div className="px-6 md:px-10 py-10">
        <ErrorState message={error.message} />
      </div>
    );
  }

  return (
    <div className="flex flex-col h-dvh md:h-screen">
      <header className="shrink-0 flex flex-col gap-3 px-4 md:px-6 pt-4 pb-3 border-b border-hair">
        <div className="flex items-baseline gap-3 flex-wrap">
          <h1 className="font-display text-lg leading-none">Graph</h1>
          <p className="text-2xs text-ink-faint tnum">
            {model.nodes.length} nodes · {model.edges.length} edges
            {model.orphans.length > 0 && ` · ${String(model.orphans.length)} unconnected`}
          </p>
          <span className="ml-auto text-2xs text-ink-faint hidden md:block">
            {selected ? 'double-click to open · click empty space to clear' : 'click a node to focus it'}
          </span>
        </div>

        <div className="flex gap-1.5 overflow-x-auto pb-1 -mb-1">
          {AREA_IDS.filter((a) => counts.byArea.has(a)).map((a) => (
            <ToggleChip
              key={a}
              on={areas.includes(a)}
              dot={a}
              count={counts.byArea.get(a) ?? 0}
              onClick={() => {
                setAreas((cur) => (cur.includes(a) ? cur.filter((x) => x !== a) : [...cur, a]));
              }}
            >
              {AREA_LABEL[a]}
            </ToggleChip>
          ))}
        </div>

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

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-2xs text-ink-faint" aria-label="Graph sharing legend">
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-full bg-warning" aria-hidden /> Shared by me
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-full bg-accent" aria-hidden /> Shared with me
          </span>
        </div>
      </header>

      <div className="relative grow min-h-0">
        {!nodes.hydrated || !edges.hydrated || !shared.hydrated ? (
          <div className="absolute inset-0 grid place-items-center">
            <Skeleton className="size-40 rounded-full" />
          </div>
        ) : model.nodes.length === 0 ? (
          <Empty icon={<GraphIcon />} title="Nothing matches those filters." />
        ) : (
          <PaneErrorBoundary title="Knowledge graph">
            <ForceGraph
              model={model}
              highlight={highlight}
              selectedId={selectedId}
              onSelect={setSelectedId}
              onOpen={openGraphNode}
            />
          </PaneErrorBoundary>
        )}

        {selected && (
          <div className="glass absolute right-3 top-3 w-[min(300px,calc(100%-24px))] rounded-xs border border-hair bg-base/95 backdrop-blur-sm p-3 flex flex-col gap-2">
            <p className="text-sm text-ink-hi">{selected.title}</p>
            <p className="text-2xs text-ink-faint">
              {TYPE_META[selected.type].label} ·{' '}
              {selected.degree === 0
                ? 'not connected to anything'
                : `${String(selected.degree)} connection${selected.degree === 1 ? '' : 's'}`}
            </p>
            {selected.sharing && (
              <p className="text-2xs text-ink-lo">
                {selected.sharing === 'incoming'
                  ? `Shared with you${ownerName ? ` by ${ownerName}` : ''}`
                  : `Shared by you with ${String(selected.shareCount ?? 0)} ${selected.shareCount === 1 ? 'person' : 'people'}`}
              </p>
            )}
            <button
              type="button"
              onClick={() => { openGraphNode(selected.id); }}
              className="self-start text-2xs text-accent hover:underline underline-offset-4"
            >
              Open it →
            </button>
          </div>
        )}

        {model.orphans.length > 0 && (
          <div
            className={cx(
              'glass absolute left-3 bottom-3 rounded-xs border border-hair bg-base/95 backdrop-blur-sm',
              'flex flex-col max-w-[min(320px,calc(100%-24px))]',
            )}
          >
            <div className="flex items-center gap-2 px-3 h-9">
              <Unlink size={12} strokeWidth={1.5} aria-hidden className="text-ink-faint shrink-0" />
              <button
                type="button"
                onClick={() => { setShowOrphans((v) => !v); }}
                aria-expanded={showOrphans}
                className="text-2xs text-ink-lo hover:text-ink-hi transition-colors duration-(--duration-micro)"
              >
                {model.orphans.length} unconnected
              </button>
              {showOrphans && (
                <IconButton
                  label="Hide"
                  size="sm"
                  className="ml-auto"
                  onClick={() => { setShowOrphans(false); }}
                >
                  ×
                </IconButton>
              )}
            </div>
            {showOrphans && (
              <ul className="flex flex-col max-h-56 overflow-y-auto border-t border-hair px-3 py-1.5">
                {model.orphans.map((o) => (
                  <li key={o.id}>
                    <button
                      type="button"
                      onClick={() => { openGraphNode(o.id); }}
                      className="w-full truncate py-1 text-left text-xs text-ink hover:text-accent transition-colors duration-(--duration-micro)"
                    >
                      {o.title}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
