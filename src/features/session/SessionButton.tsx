import { Play, Square } from 'lucide-react';

import { useStopSession } from './useStopSession';
import { duration, startSession, useSession } from '@/core/state/session';
import { cx } from '@/core/utils/cx';
import type { BrainEvent } from '@/types/event';
import type { BrainNode } from '@/types/node';

/**
 * Start or stop timing this node, and show what it has already cost.
 *
 * The total is the reason the button is worth having. A timer that only ever
 * counts forward tells you nothing; "6h 20m so far" next to a course you
 * thought you had barely started is the sentence that changes a decision.
 *
 * Stopping is delegated to the session bar, which owns the write — one place
 * files a session, so there is one place where that can be wrong.
 */
export function SessionButton({
  node,
  events,
}: {
  node: BrainNode;
  events: readonly BrainEvent[];
}) {
  const running = useSession((s) => s.running);
  const stop = useStopSession();
  const isThis = running?.nodeId === node.id;
  const busyElsewhere = running !== null && !isThis;

  const logged = events.reduce(
    (sum, e) => (e.kind === 'session' && e.nodeId === node.id ? sum + (e.value ?? 0) : sum),
    0,
  );

  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        disabled={busyElsewhere}
        title={
          busyElsewhere
            ? `Already timing "${running.title}" — stop that first`
            : isThis
              ? 'Stop the session'
              : 'Start a session'
        }
        onClick={() => {
          if (isThis) stop();
          else startSession(node.id, node.title);
        }}
        className={cx(
          // h-5 is 20px — the hit ring carries the 24px target floor (2.5.8).
          'hit-target inline-flex items-center gap-1.5 h-5 px-1.5 rounded-xs border text-2xs font-mono',
          'transition-colors duration-(--duration-micro)',
          isThis
            ? 'border-accent/50 bg-accent-soft text-ink-hi'
            : 'border-dashed border-hair text-ink-faint hover:text-ink-lo hover:border-soft',
          busyElsewhere && 'opacity-40 cursor-not-allowed',
        )}
      >
        {isThis ? (
          <Square size={9} strokeWidth={2} fill="currentColor" aria-hidden />
        ) : (
          <Play size={9} strokeWidth={2} fill="currentColor" aria-hidden />
        )}
        {isThis ? 'timing' : 'session'}
      </button>

      {logged > 0 && (
        <span className="tnum text-2xs text-ink-faint" title="Time logged in the last 90 days">
          {duration(logged)} so far
        </span>
      )}
    </span>
  );
}
