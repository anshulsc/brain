import { app, BrowserWindow, screen, type WebContents } from 'electron';
import { join } from 'node:path';
import { defaultOrbBounds, draggedOrbBounds, fitOrbBounds, ORB_COLLAPSED, resizedOrbBounds, type OrbBounds, type OrbSize } from './orbGeometry.js';
import { loadOrbPosition, saveOrbPosition } from './orbState.js';
import { RENDERER_ORIGIN } from '../../main/security.js';
import { secureNavigation } from '../../main/window.js';

let orbWindow: BrowserWindow | null = null;
let collapsedBounds: OrbBounds | null = null;
let expanded = false;
let dragOrigin: { bounds: OrbBounds; pointer: { x: number; y: number } } | null = null;
let idleDestroyTimer: ReturnType<typeof setTimeout> | null = null;
let orbQuitting = false;

const ORB_IDLE_DESTROY_MS = 5 * 60_000;

const positionPath = (): string => join(app.getPath('userData'), 'orb-state.json');

function clearIdleDestroyTimer(): void {
  if (idleDestroyTimer) {
    clearTimeout(idleDestroyTimer);
    idleDestroyTimer = null;
  }
}

export function setOrbQuitting(quitting: boolean): void {
  orbQuitting = quitting;
  clearIdleDestroyTimer();
}

function savePosition(window: BrowserWindow): void {
  if (window.isDestroyed()) return;
  const { x, y } = expanded && collapsedBounds ? collapsedBounds : window.getBounds();
  saveOrbPosition(positionPath(), { x, y });
}

export function orbContents(): WebContents | null {
  const window = orbWindow;
  if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return null;
  return window.webContents;
}

export function orbIsVisible(): boolean {
  const window = orbWindow;
  if (!window || window.isDestroyed()) return false;
  return window.isVisible();
}

export function orbBounds(): OrbBounds | null {
  const window = orbWindow;
  if (!window || window.isDestroyed()) return null;
  return window.getBounds();
}

export function resizeOrb(size: OrbSize): void {
  const window = orbWindow;
  if (!window || window.isDestroyed()) return;
  dragOrigin = null;
  const current = window.getBounds();
  const nextExpanded = size !== 'collapsed';
  if (!expanded) collapsedBounds = current;
  const basis = nextExpanded ? current : (collapsedBounds ?? current);
  const bounds = resizedOrbBounds(basis, size, screen.getDisplayMatching(current).workArea);
  expanded = nextExpanded;
  // No native animation: the window is transparent, so the resize is invisible and the
  // cloud's own CSS transition is the only motion. Animating both made the two fight.
  window.setBounds(bounds, false);
  if (!nextExpanded) collapsedBounds = bounds;
}

export function dragOrb(phase: 'start' | 'move' | 'end', x: number, y: number): void {
  const window = orbWindow;
  if (!window || window.isDestroyed()) return;
  if (phase === 'start') {
    dragOrigin = { bounds: window.getBounds(), pointer: { x, y } };
    return;
  }
  if (phase === 'end') {
    dragOrigin = null;
    savePosition(window);
    return;
  }
  if (!dragOrigin) return;
  const { bounds: origin, pointer } = dragOrigin;
  const target = {
    x: origin.x + x - pointer.x + origin.width / 2,
    y: origin.y + y - pointer.y + origin.height / 2,
  };
  const area = screen.getDisplayNearestPoint(target).workArea;
  const bounds = draggedOrbBounds(origin, pointer, { x, y }, area);
  window.setPosition(bounds.x, bounds.y);
  if (expanded) {
    collapsedBounds = {
      x: bounds.x + bounds.width / 2 - ORB_COLLAPSED.width / 2,
      y: bounds.y,
      ...ORB_COLLAPSED,
    };
  } else {
    collapsedBounds = bounds;
  }
}

export function hideOrb(): void {
  dragOrigin = null;
  const window = orbWindow;
  if (!window || window.isDestroyed()) return;
  window.hide();
  clearIdleDestroyTimer();
  idleDestroyTimer = setTimeout(() => {
    idleDestroyTimer = null;
    if (orbWindow && !orbWindow.isDestroyed() && !orbWindow.isVisible()) {
      orbWindow.destroy();
    }
  }, ORB_IDLE_DESTROY_MS);
  idleDestroyTimer.unref();
}

function showableOrbWindow(): BrowserWindow | null {
  if (orbQuitting) return null;
  const window = orbWindow;
  return window && !window.isDestroyed() ? window : null;
}

export async function showOrb(onClosed: () => void): Promise<void> {
  if (orbQuitting) return;
  clearIdleDestroyTimer();
  if (!orbWindow || orbWindow.isDestroyed()) {
    orbWindow = null;
    const display = screen.getPrimaryDisplay().workArea;
    const fallback = defaultOrbBounds(display);
    const saved = loadOrbPosition(positionPath());
    const initial = fitOrbBounds(saved ? { ...saved, ...ORB_COLLAPSED } : fallback, display);
    collapsedBounds = initial;
    expanded = false;
    const window = new BrowserWindow({
      title: 'Brain — Hands-free',
      ...initial,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      webPreferences: {
        preload: join(import.meta.dirname, '../../preload/preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    });
    window.setAlwaysOnTop(true, 'floating');
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    window.setContentProtection(true);
    window.on('moved', () => {
      if (!dragOrigin) savePosition(window);
    });
    window.on('closed', () => {
      clearIdleDestroyTimer();
      orbWindow = null;
      collapsedBounds = null;
      dragOrigin = null;
      onClosed();
    });
    secureNavigation(window);
    orbWindow = window;
    const developmentUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;
    await window.loadURL(developmentUrl ? `${developmentUrl}/orb.html` : `${RENDERER_ORIGIN}/orb.html`);
  }
  const showable = showableOrbWindow();
  if (showable) showable.showInactive();
}
