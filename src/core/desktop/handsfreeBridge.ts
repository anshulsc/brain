import type { HandsFreeBridge } from '@shared/ipc/handsfree';

declare global {
  interface Window {
    brainHandsFree?: HandsFreeBridge;
  }
}

export function handsFreeBridge(): HandsFreeBridge {
  const bridge = window.brainHandsFree;
  if (!bridge) throw new Error('Hands-free mode runs only in the Mac app.');
  return bridge;
}
