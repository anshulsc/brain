import type { Item } from '@/features/assistant/core/store';

export type ActivityItem = Extract<Item, { kind: 'activity' }>;
export type ChangeItem = Extract<Item, { kind: 'change' }>;

export type GroupedRow =
  | { kind: 'activity-group'; key: number; entries: ActivityItem[] }
  | { kind: 'change-group'; key: number; entries: ChangeItem[] }
  | { kind: 'single'; key: number; item: Exclude<Item, ActivityItem | ChangeItem> };

export function groupTranscriptItems(items: readonly Item[]): GroupedRow[] {
  const rows: GroupedRow[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item) continue;
    const prev = rows.at(-1);
    if (item.kind === 'activity') {
      if (prev?.kind === 'activity-group') prev.entries.push(item);
      else rows.push({ kind: 'activity-group', key: i, entries: [item] });
    } else if (item.kind === 'change') {
      if (prev?.kind === 'change-group') prev.entries.push(item);
      else rows.push({ kind: 'change-group', key: i, entries: [item] });
    } else {
      rows.push({ kind: 'single', key: i, item });
    }
  }
  return rows;
}
