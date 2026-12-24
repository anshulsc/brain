import { useSyncExternalStore } from 'react';

import { today } from '@/core/domain/events';

const MINUTE = 60_000;
/** Often enough that the minute is never far behind, and it catches up by itself after sleep. */
const CHECK_MS = 10_000;

function subscribe(onChange: () => void): () => void {
  const timer = window.setInterval(onChange, CHECK_MS);
  window.addEventListener('focus', onChange);
  return () => {
    window.clearInterval(timer);
    window.removeEventListener('focus', onChange);
  };
}

const minute = (): number => Math.floor(Date.now() / MINUTE);

/** The current time, to the minute. */
export const useNow = (): Date => new Date(useSyncExternalStore(subscribe, minute) * MINUTE);

/** Today's date, `yyyy-MM-dd`. It changes at midnight: the Mac app stays open for days. */
export const useToday = (): string => useSyncExternalStore(subscribe, today);
