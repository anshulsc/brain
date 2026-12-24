import { useSyncExternalStore } from 'react';

/**
 * The one breakpoint the app branches on in JavaScript: node detail is a right
 * panel above it and a bottom sheet below (DESIGN.md §6). Everything else is
 * done in CSS, where it belongs.
 *
 * `useSyncExternalStore` rather than an effect + state: it reads the correct
 * value on the very first render, so the panel does not mount as a sheet and
 * then jump.
 */
const QUERY = '(min-width: 768px)';

const subscribe = (onChange: () => void): (() => void) => {
  const mql = window.matchMedia(QUERY);
  mql.addEventListener('change', onChange);
  return () => {
    mql.removeEventListener('change', onChange);
  };
};

export function useIsDesktop(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(QUERY).matches,
    () => true,
  );
}
