import { WebContentsView, type BrowserWindow } from 'electron';
import type {
  OrchPreviewAction,
  OrchPreviewBounds,
  OrchPreviewElementPick,
  OrchPreviewOpenInput,
  OrchPreviewState,
} from '../../../shared/ipc/orchestration.js';
import type { HibernatableResource } from '../orchestration/hibernation.js';
import {
  buildDesignModeScript,
  DESIGN_PICK_PREFIX,
  formatPickedElementForPrompt,
  validatePreviewUrl,
} from './previewHelpers.js';

export { buildDesignModeScript, DESIGN_PICK_PREFIX, formatPickedElementForPrompt, validatePreviewUrl };

export interface PreviewControllerCallbacks {
  getMainWindow: () => BrowserWindow | null;
  onState: (tabId: string, state: OrchPreviewState) => void;
  onElementPicked: (tabId: string, pick: OrchPreviewElementPick) => void;
}

export interface PreviewControllerState extends OrchPreviewState {
  hibernated: boolean;
}

interface PreviewSlot {
  view: WebContentsView;
  attachedWindow: BrowserWindow;
  state: PreviewControllerState;
  lastBounds: OrchPreviewBounds;
  lastUsed: number;
  restoreScroll: { x: number; y: number } | null;
}

interface HibernatedPreview {
  state: PreviewControllerState;
  lastBounds: OrchPreviewBounds;
  lastUsed: number;
  scroll: { x: number; y: number };
}

const MAX_PREVIEW_TABS = 3;
const CLOSED_STATE: PreviewControllerState = {
  open: false,
  url: '',
  title: '',
  loading: false,
  canGoBack: false,
  canGoForward: false,
  designMode: false,
  hibernated: false,
};
const ZERO_BOUNDS: OrchPreviewBounds = { x: 0, y: 0, width: 0, height: 0 };

export class PreviewController {
  private readonly callbacks: PreviewControllerCallbacks;
  private readonly slots = new Map<string, PreviewSlot>();
  private readonly hibernated = new Map<string, HibernatedPreview>();
  private activeTabId: string | null = null;
  private clock = 0;

  constructor(callbacks: PreviewControllerCallbacks) {
    this.callbacks = callbacks;
  }

  getState(tabId?: string): PreviewControllerState {
    const id = tabId ?? this.activeTabId;
    if (!id) return { ...CLOSED_STATE };
    const state = this.slots.get(id)?.state ?? this.hibernated.get(id)?.state ?? CLOSED_STATE;
    return { ...state };
  }

  private emitState(tabId: string, patch?: Partial<PreviewControllerState>, clearError = false): PreviewControllerState {
    const slot = this.slots.get(tabId);
    if (!slot) return { ...CLOSED_STATE };
    if (patch || clearError) {
      const next: PreviewControllerState = { ...slot.state, ...(patch ?? {}) };
      if (clearError) delete next.error;
      slot.state = next;
    }
    this.callbacks.onState(tabId, { ...slot.state });
    return { ...slot.state };
  }

  private evictOldestInactive(exceptTabId: string): void {
    if (this.slots.size < MAX_PREVIEW_TABS) return;
    const oldest = [...this.slots.entries()]
      .filter(([tabId]) => tabId !== exceptTabId && tabId !== this.activeTabId)
      .sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
    const fallback = [...this.slots.entries()]
      .filter(([tabId]) => tabId !== exceptTabId)
      .sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
    const victim = oldest ?? fallback;
    if (victim) this.destroySlot(victim[0]);
  }

  private ensureView(tabId: string, restoreScroll = false): PreviewSlot {
    const win = this.callbacks.getMainWindow();
    if (!win || win.isDestroyed()) throw new Error('Main window unavailable for preview.');
    const existing = this.slots.get(tabId);
    if (existing && !existing.view.webContents.isDestroyed()) {
      if (existing.attachedWindow !== win) {
        if (!existing.attachedWindow.isDestroyed()) {
          existing.attachedWindow.contentView.removeChildView(existing.view);
        }
        win.contentView.addChildView(existing.view);
        existing.attachedWindow = win;
        win.once('closed', () => { this.destroySlot(tabId, false); });
      }
      existing.lastUsed = ++this.clock;
      this.activeTabId = tabId;
      return existing;
    }
    if (existing) this.destroySlot(tabId);
    this.evictOldestInactive(tabId);
    const dormant = this.hibernated.get(tabId);
    this.hibernated.delete(tabId);

    const view = new WebContentsView({
      webPreferences: {
        partition: `temp:brain-preview-${tabId.replace(/[^a-zA-Z0-9_-]/g, '')}`,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    });
    const slot: PreviewSlot = {
      view,
      attachedWindow: win,
      state: dormant ? { ...dormant.state, hibernated: false } : { ...CLOSED_STATE },
      lastBounds: dormant?.lastBounds ?? ZERO_BOUNDS,
      lastUsed: dormant?.lastUsed ?? ++this.clock,
      restoreScroll: restoreScroll ? (dormant?.scroll ?? null) : null,
    };
    this.clock = Math.max(this.clock, slot.lastUsed);
    this.slots.set(tabId, slot);
    this.activeTabId = tabId;
    const wc = view.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (event, targetUrl) => {
      try {
        validatePreviewUrl(targetUrl);
      } catch {
        event.preventDefault();
      }
    });
    wc.on('did-start-loading', () => {
      if (!wc.isDestroyed() && this.slots.has(tabId)) this.emitState(tabId, { loading: true });
    });
    wc.on('did-stop-loading', () => {
      if (wc.isDestroyed() || !this.slots.has(tabId)) return;
      const nav = wc.navigationHistory;
      this.emitState(tabId, {
        loading: false,
        url: wc.getURL() || slot.state.url,
        title: wc.getTitle() || slot.state.title,
        canGoBack: nav.canGoBack(),
        canGoForward: nav.canGoForward(),
      });
      if (slot.state.designMode) {
        void wc.executeJavaScript(buildDesignModeScript(true)).catch(() => undefined);
      }
      const restoreScroll = slot.restoreScroll;
      slot.restoreScroll = null;
      if (restoreScroll) {
        void wc.executeJavaScript(
          `window.scrollTo(${String(restoreScroll.x)}, ${String(restoreScroll.y)}); true`,
          true,
        ).catch(() => undefined);
      }
    });
    wc.on('did-fail-load', (_ev, code, desc) => {
      if (!wc.isDestroyed() && code !== -3 && this.slots.has(tabId)) {
        this.emitState(tabId, { loading: false, error: desc || `Failed to load (${String(code)})` });
      }
    });
    wc.on('console-message', (details) => {
      if (!slot.state.designMode) return;
      const msg = details.message;
      if (!msg.startsWith(DESIGN_PICK_PREFIX)) return;
      try {
        const parsed = JSON.parse(msg.slice(DESIGN_PICK_PREFIX.length)) as OrchPreviewElementPick;
        void this.captureElementPick(tabId, wc, parsed);
      } catch {
        /* Ignore malformed element picks. */
      }
    });

    win.contentView.addChildView(view);
    win.once('closed', () => { this.destroySlot(tabId, false); });
    return slot;
  }

  private async captureElementPick(
    tabId: string,
    wc: WebContentsView['webContents'],
    pick: OrchPreviewElementPick,
  ): Promise<void> {
    if (wc.isDestroyed()) return;
    let screenshotDataUrl: string | undefined;
    try {
      const clip = {
        x: Math.max(0, pick.rect.x - 8),
        y: Math.max(0, pick.rect.y - 8),
        width: Math.max(24, Math.min(900, pick.rect.width + 16)),
        height: Math.max(24, Math.min(700, pick.rect.height + 16)),
      };
      const img = await wc.capturePage(clip);
      if (!img.isEmpty()) screenshotDataUrl = img.toDataURL();
    } catch {
      /* Screenshots can fail while the page is obscured. */
    }
    if (wc.isDestroyed() || !this.slots.has(tabId)) return;
    this.callbacks.onElementPicked(tabId, {
      ...pick,
      ...(screenshotDataUrl ? { screenshotDataUrl } : {}),
    });
  }

  async open(input: OrchPreviewOpenInput): Promise<PreviewControllerState> {
    return this.openInternal(input, false);
  }

  private async openInternal(
    input: OrchPreviewOpenInput,
    restoreScroll: boolean,
  ): Promise<PreviewControllerState> {
    const safeUrl = validatePreviewUrl(input.url);
    const slot = this.ensureView(input.tabId, restoreScroll);
    this.setBounds(input.tabId, input.bounds);
    this.emitState(input.tabId, { open: true, url: safeUrl, loading: true, hibernated: false }, true);
    try {
      await slot.view.webContents.loadURL(safeUrl);
    } catch (err) {
      return this.emitState(input.tabId, {
        open: true,
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return this.getState(input.tabId);
  }

  setBounds(tabId: string, bounds: OrchPreviewBounds | null): boolean {
    const dormant = this.hibernated.get(tabId);
    if (dormant) {
      const boundsToRestore = bounds ?? ZERO_BOUNDS;
      dormant.lastBounds = boundsToRestore;
      if (boundsToRestore.width >= 10 && boundsToRestore.height >= 10) {
        void this.wake(tabId, boundsToRestore).catch(() => undefined);
      }
      return true;
    }
    const slot = this.slots.get(tabId);
    if (!slot || slot.view.webContents.isDestroyed()) return false;
    slot.lastUsed = ++this.clock;
    this.activeTabId = tabId;
    if (!bounds || bounds.width < 10 || bounds.height < 10) {
      slot.view.setBounds(ZERO_BOUNDS);
      slot.view.setVisible(false);
      return true;
    }
    const clean: OrchPreviewBounds = {
      x: Math.max(0, Math.round(bounds.x)),
      y: Math.max(0, Math.round(bounds.y)),
      width: Math.max(10, Math.round(bounds.width)),
      height: Math.max(10, Math.round(bounds.height)),
    };
    slot.lastBounds = clean;
    slot.view.setVisible(true);
    slot.view.setBounds(clean);
    return true;
  }

  async action(
    tabId: string,
    action: OrchPreviewAction | { kind: 'wake' },
  ): Promise<PreviewControllerState> {
    if (action.kind === 'close') {
      this.close(tabId);
      return this.getState(tabId);
    }
    if (this.hibernated.has(tabId)) {
      await this.wake(tabId);
    }
    const slot = this.slots.get(tabId);
    if (!slot || slot.view.webContents.isDestroyed()) {
      if (action.kind === 'navigate') {
        return this.open({ tabId, url: action.url, bounds: ZERO_BOUNDS });
      }
      return this.getState(tabId);
    }
    slot.lastUsed = ++this.clock;
    this.activeTabId = tabId;
    const wc = slot.view.webContents;
    switch (action.kind) {
      case 'wake':
        return this.getState(tabId);
      case 'navigate': {
        const safeUrl = validatePreviewUrl(action.url);
        this.emitState(tabId, { url: safeUrl, loading: true }, true);
        await wc.loadURL(safeUrl);
        return this.getState(tabId);
      }
      case 'back':
        if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
        return this.getState(tabId);
      case 'forward':
        if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
        return this.getState(tabId);
      case 'reload':
        wc.reload();
        return this.getState(tabId);
      case 'design-mode': {
        this.emitState(tabId, { designMode: action.enabled });
        await wc.executeJavaScript(buildDesignModeScript(action.enabled)).catch(() => undefined);
        return this.getState(tabId);
      }
      case 'screenshot': {
        const img = await wc.capturePage();
        const screenshotDataUrl = img.isEmpty() ? undefined : img.toDataURL();
        return {
          ...slot.state,
          ...(screenshotDataUrl ? { screenshotDataUrl } : {}),
        };
      }
    }
  }

  async hibernate(tabId: string): Promise<boolean> {
    if (this.hibernated.has(tabId)) return true;
    const slot = this.slots.get(tabId);
    if (!slot || slot.view.webContents.isDestroyed() || !slot.state.open) return false;
    const wc = slot.view.webContents;
    let scroll = { x: 0, y: 0 };
    try {
      const position: unknown = await wc.executeJavaScript(
        '({ x: window.scrollX, y: window.scrollY })',
        true,
      );
      if (typeof position === 'object' && position !== null) {
        const candidate = position as Record<string, unknown>;
        if (typeof candidate.x === 'number' && Number.isFinite(candidate.x) &&
            typeof candidate.y === 'number' && Number.isFinite(candidate.y)) {
          scroll = { x: Math.max(0, candidate.x), y: Math.max(0, candidate.y) };
        }
      }
    } catch {
      /* A closing page can still be hibernated without its scroll offset. */
    }
    const state: PreviewControllerState = {
      ...slot.state,
      loading: false,
      canGoBack: false,
      canGoForward: false,
      hibernated: true,
    };
    this.hibernated.set(tabId, {
      state,
      lastBounds: slot.lastBounds,
      lastUsed: slot.lastUsed,
      scroll,
    });
    this.destroySlot(tabId, false);
    this.callbacks.onState(tabId, { ...state });
    return true;
  }

  async wake(tabId: string, bounds?: OrchPreviewBounds): Promise<PreviewControllerState> {
    const dormant = this.hibernated.get(tabId);
    if (!dormant) return this.getState(tabId);
    return this.openInternal({
      tabId,
      url: dormant.state.url,
      bounds: bounds ?? dormant.lastBounds,
    }, true);
  }

  isHibernated(tabId: string): boolean {
    return this.hibernated.has(tabId);
  }

  listHibernatableResources(): HibernatableResource[] {
    return [...this.slots.entries()]
      .filter(([, slot]) => slot.state.open && !slot.view.webContents.isDestroyed())
      .map(([tabId, slot]) => ({
        id: `preview:${tabId}`,
        kind: 'preview',
        label: slot.state.title || slot.state.url,
        snapshotState: () => ({ tabId, protocolVersion: 1 }),
        hibernate: async () => {
          if (!(await this.hibernate(tabId))) throw new Error(`Unable to hibernate preview ${tabId}.`);
        },
        wake: async () => {
          await this.wake(tabId);
        },
      }));
  }

  async captureActivePagePngBase64(): Promise<{ url: string; pngBase64: string } | null> {
    const slot = this.activeTabId ? this.slots.get(this.activeTabId) : null;
    if (!slot || slot.view.webContents.isDestroyed() || !slot.state.open) return null;
    const img = await slot.view.webContents.capturePage();
    if (img.isEmpty()) return null;
    return {
      url: slot.view.webContents.getURL() || slot.state.url,
      pngBase64: img.toPNG().toString('base64'),
    };
  }

  async evalSafeReadExpression(expression: string): Promise<string> {
    const slot = this.activeTabId ? this.slots.get(this.activeTabId) : null;
    if (!slot || slot.view.webContents.isDestroyed() || !slot.state.open) {
      throw new Error('No active preview browser tab is open.');
    }
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => {
        reject(new Error('Preview evaluation timed out after 5 seconds.'));
      }, 5_000);
      timeout.unref();
    });
    try {
      const result: unknown = await Promise.race([
        slot.view.webContents.executeJavaScript(
          `(() => { const v = (${expression}); return typeof v === 'string' ? v : JSON.stringify(v); })()`,
          true,
        ),
        timeoutPromise,
      ]);
      return typeof result === 'string' ? result.slice(0, 8_000) : String(result);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  private destroySlot(tabId: string, emit = true): void {
    const slot = this.slots.get(tabId);
    if (!slot) return;
    this.slots.delete(tabId);
    try {
      if (!slot.attachedWindow.isDestroyed()) {
        slot.attachedWindow.contentView.removeChildView(slot.view);
      }
    } catch {
      /* The native view may already be detached. */
    }
    try {
      if (!slot.view.webContents.isDestroyed()) slot.view.webContents.close();
    } catch {
      /* The native view may already be closed. */
    }
    if (this.activeTabId === tabId) {
      this.activeTabId = [...this.slots.entries()].sort((a, b) => b[1].lastUsed - a[1].lastUsed)[0]?.[0] ?? null;
    }
    if (emit) this.callbacks.onState(tabId, { ...CLOSED_STATE });
  }

  close(tabId?: string): void {
    if (tabId !== undefined) {
      const wasHibernated = this.hibernated.delete(tabId);
      this.destroySlot(tabId);
      if (wasHibernated) this.callbacks.onState(tabId, { ...CLOSED_STATE });
      return;
    }
    for (const id of [...this.slots.keys()]) this.destroySlot(id);
    this.hibernated.clear();
    this.activeTabId = null;
  }
}
