import { useLogEvent } from '@/core/data/mutations';
import { useNodes } from '@/core/data/queries';
import { today } from '@/core/domain/events';
import { haptic, toastError, toastUndo } from '@/core/state/toast';
import { duration, MIN_MINUTES, useSession } from '@/core/state/session';

/**
 * Stop the running session and file it.
 *
 * This is one hook rather than an inline handler because two controls stop a
 * session — the bar and the button on the node — and the first draft had the
 * button call `stop()` straight on the store, which cleared the timer and
 * silently threw the session away. Filing has one home so it cannot be
 * half-implemented in the second place.
 *
 * The id is derived from the start instant, so a stop replayed from an offline
 * queue overwrites rather than filing the same hour twice.
 */
export function useStopSession(): () => void {
  const log = useLogEvent();
  const nodes = useNodes();

  return () => {
    const done = useSession.getState().stop();
    if (!done) return;
    haptic();

    // Under a minute is a mis-tap, not work.
    if (done.minutes < MIN_MINUTES) return;

    const node = nodes.data.find((n) => n.id === done.session.nodeId);

    log.mutate(
      {
        id: `session_${String(done.session.startedAt)}`,
        kind: 'session',
        date: today(),
        nodeId: done.session.nodeId,
        // A session belongs to the areas of the thing it was spent on. This is
        // what makes "hours by area" a measurement rather than a guess.
        areas: node?.areas ?? [],
        value: done.minutes,
        unit: 'min',
        meta: { startedAt: done.session.startedAt },
      },
      {
        onSuccess: () => {
          toastUndo(`${duration(done.minutes)} on ${done.session.title}`, () => {
            useSession.getState().start(done.session.nodeId, done.session.title);
          });
        },
        onError: () => { toastError('Could not save the session'); },
      },
    );
  };
}
