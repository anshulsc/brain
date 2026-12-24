/**
 * Theme (memory/reports/delivery-history.md Phase 8).
 *
 * Three states, not two. `system` is the default and the one most people
 * actually want — a toggle that ignores the OS is a toggle you have to touch
 * twice a day. `light` and `dark` are explicit overrides that stick.
 *
 * The choice is applied to `<html data-theme>` by a boot script in index.html
 * *before* the first paint, because a dark app that flashes white for one frame
 * on every load is worse than no light theme at all. This module keeps that
 * attribute in step afterwards; the two share the storage key below and nothing
 * else.
 */
import { create } from 'zustand';

export const THEME_KEY = 'brain_theme';
const LEGACY_THEME_KEY = 'oscar_theme';

export type Theme = 'system' | 'light' | 'dark';
export const THEMES: readonly Theme[] = ['system', 'light', 'dark'];

const isTheme = (v: unknown): v is Theme => THEMES.includes(v as Theme);

export function storedTheme(): Theme {
  try {
    const raw = localStorage.getItem(THEME_KEY) ?? localStorage.getItem(LEGACY_THEME_KEY);
    return isTheme(raw) ? raw : 'system';
  } catch {
    return 'system';
  }
}

const prefersDark = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;

/** What `system` currently means. */
export const resolveTheme = (theme: Theme): 'light' | 'dark' =>
  theme === 'system' ? (prefersDark() ? 'dark' : 'light') : theme;

export function applyTheme(theme: Theme): void {
  const resolved = resolveTheme(theme);
  document.documentElement.dataset.theme = resolved;
  // The browser chrome — address bar on Android, the status bar in standalone —
  // is painted from this, so it has to move with the page or the app reads as
  // two applications stacked on top of each other.
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', resolved === 'dark' ? '#0b0b0c' : '#f4f2ee');
}

interface ThemeStore {
  theme: Theme;
  set: (theme: Theme) => void;
}

export const useTheme = create<ThemeStore>((set) => ({
  theme: storedTheme(),
  set: (theme) => {
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // A blocked storage costs the preference on next load, not this session.
    }
    if (resolveTheme(theme) === document.documentElement.dataset.theme || !('startViewTransition' in document)) {
      applyTheme(theme);
    } else {
      document.startViewTransition(() => { applyTheme(theme); });
    }
    set({ theme });
  },
}));

/**
 * Follow the OS while the preference is `system`.
 *
 * Returns its own teardown so the caller owns the lifetime; called once from
 * `main.tsx` rather than from a component, since the theme outlives any tree.
 */
export function watchSystemTheme(): () => void {
  if (typeof matchMedia !== 'function') return () => undefined;
  const mq = matchMedia('(prefers-color-scheme: dark)');
  const onChange = (): void => {
    if (useTheme.getState().theme === 'system') applyTheme('system');
  };
  mq.addEventListener('change', onChange);
  return () => { mq.removeEventListener('change', onChange); };
}

export const THEME_LABEL: Record<Theme, string> = {
  system: 'Match the system',
  light: 'Light',
  dark: 'Dark',
};
