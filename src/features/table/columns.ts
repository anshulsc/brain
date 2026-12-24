/**
 * What columns a grid shows, and how each cell is read and written.
 *
 * The point of the grid is that filtering to one type turns it into that type's
 * own spreadsheet: pick `application` and the columns become university,
 * programme, deadline, SOP, CV, letters, fee, outcome. Those come from
 * `FIELDS_BY_TYPE` via lib/fieldSpec.ts, so the grid gains a column the moment
 * the schema gains a field — no parallel column table to drift.
 *
 * With no type filter there is no meaningful type-specific set, so it falls
 * back to the columns every node has.
 */
import { fieldSpecsFor, type ControlKind, type FieldSpec } from '@/core/data/fieldSpec';
import { toIsoDate } from '@/core/utils/dates';
import { asText } from '@/core/utils/text';
import { STATUS_BY_TYPE, type BrainNode, type NodeType } from '@/types/node';

export interface GridColumn {
  id: string;
  header: string;
  /** How the cell edits. `readonly` renders but cannot be typed into. */
  control: ControlKind | 'readonly';
  options?: readonly string[];
  /** Rough character width; the grid turns it into a track size. */
  width: number;
  align?: 'right';
  read: (node: BrainNode) => unknown;
  /** Absent for readonly columns. */
  write?: (node: BrainNode, value: unknown) => { patch?: Record<string, unknown>; field?: string };
}

const COMMON: GridColumn[] = [
  {
    id: 'title',
    header: 'Title',
    control: 'text',
    width: 34,
    read: (n) => n.title,
    write: (_n, v) => ({ patch: { title: String(v) } }),
  },
  {
    id: 'summary',
    header: 'Summary',
    control: 'text',
    width: 40,
    read: (n) => n.summary ?? '',
    write: (_n, v) => ({ patch: { summary: String(v) } }),
  },
  {
    id: 'status',
    header: 'Status',
    control: 'enum',
    width: 14,
    read: (n) => n.status ?? '',
    write: (_n, v) => ({ patch: { status: String(v) } }),
  },
  {
    id: 'priority',
    header: 'Priority',
    control: 'enum',
    options: ['low', 'medium', 'high'],
    width: 10,
    read: (n) => n.priority ?? '',
    write: (_n, v) => ({ patch: { priority: String(v) } }),
  },
  {
    id: 'progress',
    header: '%',
    control: 'number',
    width: 6,
    align: 'right',
    read: (n) => (n.progress === undefined ? '' : Math.round(n.progress * 100)),
    write: (_n, v) => {
      const pct = Number(v);
      return { patch: { progress: Number.isFinite(pct) ? Math.min(1, Math.max(0, pct / 100)) : '' } };
    },
  },
  {
    id: 'dueAt',
    header: 'Due',
    control: 'date',
    width: 12,
    read: (n) => toIsoDate(n.dueAt),
    write: (_n, v) => ({ patch: { dueAt: String(v) } }),
  },
  {
    id: 'tags',
    header: 'Tags',
    control: 'tags',
    width: 20,
    read: (n) => n.tags,
    write: (_n, v) => ({
      patch: {
        tags: String(v)
          .split(',')
          .map((t) => t.trim().toLowerCase())
          .filter(Boolean),
      },
    }),
  },
];

/** Areas are a chip picker in the panel, not a text cell; showing them here
 *  read-only keeps the colour dimension visible without a bad editor. */
const AREAS_COLUMN: GridColumn = {
  id: 'areas',
  header: 'Areas',
  control: 'readonly',
  width: 16,
  read: (n) => n.areas,
};

const widthFor = (spec: FieldSpec): number => {
  if (spec.control === 'boolean') return 8;
  if (spec.control === 'number') return 8;
  if (spec.control === 'date') return 12;
  if (spec.control === 'textarea' || spec.control === 'tags') return 26;
  return 18;
};

function fromSpec(spec: FieldSpec): GridColumn {
  return {
    id: `fields.${spec.key}`,
    header: spec.label,
    control: spec.control,
    ...(spec.options ? { options: spec.options } : {}),
    width: widthFor(spec),
    ...(spec.control === 'number' ? { align: 'right' as const } : {}),
    read: (n) => n.fields[spec.key] ?? '',
    write: (_n, v) => ({ field: spec.key, patch: { [spec.key]: v } }),
  };
}

/**
 * The columns for a view.
 *
 * `type` null means "everything", where a type column replaces the per-type
 * fields — otherwise the header row would be the union of every type's fields
 * and almost every cell would be blank.
 */
export function columnsFor(type: NodeType | null): GridColumn[] {
  const statuses = type ? STATUS_BY_TYPE[type] : [];

  const common = COMMON.filter((c) => {
    // A status column with no vocabulary to choose from is a trap.
    if (c.id === 'status') return statuses.length > 0;
    return true;
  }).map((c) => (c.id === 'status' ? { ...c, options: statuses } : c));

  if (!type) {
    return [
      {
        id: 'type',
        header: 'Type',
        control: 'readonly',
        width: 12,
        read: (n) => n.type,
      },
      ...common,
      AREAS_COLUMN,
    ];
  }

  return [...common, ...fieldSpecsFor(type).map(fromSpec), AREAS_COLUMN];
}

/** One cell as text — the CSV value and the read-only rendering. */
export function cellText(column: GridColumn, node: BrainNode): string {
  return asText(column.read(node)).replace(/_/g, ' ');
}
