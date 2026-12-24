import {
  DESKTOP_COMMAND_EVENT,
  isDesktopCommand,
  type DesktopCommand,
} from '@shared/ipc/commands';

export function onDesktopCommand(callback: (command: DesktopCommand) => void): () => void {
  const listener = (event: Event) => {
    if (!(event instanceof CustomEvent) || !isDesktopCommand(event.detail)) return;
    callback(event.detail);
  };
  window.addEventListener(DESKTOP_COMMAND_EVENT, listener);
  return () => {
    window.removeEventListener(DESKTOP_COMMAND_EVENT, listener);
  };
}
