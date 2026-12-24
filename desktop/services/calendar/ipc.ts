import { app, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { getMainWindow } from '../../main/window.js';
import { RENDERER_ORIGIN } from '../../main/security.js';
import { object, string } from './googleModel.js';
import { validateMutation } from './model.js';
import { CalendarService } from './service.js';
import { CALENDAR_CHANNELS } from '../../../shared/ipc/calendar.js';

function fromApp(event: IpcMainInvokeEvent): boolean {
  const url = event.senderFrame?.url ?? '';
  const development = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;
  return url.startsWith(`${RENDERER_ORIGIN}/`) || (development !== undefined && url.startsWith(new URL(development).origin));
}

export function installCalendar(): void {
  const service = new CalendarService();
  let changeTimer: NodeJS.Timeout | null = null;
  service.apple.onChange = () => {
    if (changeTimer) clearTimeout(changeTimer);
    changeTimer = setTimeout(() => {
      const window = getMainWindow();
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) {
        window.webContents.send(CALENDAR_CHANNELS.changed);
      }
    }, 250);
  };
  const handle = (channel: string, operation: (value: unknown) => Promise<unknown>): void => {
    ipcMain.handle(channel, (event, value: unknown) => {
      if (!fromApp(event)) throw new Error('Not allowed.');
      return Promise.resolve().then(() => operation(value));
    });
  };
  handle(CALENDAR_CHANNELS.status, () => service.status());
  handle(CALENDAR_CHANNELS.connectGoogle, async (value) => {
    const client = object(value);
    await service.google.connect(string(client.clientId), string(client.clientSecret));
    return service.status();
  });
  handle(CALENDAR_CHANNELS.disconnectGoogle, () => {
    service.google.disconnect();
    return service.status();
  });
  handle(CALENDAR_CHANNELS.requestApple, () => service.requestApple());
  handle(CALENDAR_CHANNELS.read, (value) => service.read(value));
  handle(CALENDAR_CHANNELS.setVisible, async (value) => {
    if (typeof value !== 'object' || value === null) throw new Error('Invalid calendar visibility request.');
    const item = value as Record<string, unknown>;
    return service.setVisible(item.calendarKey as string, item.visible as boolean);
  });
  handle(CALENDAR_CHANNELS.preview, (value) => service.preview(validateMutation(value)));
  handle(CALENDAR_CHANNELS.apply, (value) => service.apply(validateMutation(value)));
  app.on('will-quit', () => {
    if (changeTimer) clearTimeout(changeTimer);
    service.stop();
  });
}
