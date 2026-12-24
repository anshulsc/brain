import { useEffect, useId, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, X } from 'lucide-react';

import { Dialog } from '@/components/ui/Dialog';
import { ShortcutCombo } from '@/components/ui/Chip';
import { useCaptures, useNodes } from '@/core/data/queries';
import { searchCaptures, searchNodes } from '@/core/domain/search';
import { openNode, openNotebook } from '@/core/state/ui';
import { cx } from '@/core/utils/cx';
import {
  ACTION_COMMANDS,
  AREA_COMMANDS,
  DESTINATION_COMMANDS,
  DESKTOP,
  paletteResultKey,
  SCOPES,
  type PaletteCommand,
  type PaletteResult,
  type Scope,
} from './paletteCommands';
import { PaletteResultButton } from './PaletteResultButton';
import { useLocalSearchSources } from './useLocalSearchSources';
import { VaultSessionDialog } from './VaultSessionDialog';

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  return (
    <Dialog open wide onClose={onClose} title="Jump to">
      <PaletteBody onClose={onClose} />
    </Dialog>
  );
}

function PaletteBody({ onClose }: { onClose: () => void }) {
  const nodes = useNodes();
  const captures = useCaptures({ untriagedOnly: true });
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [scope, setScope] = useState<Scope>('all');
  const [cursor, setCursor] = useState(0);
  const [vaultEntryId, setVaultEntryId] = useState<string | null>(null);
  const listId = useId();
  const trimmedQuery = q.trim();
  const notebookLimit = scope === 'notebooks' ? 30 : 8;
  const vaultLimit = scope === 'vault' ? 30 : 8;
  const wantsNotebooks =
    DESKTOP && (scope === 'notebooks' || (scope === 'all' && trimmedQuery.length > 0));
  const wantsVault = DESKTOP && (scope === 'vault' || (scope === 'all' && trimmedQuery.length > 0));
  const notebookKey = wantsNotebooks ? `${String(notebookLimit)}:${trimmedQuery}` : '';
  const vaultKey = wantsVault ? `${String(vaultLimit)}:${trimmedQuery}` : '';
  const { notebookState, vaultState } = useLocalSearchSources({
    query: trimmedQuery,
    notebookKey,
    notebookLimit,
    vaultKey,
    vaultLimit,
  });

  const results = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const matchCmd = (command: PaletteCommand): boolean =>
      !needle || command.label.toLowerCase().includes(needle);
    const list: PaletteResult[] = [];

    if (scope === 'all' || scope === 'commands') {
      for (const command of ACTION_COMMANDS.filter(matchCmd)) {
        list.push({ kind: 'command', section: 'Actions', command });
      }
      for (const command of DESTINATION_COMMANDS.filter(matchCmd)) {
        list.push({ kind: 'command', section: 'Destinations', command });
      }
    }
    if (scope === 'all' || scope === 'nodes') {
      const nodeHits = searchNodes(nodes.data, q).slice(0, scope === 'nodes' ? 40 : 12);
      for (const hit of nodeHits) list.push({ kind: 'node', section: 'Nodes', hit });
    }
    if (scope === 'all' || scope === 'inbox') {
      const capHits = searchCaptures(captures.data, q).slice(0, scope === 'inbox' ? 30 : 8);
      for (const hit of capHits) list.push({ kind: 'capture', section: 'Inbox', hit });
    }
    if (scope === 'all' || scope === 'areas') {
      for (const command of AREA_COMMANDS.filter(matchCmd)) {
        list.push({ kind: 'command', section: 'Areas', command });
      }
    }
    if (notebookState.key === notebookKey && notebookKey) {
      for (const hit of notebookState.hits)
        list.push({ kind: 'notebook', section: 'Local Notebooks', hit });
    }
    if (vaultState.key === vaultKey && vaultKey) {
      for (const hit of vaultState.hits) list.push({ kind: 'vault', section: 'AI Sessions', hit });
    }
    return list;
  }, [q, scope, nodes.data, captures.data, notebookKey, notebookState, vaultKey, vaultState]);

  const clamped = Math.min(cursor, Math.max(0, results.length - 1));
  const activeId = results.length > 0 ? `${listId}-option-${String(clamped)}` : undefined;
  const searchingLocalSources = Boolean(
    (notebookKey && notebookState.key !== notebookKey) || (vaultKey && vaultState.key !== vaultKey),
  );
  const sourceError =
    (notebookState.key === notebookKey ? notebookState.error : null) ??
    (vaultState.key === vaultKey ? vaultState.error : null);

  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' });
  }, [activeId]);

  const choose = (index: number): void => {
    const hit = results[index];
    if (!hit) return;
    if (hit.kind === 'vault') {
      setVaultEntryId(hit.hit.id);
      return;
    }
    onClose();
    if (hit.kind === 'command') {
      hit.command.run((to) => {
        void navigate(to);
      });
    } else if (hit.kind === 'capture') {
      void navigate('/inbox');
    } else if (hit.kind === 'notebook') {
      openNotebook(hit.hit.name);
    } else {
      openNode(hit.hit.node.id);
    }
  };

  return (
    <>
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2 rounded-md border border-soft bg-inset px-3 h-11 shadow-[inset_0_1px_0_rgb(255_255_255/0.04)] focus-within:border-accent/60">
          <Search size={15} strokeWidth={1.5} aria-hidden className="shrink-0 text-ink-faint" />
          <input
            value={q}
            autoFocus
            data-autofocus
            placeholder="Jump to notes, notebooks, AI sessions, areas, inbox, or actions…"
            aria-label="Search everything"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded
            aria-controls={listId}
            aria-activedescendant={activeId}
            className="min-w-0 flex-1 bg-transparent text-sm text-ink-hi placeholder:text-ink-faint outline-none"
            onChange={(event) => {
              setQ(event.target.value);
              setCursor(0);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Tab') {
                event.preventDefault();
                const index = SCOPES.findIndex((item) => item.id === scope);
                const next =
                  SCOPES[(index + (event.shiftKey ? SCOPES.length - 1 : 1)) % SCOPES.length];
                if (next) {
                  setScope(next.id);
                  setCursor(0);
                }
              } else if (event.key === 'ArrowDown') {
                event.preventDefault();
                setCursor((value) => Math.min(value + 1, Math.max(0, results.length - 1)));
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                setCursor((value) => Math.max(value - 1, 0));
              } else if (event.key === 'Home') {
                event.preventDefault();
                setCursor(0);
              } else if (event.key === 'End') {
                event.preventDefault();
                setCursor(Math.max(0, results.length - 1));
              } else if (event.key === 'Enter') {
                event.preventDefault();
                choose(clamped);
              }
            }}
          />
          {q && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                setQ('');
                setCursor(0);
              }}
              className="grid size-6 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi"
            >
              <X size={13} aria-hidden />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            role="tablist"
            aria-label="Search scope"
            className="glide relative flex flex-wrap items-center gap-1"
          >
            {SCOPES.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={scope === item.id}
                onClick={() => {
                  setScope(item.id);
                  setCursor(0);
                }}
                className={cx(
                  'rounded-xs border px-2 py-0.5 text-2xs transition-colors',
                  scope === item.id
                    ? 'border-soft bg-raised text-ink-hi'
                    : 'border-transparent text-ink-lo hover:bg-raised/50 hover:text-ink-hi',
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
          <span className="font-mono text-2xs text-ink-faint tnum">
            {String(results.length)} {results.length === 1 ? 'result' : 'results'}
          </span>
        </div>

        <ul
          id={listId}
          role="listbox"
          aria-label="Search results"
          className="flex max-h-[48vh] flex-col gap-0.5 overflow-y-auto pr-0.5"
        >
          {results.length === 0 && (
            <li className="py-8 text-center text-xs text-ink-faint">
              {searchingLocalSources
                ? 'Searching local notebooks and AI sessions…'
                : `Nothing matches “${q}”.`}
            </li>
          )}
          {results.map((hit, index) => (
            <li key={paletteResultKey(hit)}>
              {results[index - 1]?.section !== hit.section && (
                <p className="px-2.5 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wider text-ink-faint first:pt-0.5">
                  {hit.section}
                </p>
              )}
              <PaletteResultButton
                hit={hit}
                id={`${listId}-option-${String(index)}`}
                active={index === clamped}
                onMouseEnter={() => {
                  setCursor(index);
                }}
                onClick={() => {
                  choose(index);
                }}
              />
            </li>
          ))}
        </ul>

        {sourceError && (
          <p role="alert" className="text-2xs text-warning">
            Local source unavailable: {sourceError}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hair pt-2.5 text-2xs text-ink-faint">
          <span className="flex items-center gap-1.5">
            <ShortcutCombo keys={['↑', '↓']} compact /> move
            <span className="mx-1">·</span>
            <ShortcutCombo keys={['Tab']} compact /> scope
            <span className="mx-1">·</span>
            <ShortcutCombo keys={['↵']} compact /> open
          </span>
          <span className="flex items-center gap-1.5">
            <ShortcutCombo keys={['Esc']} compact /> close
          </span>
        </div>
      </div>
      {vaultEntryId && (
        <VaultSessionDialog
          entryId={vaultEntryId}
          onClose={() => {
            setVaultEntryId(null);
            onClose();
          }}
        />
      )}
    </>
  );
}
