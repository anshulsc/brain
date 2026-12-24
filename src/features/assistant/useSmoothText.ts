import { useEffect, useRef, useState } from 'react';

import { prefersStill } from '@/core/utils/motion';
import { nextReveal } from '@/features/assistant/core/smoothText';

/** Rendering Markdown on every frame costs more than the eye can use. */
const TICK_MS = 32;

/** The part of a reply to show now. A reply opened from history is shown whole. */
export function useSmoothText(target: string, live: boolean): string {
  const [shown, setShown] = useState(() => (live && !prefersStill() ? 0 : target.length));
  const latest = useRef(target);
  useEffect(() => {
    latest.current = target;
  }, [target]);

  const behind = shown < target.length;
  useEffect(() => {
    if (!behind) return;
    let last = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      if (now - last >= TICK_MS) {
        const elapsed = now - last;
        last = now;
        setShown((at) => (prefersStill() ? latest.current.length : nextReveal(latest.current, at, elapsed)));
      }
      frame = requestAnimationFrame(tick);
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [behind]);

  return target.slice(0, shown);
}
