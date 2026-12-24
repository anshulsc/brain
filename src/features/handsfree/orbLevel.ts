/* The microphone level arrives many times a second. It lives outside React so the canvas
   can read it every frame and only the few elements that draw it re-render. */
let level = 0;
const listeners = new Set<() => void>();

export const getOrbLevel = (): number => level;

export function setOrbLevel(next: number): void {
  if (next === level) return;
  level = next;
  for (const listener of listeners) listener();
}

export function subscribeOrbLevel(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
