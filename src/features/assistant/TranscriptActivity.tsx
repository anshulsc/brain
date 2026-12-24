import { useState } from 'react';
import {
  ArrowUpRight,
  Bookmark,
  FileText,
  Globe,
  Search,
  Timer,
  X,
} from 'lucide-react';

import { Fold, FoldChevron } from '@/components/ui/Fold';
import { cx } from '@/core/utils/cx';
import { openNode } from '@/core/state/ui';
import type { ActivityItem } from './transcriptGroup';

const ACTIVITY_ICON: [RegExp, typeof Search, string][] = [
  [/^Searched the web/, Globe, 'text-area-career'],
  [/^(Searched|Found|Looked|Checked)/, Search, 'text-area-research'],
  [/^Read (the PDF|its note)|^Read /, FileText, 'text-positive'],
  [/^(Remembered|Forgot|Updated its note|Deleted its note)/, Bookmark, 'text-warning'],
  [/^Started a focus/, Timer, 'text-area-culture'],
  [/^Opened/, ArrowUpRight, 'text-accent'],
];

function ActivityRow({ entry }: { entry: ActivityItem }) {
  const matched = ACTIVITY_ICON.find(([pattern]) => pattern.test(entry.note));
  const Icon = entry.isError ? X : (matched?.[1] ?? Search);
  const iconTone = entry.isError ? 'text-negative' : (matched?.[2] ?? 'text-ink-faint');
  const content = (
    <>
      <Icon size={11} strokeWidth={1.75} aria-hidden className={cx('shrink-0', iconTone)} />
      <span className="truncate">{entry.note}</span>
    </>
  );
  if (entry.nodeId !== undefined) {
    return (
      <button
        type="button"
        onClick={() => { if (entry.nodeId !== undefined) openNode(entry.nodeId); }}
        className={cx(
          'inline-flex max-w-full items-center gap-1.5 rounded-xs px-1.5 py-0.5 text-left text-xs transition-colors',
          entry.isError ? 'text-negative' : 'text-ink-lo hover:bg-raised/60 hover:text-ink-hi',
        )}
      >
        {content}
      </button>
    );
  }
  return (
    <span className={cx('inline-flex max-w-full items-center gap-1.5 px-1.5 py-0.5 text-xs', entry.isError ? 'text-negative' : 'text-ink-lo')}>
      {content}
    </span>
  );
}

/** What Brain did to get here. One step shows itself; several fold behind the latest. */
export function ActivityGroup({ entries }: { entries: readonly ActivityItem[] }) {
  const [open, setOpen] = useState(false);
  const latest = entries.at(-1);
  if (!latest) return null;
  if (entries.length === 1) {
    return (
      <li className="surface from-below -ml-1.5 mt-4 flex">
        <ActivityRow entry={latest} />
      </li>
    );
  }
  return (
    <li className="surface from-below -ml-1.5 mt-4 flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => { setOpen((v) => !v); }}
        className={cx(
          'press inline-flex min-h-6 max-w-full items-center gap-1.5 self-start rounded-xs px-1.5 text-left text-xs',
          entries.some((entry) => entry.isError) ? 'text-negative' : 'text-ink-lo hover:text-ink-hi',
        )}
      >
        <FoldChevron open={open} className="text-ink-faint" />
        <span key={latest.note} className="surface truncate">{latest.note}</span>
        <span className="tnum shrink-0 text-2xs text-ink-faint">{String(entries.length)} steps</span>
      </button>
      <Fold open={open}>
        <ul className="ml-3 flex flex-col gap-0.5 border-l border-hair pl-2.5">
          {entries.map((entry, idx) => (
            <li key={idx} className="min-w-0">
              <ActivityRow entry={entry} />
            </li>
          ))}
        </ul>
      </Fold>
    </li>
  );
}
