import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowDown, ArrowUp, Maximize2 } from 'lucide-react';

import { AreaDot, PriorityPill, StatusPill } from '@/components/ui/Chip';
import { TypeBadge } from '@/components/ui/TypeBadge';
import { GridCell } from './GridCell';
import { cellText, type GridColumn } from './columns';
import { AREA_COLOR } from '@/core/domain/areas';
import { openNode } from '@/core/state/ui';
import { cx } from '@/core/utils/cx';
import type { AreaId, BrainNode } from '@/types/node';

/**
 * The grid (memory/reports/delivery-history.md Phase 4). Its gate is "editing is faster here than it was
 * in Excel", so it is built like a spreadsheet and not like a web table:
 *
 *  - One cell is active. Arrows move, `Enter` edits, `Esc` cancels, `Enter`
 *    commits and drops to the next row, `Tab` commits and moves right.
 *  - Rows are 32px and virtualised, so 5,000 nodes scroll at the same speed
 *    as 50.
 *  - Nothing is saved until a commit, and a commit writes exactly one field.
 *
 * The active cell lives in state rather than relying on DOM focus: focus would
 * be destroyed by virtualisation the moment a row scrolls out of the window.
 */
export interface Sort {
  columnId: string;
  dir: 'asc' | 'desc';
}

const ROW_H = 32;

export function NodeGrid({
  rows,
  columns,
  sort,
  onSort,
  selected,
  onSelect,
  onCommit,
}: {
  rows: BrainNode[];
  columns: GridColumn[];
  sort: Sort[];
  onSort: (next: Sort[]) => void;
  selected: ReadonlySet<string>;
  onSelect: (next: Set<string>) => void;
  onCommit: (node: BrainNode, column: GridColumn, value: unknown) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<{ row: number; col: number } | null>(null);
  const [editing, setEditing] = useState(false);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_H,
    overscan: 12,
  });

  const template = useMemo(
    () => `28px ${columns.map((c) => `minmax(${String(c.width * 7)}px, ${String(c.width)}fr)`).join(' ')}`,
    [columns],
  );

  /**
   * The header and the rows are separate grids that must agree to the pixel,
   * and `min-width: max-content` cannot make them: each element resolves the
   * `fr` tracks against its own contents, so short header labels and long cell
   * text produce two different widths. Worse, the rows are absolutely
   * positioned for virtualisation and so contribute nothing to their wrapper's
   * max-content size — the wrapper collapsed to the viewport while the header
   * stretched past it, and scrolling right slid the rows out from under it.
   *
   * So the width is stated rather than measured: the sum of the tracks' own
   * minimums, which is exactly what `minmax()` would floor at anyway. Both
   * grids take it, `fr` shares out any surplus identically, and the columns
   * line up at every scroll position.
   */
  const minWidth = useMemo(
    () => 28 + columns.reduce((sum, c) => sum + c.width * 7, 0),
    [columns],
  );

  const move = useCallback(
    (dRow: number, dCol: number) => {
      setActive((cur) => {
        const from = cur ?? { row: 0, col: 0 };
        const row = Math.max(0, Math.min(rows.length - 1, from.row + dRow));
        const col = Math.max(0, Math.min(columns.length - 1, from.col + dCol));
        virtualizer.scrollToIndex(row, { align: 'auto' });
        return { row, col };
      });
    },
    [rows.length, columns.length, virtualizer],
  );

  /** Grid keys, bound on the scroller so they never fire while the focus is in
   *  the filter box above it. */
  const gridId = useId();

  // The active cell is tracked in state and drawn with a ring. That is enough
  // for a sighted user and nothing at all for a screen reader, so each cell
  // carries a stable id and the grid points `aria-activedescendant` at it —
  // announcing where the arrow keys just landed, which the ring alone cannot.
  const cellId = (row: number, col: number): string =>
    `${gridId}-cell-${String(row)}-${String(col)}`;

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (editing) return;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        move(1, 0);
        break;
      case 'ArrowUp':
        e.preventDefault();
        move(-1, 0);
        break;
      case 'ArrowRight':
        e.preventDefault();
        move(0, 1);
        break;
      case 'ArrowLeft':
        e.preventDefault();
        move(0, -1);
        break;
      case 'Enter': {
        e.preventDefault();
        const column = active ? columns[active.col] : null;
        if (column?.write) setEditing(true);
        break;
      }
      case ' ': {
        // Space toggles the row's selection — the bulk-edit entry point.
        e.preventDefault();
        const node = active ? rows[active.row] : null;
        if (node) {
          const next = new Set(selected);
          if (next.has(node.id)) next.delete(node.id);
          else next.add(node.id);
          onSelect(next);
        }
        break;
      }
      case 'Escape':
        setActive(null);
        break;
      default:
        break;
    }
  };

  useEffect(() => {
    setActive(null);
    setEditing(false);
  }, [columns]);

  const toggleSort = (columnId: string, additive: boolean) => {
    const existing = sort.find((s) => s.columnId === columnId);
    const flipped: Sort = { columnId, dir: existing?.dir === 'asc' ? 'desc' : 'asc' };
    onSort(additive ? [...sort.filter((s) => s.columnId !== columnId), flipped] : [flipped]);
  };

  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));

  return (
    <div
      ref={scrollRef}
      tabIndex={0}
      role="grid"
      // +1 on both counts: the header is row 1 under ARIA, and the selection
      // checkbox is column 1. Rows were numbered from 1 as well, which put the
      // first node on the same index as the header.
      aria-rowcount={rows.length + 1}
      aria-colcount={columns.length + 1}
      aria-activedescendant={active ? cellId(active.row, active.col) : undefined}
      onKeyDown={onKeyDown}
      className="relative overflow-auto max-h-[calc(100dvh-var(--grid-chrome))] border border-hair rounded-xs focus:outline-none focus-visible:border-soft"
    >
      {/* Header. Sticky, and the only place a column is sorted from. */}
      <div
        role="row"
        aria-rowindex={1}
        className="sticky top-0 z-10 grid items-center bg-base border-b border-hair"
        style={{ gridTemplateColumns: template, minWidth }}
      >
        <div role="columnheader" aria-colindex={1} className="px-2">
          <input
            type="checkbox"
            aria-label={allSelected ? 'Clear selection' : 'Select every row'}
            checked={allSelected}
            onChange={() => {
              onSelect(allSelected ? new Set() : new Set(rows.map((r) => r.id)));
            }}
            className="hit-target [--hit-slop:6px] accent-(--color-accent) size-3"
          />
        </div>
        {columns.map((column, i) => {
          const s = sort.find((x) => x.columnId === column.id);
          const rank = sort.length > 1 ? sort.findIndex((x) => x.columnId === column.id) : -1;
          return (
            <button
              key={column.id}
              type="button"
              role="columnheader"
              aria-colindex={i + 2}
              aria-sort={s ? (s.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
              onClick={(e) => { toggleSort(column.id, e.shiftKey); }}
              title={`Sort by ${column.header} — shift-click to add a second sort`}
              className={cx(
                'flex items-center gap-1 h-8 px-2 text-2xs uppercase tracking-[0.1em] text-left',
                'hover:text-ink-hi transition-colors duration-(--duration-micro)',
                s ? 'text-ink-hi' : 'text-ink-lo',
                column.align === 'right' && 'justify-end',
                i === columns.length - 1 && 'pr-3',
              )}
            >
              <span className="truncate">{column.header}</span>
              {s &&
                (s.dir === 'asc' ? (
                  <ArrowUp size={10} strokeWidth={2} aria-hidden />
                ) : (
                  <ArrowDown size={10} strokeWidth={2} aria-hidden />
                ))}
              {rank >= 0 && <span className="tnum font-mono text-ink-faint">{rank + 1}</span>}
            </button>
          );
        })}
      </div>

      <div style={{ height: virtualizer.getTotalSize(), position: 'relative', minWidth }}>
        {virtualizer.getVirtualItems().map((virtual) => {
          const node = rows[virtual.index];
          if (!node) return null;
          const isSelected = selected.has(node.id);
          return (
            <div
              key={node.id}
              role="row"
              aria-rowindex={virtual.index + 2}
              className={cx(
                'absolute inset-x-0 grid items-stretch border-b border-hair',
                isSelected ? 'bg-accent-soft' : 'hover:bg-raised/60',
              )}
              style={{
                gridTemplateColumns: template,
                height: ROW_H,
                transform: `translateY(${String(virtual.start)}px)`,
              }}
            >
              <div role="gridcell" aria-colindex={1} className="flex items-center gap-1 px-2">
                <input
                  type="checkbox"
                  aria-label={`Select ${node.title}`}
                  checked={isSelected}
                  onChange={() => {
                    const next = new Set(selected);
                    if (isSelected) next.delete(node.id);
                    else next.add(node.id);
                    onSelect(next);
                  }}
                  className="hit-target [--hit-slop:6px] accent-(--color-accent) size-3"
                />
              </div>

              {columns.map((column, colIndex) => {
                const isActive = active?.row === virtual.index && active.col === colIndex;
                return (
                  <GridCell
                    key={column.id}
                    node={node}
                    column={column}
                    colIndex={colIndex + 2}
                    id={cellId(virtual.index, colIndex)}
                    active={isActive}
                    editing={isActive && editing}
                    onActivate={() => {
                      setActive({ row: virtual.index, col: colIndex });
                      setEditing(false);
                    }}
                    onEdit={() => {
                      setActive({ row: virtual.index, col: colIndex });
                      setEditing(true);
                    }}
                    onCancel={() => {
                      setEditing(false);
                      scrollRef.current?.focus();
                    }}
                    onCommit={(value, then) => {
                      setEditing(false);
                      onCommit(node, column, value);
                      scrollRef.current?.focus();
                      if (then === 'down') move(1, 0);
                      if (then === 'right') move(0, 1);
                    }}
                  />
                );
              })}

              {/* Opening the full record is always one click away — the grid is
                  for the fields that fit in a cell, not for the body text. */}
              <button
                type="button"
                aria-label={`Open ${node.title}`}
                onClick={() => { openNode(node.id); }}
                className="absolute right-0 top-0 h-full w-7 grid place-items-center text-ink-faint hover:text-accent bg-gradient-to-l from-base via-base to-transparent opacity-0 focus-visible:opacity-100 [div[role=row]:hover>&]:opacity-100 transition-opacity duration-(--duration-micro)"
              >
                <Maximize2 size={11} strokeWidth={1.5} />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The stacked-card fallback below the grid's breakpoint (DESIGN.md §6 —
 *  "tables become stacked cards with the two most important fields"). */
export function NodeCards({ rows, columns }: { rows: BrainNode[]; columns: GridColumn[] }) {
  const shown = columns.filter((c) => c.id !== 'title' && c.id !== 'summary').slice(0, 3);
  return (
    <ul className="flex flex-col gap-2">
      {rows.map((node) => {
        const primaryArea = node.areas[0];
        return (
          <li key={node.id}>
            <button
              type="button"
              onClick={() => { openNode(node.id); }}
              className={cx(
                'w-full flex flex-col gap-2 rounded-xs border border-hair p-3 text-left',
                'hover:border-soft transition-all duration-(--duration-micro)',
                'border-l-2 bg-base/50',
              )}
              style={{
                borderLeftColor: primaryArea ? AREA_COLOR[primaryArea] : 'var(--color-hair)',
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2 min-w-0 grow">
                  <TypeBadge type={node.type} size="xs" />
                  {node.areas.length > 1 && (
                    <span className="flex items-center gap-1 shrink-0">
                      {node.areas.slice(1, 3).map((a: AreaId) => (
                        <AreaDot key={a} area={a} size={4} />
                      ))}
                    </span>
                  )}
                  <span className="truncate text-sm text-ink-hi font-medium">{node.title}</span>
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  {node.priority && <PriorityPill priority={node.priority} />}
                  {node.status && <StatusPill status={node.status} />}
                </div>
              </div>

              {node.tags.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {node.tags.slice(0, 4).map((t) => (
                    <span key={t} className="text-[10px] font-mono text-ink-faint">
                      #{t}
                    </span>
                  ))}
                </div>
              )}

              <span className="flex flex-wrap gap-x-4 gap-y-0.5 text-2xs text-ink-faint">
                {shown.map((c) => {
                  const text = cellText(c, node);
                  return text ? (
                    <span key={c.id}>
                      <span className="uppercase tracking-[0.1em]">{c.header}</span>{' '}
                      <span className="text-ink-lo">{text}</span>
                    </span>
                  ) : null;
                })}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
