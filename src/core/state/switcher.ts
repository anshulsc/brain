/**
 * Config-driven companion app switcher state & parser.
 *
 * Companion apps are strictly opt-in via `VITE_COMPANION_APPS` (a JSON array of
 * `{ id, name, note, url }`). When unconfigured, Brain renders as a standalone
 * app with zero hardcoded external links.
 */
export type SwitcherAction = 'peek-tap' | 'tap-outside' | 'escape';

export interface CompanionApp {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly url: string;
}

export const CURRENT_APP = 'brain';
export const SWITCHER_PILL_ID = 'brain-switcher-menu';

export function nextSwitcherOpen(open: boolean, action: SwitcherAction): boolean {
  return action === 'peek-tap' ? !open : false;
}

export function parseCompanionApps(raw: string | undefined): readonly CompanionApp[] {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: CompanionApp[] = [];
    for (const item of parsed) {
      if (typeof item !== 'object' || item === null) continue;
      const rec = item as Record<string, unknown>;
      if (
        typeof rec.id === 'string' &&
        typeof rec.name === 'string' &&
        typeof rec.url === 'string' &&
        rec.id.trim() &&
        rec.name.trim() &&
        rec.url.trim()
      ) {
        out.push({
          id: rec.id.trim(),
          name: rec.name.trim(),
          note: typeof rec.note === 'string' ? rec.note.trim() : '',
          url: rec.url.trim(),
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

export const COMPANION_APPS: readonly CompanionApp[] = parseCompanionApps(
  import.meta.env.VITE_COMPANION_APPS,
);
