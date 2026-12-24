import {
  Bot,
  Compass,
  Download,
  MessageSquare,
  Palette,
  Plus,
  Settings2,
  Sparkles,
} from 'lucide-react';

import { downloadExport } from '@/core/data/export';
import { AREA_LABEL } from '@/core/domain/areas';
import { searchCaptures, searchNodes } from '@/core/domain/search';
import { openAssistant, openCapture, openNewNode, openSettings } from '@/core/state/ui';
import { toastError } from '@/core/state/toast';
import { THEMES, useTheme } from '@/core/state/theme';
import { GO_TO } from '@/core/utils/keymap';
import type { OrchVaultEntry } from '@/core/desktop/orchestrationBridge';
import { AREA_IDS } from '@/types/node';
import type { LocalNotebookHit } from './searchSources';

export type Scope = 'all' | 'commands' | 'nodes' | 'inbox' | 'areas' | 'notebooks' | 'vault';
export const DESKTOP = import.meta.env.VITE_DESKTOP === 'true';

export const SCOPES: readonly { id: Scope; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'commands', label: 'Commands' },
  { id: 'nodes', label: 'Nodes' },
  { id: 'inbox', label: 'Inbox' },
  { id: 'areas', label: 'Areas' },
  ...(DESKTOP
    ? ([
        { id: 'notebooks', label: 'Local Notebooks' },
        { id: 'vault', label: 'AI Sessions' },
      ] as const)
    : []),
];

export interface PaletteCommand {
  id: string;
  label: string;
  group: 'Destinations' | 'Actions' | 'Areas';
  keys?: readonly string[];
  icon: typeof Compass;
  run: (nav: (to: string) => void) => void;
}

export type PaletteResult =
  | { kind: 'command'; section: string; command: PaletteCommand }
  | { kind: 'node'; section: string; hit: ReturnType<typeof searchNodes>[number] }
  | { kind: 'capture'; section: string; hit: ReturnType<typeof searchCaptures>[number] }
  | { kind: 'notebook'; section: string; hit: LocalNotebookHit }
  | { kind: 'vault'; section: string; hit: OrchVaultEntry };

export function paletteResultKey(hit: PaletteResult): string {
  if (hit.kind === 'command') return `command-${hit.command.id}`;
  if (hit.kind === 'capture') return `capture-${hit.hit.capture.id}`;
  if (hit.kind === 'node') return `node-${hit.hit.node.id}`;
  if (hit.kind === 'notebook') return `notebook-${hit.hit.name}`;
  return `vault-${hit.hit.id}`;
}

export const DESTINATION_COMMANDS: readonly PaletteCommand[] = Object.entries(GO_TO).map(
  ([key, { to, label }]) => ({
    id: `go-${key}`,
    label,
    group: 'Destinations',
    keys: ['G', key.toUpperCase()],
    icon: to === '/agents' ? Bot : Compass,
    run: (nav) => {
      nav(to);
    },
  }),
);

export const ACTION_COMMANDS: readonly PaletteCommand[] = [
  ...(DESKTOP
    ? [
        {
          id: 'assistant',
          label: 'Ask Brain Chat',
          group: 'Actions' as const,
          keys: ['⌘', 'J'],
          icon: MessageSquare,
          run: () => {
            openAssistant();
          },
        },
      ]
    : []),
  {
    id: 'capture',
    label: 'Capture a thought',
    group: 'Actions',
    keys: ['C'],
    icon: Sparkles,
    run: () => {
      openCapture();
    },
  },
  {
    id: 'new',
    label: 'New node',
    group: 'Actions',
    keys: ['N'],
    icon: Plus,
    run: () => {
      openNewNode();
    },
  },
  {
    id: 'account',
    label: 'Settings, keys and people',
    group: 'Actions',
    keys: ['⌘', ','],
    icon: Settings2,
    run: () => {
      openSettings();
    },
  },
  {
    id: 'theme',
    label: 'Switch theme (System / Dark / Light)',
    group: 'Actions',
    icon: Palette,
    run: () => {
      const { theme, set } = useTheme.getState();
      set(THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length] ?? 'system');
    },
  },
  {
    id: 'export',
    label: 'Export everything as JSON',
    group: 'Actions',
    icon: Download,
    run: () => {
      downloadExport().catch(() => {
        toastError('Export failed');
      });
    },
  },
];

export const AREA_COMMANDS: readonly PaletteCommand[] = AREA_IDS.map((area) => ({
  id: `area-${area}`,
  label: AREA_LABEL[area],
  group: 'Areas',
  icon: Compass,
  run: (nav) => {
    nav(`/area/${area}`);
  },
}));
