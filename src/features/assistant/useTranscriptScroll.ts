import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { prefersStill } from '@/core/utils/motion';
import { isAtTranscriptEnd, planTranscriptFollow } from './transcriptScroll';

interface Args {
  active: boolean;
  /** A different conversation opens at its end; the same one glides to it. */
  conversation: string;
  itemCount: number;
  ownMessage: boolean;
  busy: boolean;
}

/** Time constant of the glide: how long the view takes to close most of the distance. */
const GLIDE_MS = 90;

/** Explicit ownership of the transcript's scrollport; no closest() DOM guesses. */
export function useTranscriptScroll({ active, conversation, itemCount, ownMessage, busy }: Args) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const glide = useRef(0);
  const settledIn = useRef<string | null>(null);
  const [showJump, setShowJump] = useState(false);

  const stopGlide = useCallback(() => {
    cancelAnimationFrame(glide.current);
    glide.current = 0;
  }, []);
  useEffect(() => stopGlide, [stopGlide]);

  const scrollToEnd = useCallback((instant: boolean) => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const end = (): number => scroller.scrollHeight - scroller.clientHeight;
    if (instant || prefersStill()) {
      stopGlide();
      scroller.scrollTop = end();
      return;
    }
    // Far away, skip ahead so the glide is always about one screen.
    scroller.scrollTop = Math.max(scroller.scrollTop, end() - scroller.clientHeight);
    // One glide at a time: it reads the end again on every frame, so new text only moves its goal.
    if (glide.current !== 0) return;
    let last = performance.now();
    glide.current = requestAnimationFrame(function step(now) {
      const left = end() - scroller.scrollTop;
      if (left <= 1) {
        scroller.scrollTop = end();
        glide.current = 0;
        return;
      }
      scroller.scrollTop += Math.max(1, left * (1 - Math.exp((last - now) / GLIDE_MS)));
      last = now;
      glide.current = requestAnimationFrame(step);
    });
  }, [stopGlide]);

  const jumpToLatest = useCallback(() => {
    pinned.current = true;
    setShowJump(false);
    scrollToEnd(false);
  }, [scrollToEnd]);

  const onScroll = useCallback(() => {
    const scroller = scrollerRef.current;
    // Our own glide passes through "not at the end"; only the reader can leave it.
    if (!scroller || glide.current !== 0) return;
    pinned.current = isAtTranscriptEnd(scroller);
    setShowJump(!pinned.current);
  }, []);

  /** The reader took hold of the scrollport: let go at once. */
  const onReader = useCallback(() => {
    if (glide.current === 0) return;
    stopGlide();
    pinned.current = false;
  }, [stopGlide]);

  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!active || !scroller) return;
    const arriving = settledIn.current !== conversation;
    settledIn.current = conversation;
    const plan = planTranscriptFollow(scroller, arriving || pinned.current, ownMessage);
    pinned.current = plan.pinned;
    setShowJump(!plan.pinned);
    if (plan.top !== null) scrollToEnd(arriving);
  }, [active, conversation, itemCount, ownMessage, busy, scrollToEnd]);

  // Text, folds and images all change the height; follow them if the reader is at the end.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const content = contentRef.current;
    if (!active || !scroller || !content) return;
    const observer = new ResizeObserver(() => {
      if (pinned.current) scrollToEnd(false);
    });
    observer.observe(content);
    observer.observe(scroller);
    return () => {
      observer.disconnect();
    };
  }, [active, scrollToEnd]);

  return {
    scrollerRef,
    contentRef,
    showJump,
    jumpToLatest,
    scrollHandlers: {
      onScroll,
      onWheel: (event: React.WheelEvent) => { if (event.deltaY < 0) onReader(); },
      onTouchMove: onReader,
      onPointerDown: onReader,
      onKeyDown: onReader,
    },
  };
}
