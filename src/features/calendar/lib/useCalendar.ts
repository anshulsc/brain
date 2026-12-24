import { useCallback, useEffect, useRef, useState } from 'react';
import { calendarBridge, calendarError, type CalendarMutation, type CalendarSnapshot } from '@/core/desktop/calendarBridge';

export function useCalendar(range: { start: string; end: string }, enabled = true) {
  const [snapshot, setSnapshot] = useState<CalendarSnapshot | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const mounted = useRef(true);

  const refresh = useCallback(async () => {
    if (!mounted.current) return;
    const expected = ++generation.current;
    if (!enabled) {
      setSnapshot(null);
      setError(null);
      setLoading(false);
      setRefreshing(false);
      return;
    }
    setRefreshing(true);
    try {
      const next = await calendarBridge().read(range);
      if (generation.current !== expected) return;
      setSnapshot(next);
      setError(null);
    } catch (reason) {
      if (generation.current === expected) setError(calendarError(reason));
    } finally {
      if (generation.current === expected) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [enabled, range]);

  useEffect(() => { void Promise.resolve().then(refresh); }, [refresh]);
  useEffect(() => {
    if (!enabled) return;
    const again = (): void => { void refresh(); };
    // Apple says when something changes. Google does not, and neither does System Settings
    // when access is granted there, so coming back to the window reads again.
    window.addEventListener('focus', again);
    const unsubscribe = calendarBridge().onChanged(again);
    return () => {
      window.removeEventListener('focus', again);
      unsubscribe();
    };
  }, [enabled, refresh]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current += 1;
    };
  }, []);

  const apply = useCallback(async (mutation: CalendarMutation) => {
    const result = await calendarBridge().apply(mutation);
    await refresh();
    return result;
  }, [refresh]);

  return { snapshot, loading, refreshing, error, refresh, apply, setSnapshot };
}
