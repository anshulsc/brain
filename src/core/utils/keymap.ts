/**
 * The keyboard map, as data (memory/reports/delivery-history.md Phase 8).
 *
 * One list, three consumers: the handler in `useShortcuts`, the `?` overlay,
 * and `memory/SHORTCUTS.md`. A legend maintained by hand next to a switch
 * statement drifts from it within a month, and a wrong legend is worse than
 * none — so the routes the `G` chord can reach are *derived* from this, not
 * copied out of it.
 */
import { buildGoToKeymap } from '@/app/featureRegistry';

export interface Binding {
  /** Rendered one `<kbd>` per entry: `['G', 'V']` reads as a chord. */
  keys: string[];
  label: string;
}

export interface KeyGroup {
  title: string;
  bindings: Binding[];
}

/** `G` then a letter. Derived directly from `src/app/featureRegistry.ts`. */
export const GO_TO: Record<string, { to: string; label: string }> = buildGoToKeymap();

export const KEY_GROUPS: KeyGroup[] = [
  {
    title: 'Anywhere',
    bindings: [
      { keys: ['⌘', 'K'], label: 'Jump to anything' },
      { keys: ['⌘', 'J'], label: 'Toggle Brain assistant' },
      { keys: ['/'], label: 'Jump, straight into search' },
      { keys: ['C'], label: 'Capture a thought' },
      { keys: ['N'], label: 'New node' },
      { keys: ['?'], label: 'This list' },
      { keys: ['Esc'], label: 'Close whatever is open' },
    ],
  },
  {
    title: 'Go to',
    bindings: Object.entries(GO_TO).map(([key, { label }]) => ({
      keys: ['G', key.toUpperCase()],
      label,
    })),
  },
  {
    title: 'In a list or panel',
    bindings: [
      { keys: ['↑', '↓'], label: 'Move the cursor' },
      { keys: ['↵'], label: 'Open the highlighted row' },
      { keys: ['⌘', '↵'], label: 'Save — in the editor, the capture box, a note' },
      { keys: ['Space'], label: 'Open the node under the cursor' },
    ],
  },
  {
    title: 'Agent Studio IDE',
    bindings: [
      { keys: ['⌘', 'P'], label: 'Quick open file (supports file:line)' },
      { keys: ['⌘', 'T'], label: 'New agent chat session tab' },
      { keys: ['⌘', 'D'], label: 'Split view right / merge split' },
      { keys: ['⌘', 'W'], label: 'Close active unpinned tab' },
      { keys: ['⌘', 'S'], label: 'Save open file in editor' },
      { keys: ['⌘', 'B'], label: 'Toggle left Sessions / Explorer sidebar' },
      { keys: ['⌘', 'L'], label: 'Toggle right Inspector sidebar' },
      { keys: ['⌘', '⇧', ']'], label: 'Next IDE tab' },
    ],
  },
];

/** Life areas have no letter: there are ten of them and the good letters are
 *  spoken for. The palette takes their names instead. */
export const KEYMAP_NOTE = 'Areas have no key — open ⌘K and type the area’s name.';
