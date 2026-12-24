/**
 * The overlay stack. CLAUDE.md §Code and UI says "Escape closes overlays"; with two open
 * at once it must close the *topmost*, and only that one.
 *
 * That used to fall out of listener registration order, and it didn't: every
 * Dialog listens for keydown on `document` in the capture phase, and listeners
 * on the same target in the same phase run in the order they were added —
 * which is mount order, not paint order. With a node panel open and ⌘K over
 * it, the panel's listener was added first, so Escape hit the panel before the
 * palette. Worse, `stopPropagation` does not stop sibling listeners on the
 * same node (only `stopImmediatePropagation` does), so one keypress closed
 * both overlays while the z-order said only the palette should go.
 *
 * The fix is to make "topmost" an explicit fact instead of a side effect of
 * mount timing: push on mount, remove on unmount, and each Escape listener
 * asks the stack whether it is on top. Registration order is then irrelevant.
 */
let nextId = 0;
const stack: number[] = [];

/** Mount an overlay; keep the id to pass back below. */
export function mountOverlay(): number {
  nextId += 1;
  stack.push(nextId);
  return nextId;
}

export function unmountOverlay(id: number): void {
  const i = stack.lastIndexOf(id);
  if (i !== -1) stack.splice(i, 1);
}

/** True only for the most recently mounted overlay that is still open. */
export function isTopmostOverlay(id: number): boolean {
  return stack.length > 0 && stack[stack.length - 1] === id;
}
