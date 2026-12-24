import { useMemo } from 'react';
import { CalendarClock } from 'lucide-react';

import { useNodes } from '@/core/data/queries';
import { Button } from '@/components/ui/Button';
import { Empty, ErrorState, SkeletonRows } from '@/components/ui/Feedback';
import { AreaDot } from '@/components/ui/Chip';
import { slotHours } from '@/core/domain/slots';
import { openNewNode, openNode } from '@/core/state/ui';
import { cx } from '@/core/utils/cx';
import type { BrainNode } from '@/types/node';

/**
 * The weekly plan: 49 `ritual` nodes laid back out as the grid they came from.
 *
 * These are the one node type that is meaningless in a list — "Wake, exercise"
 * tells you nothing without the day and the slot beside it, and forty-nine of
 * them in the Library is forty-nine rows of noise. Given a grid they become
 * readable again, and today's column is the one that matters.
 *
 * Slots come from the data rather than a hardcoded list, ordered by the hour
 * in their own label ("Morning (6-9am)"), so a slot added later appears in the
 * right place without a code change.
 */
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Monday is column 0; `Date.getDay()` makes Sunday 0. */
const todayColumn = (): number => (new Date().getDay() + 6) % 7;

const dayOf = (n: BrainNode): number | null => {
  const d = n.fields.day;
  return typeof d === 'number' && d >= 0 && d <= 6 ? d : null;
};
const slotOf = (n: BrainNode): string =>
  typeof n.fields.slot === 'string' && n.fields.slot ? n.fields.slot : 'Unscheduled';

/** Slots that name no hours come last. */
const slotStart = (slot: string): number => slotHours(slot)?.start ?? Infinity;

export default function Week() {
  const nodes = useNodes({ type: 'ritual' });
  const column = todayColumn();

  const { slots, grid } = useMemo(() => {
    const bySlot = new Map<string, (BrainNode | null)[]>();
    for (const n of nodes.data) {
      const day = dayOf(n);
      if (day === null) continue;
      const slot = slotOf(n);
      const row = bySlot.get(slot) ?? Array.from({ length: 7 }, () => null);
      row[day] = n;
      bySlot.set(slot, row);
    }
    const ordered = [...bySlot.keys()].sort((a, b) => (slotStart(a) < slotStart(b) ? -1 : slotStart(a) > slotStart(b) ? 1 : a.localeCompare(b)));
    return { slots: ordered, grid: bySlot };
  }, [nodes.data]);

  if (nodes.error) {
    return (
      <div className="mx-auto max-w-(--content-max) px-6 md:px-10 py-10">
        <ErrorState message={nodes.error.message} />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-(--content-max) px-6 md:px-10 py-10 md:py-14">
      <header className="flex flex-col gap-2 mb-9 animate-rise">
        <h1 className="font-display text-2xl leading-none">The week</h1>
        <p className="text-sm text-ink-lo prose-col">
          The shape a normal week is meant to have. Tap any block to edit it.
        </p>
      </header>

      {!nodes.hydrated ? (
        <SkeletonRows rows={7} />
      ) : slots.length === 0 ? (
        <Empty icon={<CalendarClock strokeWidth={1.5} />} title="No weekly plan yet." action={<Button size="sm" onClick={() => { openNewNode('ritual'); }}>Add a ritual</Button>} />
      ) : (
        // Scrolls sideways on a phone rather than reflowing: a week that wraps
        // is not a week (wide content scrolls in its own container).
        <div className="overflow-x-auto -mx-6 px-6 md:mx-0 md:px-0">
          <table className="w-full min-w-[720px] border-collapse">
            <thead>
              <tr>
                <th scope="col" className="w-[14ch]" />
                {DAYS.map((day, i) => (
                  <th
                    key={day}
                    scope="col"
                    className={cx(
                      'text-left px-2 pb-2 border-b border-hair',
                      'text-2xs uppercase tracking-[0.14em] font-normal',
                      i === column ? 'text-ink-hi' : 'text-ink-lo',
                    )}
                  >
                    <span className="hidden lg:inline">{day}</span>
                    <span className="lg:hidden">{SHORT[i]}</span>
                    {i === column && <span className="ml-1.5 text-accent">·</span>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {slots.map((slot) => (
                <tr key={slot}>
                  <th
                    scope="row"
                    className="align-top py-2 pr-3 text-left text-2xs text-ink-faint font-normal border-b border-hair"
                  >
                    {slot}
                  </th>
                  {Array.from({ length: 7 }, (_, day) => {
                    const node = grid.get(slot)?.[day] ?? null;
                    return (
                      <td
                        key={day}
                        className={cx(
                          'align-top border-b border-hair p-0',
                          day === column && 'bg-raised/40',
                        )}
                      >
                        {node ? (
                          <button
                            type="button"
                            onClick={() => { openNode(node.id); }}
                            className="w-full h-full flex items-start gap-1.5 px-2 py-2 text-left hover:bg-raised transition-colors duration-(--duration-micro)"
                          >
                            {node.areas[0] && (
                              <span className="mt-[5px]">
                                <AreaDot area={node.areas[0]} size={5} />
                              </span>
                            )}
                            <span className="text-xs text-ink leading-snug">{node.title}</span>
                          </button>
                        ) : (
                          <span className="block px-2 py-2 text-xs text-ink-faint">—</span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
