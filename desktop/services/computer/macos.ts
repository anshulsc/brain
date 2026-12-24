import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { app, desktopCapturer, nativeImage, screen, shell, systemPreferences } from 'electron';
import { ComputerDaemonClient } from './daemon.js';
import { capturePoint, GRID } from './geometry.js';
import { ComputerTreeBaselines } from './treeDiff.js';
import type { ComputerAction, ComputerApp, ScreenCapture } from './types.js';

const runFile = promisify(execFile);
export const COMPUTER_APPS: Record<ComputerApp, string> = {
  safari: 'com.apple.Safari',
  chrome: 'com.google.Chrome',
  firefox: 'org.mozilla.firefox',
  notes: 'com.apple.Notes',
  textedit: 'com.apple.TextEdit',
  finder: 'com.apple.finder',
  vscode: 'com.microsoft.VSCode',
  preview: 'com.apple.Preview',
  photos: 'com.apple.Photos',
  calendar: 'com.apple.iCal',
  mail: 'com.apple.mail',
  messages: 'com.apple.MobileSMS',
  slack: 'com.tinyspeck.slackmacgap',
  discord: 'com.hnc.Discord',
  notion: 'notion.id',
  figma: 'com.figma.Desktop',
  spotify: 'com.spotify.client',
  settings: 'com.apple.systempreferences',
};

export interface ComputerPermissions {
  screen: string;
  accessibility: boolean;
}

function helperPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'BrainComputerHelper')
    : join(app.getAppPath(), 'native', 'BrainComputerHelper');
}

const daemon = new ComputerDaemonClient(helperPath);
const baselines = new ComputerTreeBaselines();

export function stopComputerDaemon(): void {
  baselines.clear();
  daemon.stop();
}

export function resetComputerBaselines(): void {
  baselines.clear();
}

async function helper(arguments_: readonly string[]): Promise<string> {
  const { stdout } = await runFile(helperPath(), [...arguments_], { timeout: 10_000, maxBuffer: 64_000, encoding: 'utf8' });
  return stdout.trim();
}

function safeParseJsonObject(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

async function accessibility(request: boolean): Promise<boolean> {
  const output = await helper([request ? 'request-accessibility' : 'status']);
  const parsed = safeParseJsonObject(output);
  return parsed.accessibility === true;
}

export async function computerPermissions(): Promise<ComputerPermissions> {
  return { screen: systemPreferences.getMediaAccessStatus('screen'), accessibility: await accessibility(false) };
}

export async function setupComputer(): Promise<ComputerPermissions> {
  const trusted = await accessibility(true);
  if (systemPreferences.getMediaAccessStatus('screen') !== 'granted') await captureScreen();
  return { screen: systemPreferences.getMediaAccessStatus('screen'), accessibility: trusted };
}

export async function requireComputerPermissions(): Promise<void> {
  const permissions = await computerPermissions();
  if (permissions.screen !== 'granted' || !permissions.accessibility) {
    throw new Error('Computer use needs Screen Recording and Accessibility. Open assistant settings → Computer use to grant both, then retry.');
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function formatSnapshotResult(raw: Record<string, unknown>, useDiff: boolean): string {
  const snap = asRecord(raw.snapshot);
  const treeText = typeof snap.treeText === 'string' ? snap.treeText : '';
  const snapshotId = typeof snap.snapshotId === 'string' ? snap.snapshotId : 'snap';
  const snapApp = asRecord(snap.app);
  const snapWin = asRecord(snap.window);
  const pid = typeof snapApp.pid === 'number' ? snapApp.pid : 0;
  const windowKey = typeof snapWin.id === 'number'
    ? `id:${String(snapWin.id)}`
    : `index:${String(typeof snapWin.index === 'number' ? snapWin.index : 0)}`;

  const applied = treeText
    ? baselines.apply({ snapshotId, pid, windowKey, treeText }, { useDiff })
    : { treeText: '(empty accessibility tree)' };

  const delivery = typeof raw.delivery === 'string' ? raw.delivery : 'background';
  const verification = typeof raw.verification === 'string' ? raw.verification : 'observed';
  const detail = typeof raw.detail === 'string' ? raw.detail : '';
  const meta = [`delivery=${delivery}`, `verification=${verification}`, ...(detail ? [detail] : [])].join(' | ');
  const boundedTree = applied.treeText.length > 10_000
    ? `${applied.treeText.slice(0, 10_000)}\n[Tree output truncated]`
    : applied.treeText;
  return `${meta}\n${boundedTree}`;
}

export async function captureScreen(): Promise<ScreenCapture> {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const fullWidth = Math.max(1, Math.round(display.size.width * display.scaleFactor));
  const fullHeight = Math.max(1, Math.round(display.size.height * display.scaleFactor));
  const scale = Math.min(1, 1920 / fullWidth);
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: Math.round(fullWidth * scale), height: Math.round(fullHeight * scale) },
  });
  const source = sources.find((candidate) => candidate.display_id === String(display.id));
  const image = source?.thumbnail;
  if (!image || image.isEmpty()) {
    throw new Error('macOS returned no screen image. Allow Screen Recording for Brain in System Settings → Privacy & Security.');
  }
  const size = image.getSize();
  return {
    front: await frontmost(),
    imageBase64: image.toJPEG(82).toString('base64'),
    mimeType: 'image/jpeg',
    width: size.width,
    height: size.height,
    bounds: display.bounds,
    label: display.label || `Display ${String(display.id)}`,
  };
}

export function computerPreview(capture: ScreenCapture, action: ComputerAction): string | null {
  const image = nativeImage.createFromBuffer(Buffer.from(capture.imageBase64, 'base64'));
  if (image.isEmpty()) return null;
  if ('x' in action && action.kind !== 'drag') {
    const width = Math.min(640, capture.width);
    const height = Math.min(400, capture.height);
    const x = Math.max(0, Math.min(capture.width - width, Math.round((action.x / GRID) * capture.width - width / 2)));
    const y = Math.max(0, Math.min(capture.height - height, Math.round((action.y / GRID) * capture.height - height / 2)));
    return image.crop({ x, y, width, height }).toDataURL();
  }
  return image.resize({ width: Math.min(800, capture.width) }).toDataURL();
}

async function frontmost(): Promise<ScreenCapture['front']> {
  const parsed = safeParseJsonObject(await helper(['frontmost']));
  const name = typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name : 'Unknown';
  const bundleId = typeof parsed.bundleId === 'string' ? parsed.bundleId : '';
  return { name, bundleId };
}

export interface FrontmostScreenContext {
  sourceApp: string;
  bundleId: string;
  windowTitle: string | null;
  browserUrl: string | null;
}

/** Lightweight best-effort frontmost app/window context probe for Global Capture (FEAT-22). */
export async function probeFrontmostContext(): Promise<FrontmostScreenContext | null> {
  try {
    const parsed = safeParseJsonObject(await helper(['frontmost']));
    const sourceApp = typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim() : '';
    const bundleId = typeof parsed.bundleId === 'string' ? parsed.bundleId.trim() : '';
    const windowTitle =
      typeof parsed.windowTitle === 'string' && parsed.windowTitle.trim()
        ? parsed.windowTitle.trim().slice(0, 300)
        : null;
    const browserUrl =
      typeof parsed.url === 'string' && /^https?:\/\//i.test(parsed.url.trim())
        ? parsed.url.trim().slice(0, 2_000)
        : null;
    if (!sourceApp && !bundleId) return null;
    return { sourceApp: sourceApp || bundleId, bundleId, windowTitle, browserUrl };
  } catch {
    return null;
  }
}

function settle(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

async function refocus(capture: ScreenCapture): Promise<void> {
  const target = capture.front.bundleId;
  if (!target || (await frontmost()).bundleId === target) return;
  await runFile('/usr/bin/open', ['-b', target], { timeout: 10_000 });
  await settle(350);
}

export async function executeComputerAction(action: ComputerAction, capture: ScreenCapture): Promise<string> {
  switch (action.kind) {
    case 'list_apps': {
      const result = await daemon.call('listApps');
      const apps = Array.isArray(result.apps) ? result.apps : [];
      return `Running apps (${String(apps.length)}): ${JSON.stringify(apps).slice(0, 4000)}`;
    }
    case 'list_windows': {
      const result = await daemon.call('listWindows', { app: COMPUTER_APPS[action.app] });
      return `Windows for ${action.app}: ${JSON.stringify(result.windows ?? []).slice(0, 4000)}`;
    }
    case 'get_app_state': {
      const result = await daemon.call('getAppState', {
        app: COMPUTER_APPS[action.app],
        ...(action.windowId !== undefined ? { windowId: action.windowId } : {}),
        ...(action.windowIndex !== undefined ? { windowIndex: action.windowIndex } : {}),
        ...(action.query !== undefined ? { query: action.query } : {}),
        ...(action.elementIndex !== undefined ? { elementIndex: action.elementIndex } : {}),
        includeScreenshot: false,
      });
      return formatSnapshotResult(result, action.fullTree !== true && action.query === undefined && action.elementIndex === undefined);
    }
    case 'wait_for': {
      const result = await daemon.call(
        'wait',
        {
          app: COMPUTER_APPS[action.app],
          ...(action.windowId !== undefined ? { windowId: action.windowId } : {}),
          ...(action.text !== undefined ? { text: action.text } : {}),
          ...(action.enabled !== undefined ? { enabled: action.enabled } : {}),
          ...(action.windowTitle !== undefined ? { windowTitle: action.windowTitle } : {}),
          timeoutMs: action.timeoutMs,
        },
        action.timeoutMs + 5_000,
      );
      return formatSnapshotResult(result, false);
    }
    case 'click_element': {
      const result = await daemon.call('click', {
        app: COMPUTER_APPS[action.app],
        ...(action.windowId !== undefined ? { windowId: action.windowId } : {}),
        elementIndex: action.elementIndex,
        ...(action.mouseButton !== undefined ? { mouseButton: action.mouseButton } : {}),
        restoreWindow: action.restoreWindow === true,
      });
      return formatSnapshotResult(result, true);
    }
    case 'set_value': {
      const result = await daemon.call('setValue', {
        app: COMPUTER_APPS[action.app],
        ...(action.windowId !== undefined ? { windowId: action.windowId } : {}),
        elementIndex: action.elementIndex,
        value: action.value,
      });
      return formatSnapshotResult(result, true);
    }
    case 'type_element': {
      const result = await daemon.call('typeText', {
        app: COMPUTER_APPS[action.app],
        ...(action.windowId !== undefined ? { windowId: action.windowId } : {}),
        elementIndex: action.elementIndex,
        text: action.text,
      });
      return formatSnapshotResult(result, true);
    }
    case 'secondary_action': {
      const result = await daemon.call('performSecondaryAction', {
        app: COMPUTER_APPS[action.app],
        ...(action.windowId !== undefined ? { windowId: action.windowId } : {}),
        elementIndex: action.elementIndex,
        action: action.secondaryAction,
      });
      return formatSnapshotResult(result, true);
    }
    case 'open_url': {
      await shell.openExternal(action.url);
      await settle(1500);
      return `Requested the browser to open ${action.url}`;
    }
    case 'launch_app': {
      const result = await daemon.call('launchApp', {
        bundleId: COMPUTER_APPS[action.app],
        activate: action.activate === true,
      });
      await settle(1000);
      const delivery = typeof result.delivery === 'string' ? result.delivery : 'background';
      return `Launched ${action.app} (delivery=${delivery}).`;
    }
    case 'observe':
    case 'wait':
    case 'finish':
      return 'No native input was needed.';
    default:
      break;
  }

  // Background-targeted key/hotkey/type/scroll when an explicit app is named.
  if (action.kind === 'key' && action.app) {
    const result = await daemon.call('pressKey', { app: COMPUTER_APPS[action.app], key: action.key });
    return formatSnapshotResult(result, true);
  }
  if (action.kind === 'hotkey' && action.app) {
    const result = await daemon.call('hotkey', { app: COMPUTER_APPS[action.app], shortcut: action.shortcut });
    return formatSnapshotResult(result, true);
  }
  if (action.kind === 'type' && action.app) {
    const result = await daemon.call('typeText', { app: COMPUTER_APPS[action.app], text: action.text });
    return formatSnapshotResult(result, true);
  }
  if (action.kind === 'scroll' && action.app) {
    const result = await daemon.call('scroll', { app: COMPUTER_APPS[action.app], dx: action.dx, dy: action.dy });
    return formatSnapshotResult(result, true);
  }

  // Legacy global coordinate fallback.
  const point = (x: number, y: number): string[] => {
    const { x: px, y: py } = capturePoint(x, y, capture.bounds);
    return [String(px), String(py)];
  };
  await refocus(capture);
  switch (action.kind) {
    case 'move':
    case 'click':
      await helper([action.kind, ...point(action.x, action.y)]);
      break;
    case 'double_click':
    case 'right_click':
    case 'triple_click':
      await helper([action.kind.replace('_', '-'), ...point(action.x, action.y)]);
      break;
    case 'drag':
      await helper(['drag', ...point(action.x, action.y), ...point(action.toX, action.toY)]);
      break;
    case 'hotkey':
      await helper(['hotkey', action.shortcut]);
      break;
    case 'scroll':
      await helper(['scroll', String(action.dx), String(action.dy), ...(action.at ? point(action.at.x, action.at.y) : [])]);
      break;
    case 'type':
      await helper(['type', action.text]);
      break;
    case 'key':
      await helper(['key', action.key]);
      break;
  }
  await settle(500);
  return `Input sent to ${(await frontmost()).name}; verifying the next screen.`;
}
