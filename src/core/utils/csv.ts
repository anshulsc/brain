import { asText } from '@/core/utils/text';

/**
 * CSV of whatever the grid is currently showing (memory/reports/delivery-history.md Phase 4).
 *
 * Not a second export format competing with the JSON one in lib/export.ts —
 * that is the backup, complete and lossless. This is the opposite: exactly the
 * rows and columns on screen, for pasting into a spreadsheet to do the one
 * thing a spreadsheet is still better at.
 */

/** RFC 4180: quote anything containing a comma, a quote or a newline, and
 *  double the quotes inside. A leading `=`/`+`/`-`/`@` is prefixed with a
 *  quote — otherwise Excel treats the cell as a formula, which is both wrong
 *  and a well-known injection vector. */
function cell(value: unknown): string {
  const raw = asText(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export interface CsvColumn<T> {
  header: string;
  value: (row: T) => unknown;
}

export function toCsv<T>(rows: readonly T[], columns: readonly CsvColumn<T>[]): string {
  const lines = [columns.map((c) => cell(c.header)).join(',')];
  for (const row of rows) lines.push(columns.map((c) => cell(c.value(row))).join(','));
  return lines.join('\r\n');
}

export function downloadCsv(filename: string, csv: string): void {
  // The BOM is what makes Excel read it as UTF-8 rather than mangling every
  // accented name in the professor directory.
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
