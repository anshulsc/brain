import { app, BrowserWindow, dialog, screen, shell } from 'electron';
import { join } from 'node:path';
import type { DesktopCommand } from '../../shared/ipc/commands.js';
import { DESKTOP_COMMAND_CHANNEL } from '../../shared/ipc/commands.js';
import { installContextMenu } from './contextMenu.js';
import { reportCrash } from './crashLog.js';
import { RENDERER_ORIGIN, safeExternalUrl } from './security.js';
import {
  loadWindowState,
  saveWindowState,
  windowStateFor,
  type WindowBounds,
} from './windowState.js';

let mainWindow: BrowserWindow | null = null;
let saveTimer: NodeJS.Timeout | null = null;
let quitting = false;
let savingBeforeQuit = false;
let savedBeforeQuit = false;
const recoveringWindows = new WeakSet<BrowserWindow>();

// The notebook is saved before the quit goes ahead. Holding a window's `close` for it
// instead makes Electron drop the quit, and on macOS the app then stays running with no
// window. This listener is the first one registered, so the others can tell a held quit
// from a real one by `event.defaultPrevented`.
app.on('before-quit', (event) => {
  const window = mainWindow;
  if (savedBeforeQuit || !window || !isWindowUsable(window)) {
    quitting = true;
    return;
  }
  event.preventDefault();
  if (savingBeforeQuit) return;
  savingBeforeQuit = true;
  void notebookReadyForUnload(window)
    .then((ready) => {
      if (ready) {
        savedBeforeQuit = true;
        app.quit();
      } else if (isWindowUsable(window)) window.show();
    })
    .catch((error: unknown) => {
      reportCrash('notebook-quit-flush', error);
    })
    .finally(() => {
      savingBeforeQuit = false;
    });
});

// Centres the traffic lights in the rail's title-bar zone: --rail-w and --titlebar-h
// under html[data-desktop] in src/styles/globals.css.
const TRAFFIC_LIGHTS = { x: 10, y: 13 };

function statePath(): string {
  return join(app.getPath('userData'), 'window-state.json');
}

function isWindowUsable(window: BrowserWindow): boolean {
  return !window.isDestroyed() && !window.webContents.isDestroyed();
}

function offerWindowRecovery(window: BrowserWindow, source: string, diagnostic: string): void {
  reportCrash(source, diagnostic);
  if (quitting || !isWindowUsable(window) || recoveringWindows.has(window)) return;
  recoveringWindows.add(window);
  void dialog
    .showMessageBox(window, {
      type: 'error',
      title: 'Brain stopped responding',
      message: 'The Brain renderer stopped responding.',
      detail: diagnostic,
      buttons: ['Reload Brain', 'Quit'],
      defaultId: 0,
      cancelId: 1,
    })
    .then(({ response }) => {
      if (response === 0) {
        if (isWindowUsable(window)) window.webContents.reload();
      } else {
        app.quit();
      }
    })
    .catch((error: unknown) => {
      reportCrash('renderer-recovery', error);
    })
    .finally(() => {
      recoveringWindows.delete(window);
    });
}

function isVisible(bounds: WindowBounds): boolean {
  return screen.getAllDisplays().some(({ workArea }) => {
    const overlapWidth =
      Math.min(bounds.x + bounds.width, workArea.x + workArea.width) -
      Math.max(bounds.x, workArea.x);
    const overlapHeight =
      Math.min(bounds.y + bounds.height, workArea.y + workArea.height) -
      Math.max(bounds.y, workArea.y);
    return overlapWidth >= 100 && overlapHeight >= 100;
  });
}

function openExternal(url: string): void {
  const external = safeExternalUrl(url);
  if (external) void shell.openExternal(external);
}

export function secureNavigation(window: BrowserWindow): void {
  window.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (url === window.webContents.getURL()) return;
    event.preventDefault();
    openExternal(url);
  });
}

async function notebookReadyForUnload(window: BrowserWindow): Promise<boolean> {
  if (!isWindowUsable(window)) return true;
  let timeout: NodeJS.Timeout | undefined;
  try {
    const timedOut = new Promise<false>((resolve) => {
      timeout = setTimeout(() => {
        resolve(false);
      }, 3_000);
      timeout.unref();
    });
    const saved = (await Promise.race([
      window.webContents.executeJavaScript(
        'window.brainNotebookFlush ? window.brainNotebookFlush() : true',
        true,
      ),
      timedOut,
    ])) as boolean;
    if (saved) return true;
  } catch {
    // A slow or failed write needs the same explicit decision as a reported dirty draft.
  } finally {
    if (timeout) clearTimeout(timeout);
  }
  if (!isWindowUsable(window)) return true;
  const { response } = await dialog.showMessageBox(window, {
    type: 'warning',
    title: 'Notebook edits are not saved',
    message: 'The latest notebook edits could not be saved.',
    detail: 'Stay in Brain to recover them, or continue and discard the unsaved changes.',
    buttons: ['Stay in Brain', 'Discard and continue'],
    defaultId: 0,
    cancelId: 0,
  });
  return response === 1;
}

function persistState(window: BrowserWindow): void {
  if (window.isDestroyed()) return;
  saveWindowState(
    statePath(),
    windowStateFor(window.getBounds(), window.getNormalBounds(), window.isMaximized()),
  );
}

function schedulePersist(window: BrowserWindow): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    persistState(window);
  }, 250);
}

export async function createMainWindow(): Promise<BrowserWindow> {
  const state = loadWindowState(statePath());
  const savedBounds = state.bounds;
  const bounds = savedBounds && isVisible(savedBounds) ? savedBounds : undefined;
  const window = new BrowserWindow({
    title: 'Brain',
    width: bounds?.width ?? 1440,
    height: bounds?.height ?? 900,
    ...(bounds ? { x: bounds.x, y: bounds.y } : { center: true }),
    minWidth: 900,
    minHeight: 600,
    show: false,
    // Transparent over a native blur of whatever is behind the window. Only the rail lets it
    // show (globals.css, .glass-rail); everything else paints its own opaque surface.
    backgroundColor: '#00000000',
    vibrancy: 'under-window',
    visualEffectState: 'followWindow',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: TRAFFIC_LIGHTS,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  secureNavigation(window);
  installContextMenu(window);
  window.webContents.on('render-process-gone', (_event, details) => {
    const diagnostic = `reason=${details.reason}; exitCode=${String(details.exitCode)}`;
    if (details.reason === 'clean-exit') reportCrash('render-process-gone', diagnostic);
    else offerWindowRecovery(window, 'render-process-gone', diagnostic);
  });
  window.on('unresponsive', () => {
    offerWindowRecovery(window, 'renderer-unresponsive', 'The renderer did not respond.');
  });
  let reloading = false;
  window.webContents.on('before-input-event', (event, input) => {
    if (
      (!input.meta && !input.control) ||
      input.key.toLowerCase() !== 'r' ||
      input.type === 'keyUp'
    )
      return;
    event.preventDefault();
    if (reloading) return;
    reloading = true;
    void notebookReadyForUnload(window)
      .then((ready) => {
        if (ready && isWindowUsable(window)) {
          if (input.shift) window.webContents.reloadIgnoringCache();
          else window.webContents.reload();
        }
      })
      .catch((error: unknown) => {
        reportCrash('renderer-reload', error);
      })
      .finally(() => {
        reloading = false;
      });
  });
  // Full screen hides the traffic lights, so the zone that cleared them closes. Chromium
  // does not report native full screen to `display-mode`, hence CSS from this side.
  let fullScreenCss: Promise<string> | null = null;
  window.on('enter-full-screen', () => {
    fullScreenCss ??= window.webContents.insertCSS(
      // `:root` only adds specificity: injected sheets sort before the page's own.
      'html[data-desktop]:root { --titlebar-h: 0px; }',
    );
  });
  window.on('leave-full-screen', () => {
    const inserted = fullScreenCss;
    fullScreenCss = null;
    void inserted
      ?.then((key) => {
        if (isWindowUsable(window)) return window.webContents.removeInsertedCSS(key);
        return undefined;
      })
      .catch(() => undefined);
  });
  window.once('ready-to-show', () => {
    if (state.maximized) window.maximize();
    window.show();
  });
  window.on('resize', () => {
    schedulePersist(window);
  });
  window.on('move', () => {
    schedulePersist(window);
  });
  window.on('maximize', () => {
    persistState(window);
  });
  window.on('unmaximize', () => {
    persistState(window);
  });
  window.on('close', (event) => {
    if (saveTimer) clearTimeout(saveTimer);
    persistState(window);
    if (quitting) return;
    // Closing hides: the renderer and its Firestore listeners stay warm, so the Dock
    // icon brings the window back instantly instead of booting the app again.
    event.preventDefault();
    if (window.isFullScreen()) {
      window.once('leave-full-screen', () => {
        window.hide();
      });
      window.setFullScreen(false);
    } else {
      window.hide();
    }
  });
  window.on('closed', () => {
    mainWindow = null;
  });
  mainWindow = window;

  const developmentUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;
  await window.loadURL(developmentUrl ?? `${RENDERER_ORIGIN}/index.html`);
  return window;
}

export async function revealMainWindow(): Promise<BrowserWindow> {
  const window = mainWindow ?? (await createMainWindow());
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  return window;
}

export async function sendDesktopCommand(command: DesktopCommand): Promise<void> {
  const window = await revealMainWindow();
  if (isWindowUsable(window)) window.webContents.send(DESKTOP_COMMAND_CHANNEL, command);
}

export function navigateHistory(direction: 'back' | 'forward'): void {
  const history = mainWindow?.webContents.navigationHistory;
  if (direction === 'back') history?.goBack();
  else history?.goForward();
}

export function getMainWindow(): BrowserWindow | null {
  return mainWindow;
}
