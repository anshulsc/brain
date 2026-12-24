import { app, globalShortcut, net, protocol } from 'electron';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { installAssistant } from '../services/ai/ipc/index.js';
import { GLOBAL_ASSISTANT, GLOBAL_CAPTURE, installApplicationMenu } from './menu.js';
import { DESKTOP_CSP, isRendererUrl } from './security.js';
import { serveVisualProtocol, VISUAL_SCHEME } from './visualProtocol.js';
import { createMainWindow, revealMainWindow, sendDesktopCommand } from './window.js';
import { installHandsFree, toggleHandsFree } from '../services/handsfree/ipc.js';
import { installComputer } from '../services/computer/controller.js';
import { installCalendar } from '../services/calendar/ipc.js';
import { installWidgets } from '../services/widgets/ipc.js';
import { attachOrchestrationWindow, installOrchestration } from '../services/orchestration/ipc.js';
import { reportCrash } from './crashLog.js';

const shutdownHooks: Array<() => void | Promise<void>> = [
  () => {
    globalShortcut.unregisterAll();
  },
];

process.on('uncaughtException', (error) => {
  reportCrash('uncaughtException', error);
});
process.on('unhandledRejection', (reason) => {
  reportCrash('unhandledRejection', reason);
});

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'brain',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
    },
  },
  {
    scheme: VISUAL_SCHEME,
    privileges: {
      standard: true,
      secure: true,
    },
  },
]);

function serveRenderer(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (!isRendererUrl(url)) {
    return Promise.resolve(new Response('Not found', { status: 404 }));
  }

  const root = resolve(app.getAppPath(), 'dist');
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return Promise.resolve(new Response('Bad path', { status: 400 }));
  }
  const file = resolve(root, pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, ''));
  if (file !== root && !file.startsWith(`${root}${sep}`)) {
    return Promise.resolve(new Response('Forbidden', { status: 403 }));
  }

  return net.fetch(pathToFileURL(file).toString()).then(
    (response) => {
      const headers = new Headers(response.headers);
      headers.set('Content-Security-Policy', DESKTOP_CSP);
      return new Response(response.body, { status: response.status, headers });
    },
    () => new Response('Not found', { status: 404 }),
  );
}

app.setName('Brain');
app.setAboutPanelOptions({ applicationName: 'Brain', applicationVersion: app.getVersion() });

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    void revealMainWindow();
  });
  app.on('activate', () => {
    void revealMainWindow();
  });
  app.on('will-quit', () => {
    for (const hook of shutdownHooks) {
      try {
        void Promise.resolve(hook()).catch((error: unknown) => {
          reportCrash('shutdown', error);
        });
      } catch (error) {
        reportCrash('shutdown', error);
      }
    }
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  void app.whenReady().then(async () => {
    protocol.handle('brain', serveRenderer);
    const visualsRoot = join(app.getPath('userData'), 'chat-visuals');
    protocol.handle(VISUAL_SCHEME, (request) => serveVisualProtocol(visualsRoot, request));
    installApplicationMenu();
    installAssistant();
    installHandsFree();
    installComputer();
    installCalendar();
    installWidgets();
    installOrchestration();
    const registered = globalShortcut.register(GLOBAL_CAPTURE, () => {
      void sendDesktopCommand('capture');
    });
    if (!registered) process.stderr.write(`Brain: ${GLOBAL_CAPTURE} is taken by another app\n`);
    const summon = globalShortcut.register(GLOBAL_ASSISTANT, () => {
      void toggleHandsFree();
    });
    if (!summon) process.stderr.write(`Brain: ${GLOBAL_ASSISTANT} is taken by another app\n`);
    attachOrchestrationWindow(await createMainWindow());
  });
}
