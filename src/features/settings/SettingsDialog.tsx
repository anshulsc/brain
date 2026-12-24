import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import {
  Bot,
  CalendarRange,
  Database,
  FolderOpen,
  Monitor,
  Moon,
  Settings2,
  Sun,
  Users,
  X,
} from 'lucide-react';

import { Button, IconButton } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Checkbox } from '@/components/ui/Field';
import { SettingsGroup, SettingsRow } from '@/components/ui/SettingsGroup';
import { AssistantSettings } from '@/features/assistant/AssistantSettings';
import { People } from '@/features/sharing/People';
import { assistantBridge, bridgeError, type AiProvider } from '@/core/desktop/aiBridge';
import { THEMES, useTheme, type Theme } from '@/core/state/theme';
import { toastError } from '@/core/state/toast';
import { useUi } from '@/core/state/ui';
import { cx } from '@/core/utils/cx';
import { useNotebookPreferences } from '@/features/notebook/preferences';
import { CalendarConnections } from '@/features/calendar/CalendarConnections';

const ImportDialog = lazy(() => import('@/features/settings/ImportDialog'));

type Section = 'general' | 'calendar' | 'assistant' | 'people' | 'data';
const DESKTOP = import.meta.env.VITE_DESKTOP === 'true';

const THEME_META: Record<Theme, { label: string; icon: typeof Monitor }> = {
  system: { label: 'System', icon: Monitor },
  dark: { label: 'Dark', icon: Moon },
  light: { label: 'Light', icon: Sun },
};

function General() {
  const theme = useTheme((state) => state.theme);
  const setTheme = useTheme((state) => state.set);
  const autosave = useNotebookPreferences((state) => state.autosave);
  const setAutosave = useNotebookPreferences((state) => state.setAutosave);

  return (
    <div className="flex flex-col gap-5">
      <SettingsGroup title="Appearance" description="Theme preference saved locally on this Mac.">
        <SettingsRow
          label="Color theme"
          description="Follow macOS appearance or pin Dark / Light."
          control={
            <div
              className="glide relative flex rounded-sm border border-hair bg-base p-0.5"
              role="group"
              aria-label="Color theme"
            >
              {THEMES.map((id) => {
                const Icon = THEME_META[id].icon;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={theme === id}
                    onClick={() => {
                      setTheme(id);
                    }}
                    className={cx(
                      'inline-flex items-center gap-1.5 rounded-xs px-2.5 py-1 text-2xs transition-colors',
                      theme === id ? 'bg-raised text-ink-hi' : 'text-ink-lo hover:text-ink-hi',
                    )}
                  >
                    <Icon size={12} aria-hidden /> {THEME_META[id].label}
                  </button>
                );
              })}
            </div>
          }
        />
      </SettingsGroup>

      <SettingsGroup title="Notebook" description="Local Markdown files with revision protection.">
        <SettingsRow>
          <Checkbox checked={autosave} label="Save changes automatically" onChange={setAutosave} />
          <p className="mt-1 pl-6 text-2xs text-ink-faint">
            Off saves only with ⌘S. Quit and reload always save pending drafts first.
          </p>
        </SettingsRow>
        <SettingsRow
          label="Notebook folder"
          description="Open local Markdown notes in Finder."
          control={
            <Button
              size="sm"
              onClick={() => {
                assistantBridge()
                  .notes({ op: 'reveal' })
                  .catch((error: unknown) => {
                    toastError(bridgeError(error));
                  });
              }}
            >
              <FolderOpen size={13} strokeWidth={1.5} aria-hidden /> Show folder
            </Button>
          }
        />
      </SettingsGroup>

      <footer className="flex items-center justify-between gap-2 px-0.5 pt-1 text-2xs text-ink-faint">
        <span>Brain {__BRAIN_VERSION__} · macOS</span>
        <span>Keys stay in Keychain · Notes sync in Firestore</span>
      </footer>
    </div>
  );
}

function Assistant() {
  const [saved, setSaved] = useState<Record<AiProvider, boolean> | null>(null);
  const refresh = useCallback(() => {
    void assistantBridge()
      .status()
      .then(setSaved)
      .catch((error: unknown) => {
        toastError(bridgeError(error));
      });
  }, []);
  useEffect(refresh, [refresh]);

  return saved === null ? (
    <p className="text-xs text-ink-faint">Opening assistant settings…</p>
  ) : (
    <AssistantSettings saved={saved} onChange={refresh} />
  );
}

export function SettingsDialog() {
  const open = useUi((state) => state.settingsOpen);
  const close = useUi((state) => state.closeSettings);
  const [section, setSection] = useState<Section>(DESKTOP ? 'general' : 'people');
  const [importOpen, setImportOpen] = useState(false);
  if (!open) return null;

  const tab = (id: Section, label: string, icon: typeof Settings2) => {
    const Icon = icon;
    return (
      <button
        type="button"
        aria-pressed={section === id}
        data-current={section === id ? 'true' : undefined}
        onClick={() => {
          setSection(id);
        }}
        className={cx(
          'flex h-8.5 items-center gap-2 rounded-sm px-2.5 text-left text-xs transition-colors',
          section === id
            ? 'bg-raised font-medium text-ink-hi'
            : 'text-ink-lo hover:bg-raised/55 hover:text-ink-hi',
        )}
      >
        <Icon size={14} strokeWidth={1.5} aria-hidden /> {label}
      </button>
    );
  };

  return (
    <Dialog
      open
      wide
      title="Settings"
      onClose={close}
      headerExtra={
        <IconButton label="Close settings" size="sm" onClick={close}>
          <X size={15} strokeWidth={1.5} />
        </IconButton>
      }
    >
      <div className="grid gap-6 md:grid-cols-[152px_minmax(0,1fr)]">
        <nav aria-label="Settings sections" className="glide relative flex gap-1 md:flex-col">
          {DESKTOP && tab('general', 'General', Settings2)}
          {DESKTOP && tab('calendar', 'Calendar', CalendarRange)}
          {DESKTOP && tab('assistant', 'Assistant', Bot)}
          {tab('people', 'People', Users)}
          {tab('data', 'Data', Database)}
        </nav>
        <div key={section} className="surface min-w-0 md:max-h-[66dvh] md:overflow-y-auto md:pr-1">
          {section === 'general' ? (
            <General />
          ) : section === 'calendar' ? (
            <SettingsGroup
              title="Calendar connections"
              description="Read and schedule events across Apple and Google Calendar."
            >
              <div className="p-4">
                <CalendarConnections />
              </div>
            </SettingsGroup>
          ) : section === 'assistant' ? (
            <Assistant />
          ) : section === 'people' ? (
            <People />
          ) : (
            <SettingsGroup
              title="Data portability"
              description="Bring existing notes and references into Brain."
            >
              <SettingsRow
                label="Import data"
                description="Restore a Brain backup, import an Obsidian or Markdown folder, or add BibTeX entries."
                control={
                  <Button
                    size="sm"
                    onClick={() => {
                      setImportOpen(true);
                    }}
                  >
                    <FolderOpen size={13} strokeWidth={1.5} aria-hidden /> Choose import
                  </Button>
                }
              />
            </SettingsGroup>
          )}
        </div>
      </div>
      {importOpen && (
        <Suspense fallback={null}>
          <ImportDialog
            onClose={() => {
              setImportOpen(false);
            }}
          />
        </Suspense>
      )}
    </Dialog>
  );
}
