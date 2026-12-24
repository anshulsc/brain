/**
 * The two pieces of motion CSS cannot do alone: easing out something React has
 * already removed, and reading the motion tokens for the Web Animations API.
 * Everything else lives in styles/globals.css.
 */

export const prefersStill = (): boolean =>
  matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The house curve and duration, for `element.animate`. */
export function motionTiming(): KeyframeAnimationOptions {
  const root = getComputedStyle(document.documentElement);
  const duration = root.getPropertyValue('--duration-std').trim();
  return {
    // A minifier may write 200ms as .2s.
    duration: parseFloat(duration) * (duration.endsWith('ms') ? 1 : 1000),
    easing: root.getPropertyValue('--ease-out').trim(),
  };
}

/** The stacking level an element was drawn at, which its copy needs once it sits in <body>. */
function layerOf(el: HTMLElement): string {
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    const { zIndex } = getComputedStyle(node);
    if (zIndex !== 'auto') return zIndex;
  }
  return 'auto';
}

/**
 * Ref for a surface that should leave the way it arrived. React removes a closed
 * dialog at once, so an inert copy plays the `.surface` exit in its place. Callers
 * keep their plain `if (!open) return null`, and nothing waits on an animation.
 * When a whole screen goes, its rows go with it and play nothing.
 */
export function leaves(el: HTMLElement | null): (() => void) | undefined {
  if (!el) return undefined;
  return () => {
    const box = el.getBoundingClientRect();
    const parent = el.parentElement;
    const zIndex = layerOf(el);
    const copy = el.cloneNode(true) as HTMLElement;
    const from = [el, ...el.querySelectorAll('*')];
    const scrolled = [copy, ...copy.querySelectorAll('*')].flatMap((node, at) => {
      const top = from[at]?.scrollTop ?? 0;
      return top > 0 ? [{ node, top }] : [];
    });

    queueMicrotask(() => {
      // Strict Mode detaches and re-attaches refs without removing anything.
      if (el.isConnected || !parent?.isConnected || box.width === 0) return;
      copy.inert = true;
      copy.setAttribute('aria-hidden', 'true');
      copy.removeAttribute('id');
      for (const node of copy.querySelectorAll('[id]')) node.removeAttribute('id');
      copy.classList.add('leaving');
      Object.assign(copy.style, {
        position: 'fixed',
        inset: 'auto',
        top: `${String(box.top)}px`,
        left: `${String(box.left)}px`,
        width: `${String(box.width)}px`,
        height: `${String(box.height)}px`,
        margin: '0',
        listStyle: 'none',
        zIndex,
        translate: 'none',
      });
      document.body.append(copy);
      for (const { node, top } of scrolled) node.scrollTop = top;
      const exits = copy.getAnimations({ subtree: true }).map((exit) => exit.finished);
      void Promise.allSettled(exits).then(() => {
        copy.remove();
      });
    });
  };
}
