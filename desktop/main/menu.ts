import { app, Menu, type MenuItemConstructorOptions } from 'electron';
import { DESKTOP_ROUTES, type DesktopCommand } from '../../shared/ipc/commands.js';
import { toggleHandsFree } from '../services/handsfree/ipc.js';
import { navigateHistory, sendDesktopCommand } from './window.js';

/** System-wide: brings Brain forward with the capture box open, from any app. */
export const GLOBAL_CAPTURE = 'Control+Alt+C';
/** System-wide: wakes the hands-free orb over whatever is in front, and stops it again. */
export const GLOBAL_ASSISTANT = 'Control+Alt+J';

function command(label: string, accelerator: string | undefined, value: DesktopCommand) {
  return {
    label,
    ...(accelerator !== undefined ? { accelerator } : {}),
    click: () => {
      void sendDesktopCommand(value);
    },
  };
}

export function installApplicationMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        command('Settings…', 'CommandOrControl+,', 'settings'),
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        command('Capture', 'CommandOrControl+Shift+C', 'capture'),
        command('New Node', 'CommandOrControl+N', 'new-node'),
        command('Command Palette', 'CommandOrControl+K', 'palette'),
        command('Ask Brain…', 'CommandOrControl+J', 'assistant'),
        {
          label: 'Hands-free Brain',
          accelerator: GLOBAL_ASSISTANT,
          click: () => {
            void toggleHandsFree();
          },
        },
        { type: 'separator' },
        { role: 'close' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(app.isPackaged
          ? []
          : [{ role: 'reload' as const }, { role: 'toggleDevTools' as const }]),
      ],
    },
    {
      label: 'Go',
      submenu: [
        {
          label: 'Back',
          accelerator: 'CommandOrControl+[',
          click: () => {
            navigateHistory('back');
          },
        },
        {
          label: 'Forward',
          accelerator: 'CommandOrControl+]',
          click: () => {
            navigateHistory('forward');
          },
        },
        { type: 'separator' },
        ...DESKTOP_ROUTES.map(({ to, label }, index) =>
          command(label, index < 9 ? `CommandOrControl+${String(index + 1)}` : undefined, `go:${to}`),
        ),
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [command('Keyboard Shortcuts', 'CommandOrControl+/', 'shortcuts')],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  app.dock?.setMenu(
    Menu.buildFromTemplate([
      command('Capture', undefined, 'capture'),
      command('New Node', undefined, 'new-node'),
      command('Settings…', undefined, 'settings'),
    ]),
  );
}
