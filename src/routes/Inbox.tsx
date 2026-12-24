import { useState } from 'react';
import { Inbox as InboxIcon, Plus } from 'lucide-react';

import { useCaptures } from '@/core/data/queries';
import { useListMotion } from '@/hooks/useListMotion';
import { Button } from '@/components/ui/Button';
import { ToggleChip } from '@/components/ui/Chip';
import { Empty, ErrorState, SkeletonRows } from '@/components/ui/Feedback';
import { TriageRow } from '@/features/capture/TriageRow';
import { McpInboxSection } from '@/features/capture/McpInboxSection';
import { openCapture } from '@/core/state/ui';

/**
 * The inbox. Capture is deliberately thoughtless (CaptureDialog asks for
 * nothing but text); this is where the thinking happens, in a batch, when
 * there is attention to spare for it.
 *
 * The gate on Phase 2 is twenty captures triaged in under two minutes without
 * a mouse — six seconds each — which is why a row expands in place rather than
 * opening a dialog, and why Enter in the title field commits.
 */
export default function Inbox() {
  const [showTriaged, setShowTriaged] = useState(false);
  const rows = useListMotion<HTMLUListElement>();
  const captures = useCaptures({ untriagedOnly: !showTriaged });

  const list = showTriaged ? captures.data : captures.data.filter((c) => !c.triaged);
  const waiting = captures.data.filter((c) => !c.triaged).length;

  if (captures.error) {
    return (
      <div className="mx-auto max-w-(--content-max) px-6 md:px-10 py-10">
        <ErrorState message={captures.error.message} />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[72ch] px-6 md:px-10 py-10 md:py-14">
      <header className="flex flex-col gap-4 mb-9 animate-rise">
        <div className="flex items-end justify-between gap-6 flex-wrap">
          <div className="flex flex-col gap-2">
            <h1 className="font-display text-2xl leading-none">Inbox</h1>
            <p className="text-sm text-ink-lo prose-col">
              {waiting === 0
                ? 'Nothing waiting.'
                : `${String(waiting)} to sort. Tap one to give it a type and an area.`}
            </p>
          </div>
          <Button size="sm" onClick={() => { openCapture(); }}>
            <Plus size={12} strokeWidth={1.5} />
            Capture
          </Button>
        </div>

        <span className="self-start">
          <ToggleChip on={showTriaged} onClick={() => { setShowTriaged((v) => !v); }}>
            Show already triaged
          </ToggleChip>
        </span>
      </header>

      <McpInboxSection />

      {!captures.hydrated ? (
        <SkeletonRows rows={6} />
      ) : list.length === 0 ? (
        <Empty
          icon={<InboxIcon strokeWidth={1.5} />}
          title="Nothing waiting."
          action={
            <Button size="sm" variant="ghost" onClick={() => { openCapture(); }}>
              Capture a thought
            </Button>
          }
        />
      ) : (
        <ul ref={rows} className="flex flex-col">
          {list.map((c) => (
            <TriageRow key={c.id} capture={c} />
          ))}
        </ul>
      )}
    </div>
  );
}
