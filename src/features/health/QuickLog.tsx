import { useState } from 'react';
import { Droplet, Moon, Smile, Utensils, type LucideIcon } from 'lucide-react';

import { useDeleteEvent, useLogEvent } from '@/core/data/mutations';
import { HEALTH_KINDS, dailyId, today, valueFor, type HealthKindMeta } from '@/core/domain/events';
import { haptic, toastError } from '@/core/state/toast';
import { cx } from '@/core/utils/cx';
import type { BrainEvent } from '@/types/event';

/**
 * Sleep, mood, water, meals — two taps each (memory/reports/delivery-history.md Phase 6).
 *
 * Tap one opens the row of values; tap two commits and closes it. That is the
 * entire interaction: no number pad, no slider, no save button. The choices are
 * coarse on purpose — the difference between 7 and 7.25 hours of sleep is not
 * information, and pretending otherwise is what makes people stop logging.
 *
 * One event per kind per day, with a derived id, so logging twice corrects
 * rather than duplicates. Tapping the value already recorded clears it.
 */
// Keyed to the health kinds only. The other event kinds are logged elsewhere
// and never draw an icon here, so listing them would be filler that has to be
// kept in step with the union for no benefit.
const ICONS: Record<HealthKindMeta['kind'], LucideIcon> = {
  sleep: Moon,
  mood: Smile,
  water: Droplet,
  meals: Utensils,
};

export function QuickLog({ events }: { events: readonly BrainEvent[] }) {
  const [open, setOpen] = useState<HealthKindMeta['kind'] | null>(null);
  const date = today();

  return (
    <section aria-labelledby="health-h" className="flex flex-col gap-3">
      <h2
        id="health-h"
        className="text-2xs uppercase tracking-[0.14em] text-ink-lo border-b border-hair pb-2"
      >
        Body
      </h2>

      <div className="flex flex-col gap-1.5">
        {HEALTH_KINDS.map((meta) => (
          <HealthRow
            key={meta.kind}
            meta={meta}
            date={date}
            logged={valueFor(events, meta.kind, date)}
            open={open === meta.kind}
            onOpen={() => { setOpen(open === meta.kind ? null : meta.kind); }}
            onDone={() => { setOpen(null); }}
          />
        ))}
      </div>
    </section>
  );
}

function HealthRow({
  meta,
  date,
  logged,
  open,
  onOpen,
  onDone,
}: {
  meta: HealthKindMeta;
  date: string;
  logged: number | undefined;
  open: boolean;
  onOpen: () => void;
  onDone: () => void;
}) {
  const log = useLogEvent();
  const remove = useDeleteEvent();
  const Icon = ICONS[meta.kind];
  const id = dailyId(meta.kind, date);

  const choose = (value: number) => {
    haptic();
    onDone();
    if (logged === value) {
      remove.mutate(id, { onError: () => { toastError(`Could not clear ${meta.label}`); } });
      return;
    }
    log.mutate(
      { id, kind: meta.kind, date, areas: ['health'], value, unit: meta.unit },
      { onError: () => { toastError(`Could not log ${meta.label}`); } },
    );
  };

  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        aria-expanded={open}
        onClick={onOpen}
        className="flex items-center gap-3 min-h-8 py-1 -mx-2 px-2 rounded-xs text-left hover:bg-raised transition-colors duration-(--duration-micro)"
      >
        <Icon
          size={14}
          strokeWidth={1.5}
          aria-hidden
          className={cx('shrink-0', logged === undefined ? 'text-ink-faint' : 'text-accent')}
        />
        <span className="text-sm text-ink grow">{meta.label}</span>
        <span
          className={cx(
            'tnum text-xs shrink-0',
            logged === undefined ? 'text-ink-faint' : 'text-ink-hi',
          )}
        >
          {logged === undefined ? '—' : meta.format(logged)}
        </span>
      </button>

      {open && (
        <div className="flex flex-wrap gap-1 pb-1">
          {meta.choices.map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => { choose(value); }}
              className={cx(
                'h-8 min-w-10 px-2 rounded-xs border text-2xs tnum',
                'transition-colors duration-(--duration-micro)',
                logged === value
                  ? 'border-accent/50 bg-accent-soft text-ink-hi'
                  : 'border-hair text-ink-lo hover:border-soft hover:text-ink',
              )}
            >
              {meta.format(value)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
