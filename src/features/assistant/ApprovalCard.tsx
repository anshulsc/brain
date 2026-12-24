import { Check, X } from 'lucide-react';

import { Button } from '@/components/ui/Button';
import { Fold } from '@/components/ui/Fold';
import { openNode } from '@/core/state/ui';
import { cx } from '@/core/utils/cx';
import type { ChangeItem } from './transcriptGroup';

const STATE_LABEL: Record<Exclude<ChangeItem['state'], 'pending'>, string> = {
  applying: 'Saving',
  uncertain: 'Needs a check',
  approved: 'Done',
  declined: 'Skipped',
  failed: 'Failed',
};

const STATE_TONE: Partial<Record<ChangeItem['state'], string>> = {
  approved: 'text-positive',
  failed: 'text-negative',
  uncertain: 'text-warning',
};

function ChangeRow({
  item,
  alone,
  onDecide,
}: {
  item: ChangeItem;
  /** The only change in its card, so its Approve is the card's main action. */
  alone: boolean;
  onDecide: (approve: boolean) => void;
}) {
  const uncertain = item.state === 'uncertain';
  const open = item.state === 'pending' || uncertain;
  const nodeId = item.state === 'approved' ? item.nodeId : undefined;
  return (
    <li className="border-t border-hair px-3.5 py-3 first:border-0">
      <div className="flex items-baseline justify-between gap-3 text-2xs">
        <p className="text-ink-lo">{item.card.verb}</p>
        {item.state !== 'pending' && (
          <p key={item.state} className={cx('surface shrink-0', STATE_TONE[item.state] ?? 'text-ink-faint')}>
            {STATE_LABEL[item.state]}
          </p>
        )}
      </div>
      <p
        className={cx(
          'mt-0.5 text-sm break-words transition-colors duration-(--duration-std)',
          item.state === 'declined' ? 'text-ink-faint' : 'text-ink-hi',
        )}
      >
        {item.card.title}
      </p>
      {item.card.rows.length > 0 && (
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          {item.card.rows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-ink-faint">{label}</dt>
              <dd className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-ink">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {item.detail && <p className="mt-2 text-2xs text-negative">{item.detail}</p>}
      {nodeId !== undefined && (
        <button
          type="button"
          onClick={() => { openNode(nodeId); }}
          className="press mt-1.5 text-2xs text-ink-lo hover:text-ink-hi"
        >
          Open note
        </button>
      )}
      <Fold open={open}>
        <div className="flex gap-1.5 pt-2.5">
          <Button variant={alone ? 'accent' : 'quiet'} size="sm" onClick={() => { onDecide(true); }}>
            <Check size={12} strokeWidth={2} aria-hidden />
            {uncertain ? 'Retry change' : 'Approve'}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => { onDecide(false); }}>
            <X size={12} strokeWidth={2} aria-hidden />
            {uncertain ? 'Do not retry' : 'Skip'}
          </Button>
        </div>
      </Fold>
    </li>
  );
}

/** Changes asked for together sit in one card, each with its own answer. */
export function ApprovalCard({
  entries,
  onDecide,
  onApproveAll,
}: {
  entries: readonly ChangeItem[];
  onDecide: (callId: string, approve: boolean) => void;
  onApproveAll: () => void;
}) {
  const pending = entries.filter((entry) => entry.state === 'pending').length;
  const asking = pending > 0 || entries.some((entry) => entry.state === 'uncertain');
  return (
    <li
      className={cx(
        'surface from-below mt-3 overflow-hidden rounded-md border bg-raised/70 transition-colors duration-(--duration-std)',
        asking ? 'border-warning/45' : 'border-hair',
      )}
    >
      <ul>
        {entries.map((entry) => (
          <ChangeRow
            key={entry.call.id}
            item={entry}
            alone={entries.length === 1}
            onDecide={(approve) => { onDecide(entry.call.id, approve); }}
          />
        ))}
      </ul>
      {entries.length > 1 && (
        <Fold open={pending > 1}>
          <div className="border-t border-hair px-3.5 py-3">
            <Button variant="accent" size="sm" onClick={onApproveAll}>
              Approve all {pending}
            </Button>
          </div>
        </Fold>
      )}
    </li>
  );
}
