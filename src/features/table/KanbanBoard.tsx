import { useMemo, useState } from 'react';
import { GripVertical } from 'lucide-react';

import { useUpdateNode, type NodePatch } from '@/core/data/mutations';
import type { BoardGroup } from '@/core/data/config';
import { openNode } from '@/core/state/ui';
import { toastError, toastUndo } from '@/core/state/toast';
import { AREA_IDS, STATUS_BY_TYPE, type AreaId, type BrainNode, type Priority } from '@/types/node';

interface Column {
  id: string;
  label: string;
}

interface Override {
  group: BoardGroup;
  value: string;
  node: BrainNode;
}

const NONE = '__none';

function valueFor(node: BrainNode, group: BoardGroup): string {
  if (group === 'area') return node.areas[0] ?? NONE;
  if (group === 'priority') return node.priority ?? NONE;
  return node.status ?? NONE;
}

function builtinsFor(nodes: readonly BrainNode[], labels: Record<string, string>, group: BoardGroup): Column[] {
  const columns: Column[] = [];
  const seen = new Set<string>();
  const add = (id: string, label: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    columns.push({ id, label });
  };
  if (group === 'status') {
    for (const node of nodes) {
      for (const status of STATUS_BY_TYPE[node.type]) add(status, status.replace(/_/g, ' '));
    }
  } else if (group === 'area') {
    for (const id of AREA_IDS) add(id, labels[id] ?? id);
    for (const node of nodes) {
      const id = node.areas[0];
      if (id) add(id, labels[id] ?? id.replace(/[-_]/g, ' '));
    }
  } else {
    for (const priority of ['high', 'medium', 'low'] as const) add(priority, priority);
  }
  for (const node of nodes) {
    const value = valueFor(node, group);
    if (value !== NONE) add(value, value.replace(/_/g, ' '));
  }
  if (nodes.some((node) => valueFor(node, group) === NONE)) add(NONE, `No ${group}`);
  return columns;
}

function patchFor(group: BoardGroup, value: string): {
  patch: NodePatch;
  clear?: ('status' | 'priority')[];
} {
  if (group === 'status') {
    return value === NONE ? { patch: {}, clear: ['status'] } : { patch: { status: value } };
  }
  if (group === 'priority') {
    return value === NONE
      ? { patch: {}, clear: ['priority'] }
      : { patch: { priority: value as Priority } };
  }
  if (!(AREA_IDS as readonly string[]).includes(value)) throw new Error('Choose a built-in area.');
  return { patch: { areas: [value as AreaId] } };
}

function withClearedOptionals(
  node: BrainNode,
  clear: readonly ('status' | 'priority')[] | undefined,
): BrainNode {
  const removed = new Set(clear ?? []);
  return Object.fromEntries(Object.entries(node).filter(([key]) => !removed.has(key as 'status' | 'priority'))) as BrainNode;
}

export default function KanbanBoard({
  rows,
  groupBy,
  areaLabels,
}: {
  rows: readonly BrainNode[];
  groupBy: BoardGroup;
  areaLabels: Record<string, string>;
}) {
  const update = useUpdateNode();
  const [overrides, setOverrides] = useState<ReadonlyMap<string, Override>>(new Map());
  const columns = useMemo(() => builtinsFor(rows, areaLabels, groupBy), [rows, areaLabels, groupBy]);
  const visible = useMemo(
    () => rows.map((node) => {
      const optimistic = overrides.get(node.id);
      return optimistic?.group === groupBy && valueFor(node, optimistic.group) !== optimistic.value
        ? optimistic.node
        : node;
    }),
    [rows, overrides, groupBy],
  );

  const move = (node: BrainNode, target: string) => {
    if (valueFor(node, groupBy) === target) return;
    let write: ReturnType<typeof patchFor>;
    try {
      write = patchFor(groupBy, target);
    } catch (error) {
      toastError(error instanceof Error ? error.message : 'That move is not supported.');
      return;
    }

    const optimisticNode = withClearedOptionals({ ...node, ...write.patch }, write.clear);
    setOverrides((current) => new Map(current).set(node.id, { group: groupBy, value: target, node: optimisticNode }));
    update.mutate(
      { id: node.id, type: node.type, ...write },
      {
        onError: () => {
          setOverrides((current) => new Map(current).set(node.id, {
            group: groupBy,
            value: valueFor(node, groupBy),
            node,
          }));
          toastError(`Could not move ${node.title}`);
        },
      },
    );

    toastUndo(`Moved ${node.title}`, () => {
      const previous = patchFor(groupBy, valueFor(node, groupBy));
      const previousNode = withClearedOptionals(
        { ...optimisticNode, ...previous.patch },
        previous.clear,
      );
      setOverrides((current) => new Map(current).set(node.id, {
        group: groupBy,
        value: valueFor(node, groupBy),
        node: previousNode,
      }));
      update.mutate(
        { id: node.id, type: node.type, ...previous },
        { onError: () => { toastError(`Could not undo moving ${node.title}`); } },
      );
    });
  };

  if (columns.length === 0) return null;

  return (
    <div className="flex snap-x gap-3 overflow-x-auto pb-4" aria-label={`Kanban grouped by ${groupBy}`}>
      {columns.map((column) => {
        const items = visible.filter((node) => valueFor(node, groupBy) === column.id);
        return (
          <section
            key={column.id}
            className="flex max-h-[68dvh] w-72 shrink-0 snap-start flex-col border border-hair bg-raised/35"
            onDragOver={(event) => {
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
            }}
            onDrop={(event) => {
              event.preventDefault();
              const id = event.dataTransfer.getData('text/brain-node-id');
              const node = rows.find((candidate) => candidate.id === id);
              if (node) move(node, column.id);
            }}
          >
            <header className="flex h-10 shrink-0 items-center gap-2 border-b border-hair px-3">
              <h2 className="min-w-0 grow truncate text-2xs uppercase tracking-[0.12em] text-ink-lo">{column.label}</h2>
              <span className="font-mono text-2xs text-ink-faint tnum">{items.length}</span>
            </header>
            <div className="flex min-h-24 grow flex-col gap-2 overflow-y-auto p-2">
              {items.map((node) => (
                <article
                  key={node.id}
                  draggable
                  onDragStart={(event) => {
                    event.dataTransfer.setData('text/brain-node-id', node.id);
                    event.dataTransfer.effectAllowed = 'move';
                  }}
                  className="group border border-hair bg-base p-3 shadow-sm"
                >
                  <div className="flex items-start gap-2">
                    <GripVertical size={13} className="mt-0.5 shrink-0 cursor-grab text-ink-faint" aria-hidden />
                    <button
                      type="button"
                      onClick={() => { openNode(node.id); }}
                      className="min-w-0 grow text-left text-sm leading-5 text-ink-hi hover:text-accent"
                    >
                      {node.title}
                    </button>
                  </div>
                  {node.summary && <p className="mt-2 line-clamp-2 text-2xs leading-4 text-ink-faint">{node.summary}</p>}
                  <div className="mt-3 flex items-center justify-between gap-2">
                    <span className="text-2xs text-ink-faint">{node.type.replace(/_/g, ' ')}</span>
                    <select
                      aria-label={`Move ${node.title}`}
                      value={valueFor(node, groupBy)}
                      onChange={(event) => { move(node, event.target.value); }}
                      className="max-w-28 cursor-pointer border border-hair bg-inset px-1 py-0.5 text-2xs text-ink outline-none focus:border-accent"
                    >
                      {columns.map((target) => <option key={target.id} value={target.id}>{target.label}</option>)}
                    </select>
                  </div>
                </article>
              ))}
              {items.length === 0 && <p className="px-2 py-6 text-center text-2xs text-ink-faint">Drop a node here</p>}
            </div>
          </section>
        );
      })}
    </div>
  );
}
