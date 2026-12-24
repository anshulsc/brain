import { describe, expect, it } from 'vitest';

import { toCsv } from '@/core/utils/csv';
import { asText, sortKey } from '@/core/utils/text';
import { cellText, columnsFor } from '@/features/table/columns';
import type { BrainNode } from '@/types/node';

function node(over: Partial<BrainNode> = {}): BrainNode {
  return {
    id: 'n1',
    type: 'application',
    title: 'Cambridge',
    areas: ['career'],
    tags: [],
    fields: {},
    pinned: false,
    archived: false,
    createdAt: new Date() as unknown as BrainNode['createdAt'],
    updatedAt: new Date() as unknown as BrainNode['updatedAt'],
    ...over,
  };
}

describe('asText', () => {
  it('renders primitives and arrays, and never [object Object]', () => {
    expect(asText('hello')).toBe('hello');
    expect(asText(7)).toBe('7');
    expect(asText(true)).toBe('yes');
    expect(asText(false)).toBe('no');
    expect(asText(['CV', 'LORs'])).toBe('CV, LORs');
    expect(asText(null)).toBe('');
    expect(asText(undefined)).toBe('');
    // The whole reason this helper exists.
    expect(asText({ nested: 1 })).toBe('');
    expect(asText([{ a: 1 }])).toBe('');
  });
});

describe('sortKey', () => {
  it('treats blank, missing and empty-array alike', () => {
    expect(sortKey('')).toBeNull();
    expect(sortKey(null)).toBeNull();
    expect(sortKey(undefined)).toBeNull();
    expect(sortKey([])).toBeNull();
  });

  it('keeps numbers numeric so 9 sorts below 10', () => {
    expect(sortKey(9)).toBe(9);
    expect(sortKey(10)).toBe(10);
  });
});

describe('toCsv', () => {
  const cols = [
    { header: 'Title', value: (r: { title: string; n: unknown }) => r.title },
    { header: 'Value', value: (r: { title: string; n: unknown }) => r.n },
  ];

  it('quotes commas, quotes and newlines', () => {
    const csv = toCsv([{ title: 'a,b', n: 'say "hi"' }], cols);
    expect(csv).toBe('Title,Value\r\n"a,b","say ""hi"""');
  });

  it('neutralises a formula so a CSV cannot execute in Excel', () => {
    const csv = toCsv([{ title: '=SUM(A1:A9)', n: '+1' }], cols);
    expect(csv).toContain("'=SUM(A1:A9)");
    expect(csv).toContain("'+1");
  });

  it('writes an empty cell for a missing value rather than "undefined"', () => {
    expect(toCsv([{ title: 'x', n: undefined }], cols)).toBe('Title,Value\r\nx,');
  });

  it('uses CRLF between rows, as the format requires', () => {
    const csv = toCsv([{ title: 'a', n: 1 }, { title: 'b', n: 2 }], cols);
    expect(csv.split('\r\n')).toHaveLength(3);
  });
});

describe('columnsFor', () => {
  it('swaps in a type’s own fields when one type is selected', () => {
    const ids = columnsFor('application').map((c) => c.id);
    expect(ids).toContain('fields.university');
    expect(ids).toContain('fields.deadline');
    expect(ids).toContain('fields.sopStatus');
    expect(ids).toContain('title');
  });

  it('shows a type column and no per-type fields when nothing is selected', () => {
    const ids = columnsFor(null).map((c) => c.id);
    expect(ids).toContain('type');
    expect(ids.some((id) => id.startsWith('fields.'))).toBe(false);
  });

  it('gives the status column the vocabulary of the selected type', () => {
    const status = columnsFor('task').find((c) => c.id === 'status');
    expect(status?.options).toEqual(['todo', 'doing', 'blocked', 'done', 'dropped']);
  });

  it('omits status entirely for a type that has no vocabulary', () => {
    // A `note` has no statuses; an enum cell with no options is a dead control.
    expect(columnsFor('note').some((c) => c.id === 'status')).toBe(false);
  });

  it('reads and writes a type-specific field through `fields`', () => {
    const column = columnsFor('application').find((c) => c.id === 'fields.university');
    const n = node({ fields: { university: 'Cambridge' } });
    expect(column?.read(n)).toBe('Cambridge');
    expect(column?.write?.(n, 'Oxford')).toEqual({ field: 'university', patch: { university: 'Oxford' } });
  });

  it('converts progress between a percentage and a fraction', () => {
    const column = columnsFor(null).find((c) => c.id === 'progress');
    expect(column?.read(node({ progress: 0.42 }))).toBe(42);
    expect(column?.write?.(node(), '50')).toEqual({ patch: { progress: 0.5 } });
    // Out of range is clamped rather than stored and later failing the schema.
    expect(column?.write?.(node(), '250')).toEqual({ patch: { progress: 1 } });
  });

  it('splits and lower-cases a tags cell', () => {
    const column = columnsFor(null).find((c) => c.id === 'tags');
    expect(column?.write?.(node(), 'AI, Safety , ,ml')).toEqual({
      patch: { tags: ['ai', 'safety', 'ml'] },
    });
  });
});

describe('cellText', () => {
  /** Throws rather than asserting non-null, so a renamed column fails loudly. */
  const columnById = (type: Parameters<typeof columnsFor>[0], id: string) => {
    const column = columnsFor(type).find((c) => c.id === id);
    if (!column) throw new Error(`no column ${id}`);
    return column;
  };

  it('reads underscores out of a status vocabulary', () => {
    expect(cellText(columnById('application', 'status'), node({ status: 'not_started' }))).toBe(
      'not started',
    );
  });

  it('is empty, not "undefined", for a field that was never set', () => {
    expect(cellText(columnById('application', 'fields.program'), node())).toBe('');
  });
});
