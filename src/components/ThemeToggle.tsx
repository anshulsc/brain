import { Monitor, Moon, Sun } from 'lucide-react';

import { THEMES, THEME_LABEL, useTheme, type Theme } from '@/core/state/theme';
import { cx } from '@/core/utils/cx';

const ICON: Record<Theme, typeof Sun> = {
  system: Monitor,
  light: Sun,
  dark: Moon,
};

/**
 * One button that cycles system → light → dark.
 *
 * A three-way control needs three affordances or one that names its next state;
 * a rail 56px wide has room for exactly one, so the icon shows what is in force
 * and the label says what a click will do. `system` is first because it is the
 * right default and the one worth returning to.
 */
export function ThemeToggle({ className }: { className?: string }) {
  const theme = useTheme((s) => s.theme);
  const set = useTheme((s) => s.set);

  const next = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length] ?? 'system';
  const Icon = ICON[theme];

  return (
    <button
      type="button"
      onClick={() => { set(next); }}
      aria-label={`Theme: ${THEME_LABEL[theme]}. Switch to ${THEME_LABEL[next].toLowerCase()}`}
      title={`${THEME_LABEL[theme]} — click for ${THEME_LABEL[next].toLowerCase()}`}
      className={cx(
        'press grid place-items-center size-9 rounded-xs text-ink-faint hover:text-ink',
        className,
      )}
    >
      <Icon key={theme} size={16} strokeWidth={1.5} className="surface from-below" aria-hidden />
    </button>
  );
}
