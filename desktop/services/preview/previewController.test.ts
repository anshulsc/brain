import { describe, expect, it } from 'vitest';
import type { OrchPreviewState } from '../../../shared/ipc/orchestration.js';
import { PreviewController } from './previewController.js';
import {
  buildDesignModeScript,
  DESIGN_PICK_PREFIX,
  formatPickedElementForPrompt,
  validatePreviewUrl,
} from './previewHelpers.js';

describe('Embedded Preview Browser & Design Mode (Wave 4 #10)', () => {
  it('strictly allowlists localhost loopback URLs and blocks remote or file schemes', () => {
    expect(validatePreviewUrl('localhost:5173')).toBe('http://localhost:5173/');
    expect(validatePreviewUrl('http://127.0.0.1:3000/dashboard')).toBe('http://127.0.0.1:3000/dashboard');
    expect(validatePreviewUrl('https://localhost:8443/app')).toBe('https://localhost:8443/app');

    expect(() => validatePreviewUrl('https://example.com')).toThrow(/localhost/i);
    expect(() => validatePreviewUrl('file:///etc/passwd')).toThrow(/http/i);
    expect(() => validatePreviewUrl('javascript:alert(1)')).toThrow();
  });

  it('builds Design Mode enable and cleanup injection scripts', () => {
    const enableScript = buildDesignModeScript(true);
    expect(enableScript).toContain(DESIGN_PICK_PREFIX);
    expect(enableScript).toContain('__brainDesignCleanup');
    expect(enableScript).toContain('__reactFiber$');

    const disableScript = buildDesignModeScript(false);
    expect(disableScript).toContain('__brainDesignCleanup');
    expect(disableScript).not.toContain('addEventListener');
  });

  it('returns screenshots without storing or re-broadcasting multi-MB image data', async () => {
    const emitted: OrchPreviewState[] = [];
    const controller = new PreviewController({
      getMainWindow: () => null,
      onState: (_tabId, state) => { emitted.push(state); },
      onElementPicked: () => undefined,
    });
    const state: OrchPreviewState = {
      open: true, url: 'http://localhost:5173/', title: '', loading: false,
      canGoBack: false, canGoForward: false, designMode: false, hibernated: false,
    };
    (controller as unknown as { slots: Map<string, unknown> }).slots.set('tab-1', {
      state,
      view: {
        webContents: {
          isDestroyed: () => false,
          capturePage: () =>
            Promise.resolve({
              isEmpty: () => false,
              toDataURL: () => 'data:image/png;base64,very-large-image',
            }),
        },
      },
    });
    const result = await controller.action('tab-1', { kind: 'screenshot' });
    expect(result.screenshotDataUrl).toBe('data:image/png;base64,very-large-image');
    expect(controller.getState('tab-1').screenshotDataUrl).toBeUndefined();
    expect(emitted).toHaveLength(0);
  });

  it('closes only the requested preview tab', () => {
    const emitted: Array<[string, OrchPreviewState]> = [];
    const controller = new PreviewController({
      getMainWindow: () => null,
      onState: (tabId, state) => { emitted.push([tabId, state]); },
      onElementPicked: () => undefined,
    });
    const state: OrchPreviewState = {
      open: true, url: 'http://localhost:5173/', title: '', loading: false,
      canGoBack: false, canGoForward: false, designMode: false, hibernated: false,
    };
    const slot = (id: string) => ({
      state,
      lastBounds: { x: 0, y: 0, width: 100, height: 100 },
      lastUsed: id === 'tab-1' ? 1 : 2,
      attachedWindow: {
        isDestroyed: () => false,
        contentView: { removeChildView: () => undefined },
      },
      view: { webContents: { isDestroyed: () => false, close: () => undefined } },
    });
    const internal = controller as unknown as { slots: Map<string, unknown>; activeTabId: string | null };
    internal.slots.set('tab-1', slot('tab-1'));
    internal.slots.set('tab-2', slot('tab-2'));
    internal.activeTabId = 'tab-1';

    controller.close('tab-1');
    expect([...internal.slots.keys()]).toEqual(['tab-2']);
    expect(controller.getState('tab-2').open).toBe(true);
    expect(emitted).toEqual([['tab-1', expect.objectContaining({ open: false })]]);
  });

  it('hibernates a native preview while preserving lightweight badge and scroll state', async () => {
    const emitted: OrchPreviewState[] = [];
    const controller = new PreviewController({
      getMainWindow: () => null,
      onState: (_tabId, state) => { emitted.push(state); },
      onElementPicked: () => undefined,
    });
    const state: OrchPreviewState = {
      open: true, url: 'http://localhost:5173/', title: 'Local app', loading: true,
      canGoBack: true, canGoForward: true, designMode: true, hibernated: false,
    };
    const slots = (controller as unknown as { slots: Map<string, unknown> }).slots;
    slots.set('tab-1', {
      state: { ...state, hibernated: false },
      lastBounds: { x: 10, y: 20, width: 800, height: 600 },
      lastUsed: 1,
      attachedWindow: {
        isDestroyed: () => false,
        contentView: { removeChildView: () => undefined },
      },
      view: {
        webContents: {
          isDestroyed: () => false,
          close: () => undefined,
          executeJavaScript: () => Promise.resolve({ x: 12, y: 340 }),
        },
      },
    });

    expect(controller.listHibernatableResources()).toHaveLength(1);
    expect(await controller.hibernate('tab-1')).toBe(true);
    expect(slots.size).toBe(0);
    expect(controller.isHibernated('tab-1')).toBe(true);
    expect(controller.getState('tab-1')).toMatchObject({
      open: true,
      url: 'http://localhost:5173/',
      title: 'Local app',
      designMode: true,
      loading: false,
      hibernated: true,
    });
    expect(emitted.at(-1)).toMatchObject({ hibernated: true });

    controller.close('tab-1');
    expect(controller.getState('tab-1')).toMatchObject({ open: false, hibernated: false });
  });

  it('formats captured DOM element metadata cleanly for agent prompts', () => {
    const prompt = formatPickedElementForPrompt({
      url: 'http://localhost:5173/agents',
      tagName: 'button',
      id: 'deploy-btn',
      className: 'btn primary',
      selector: '#deploy-btn',
      textSnippet: 'Deploy now',
      outerHTML: '<button id="deploy-btn" class="btn primary">Deploy now</button>',
      computedStyles: {
        display: 'inline-flex',
        color: 'rgb(255, 255, 255)',
        padding: '8px 16px',
        margin: '0px',
      },
      rect: { x: 40, y: 80, width: 120, height: 36 },
      reactComponentHint: 'DeployButton',
      pickedAt: Date.now(),
    });
    expect(prompt).toContain('#deploy-btn');
    expect(prompt).toContain('<DeployButton />');
    expect(prompt).toContain('120×36');
    expect(prompt).toContain('display: inline-flex');
    expect(prompt).not.toContain('margin: 0px');
    expect(prompt).toContain('```html');
  });
});
