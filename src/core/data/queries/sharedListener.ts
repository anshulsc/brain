export interface ListenerState {
  error: Error | null;
}

export interface ActiveListenerStats {
  /** Number of live underlying subscriptions currently open. */
  activeCount: number;
  /** Total attached observers across all active subscriptions. */
  observerCount: number;
  /** Keys of all currently open subscriptions (for runtime telemetry / OPT-15). */
  keys: string[];
}

type Observer = (state: ListenerState) => void;
type Stop = () => void;

interface Entry {
  key: string;
  state: ListenerState | null;
  observers: Set<Observer>;
  stop: Stop | null;
}

const registry = new WeakMap<object, Map<string, Entry>>();
const activeEntries = new Set<Entry>();

/** Telemetry snapshot of active shared listeners (consumed by OPT-15 runtime health HUD). */
export function getActiveListenerStats(): ActiveListenerStats {
  let observerCount = 0;
  const keys: string[] = [];
  for (const entry of activeEntries) {
    observerCount += entry.observers.size;
    keys.push(entry.key);
  }
  return {
    activeCount: activeEntries.size,
    observerCount,
    keys,
  };
}

/** One external subscription per owner and key, with the latest state replayed
 * to late observers. The final observer tears the external subscription down. */
export function shareListener(
  owner: object,
  key: string,
  start: (notify: Observer) => Stop,
  observer: Observer,
): Stop {
  let entries = registry.get(owner);
  if (!entries) {
    entries = new Map();
    registry.set(owner, entries);
  }

  let entry = entries.get(key);
  if (entry) {
    entry.observers.add(observer);
    if (entry.state) observer(entry.state);
  } else {
    const observers = new Set<Observer>([observer]);
    entry = { key, state: null, observers, stop: null };
    entries.set(key, entry);
    activeEntries.add(entry);
    const current = entry;
    try {
      current.stop = start((state) => {
        current.state = state;
        for (const notify of current.observers) notify(state);
      });
    } catch (err) {
      activeEntries.delete(current);
      if (entries.get(key) === current) entries.delete(key);
      throw err;
    }
  }

  const subscribed = entry;
  return () => {
    subscribed.observers.delete(observer);
    if (subscribed.observers.size > 0) return;
    activeEntries.delete(subscribed);
    if (entries.get(key) === subscribed) entries.delete(key);
    subscribed.stop?.();
  };
}
