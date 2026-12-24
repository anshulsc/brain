import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { GO_TO, KEY_GROUPS } from '@/core/utils/keymap';

/**
 * The `?` overlay renders `KEY_GROUPS`, so it cannot drift. `docs/shortcuts.md`
 * is prose and can, so it is checked here instead — keeping the tested shortcut
 * legend synchronized with `src/app/featureRegistry.ts` and `keymap.ts`.
 */
const doc = readFileSync(new URL('../../../docs/shortcuts.md', import.meta.url), 'utf8');

describe('the keyboard map', () => {
  it('documents every G chord', () => {
    for (const [key, { label }] of Object.entries(GO_TO)) {
      expect(doc, `\`G\` \`${key.toUpperCase()}\` is missing from docs/shortcuts.md`).toContain(
        `\`G\` \`${key.toUpperCase()}\``,
      );
      expect(label.length).toBeGreaterThan(0);
    }
  });

  it('documents every global key', () => {
    const globals = KEY_GROUPS.find((g) => g.title === 'Anywhere')?.bindings ?? [];
    expect(globals.length).toBeGreaterThan(0);
    for (const b of globals) {
      // The doc writes a modifier chord closed up (`⌘K`) and a single key on
      // its own (`?`), which is how both read in a table.
      const chord = b.keys.join('');
      expect(doc, `\`${chord}\` is missing from docs/shortcuts.md`).toContain(`\`${chord}\``);
    }
  });

  it('binds each letter once — a chord that does two things does neither', () => {
    const routes = Object.values(GO_TO).map((g) => g.to);
    expect(new Set(routes).size).toBe(routes.length);
  });

  it('reaches every G chord from the overlay too', () => {
    const shown = KEY_GROUPS.find((g) => g.title === 'Go to')?.bindings ?? [];
    expect(shown).toHaveLength(Object.keys(GO_TO).length);
  });
});
