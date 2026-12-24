import type { WidgetsBridge } from '@shared/ipc/widgets';

declare global {
  interface Window {
    brainWidgets?: WidgetsBridge;
  }
}

export function widgetsBridge(): WidgetsBridge {
  const bridge = window.brainWidgets;
  if (!bridge) throw new Error('Widgets are available only in the Mac app.');
  return bridge;
}

export type { WidgetSnapshot, WidgetTint, WidgetTree, WidgetsBridge } from '@shared/ipc/widgets';
