import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Columns2,
  Command as CommandIcon,
  FileCode2,
  FileDiff,
  FileJson,
  FileText,
  GitBranch,
  Globe,
  History,
  Loader2,
  MessageSquarePlus,
  PanelRight,
  Search,
  SquareTerminal,
  X,
} from 'lucide-react';

import { ProviderIcon } from '@/components/icons/AgentIcons';
import { ShortcutCombo } from '@/components/ui/Chip';
import {
  orchestrationBridge,
  type OrchGitStatusCode,
  type OrchTreeEntry,
  type OrchVaultEntry,
} from '@/core/desktop/orchestrationBridge';
import { cx } from '@/core/utils/cx';
import { parseQuickOpenTarget, rankQuickOpenFiles } from '../editor/fileTreeUtils';
import { repoBasename, type AgentId } from './agentMeta';
import {
  clampQuickOpenSelection,
  moveQuickOpenSelection,
  rankWorkspaceCommands,
  type WorkspaceCommand,
  type WorkspaceCommandId,
} from './quickOpenCommands';

type QuickOpenMode = 'files' | 'vault' | 'commands';
type VaultFilter = 'all' | 'brain' | AgentId;

const VAULT_FILTERS: ReadonlyArray<{ id: VaultFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'brain', label: 'Brain' },
  { id: 'claude', label: 'Claude' },
  { id: 'codex', label: 'Codex' },
  { id: 'gemini', label: 'Gemini' },
  { id: 'kimi', label: 'Kimi' },
  { id: 'opencode', label: 'OpenCode' },
];

function gitColor(code: OrchGitStatusCode): string {
  if (code === 'A' || code === 'U') return 'text-positive';
  if (code === 'D' || code === 'C') return 'text-negative';
  return 'text-warning';
}

function pickIcon(name: string) {
  const lower = name.toLowerCase();
  if (lower.endsWith('.json')) return FileJson;
  if (lower.endsWith('.md') || lower.endsWith('.mdx') || lower.endsWith('.txt')) return FileText;
  return FileCode2;
}

function commandIcon(id: WorkspaceCommandId) {
  switch (id) {
    case 'new-agent':
      return MessageSquarePlus;
    case 'new-terminal':
      return SquareTerminal;
    case 'open-preview':
      return Globe;
    case 'open-git':
      return GitBranch;
    case 'open-spec':
      return Bot;
    case 'open-changes':
      return FileDiff;
    case 'toggle-split':
      return Columns2;
    case 'toggle-inspector':
      return PanelRight;
  }
}

interface Props {
  open: boolean;
  workspaceName: string;
  workspacePath: string | null;
  entries: readonly OrchTreeEntry[];
  commands?: readonly WorkspaceCommand[];
  onClose: () => void;
  onSelect: (relPath: string, jumpLine?: number) => void;
  onSelectVaultEntry?: (entry: OrchVaultEntry) => void;
  onSelectCommand?: (command: WorkspaceCommand) => void;
}

interface VaultState {
  key: string;
  hits: OrchVaultEntry[];
  error: string | null;
}

export function QuickOpenDialog({
  open,
  workspaceName,
  workspacePath,
  entries,
  commands = [],
  onClose,
  onSelect,
  onSelectVaultEntry,
  onSelectCommand,
}: Props) {
  const [mode, setMode] = useState<QuickOpenMode>('files');
  const [query, setQuery] = useState('');
  const [vaultFilter, setVaultFilter] = useState<VaultFilter>('all');
  const [workspaceOnly, setWorkspaceOnly] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [vaultState, setVaultState] = useState<VaultState>({ key: '', hits: [], error: null });
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const restoreFocusTo = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const listId = useId();

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    restoreFocusTo.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = Array.from(
        dialogRef.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      );
      const first = focusable[0];
      const last = focusable.at(-1);
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onKeyDown, true);
      document.body.style.overflow = previousOverflow;
      restoreFocusTo.current?.focus();
      restoreFocusTo.current = null;
    };
  }, [open]);

  const vaultKey =
    open && mode === 'vault'
      ? `${query.trim()}::${vaultFilter}::${workspaceOnly ? (workspacePath ?? 'none') : 'all'}`
      : '';

  useEffect(() => {
    if (!open || mode !== 'vault' || !vaultKey) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void orchestrationBridge()
        .searchSessionVault({
          query: query.trim(),
          limit: 30,
          ...(vaultFilter === 'brain'
            ? { source: 'brain' as const }
            : vaultFilter !== 'all'
              ? { agent: vaultFilter }
              : {}),
          ...(workspaceOnly && workspacePath ? { workspacePath } : {}),
        })
        .then((hits) => {
          if (active) setVaultState({ key: vaultKey, hits, error: null });
        })
        .catch((error: unknown) => {
          if (active) {
            setVaultState({
              key: vaultKey,
              hits: [],
              error:
                error instanceof Error ? error.message : 'Could not search the AI Session Vault.',
            });
          }
        });
    }, 120);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [mode, open, query, vaultFilter, vaultKey, workspaceOnly, workspacePath]);

  const parsed = useMemo(() => parseQuickOpenTarget(query), [query]);
  const fileResults = useMemo(() => rankQuickOpenFiles(entries, query, 40), [entries, query]);
  const commandResults = useMemo(() => rankWorkspaceCommands(commands, query), [commands, query]);
  const vaultResults = vaultKey && vaultState.key === vaultKey ? vaultState.hits : [];
  const vaultLoading = mode === 'vault' && Boolean(vaultKey) && vaultState.key !== vaultKey;
  const vaultError = vaultKey && vaultState.key === vaultKey ? vaultState.error : null;
  const totalCount =
    mode === 'files'
      ? fileResults.length
      : mode === 'vault'
        ? vaultResults.length
        : commandResults.length;
  const safeIndex = clampQuickOpenSelection(selectedIndex, totalCount);
  const activeOptionId = totalCount > 0 ? `${listId}-option-${String(safeIndex)}` : undefined;

  useEffect(() => {
    if (!open || !activeOptionId) return;
    document.getElementById(activeOptionId)?.scrollIntoView({ block: 'nearest' });
  }, [activeOptionId, open]);

  if (!open) return null;

  const chooseFile = (entry: OrchTreeEntry): void => {
    onSelect(entry.path, parsed.line);
    setQuery('');
    setSelectedIndex(0);
    onClose();
  };

  const chooseVault = (entry: OrchVaultEntry): void => {
    onSelectVaultEntry?.(entry);
    setQuery('');
    setSelectedIndex(0);
    onClose();
  };

  const chooseCommand = (command: WorkspaceCommand): void => {
    onSelectCommand?.(command);
    setQuery('');
    setSelectedIndex(0);
    onClose();
  };

  const selectMode = (nextMode: QuickOpenMode): void => {
    setMode(nextMode);
    setSelectedIndex(0);
    inputRef.current?.focus();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-scrim px-4 pt-[12vh]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Quick Open files, workspace commands, or session vault"
        className="flex w-full max-w-xl flex-col overflow-hidden rounded-md border border-soft bg-base shadow-(--shadow-overlay)"
      >
        <div className="flex items-center gap-2 border-b border-hair px-3 py-2">
          <div
            role="tablist"
            aria-label="Quick Open scope"
            className="inline-flex shrink-0 rounded-xs border border-hair bg-inset p-0.5 text-[11px]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'files'}
              onClick={() => {
                selectMode('files');
              }}
              className={cx(
                'inline-flex items-center gap-1 rounded-xs px-2 py-0.5 transition-colors',
                mode === 'files' ? 'bg-raised text-ink-hi' : 'text-ink-faint hover:text-ink-hi',
              )}
            >
              <FileCode2 size={11} aria-hidden /> Files
            </button>
            {commands.length > 0 && onSelectCommand && (
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'commands'}
                onClick={() => {
                  selectMode('commands');
                }}
                className={cx(
                  'inline-flex items-center gap-1 rounded-xs px-2 py-0.5 transition-colors',
                  mode === 'commands'
                    ? 'bg-raised text-ink-hi'
                    : 'text-ink-faint hover:text-ink-hi',
                )}
              >
                <CommandIcon size={11} aria-hidden /> Commands
              </button>
            )}
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'vault'}
              onClick={() => {
                selectMode('vault');
              }}
              className={cx(
                'inline-flex items-center gap-1 rounded-xs px-2 py-0.5 transition-colors',
                mode === 'vault' ? 'bg-raised text-ink-hi' : 'text-ink-faint hover:text-ink-hi',
              )}
            >
              <History size={11} aria-hidden /> Vault
            </button>
          </div>

          <Search size={14} className="shrink-0 text-ink-faint" aria-hidden />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-label="Quick Open search"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls={listId}
            {...(activeOptionId ? { 'aria-activedescendant': activeOptionId } : {})}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setSelectedIndex((index) => moveQuickOpenSelection(index, totalCount, 1));
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                setSelectedIndex((index) => moveQuickOpenSelection(index, totalCount, -1));
              } else if (event.key === 'Home') {
                event.preventDefault();
                setSelectedIndex(0);
              } else if (event.key === 'End') {
                event.preventDefault();
                setSelectedIndex(Math.max(0, totalCount - 1));
              } else if (event.key === 'Enter') {
                if (mode === 'files') {
                  const picked = fileResults[safeIndex];
                  if (picked) {
                    event.preventDefault();
                    chooseFile(picked);
                  }
                } else if (mode === 'vault') {
                  const picked = vaultResults[safeIndex];
                  if (picked) {
                    event.preventDefault();
                    chooseVault(picked);
                  }
                } else {
                  const picked = commandResults[safeIndex];
                  if (picked) {
                    event.preventDefault();
                    chooseCommand(picked);
                  }
                }
              }
            }}
            placeholder={
              mode === 'files'
                ? `Go to file in ${workspaceName}… (supports file:line)`
                : mode === 'vault'
                  ? 'Search Brain, Claude, Codex, Gemini, Kimi, and OpenCode sessions…'
                  : 'Run a workspace command…'
            }
            className="min-w-0 flex-1 bg-transparent text-sm text-ink-hi placeholder:text-ink-faint focus:outline-none"
          />
          {mode === 'files' && parsed.line !== undefined && (
            <span className="rounded-xs bg-accent/15 px-1.5 py-0.5 font-mono text-2xs text-accent">
              :{String(parsed.line)}
            </span>
          )}
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                setQuery('');
                setSelectedIndex(0);
                inputRef.current?.focus();
              }}
              className="text-ink-faint hover:text-ink-hi"
            >
              <X size={13} aria-hidden />
            </button>
          )}
        </div>

        {mode === 'vault' && (
          <div className="flex flex-wrap items-center gap-1 border-b border-hair bg-inset/40 px-3 py-2">
            {VAULT_FILTERS.map((filter) => (
              <button
                key={filter.id}
                type="button"
                aria-pressed={vaultFilter === filter.id}
                onClick={() => {
                  setVaultFilter(filter.id);
                  setSelectedIndex(0);
                  inputRef.current?.focus();
                }}
                className={cx(
                  'rounded-xs px-2 py-0.5 text-2xs transition-colors',
                  vaultFilter === filter.id
                    ? 'bg-raised text-ink-hi'
                    : 'text-ink-faint hover:text-ink-hi',
                )}
              >
                {filter.label}
              </button>
            ))}
            <button
              type="button"
              disabled={!workspacePath}
              aria-pressed={workspaceOnly}
              onClick={() => {
                setWorkspaceOnly((value) => !value);
                setSelectedIndex(0);
                inputRef.current?.focus();
              }}
              className={cx(
                'ml-auto rounded-xs border px-2 py-0.5 text-2xs transition-colors disabled:opacity-40',
                workspaceOnly
                  ? 'border-accent/40 bg-accent/10 text-accent'
                  : 'border-hair text-ink-faint hover:text-ink-hi',
              )}
            >
              This workspace
            </button>
          </div>
        )}

        <ul
          id={listId}
          role="listbox"
          aria-label="Quick Open results"
          className="max-h-80 overflow-y-auto py-1"
        >
          {mode === 'files' ? (
            <>
              {fileResults.map((entry, index) => {
                const active = index === safeIndex;
                const slash = entry.path.lastIndexOf('/');
                const directory = slash >= 0 ? entry.path.slice(0, slash) : '';
                const Icon = pickIcon(entry.name);
                return (
                  <li key={entry.path} role="presentation">
                    <button
                      id={`${listId}-option-${String(index)}`}
                      type="button"
                      role="option"
                      aria-selected={active}
                      onMouseEnter={() => {
                        setSelectedIndex(index);
                      }}
                      onClick={() => {
                        chooseFile(entry);
                      }}
                      className={cx(
                        'flex w-full items-center gap-2 border-l-2 px-3 py-1.5 text-left text-xs transition-colors',
                        active
                          ? 'border-accent bg-raised text-ink-hi'
                          : 'border-transparent text-ink-lo hover:bg-raised/50',
                      )}
                    >
                      <Icon
                        size={13}
                        className={cx(
                          'shrink-0',
                          entry.gitStatus ? gitColor(entry.gitStatus) : 'text-ink-faint',
                        )}
                        aria-hidden
                      />
                      <span className="shrink-0 font-medium text-ink-hi">{entry.name}</span>
                      {directory && (
                        <span className="min-w-0 flex-1 truncate font-mono text-2xs text-ink-faint">
                          {directory}
                        </span>
                      )}
                      {entry.gitStatus && (
                        <span
                          className={cx(
                            'ml-auto shrink-0 font-mono text-[10px] font-semibold',
                            gitColor(entry.gitStatus),
                          )}
                        >
                          {entry.gitStatus}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
              {fileResults.length === 0 && (
                <li className="px-4 py-8 text-center text-xs text-ink-faint">
                  No matching files in {workspaceName}.
                </li>
              )}
            </>
          ) : mode === 'commands' ? (
            <>
              {commandResults.map((command, index) => {
                const active = index === safeIndex;
                const Icon = commandIcon(command.id);
                return (
                  <li key={command.id} role="presentation">
                    <button
                      id={`${listId}-option-${String(index)}`}
                      type="button"
                      role="option"
                      aria-selected={active}
                      onMouseEnter={() => {
                        setSelectedIndex(index);
                      }}
                      onClick={() => {
                        chooseCommand(command);
                      }}
                      className={cx(
                        'flex w-full items-center gap-3 border-l-2 px-3 py-2 text-left text-xs transition-colors',
                        active
                          ? 'border-accent bg-raised text-ink-hi'
                          : 'border-transparent text-ink-lo hover:bg-raised/50',
                      )}
                    >
                      <Icon size={14} className="shrink-0 text-ink-faint" aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium text-ink-hi">{command.title}</span>
                        <span className="block truncate text-[11px] text-ink-faint">
                          {command.detail}
                        </span>
                      </span>
                      {command.shortcut && <ShortcutCombo keys={command.shortcut} compact />}
                    </button>
                  </li>
                );
              })}
              {commandResults.length === 0 && (
                <li className="px-4 py-8 text-center text-xs text-ink-faint">
                  No matching workspace commands.
                </li>
              )}
            </>
          ) : vaultLoading ? (
            <li
              role="status"
              className="flex items-center justify-center gap-2 px-4 py-8 text-xs text-ink-faint"
            >
              <Loader2 size={13} className="animate-spin" aria-hidden /> Searching AI Session Vault…
            </li>
          ) : vaultError ? (
            <li role="alert" className="px-4 py-8 text-center text-xs text-negative">
              {vaultError}
            </li>
          ) : (
            <>
              {vaultResults.map((entry, index) => {
                const active = index === safeIndex;
                return (
                  <li key={entry.id} role="presentation">
                    <button
                      id={`${listId}-option-${String(index)}`}
                      type="button"
                      role="option"
                      aria-selected={active}
                      onMouseEnter={() => {
                        setSelectedIndex(index);
                      }}
                      onClick={() => {
                        chooseVault(entry);
                      }}
                      className={cx(
                        'flex w-full flex-col gap-0.5 border-l-2 px-3 py-2 text-left text-xs transition-colors',
                        active
                          ? 'border-accent bg-raised text-ink-hi'
                          : 'border-transparent text-ink-lo hover:bg-raised/50',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-ink-hi">
                          <ProviderIcon provider={entry.agentId} size={12} />
                          <span className="truncate">{entry.title}</span>
                        </span>
                        <span className="shrink-0 rounded-xs bg-inset px-1.5 py-0.25 font-mono text-[10px] text-ink-faint">
                          {entry.source === 'brain' ? 'Brain' : `${entry.agentId} local`}
                        </span>
                      </div>
                      {entry.snippet && (
                        <p className="truncate text-[11px] text-ink-faint">{entry.snippet}</p>
                      )}
                      <div className="flex items-center gap-2 font-mono text-[10px] text-ink-faint/80">
                        {entry.workspacePath && <span>{repoBasename(entry.workspacePath)}</span>}
                        {entry.branchName && <span>· {entry.branchName}</span>}
                        <span>· {String(entry.messageCount)} msgs</span>
                      </div>
                    </button>
                  </li>
                );
              })}
              {vaultResults.length === 0 && (
                <li className="px-4 py-8 text-center text-xs text-ink-faint">
                  No matching coding sessions in Vault.
                </li>
              )}
            </>
          )}
        </ul>

        <div className="flex items-center justify-between border-t border-hair bg-inset/60 px-3 py-1.5 text-[11px] text-ink-faint">
          <span className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <ShortcutCombo keys={['↵']} compact />{' '}
              {mode === 'commands' ? 'Run' : mode === 'files' ? 'Open' : 'Open / Import'}
            </span>
            <span className="inline-flex items-center gap-1">
              <ShortcutCombo keys={['↑', '↓']} compact /> Navigate
            </span>
            <span className="inline-flex items-center gap-1">
              <ShortcutCombo keys={['Esc']} compact /> Close
            </span>
          </span>
          <span className="font-mono text-[10px] tnum">
            {String(totalCount)}{' '}
            {mode === 'files' ? 'files' : mode === 'vault' ? 'sessions' : 'commands'}
          </span>
        </div>
      </div>
    </div>
  );
}
