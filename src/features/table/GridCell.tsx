import { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';

import { AreaDot, PriorityPill, StatusPill } from '@/components/ui/Chip';
import { TypeBadge } from '@/components/ui/TypeBadge';
import { cellText, type GridColumn } from './columns';
import { asText } from '@/core/utils/text';
import { cx } from '@/core/utils/cx';
import type { AreaId, BrainNode } from '@/types/node';

/**
 * One cell: reads as text, edits as the control its schema implies.
 *
 * The editor is only mounted while editing. Rendering 5,000 rows × 12 inputs
 * would be 60,000 form controls, and a grid that is a sea of input boxes is
 * also unreadable — a spreadsheet shows values and edits one at a time, which
 * is the behaviour this copies.
 */
export type CommitThen = 'stay' | 'down' | 'right';

export function GridCell({
  node,
  column,
  colIndex,
  id,
  active,
  editing,
  onActivate,
  onEdit,
  onCancel,
  onCommit,
}: {
  node: BrainNode;
  column: GridColumn;
  /** 1-based, and counting the selection column — what `aria-colindex` wants. */
  colIndex: number;
  /** Referenced by the grid's `aria-activedescendant`, which is how a screen
   *  reader is told where the arrow keys just moved. */
  id: string;
  active: boolean;
  editing: boolean;
  onActivate: () => void;
  onEdit: () => void;
  onCancel: () => void;
  onCommit: (value: unknown, then: CommitThen) => void;
}) {
  const editable = Boolean(column.write);

  if (editing && editable) {
    return <Editor node={node} column={column} onCancel={onCancel} onCommit={onCommit} />;
  }

  return (
    <div
      id={id}
      role="gridcell"
      aria-colindex={colIndex}
      onClick={onActivate}
      onDoubleClick={() => {
        if (editable) onEdit();
      }}
      className={cx(
        'flex items-center min-w-0 px-2 text-xs cursor-default',
        'border-r border-hair/60 last:border-r-0',
        column.align === 'right' && 'justify-end tnum',
        active && 'ring-1 ring-inset ring-accent bg-raised',
        !editable && 'text-ink-lo',
      )}
    >
      <Value node={node} column={column} />
    </div>
  );
}

function Value({ node, column }: { node: BrainNode; column: GridColumn }) {
  const value = column.read(node);

  if (column.id === 'type') {
    return <TypeBadge type={node.type} size="xs" />;
  }

  if (column.id === 'areas' && Array.isArray(value)) {
    return (
      <span className="flex items-center gap-1">
        {(value as AreaId[]).slice(0, 4).map((a) => (
          <AreaDot key={a} area={a} size={5} />
        ))}
      </span>
    );
  }

  if (column.id === 'priority' && node.priority) {
    return <PriorityPill priority={node.priority} />;
  }

  if (column.id === 'status' && node.status) {
    return <StatusPill status={node.status} />;
  }

  if (column.control === 'boolean') {
    return value === true ? (
      <Check size={12} strokeWidth={2} className="text-positive" aria-label="yes" />
    ) : (
      <span className="text-ink-faint" aria-label="no">
        ·
      </span>
    );
  }

  if (column.control === 'tags' && Array.isArray(value)) {
    return (
      <span className="truncate font-mono text-[11px] text-ink-lo" title={value.join(', ')}>
        {value.length > 0 ? value.map((t) => `#${String(t)}`).join(' ') : '—'}
      </span>
    );
  }

  const text = cellText(column, node);
  return (
    <span className={cx('truncate', text ? 'text-ink' : 'text-ink-faint')} title={text || undefined}>
      {text || '—'}
    </span>
  );
}

function Editor({
  node,
  column,
  onCancel,
  onCommit,
}: {
  node: BrainNode;
  column: GridColumn;
  onCancel: () => void;
  onCommit: (value: unknown, then: CommitThen) => void;
}) {
  const initial = column.read(node);
  const [draft, setDraft] = useState(() => asText(initial));
  const ref = useRef<HTMLInputElement | HTMLSelectElement>(null);

  useEffect(() => {
    ref.current?.focus();
    if (ref.current instanceof HTMLInputElement) ref.current.select();
  }, []);

  // A boolean cell has nothing to type: entering it flips the value and leaves.
  useEffect(() => {
    if (column.control === 'boolean') onCommit(initial !== true, 'down');
    // Intentionally once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (column.control === 'boolean') return <span className="min-w-0" />;

  const commit = (then: CommitThen) => {
    onCommit(column.control === 'number' && draft !== '' ? Number(draft) : draft, then);
  };

  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      commit(e.metaKey || e.ctrlKey ? 'stay' : 'down');
    } else if (e.key === 'Tab') {
      e.preventDefault();
      e.stopPropagation();
      commit('right');
    }
  };

  const shared =
    'w-full h-full min-w-0 px-2 bg-inset text-xs text-ink-hi outline-none ring-1 ring-inset ring-accent';

  if (column.control === 'enum') {
    return (
      <select
        ref={ref as React.Ref<HTMLSelectElement>}
        // Grid cells have no visible label of their own — the column header is
        // the label, and it is nowhere near the cell in the accessibility tree.
        aria-label={column.header}
        className={cx(shared, 'cursor-pointer')}
        value={draft}
        onChange={(e) => { setDraft(e.target.value); }}
        onKeyDown={keys}
        onBlur={() => { commit('stay'); }}
      >
        <option value="">—</option>
        {(column.options ?? []).map((o) => (
          <option key={o} value={o}>
            {o.replace(/_/g, ' ')}
          </option>
        ))}
      </select>
    );
  }

  return (
    <input
      ref={ref as React.Ref<HTMLInputElement>}
      aria-label={column.header}
      type={column.control === 'date' ? 'date' : column.control === 'number' ? 'number' : 'text'}
      inputMode={column.control === 'number' ? 'numeric' : undefined}
      className={cx(shared, column.align === 'right' && 'text-right tnum')}
      value={draft}
      onChange={(e) => { setDraft(e.target.value); }}
      onKeyDown={keys}
      onBlur={() => { commit('stay'); }}
    />
  );
}
