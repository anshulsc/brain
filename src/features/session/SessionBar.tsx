import { useEffect, useState } from 'react';
import { Square } from 'lucide-react';

import { useStopSession } from './useStopSession';
import { clock, duration, IMPLAUSIBLE_MINUTES, minutesSince, useSession } from '@/core/state/session';
import { openNode } from '@/core/state/ui';
import { cx } from '@/core/utils/cx';

/**
 * The running-session bar (memory/reports/delivery-history.md Phase 6).
 *
 * It is always on screen while a session runs, because a timer you cannot see
 * is a timer you forget to stop — and a forgotten timer poisons the very
 * numbers it exists to produce.
 *
 * The clock re-renders once a second but never counts: it re-reads the wall
 * clock, so a throttled background tab and a sleeping laptop both come back
 * with the right answer.
 */
export function SessionBar() {
  const running = useSession((s) => s.running);
  const stop = useStopSession();

  // `now` is state rather than a `Date.now()` read during render: the clock has
  // to advance on its own, and reading the wall clock while rendering makes the
  // component impure. The interval only republishes the time — it never
  // accumulates, so a throttled tab still comes back correct.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => { setNow(Date.now()); }, 1000);
    return () => { clearInterval(id); };
  }, [running]);

  if (!running) return null;

  const minutes = minutesSince(running.startedAt, now);
  const overlong = minutes >= IMPLAUSIBLE_MINUTES;

  return (
    <div
      role="status"
      className={cx(
        'fixed z-40 left-1/2 -translate-x-1/2 bottom-[calc(var(--tabbar-clearance)+env(safe-area-inset-bottom,0px))] md:bottom-4 md:left-[calc(var(--rail-w)+1rem)] md:translate-x-0',
        'flex items-center gap-3 h-9 pl-3 pr-1.5 rounded-sm',
        'glass bg-raised/95 backdrop-blur-sm border shadow-(--shadow-overlay)',
        overlong ? 'border-warning/40' : 'border-soft',
      )}
    >
      <span
        className={cx('tnum font-mono text-xs', overlong ? 'text-warning' : 'text-ink-hi')}
        aria-label={`${duration(minutes)} elapsed`}
      >
        {clock(running.startedAt, now)}
      </span>
      <button
        type="button"
        onClick={() => { openNode(running.nodeId); }}
        className="max-w-[22ch] truncate text-xs text-ink-lo hover:text-ink-hi transition-colors duration-(--duration-micro)"
      >
        {running.title}
      </button>
      {overlong && (
        <span className="text-2xs text-warning" title="Longer than eight hours — left running?">
          left running?
        </span>
      )}
      <button
        type="button"
        onClick={stop}
        aria-label="Stop the session"
        className="grid place-items-center size-6 rounded-xs text-ink-faint hover:text-negative hover:bg-inset transition-colors duration-(--duration-micro)"
      >
        <Square size={12} strokeWidth={2} fill="currentColor" />
      </button>
    </div>
  );
}
