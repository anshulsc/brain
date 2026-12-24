import { File, FileCode2, FileSpreadsheet, FileText, Image as ImageIcon, X } from 'lucide-react';

import type { AiAttachmentKind } from '@/core/desktop/aiBridge';
import { formatFileSize } from '@/features/assistant/core/attachments';
import { cx } from '@/core/utils/cx';

export interface AttachmentChipItem {
  id?: string;
  name: string;
  kind: AiAttachmentKind;
  sizeBytes: number;
  pageCount?: number;
  truncated?: boolean;
}

function KindIcon({ kind }: { kind: AiAttachmentKind }) {
  switch (kind) {
    case 'markdown':
    case 'pdf':
    case 'text':
      return <FileText size={13} className="shrink-0 text-ink-lo" aria-hidden />;
    case 'code':
      return <FileCode2 size={13} className="shrink-0 text-ink-lo" aria-hidden />;
    case 'document':
      return <FileSpreadsheet size={13} className="shrink-0 text-ink-lo" aria-hidden />;
    case 'image':
      return <ImageIcon size={13} className="shrink-0 text-ink-lo" aria-hidden />;
    default:
      return <File size={13} className="shrink-0 text-ink-lo" aria-hidden />;
  }
}

export function AttachmentChips({
  items,
  onRemove,
  compact = false,
}: {
  items: readonly AttachmentChipItem[];
  onRemove?: (index: number) => void;
  compact?: boolean;
}) {
  if (items.length === 0) return null;
  return (
    <ul
      aria-label="Attached files"
      className={cx('flex flex-wrap gap-1.5', compact ? 'mb-1.5' : 'px-3 pt-2.5')}
    >
      {items.map((item, idx) => (
        <li
          key={item.id ?? `${item.name}-${String(idx)}`}
          className={cx(
            'inline-flex max-w-56 items-center gap-1.5 rounded-sm border border-hair bg-raised/90 px-2 py-1 text-2xs text-ink-hi',
            compact && 'bg-base/80',
          )}
        >
          <KindIcon kind={item.kind} />
          <span className="min-w-0 truncate font-medium">{item.name}</span>
          <span className="shrink-0 font-mono text-[10px] text-ink-faint">
            {item.pageCount !== undefined
              ? `${String(item.pageCount)}p`
              : formatFileSize(item.sizeBytes)}
          </span>
          {onRemove && (
            <button
              type="button"
              aria-label={`Remove ${item.name}`}
              onClick={() => { onRemove(idx); }}
              className="grid size-4 shrink-0 place-items-center rounded-full text-ink-faint hover:bg-base hover:text-ink-hi"
            >
              <X size={10} aria-hidden />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
