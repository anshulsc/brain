import { Check, Monitor, PenLine, X } from 'lucide-react';

import type { HandsFreeApproval } from '@shared/ipc/handsfree';
import { Button } from '@/components/ui/Button';

interface ApprovalCardProps {
  approval: HandsFreeApproval;
  /** How many more are queued behind this one. */
  waiting: number;
  hint: string;
  onDecide: (approve: boolean) => void;
}

/** One decision at a time: what will happen, then the two answers, always in the same place. */
export function ApprovalCard({ approval, waiting, hint, onDecide }: ApprovalCardProps) {
  const isComputer = approval.preview !== null;
  const Icon = isComputer ? Monitor : PenLine;

  return (
    <div className="flex min-h-0 grow flex-col">
      <div className="orb-scroll flex min-h-0 grow flex-col gap-2.5 overflow-y-auto px-4 pb-3">
        <div className="flex items-center justify-between gap-2 font-mono text-2xs uppercase tracking-[0.1em] text-ink-lo">
          <span className="flex min-w-0 items-center gap-1.5">
            <Icon size={12} strokeWidth={1.75} className="shrink-0 text-warning" aria-hidden />
            <span className="truncate">{approval.verb}</span>
          </span>
          {waiting > 0 && <span className="shrink-0">+{waiting} more</span>}
        </div>

        <p className="break-words text-xs font-medium leading-snug text-ink-hi">{approval.title}</p>

        {approval.preview && (
          <img
            src={approval.preview}
            alt="Screen where this action will happen"
            className="max-h-44 w-full rounded-sm border border-hair bg-void object-contain"
          />
        )}

        {approval.rows.length > 0 && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 rounded-sm bg-inset p-2.5 text-2xs">
            {approval.rows.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="font-mono text-2xs uppercase text-ink-lo">{label}</dt>
                <dd className="whitespace-pre-wrap break-words text-ink">{value}</dd>
              </div>
            ))}
          </dl>
        )}

        <p className="text-2xs leading-snug text-ink-lo">{hint}</p>
      </div>

      <div className="flex items-center gap-2 px-4 pb-3">
        <Button
          variant="accent"
          size="sm"
          className="grow"
          onClick={() => {
            onDecide(true);
          }}
        >
          <Check size={14} strokeWidth={2.5} aria-hidden />
          <span>Approve</span>
          <kbd className="font-mono text-2xs opacity-70">↵</kbd>
        </Button>
        <Button
          variant="quiet"
          size="sm"
          onClick={() => {
            onDecide(false);
          }}
        >
          <X size={14} strokeWidth={2} aria-hidden />
          <span>Skip</span>
        </Button>
      </div>
    </div>
  );
}
