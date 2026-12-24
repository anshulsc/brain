import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

import { motionTiming, prefersStill } from '@/core/utils/motion';

/** Where each row sits inside its list, so scrolling and page shifts do not count as movement. */
function measure(list: HTMLElement): Map<Element, number> {
  const top = list.getBoundingClientRect().top;
  return new Map(Array.from(list.children, (row) => [row, row.getBoundingClientRect().top - top]));
}

/**
 * Rows slide to their new place when one is added, removed or reordered, instead of
 * jumping. Use it in the component that maps the rows, with stable keys; give a row
 * `ref={leaves}` and `.surface` if it should also fade out.
 */
export function useListMotion<T extends HTMLElement>(): RefObject<T | null> {
  const ref = useRef<T>(null);
  const places = useRef(new Map<Element, number>());

  // On every commit: any render of the owner may have changed the rows.
  useLayoutEffect(() => {
    const list = ref.current;
    const before = places.current;
    places.current = list ? measure(list) : new Map<Element, number>();
    if (before.size === 0 || prefersStill()) return;
    for (const [row, top] of places.current) {
      const was = before.get(row);
      if (was === undefined || Math.abs(was - top) < 1) continue;
      row.animate([{ transform: `translateY(${String(was - top)}px)` }, { transform: 'none' }], motionTiming());
    }
  });

  // A row that opens in place moves its neighbours without a render here.
  useEffect(() => {
    const list = ref.current;
    if (!list) return;
    const observer = new ResizeObserver(() => {
      places.current = measure(list);
    });
    observer.observe(list);
    return () => {
      observer.disconnect();
    };
  });

  return ref;
}
