import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type CSSProperties,
  type KeyboardEvent,
} from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ArrowDown,
  ArrowUp,
  Bookmark,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Eraser,
  RotateCcw,
  Send,
  Square,
  Terminal,
  Wrench,
} from 'lucide-react';

import { orchestrationBridge, type OrchPtySession } from '@/core/desktop/orchestrationBridge';
import { cx } from '@/core/utils/cx';
import { repoBasename, type AgentId } from '../studio/agentMeta';
import { parseTerminalLinks, type TerminalFileLink } from './terminalLinks';
import {
  encodeTerminalKey,
  encodeTerminalPaste,
  Vt100Emulator,
  type TerminalCommandBlock,
  type Vt100Snapshot,
  type VtCellStyle,
  type VtStyledRun,
} from './vt100';

const LINE_HEIGHT_PX = 20;
const RESIZE_DEBOUNCE_MS = 80;
const DEFAULT_COLS = 110;
const DEFAULT_ROWS = 32;
const FALLBACK_CHAR_WIDTH_PX = 7.2;
const GUTTER_RESERVE_PX = 36;

interface InteractiveTerminalPaneProps {
  workspacePath: string;
  initialAgentId?: AgentId;
  initialSessionId?: string;
  initialCommand?: string;
  initialTitle?: string;
  onSendOutputToAgent?: (prompt: string) => void;
  onOpenFile?: (relPath: string, line?: number) => void;
}

interface StyledLinkPiece {
  text: string;
  style: VtCellStyle;
  link: TerminalFileLink | null;
}

function formatDurationMs(durationMs: number | null): string {
  if (durationMs === null) return '';
  if (durationMs < 1_000) return `${String(Math.round(durationMs))}ms`;
  const seconds = durationMs / 1_000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const mins = Math.floor(seconds / 60);
  const rem = Math.round(seconds % 60);
  return `${String(mins)}m ${String(rem)}s`;
}

function buildRunCssStyle(style: VtCellStyle): CSSProperties | undefined {
  let color = style.fg;
  let backgroundColor = style.bg;

  if (style.inverse) {
    const nextColor = backgroundColor ?? 'var(--color-void)';
    const nextBg = color ?? 'var(--color-ink)';
    color = nextColor;
    backgroundColor = nextBg;
  }

  if (color === null && backgroundColor === null) return undefined;
  const css: CSSProperties = {};
  if (color !== null) css.color = color;
  if (backgroundColor !== null) css.backgroundColor = backgroundColor;
  return css;
}

function buildRunClassName(style: VtCellStyle): string {
  return cx(
    !style.fg && !style.inverse && 'text-ink',
    style.bold && 'font-semibold',
    style.dim && 'opacity-65',
    style.italic && 'italic',
    style.underline && 'underline underline-offset-2',
    style.strikethrough && 'line-through',
  );
}

/**
 * Intersects ANSI-styled runs with parsed `file:line[:col]` link spans so even
 * ANSI-colored stack traces and compiler errors remain clickable.
 */
function overlayLinksOnRuns(
  lineText: string,
  runs: readonly VtStyledRun[],
  workspacePath: string,
): StyledLinkPiece[] {
  if (runs.length === 0) return [];
  if (!lineText.includes('.')) {
    return runs.map((run) => ({ text: run.text, style: run.style, link: null }));
  }

  const links = parseTerminalLinks(lineText, workspacePath);
  if (links.length === 0) {
    return runs.map((run) => ({ text: run.text, style: run.style, link: null }));
  }

  const pieces: StyledLinkPiece[] = [];
  for (const run of runs) {
    const runStart = run.startCol;
    const runEnd = runStart + run.text.length;
    let cursor = runStart;

    for (const link of links) {
      if (link.end <= runStart) continue;
      if (link.start >= runEnd) break;

      const segStart = Math.max(runStart, link.start);
      const segEnd = Math.min(runEnd, link.end);

      if (segStart > cursor) {
        pieces.push({
          text: run.text.slice(cursor - runStart, segStart - runStart),
          style: run.style,
          link: null,
        });
      }
      if (segEnd > segStart) {
        pieces.push({
          text: run.text.slice(segStart - runStart, segEnd - runStart),
          style: run.style,
          link,
        });
      }
      cursor = segEnd;
    }

    if (cursor < runEnd) {
      pieces.push({
        text: run.text.slice(cursor - runStart),
        style: run.style,
        link: null,
      });
    }
  }

  return pieces;
}

function findBlockForAbsRow(
  blocks: readonly TerminalCommandBlock[],
  absRow: number,
): TerminalCommandBlock | null {
  // Blocks are ordered chronologically by `startRow` (capped at 200); reverse scan favors latest block.
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const block = blocks[i];
    if (!block) continue;
    if (absRow >= block.startRow && absRow <= block.endRow) {
      return block;
    }
    if (absRow > block.endRow) {
      return null;
    }
  }
  return null;
}

/**
 * True VT100/ANSI interactive POSIX PTY terminal pane with:
 * - Raw keyboard & bracketed-paste capture (supports `vim`, `fzf`, interactive CLIs)
 * - RAF-batched PTY output feeding a zero-dep VT100/CSI/OSC 133 screen buffer
 * - `@tanstack/react-virtual` scrollback viewport (2,000-line ring buffer)
 * - Cached dimensions + 80 ms debounced `resizePty`
 * - Warp-style OSC 133 command block gutter, exit-code/duration pills, Copy Output,
 *   `⌘↑`/`⌘↓` block jumping, and "Fix Failed Block with Agent"
 * - Clickable workspace `file:line[:col]` links
 */
export function InteractiveTerminalPane({
  workspacePath,
  initialAgentId,
  initialSessionId,
  initialCommand,
  initialTitle,
  onSendOutputToAgent,
  onOpenFile,
}: InteractiveTerminalPaneProps) {
  const [emulator] = useState<Vt100Emulator>(
    () => new Vt100Emulator({ cols: DEFAULT_COLS, rows: DEFAULT_ROWS }),
  );
  const [snapshot, setSnapshot] = useState<Vt100Snapshot>(() => emulator.getSnapshot());
  const [session, setSession] = useState<OrchPtySession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [restartNonce, setRestartNonce] = useState(0);
  const [isFocused, setIsFocused] = useState(false);
  const [showQuickKeys, setShowQuickKeys] = useState(false);
  const [pinnedToBottom, setPinnedToBottom] = useState(true);
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);
  const [copiedBlockId, setCopiedBlockId] = useState<string | null>(null);
  const [bookmarkedIds, setBookmarkedIds] = useState<ReadonlySet<string>>(() => new Set());

  const viewportRef = useRef<HTMLDivElement>(null);
  const measureCharRef = useRef<HTMLSpanElement>(null);
  const ptyIdRef = useRef<string | null>(null);
  const pendingChunksRef = useRef<string[]>([]);
  const rafIdRef = useRef<number | null>(null);
  const pinnedToBottomRef = useRef(true);
  const lastDimsRef = useRef<{ cols: number; rows: number }>({
    cols: DEFAULT_COLS,
    rows: DEFAULT_ROWS,
  });
  const resizeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  const flushPendingOutput = useCallback(() => {
    rafIdRef.current = null;
    if (pendingChunksRef.current.length === 0) return;
    const combined = pendingChunksRef.current.join('');
    pendingChunksRef.current.length = 0;
    emulator.write(combined);
    setSnapshot(emulator.getSnapshot());
  }, [emulator]);

  const scheduleFlush = useCallback(() => {
    if (rafIdRef.current !== null) return;
    rafIdRef.current = window.requestAnimationFrame(flushPendingOutput);
  }, [flushPendingOutput]);

  // Spawn & subscribe to PTY session lifecycle.
  useEffect(() => {
    let active = true;
    let currentId: string | null = null;
    const pendingChunks = pendingChunksRef.current;
    pendingChunks.length = 0;

    const unsub = orchestrationBridge().onEvent((event) => {
      if (!currentId) return;
      if (event.kind === 'pty-output' && event.ptyId === currentId) {
        pendingChunks.push(event.chunk);
        scheduleFlush();
      } else if (event.kind === 'pty-exit' && event.ptyId === currentId) {
        if (rafIdRef.current !== null) {
          window.cancelAnimationFrame(rafIdRef.current);
          rafIdRef.current = null;
        }
        flushPendingOutput();
        setSession((prev) => (prev ? { ...prev, alive: false, exitCode: event.exitCode } : prev));
      }
    });

    const initialDims = lastDimsRef.current;
    void orchestrationBridge()
      .createPty({
        workspacePath,
        ...(initialAgentId ? { agentId: initialAgentId } : {}),
        ...(initialSessionId ? { sessionId: initialSessionId } : {}),
        ...(initialCommand ? { initialCommand } : {}),
        ...(initialTitle ? { title: initialTitle } : {}),
        cols: initialDims.cols,
        rows: initialDims.rows,
      })
      .then((created) => {
        if (!active) {
          void orchestrationBridge()
            .closePty(created.id)
            .catch(() => undefined);
          return;
        }
        currentId = created.id;
        ptyIdRef.current = created.id;
        setSession(created);
        setError(null);
        // Sync PTY dimensions if layout resized while createPty was in flight.
        const dims = lastDimsRef.current;
        if (dims.cols !== initialDims.cols || dims.rows !== initialDims.rows) {
          void orchestrationBridge()
            .resizePty(created.id, dims.cols, dims.rows)
            .catch(() => undefined);
        }
        viewportRef.current?.focus();
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      });

    return () => {
      active = false;
      unsub();
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      pendingChunks.length = 0;
      if (currentId) {
        void orchestrationBridge()
          .closePty(currentId)
          .catch(() => undefined);
      }
      ptyIdRef.current = null;
    };
  }, [
    flushPendingOutput,
    initialAgentId,
    initialCommand,
    initialSessionId,
    initialTitle,
    restartNonce,
    scheduleFlush,
    workspacePath,
  ]);

  // Cached-dimension ResizeObserver with 80 ms debounce for `resizePty`.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;

    const computeAndScheduleResize = (width: number, height: number): void => {
      if (width <= 0 || height <= 0) return;
      const sampleWidth = measureCharRef.current?.getBoundingClientRect().width ?? 0;
      const charWidth = sampleWidth > 0 ? sampleWidth / 10 : FALLBACK_CHAR_WIDTH_PX;
      const cols = Math.max(20, Math.min(300, Math.floor((width - GUTTER_RESERVE_PX) / charWidth)));
      const rows = Math.max(6, Math.min(150, Math.floor((height - 16) / LINE_HEIGHT_PX)));

      const cached = lastDimsRef.current;
      if (cached.cols === cols && cached.rows === rows) return;

      if (resizeTimerRef.current !== null) {
        clearTimeout(resizeTimerRef.current);
      }
      resizeTimerRef.current = setTimeout(() => {
        resizeTimerRef.current = null;
        const prev = lastDimsRef.current;
        if (prev.cols === cols && prev.rows === rows) return;
        lastDimsRef.current = { cols, rows };
        emulator.resize(cols, rows);
        setSnapshot(emulator.getSnapshot());
        const id = ptyIdRef.current;
        if (id) {
          void orchestrationBridge()
            .resizePty(id, cols, rows)
            .catch(() => undefined);
        }
      }, RESIZE_DEBOUNCE_MS);
    };

    const ro = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect;
      if (box) computeAndScheduleResize(box.width, box.height);
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      if (resizeTimerRef.current !== null) {
        clearTimeout(resizeTimerRef.current);
        resizeTimerRef.current = null;
      }
    };
  }, [emulator]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const lineCount = snapshot.totalLines;

  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual returns stable per-render methods.
  const virtualizer = useVirtualizer({
    count: lineCount,
    getScrollElement: () => viewportRef.current,
    estimateSize: () => LINE_HEIGHT_PX,
    overscan: 16,
  });

  // Auto-follow bottom in primary mode when pinned; keep alternate screen pinned to top.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    if (snapshot.isAlternateScreen) {
      el.scrollTop = 0;
      return;
    }
    if (pinnedToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [snapshot]);

  const sendRaw = useCallback((data: string) => {
    const id = ptyIdRef.current;
    if (!id || !data) return;
    pinnedToBottomRef.current = true;
    setPinnedToBottom(true);
    void orchestrationBridge()
      .writePty(id, data)
      .catch(() => undefined);
  }, []);

  const jumpToBlock = useCallback(
    (direction: -1 | 1) => {
      const blocks = snapshot.commandBlocks;
      if (blocks.length === 0 || snapshot.isAlternateScreen) return;

      const currentIdx = selectedBlockId
        ? blocks.findIndex((b) => b.id === selectedBlockId)
        : blocks.length - 1;
      const baseIdx = currentIdx < 0 ? blocks.length - 1 : currentIdx;
      const nextIdx =
        selectedBlockId === null && direction === -1
          ? Math.max(0, blocks.length - 1)
          : Math.max(0, Math.min(blocks.length - 1, baseIdx + direction));
      const target = blocks[nextIdx];
      if (!target) return;

      setSelectedBlockId(target.id);
      const range = emulator.getBlockVirtualRange(target);
      if (range) {
        pinnedToBottomRef.current = false;
        setPinnedToBottom(false);
        virtualizer.scrollToIndex(range.startIndex, { align: 'start' });
      }
    },
    [emulator, selectedBlockId, snapshot.commandBlocks, snapshot.isAlternateScreen, virtualizer],
  );

  const handleViewportKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      // Warp-style Cmd+Up / Cmd+Down jump between OSC 133 command blocks.
      if (e.metaKey && !e.shiftKey && !e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        if (snapshot.commandBlocks.length > 0 && !snapshot.isAlternateScreen) {
          e.preventDefault();
          jumpToBlock(e.key === 'ArrowUp' ? -1 : 1);
        }
        return;
      }

      // Allow standard macOS Cmd shortcuts (Cmd+C, Cmd+V, Cmd+K, etc.) to propagate.
      if (e.metaKey) return;

      // Support Ctrl+Shift+C copy when text is selected.
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'c') {
        const selected = window.getSelection()?.toString();
        if (selected) {
          e.preventDefault();
          void navigator.clipboard.writeText(selected).catch(() => undefined);
        }
        return;
      }

      if (!session?.alive) return;

      const encoded = encodeTerminalKey(
        {
          key: e.key,
          ctrlKey: e.ctrlKey,
          altKey: e.altKey,
          metaKey: e.metaKey,
          shiftKey: e.shiftKey,
        },
        snapshot.applicationCursorKeys,
      );
      if (encoded === null) return;

      e.preventDefault();
      e.stopPropagation();
      sendRaw(encoded);
    },
    [
      jumpToBlock,
      sendRaw,
      session?.alive,
      snapshot.applicationCursorKeys,
      snapshot.commandBlocks.length,
      snapshot.isAlternateScreen,
    ],
  );

  const handlePaste = useCallback(
    (e: ClipboardEvent<HTMLDivElement>) => {
      if (!session?.alive) return;
      const text = e.clipboardData.getData('text');
      if (!text) return;
      e.preventDefault();
      sendRaw(encodeTerminalPaste(text, snapshot.bracketedPaste));
    },
    [sendRaw, session?.alive, snapshot.bracketedPaste],
  );

  const handleViewportScroll = useCallback(() => {
    const el = viewportRef.current;
    if (!el || snapshot.isAlternateScreen) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const isAtBottom = distanceFromBottom <= LINE_HEIGHT_PX * 1.5;
    if (pinnedToBottomRef.current !== isAtBottom) {
      pinnedToBottomRef.current = isAtBottom;
      setPinnedToBottom(isAtBottom);
    }
  }, [snapshot.isAlternateScreen]);

  const handleCopyBlockOutput = useCallback(
    (block: TerminalCommandBlock) => {
      const output = emulator.getBlockOutput(block.id, 32_000);
      const text = output || block.command;
      if (!text) return;
      void navigator.clipboard
        .writeText(text)
        .then(() => {
          if (!mountedRef.current) return;
          setCopiedBlockId(block.id);
          if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
          copyTimerRef.current = setTimeout(() => {
            setCopiedBlockId(null);
          }, 1_400);
        })
        .catch(() => undefined);
    },
    [emulator],
  );

  const handleFixFailedBlock = useCallback(
    (block: TerminalCommandBlock) => {
      if (!onSendOutputToAgent) return;
      const tail = emulator.getBlockOutput(block.id, 4_000).trim();
      const cmdLabel = block.command || session?.command || 'shell command';
      const exitLabel = String(block.exitCode ?? 1);
      onSendOutputToAgent(
        [
          `The following terminal command failed in \`${workspacePath}\` with exit code ${exitLabel}:`,
          '',
          '```sh',
          cmdLabel,
          '```',
          '',
          'Command output:',
          '',
          '```text',
          tail || '(no output captured)',
          '```',
          '',
          'Please diagnose the root cause and fix it.',
        ].join('\n'),
      );
    },
    [emulator, onSendOutputToAgent, session?.command, workspacePath],
  );

  const handleSendToAgent = useCallback(() => {
    if (!onSendOutputToAgent) return;
    const selection = window.getSelection()?.toString().trim();
    const tail = selection || emulator.getAllLines().slice(-120).join('\n').trim().slice(-4_000);
    if (!tail) return;
    onSendOutputToAgent(
      `Here is the latest interactive terminal output from \`${session?.command ?? 'shell'}\` in \`${workspacePath}\`:\n\n\`\`\`text\n${tail}\n\`\`\`\n\nPlease diagnose or continue from here.`,
    );
  }, [emulator, onSendOutputToAgent, session?.command, workspacePath]);

  const toggleBookmark = useCallback((blockId: string) => {
    setBookmarkedIds((prev) => {
      const next = new Set(prev);
      if (next.has(blockId)) next.delete(blockId);
      else next.add(blockId);
      return next;
    });
  }, []);

  const handleClear = useCallback(() => {
    emulator.clearAll();
    setSelectedBlockId(null);
    setSnapshot(emulator.getSnapshot());
    pinnedToBottomRef.current = true;
    setPinnedToBottom(true);
    viewportRef.current?.focus();
  }, [emulator]);

  const handleRestart = useCallback(() => {
    emulator.clearAll();
    setSelectedBlockId(null);
    setSnapshot(emulator.getSnapshot());
    setSession(null);
    setError(null);
    setRestartNonce((n) => n + 1);
  }, [emulator]);

  const activeBlock = useMemo<TerminalCommandBlock | null>(() => {
    const blocks = snapshot.commandBlocks;
    if (blocks.length === 0) return null;
    if (selectedBlockId) {
      const found = blocks.find((b) => b.id === selectedBlockId);
      if (found) return found;
    }
    return blocks[blocks.length - 1] ?? null;
  }, [selectedBlockId, snapshot.commandBlocks]);

  const activeBlockIndex = useMemo(() => {
    if (!activeBlock) return -1;
    return snapshot.commandBlocks.findIndex((b) => b.id === activeBlock.id);
  }, [activeBlock, snapshot.commandBlocks]);

  const hasBlocks = snapshot.commandBlocks.length > 0 && !snapshot.isAlternateScreen;
  const virtualItems = virtualizer.getVirtualItems();
  const displayTitle = snapshot.title || session?.title || `PTY · ${repoBasename(workspacePath)}`;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-void font-mono">
      {/* Hidden 10-char monospace ruler for accurate cols calculation */}
      <span
        ref={measureCharRef}
        aria-hidden
        className="pointer-events-none invisible absolute top-0 left-0 font-mono text-2xs whitespace-pre"
      >
        MMMMMMMMMM
      </span>

      {/* Top Chrome Toolbar */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-hair bg-base px-3 font-sans">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          <span
            aria-hidden
            className={cx(
              'size-1.5 shrink-0 rounded-full',
              session?.alive ? 'bg-positive' : error ? 'bg-negative' : 'bg-ink-faint',
            )}
          />
          <Terminal size={12} className="shrink-0 text-accent" aria-hidden />
          <span className="truncate font-medium text-ink-hi">{displayTitle}</span>
          {snapshot.isAlternateScreen && (
            <span className="shrink-0 rounded-xs bg-accent/15 px-1.5 py-0.5 font-mono text-[9.5px] font-medium text-accent">
              TUI
            </span>
          )}
          {session && (
            <span className="hidden truncate font-mono text-[10.5px] text-ink-faint sm:inline">
              {session.command}
              {session.pid ? ` · pid ${String(session.pid)}` : ''}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {session?.alive && (
            <button
              type="button"
              title="Send Ctrl+C interrupt"
              onClick={() => {
                sendRaw('\x03');
                viewportRef.current?.focus();
              }}
              className="inline-flex h-6 items-center gap-1 rounded-xs border border-hair px-1.5 font-mono text-[10.5px] text-ink-lo hover:border-negative/50 hover:text-negative"
            >
              <Square size={9} aria-hidden /> ^C
            </button>
          )}
          <button
            type="button"
            title={showQuickKeys ? 'Hide quick keys' : 'Show quick keys'}
            aria-label="Toggle quick keys toolbar"
            onClick={() => {
              setShowQuickKeys((v) => !v);
            }}
            className={cx(
              'grid size-6 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi',
              showQuickKeys && 'bg-raised text-ink-hi',
            )}
          >
            {showQuickKeys ? (
              <ChevronUp size={11} aria-hidden />
            ) : (
              <ChevronDown size={11} aria-hidden />
            )}
          </button>
          <button
            type="button"
            title="Clear terminal screen and scrollback"
            aria-label="Clear terminal screen"
            onClick={handleClear}
            className="grid size-6 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi"
          >
            <Eraser size={11} aria-hidden />
          </button>
          <button
            type="button"
            title="Restart terminal session"
            aria-label="Restart terminal session"
            onClick={handleRestart}
            className="grid size-6 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi"
          >
            <RotateCcw size={11} aria-hidden />
          </button>
          {onSendOutputToAgent && (
            <button
              type="button"
              onClick={handleSendToAgent}
              title="Send selected text or recent terminal output to active agent"
              className="inline-flex h-6 items-center gap-1 rounded-xs bg-accent/15 px-2 text-[10.5px] font-medium text-accent hover:bg-accent/25"
            >
              <Send size={10} aria-hidden /> Send to Agent
            </button>
          )}
        </div>
      </div>

      {/* Collapsible Quick Control Keys Strip */}
      {showQuickKeys && session?.alive && (
        <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-hair bg-inset/70 px-3 py-1 font-mono text-[10.5px]">
          {[
            { label: 'Esc', seq: '\x1b' },
            { label: 'Tab', seq: '\t' },
            { label: '^D', seq: '\x04' },
            { label: '^Z', seq: '\x1a' },
            { label: '^L', seq: '\x0c' },
            { label: '↑', seq: snapshot.applicationCursorKeys ? '\x1bOA' : '\x1b[A' },
            { label: '↓', seq: snapshot.applicationCursorKeys ? '\x1bOB' : '\x1b[B' },
          ].map((item) => (
            <button
              key={item.label}
              type="button"
              onClick={() => {
                sendRaw(item.seq);
                viewportRef.current?.focus();
              }}
              className="rounded-xs border border-hair bg-raised px-1.5 py-0.5 text-ink-lo hover:border-soft hover:text-ink-hi"
            >
              {item.label}
            </button>
          ))}
        </div>
      )}

      {/* Warp-Style Selected OSC 133 Command Block Strip */}
      {hasBlocks && activeBlock && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-hair bg-base/80 px-3 py-1 font-sans text-[11px]">
          <div className="flex min-w-0 items-center gap-1.5">
            <div className="flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                title="Previous command block (⌘↑)"
                aria-label="Previous command block"
                disabled={activeBlockIndex <= 0}
                onClick={() => {
                  jumpToBlock(-1);
                }}
                className="grid size-5 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi disabled:opacity-35"
              >
                <ArrowUp size={11} aria-hidden />
              </button>
              <button
                type="button"
                title="Next command block (⌘↓)"
                aria-label="Next command block"
                disabled={activeBlockIndex >= snapshot.commandBlocks.length - 1}
                onClick={() => {
                  jumpToBlock(1);
                }}
                className="grid size-5 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi disabled:opacity-35"
              >
                <ArrowDown size={11} aria-hidden />
              </button>
            </div>
            <span className="shrink-0 font-mono text-[10px] text-ink-faint tnum">
              {String(activeBlockIndex + 1)}/{String(snapshot.commandBlocks.length)}
            </span>
            <span
              className={cx(
                'shrink-0 rounded-xs px-1.5 py-0.5 font-mono text-[10px] font-medium tnum',
                activeBlock.status === 'running'
                  ? 'bg-accent/15 text-accent'
                  : activeBlock.status === 'success'
                    ? 'bg-positive/15 text-positive'
                    : 'bg-negative/15 text-negative',
              )}
            >
              {activeBlock.status === 'running'
                ? 'running'
                : `exit ${String(activeBlock.exitCode ?? 0)}`}
            </span>
            {activeBlock.durationMs !== null && (
              <span className="shrink-0 font-mono text-[10px] text-ink-faint tnum">
                {formatDurationMs(activeBlock.durationMs)}
              </span>
            )}
            <span className="truncate font-mono text-[11px] text-ink-hi">
              {activeBlock.command || '(command)'}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => {
                toggleBookmark(activeBlock.id);
              }}
              title={
                bookmarkedIds.has(activeBlock.id)
                  ? 'Remove block bookmark'
                  : 'Bookmark command block'
              }
              aria-label="Bookmark command block"
              className={cx(
                'grid size-6 place-items-center rounded-xs hover:bg-raised',
                bookmarkedIds.has(activeBlock.id)
                  ? 'text-warning'
                  : 'text-ink-faint hover:text-ink-hi',
              )}
            >
              <Bookmark size={11} aria-hidden />
            </button>
            <button
              type="button"
              onClick={() => {
                handleCopyBlockOutput(activeBlock);
              }}
              className="inline-flex h-6 items-center gap-1 rounded-xs border border-hair px-1.5 text-[10.5px] text-ink-lo hover:bg-raised hover:text-ink-hi"
            >
              {copiedBlockId === activeBlock.id ? (
                <Check size={10} className="text-positive" aria-hidden />
              ) : (
                <Copy size={10} aria-hidden />
              )}
              <span>{copiedBlockId === activeBlock.id ? 'Copied' : 'Copy Output'}</span>
            </button>
            {activeBlock.status === 'failed' && onSendOutputToAgent && (
              <button
                type="button"
                onClick={() => {
                  handleFixFailedBlock(activeBlock);
                }}
                className="inline-flex h-6 items-center gap-1 rounded-xs bg-negative/15 px-2 text-[10.5px] font-medium text-negative hover:bg-negative/25"
              >
                <Wrench size={10} aria-hidden /> Fix Failed Block with Agent
              </button>
            )}
          </div>
        </div>
      )}

      {/* Interactive VT100 Virtualized Viewport */}
      <div
        ref={viewportRef}
        tabIndex={0}
        role="application"
        aria-label={`Interactive terminal in ${workspacePath}`}
        onFocus={() => {
          setIsFocused(true);
        }}
        onBlur={() => {
          setIsFocused(false);
        }}
        onKeyDown={handleViewportKeyDown}
        onPaste={handlePaste}
        onScroll={handleViewportScroll}
        onClick={() => {
          // Preserve text selection drags without hijacking focus away from selection.
          if (!window.getSelection()?.toString()) {
            viewportRef.current?.focus();
          }
        }}
        className={cx(
          'relative min-h-0 flex-1 overflow-auto px-2 py-2 font-mono text-2xs leading-5 outline-none select-text',
          isFocused && 'ring-1 ring-inset ring-accent/35',
        )}
      >
        {error ? (
          <p className="px-2 text-negative">{error}</p>
        ) : (
          <div
            style={{
              height: `${String(virtualizer.getTotalSize())}px`,
              position: 'relative',
              width: '100%',
            }}
          >
            {virtualItems.map((virtualRow) => {
              const line = emulator.getLine(virtualRow.index);
              const block = hasBlocks
                ? findBlockForAbsRow(snapshot.commandBlocks, line.absRow)
                : null;
              const isBlockStart = block !== null && line.absRow === block.startRow;
              const isSelectedBlock = block !== null && activeBlock?.id === block.id;
              const isCursorLine =
                Boolean(session?.alive) &&
                snapshot.cursor.visible &&
                line.absRow === snapshot.cursor.absRow;

              const pieces = snapshot.isAlternateScreen
                ? line.runs.map((run) => ({ text: run.text, style: run.style, link: null }))
                : overlayLinksOnRuns(line.text, line.runs, workspacePath);

              const gutterTone =
                block === null
                  ? ''
                  : block.status === 'running'
                    ? 'bg-accent animate-pulse'
                    : block.status === 'success'
                      ? 'bg-positive/75'
                      : 'bg-negative';

              return (
                <div
                  key={virtualRow.key}
                  data-index={virtualRow.index}
                  onMouseDown={() => {
                    if (block) setSelectedBlockId(block.id);
                  }}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    height: `${String(LINE_HEIGHT_PX)}px`,
                    transform: `translateY(${String(virtualRow.start)}px)`,
                  }}
                  className={cx(
                    'group flex items-center whitespace-pre',
                    isSelectedBlock && 'bg-raised/35',
                  )}
                >
                  {/* OSC 133 Command Block Left Gutter */}
                  <span
                    aria-hidden
                    className={cx(
                      'mr-2 h-full w-0.5 shrink-0 transition-colors',
                      gutterTone,
                      isSelectedBlock && 'w-1',
                    )}
                  />

                  {/* Terminal Cell Line + Hardware Block Cursor */}
                  <div className="relative min-w-0 flex-1 whitespace-pre">
                    {pieces.length === 0
                      ? ' '
                      : pieces.map((piece, pieceIdx) => {
                          const cssStyle = buildRunCssStyle(piece.style);
                          const cls = buildRunClassName(piece.style);
                          const relPath = piece.link?.relPath ?? null;
                          if (piece.link && relPath && onOpenFile) {
                            const targetLine = piece.link.line;
                            return (
                              <button
                                key={pieceIdx}
                                type="button"
                                style={cssStyle}
                                title={`Open ${relPath}${targetLine !== undefined ? `:${String(targetLine)}` : ''}`}
                                onMouseDown={(ev) => {
                                  ev.stopPropagation();
                                }}
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  onOpenFile(relPath, targetLine);
                                }}
                                className={cx(
                                  'inline cursor-pointer appearance-none border-0 bg-transparent p-0 font-mono text-2xs leading-5 text-area-career underline decoration-area-career/45 underline-offset-2 hover:decoration-area-career focus:outline-none',
                                  cls,
                                )}
                              >
                                {piece.text}
                              </button>
                            );
                          }
                          return (
                            <span key={pieceIdx} style={cssStyle} className={cls}>
                              {piece.text}
                            </span>
                          );
                        })}

                    {isCursorLine && (
                      <span
                        aria-hidden
                        style={{ left: `${String(snapshot.cursor.col)}ch` }}
                        className={cx(
                          'pointer-events-none absolute top-0.5 h-4 w-[1ch]',
                          isFocused ? 'bg-accent/70' : 'border border-accent/70 bg-transparent',
                        )}
                      />
                    )}
                  </div>

                  {/* Inline Right-Aligned OSC 133 Block Action Pills on Block Start Row */}
                  {isBlockStart && (
                    <div
                      onMouseDown={(ev) => {
                        ev.stopPropagation();
                      }}
                      className={cx(
                        'ml-2 flex shrink-0 items-center gap-1 rounded-xs border border-hair bg-base/95 px-1.5 py-0.5 font-sans text-[10px] transition-opacity',
                        block.status === 'failed' || isSelectedBlock
                          ? 'opacity-100'
                          : 'opacity-0 group-hover:opacity-100',
                      )}
                    >
                      <span
                        className={cx(
                          'font-mono font-medium tnum',
                          block.status === 'running'
                            ? 'text-accent'
                            : block.status === 'success'
                              ? 'text-positive'
                              : 'text-negative',
                        )}
                      >
                        {block.status === 'running'
                          ? '…'
                          : block.status === 'success'
                            ? '✓ 0'
                            : `✗ ${String(block.exitCode ?? 1)}`}
                      </span>
                      {block.durationMs !== null && (
                        <span className="font-mono text-ink-faint tnum">
                          {formatDurationMs(block.durationMs)}
                        </span>
                      )}
                      <button
                        type="button"
                        title="Copy command block output"
                        onClick={() => {
                          handleCopyBlockOutput(block);
                        }}
                        className="text-ink-faint hover:text-ink-hi"
                      >
                        {copiedBlockId === block.id ? (
                          <Check size={10} className="text-positive" aria-hidden />
                        ) : (
                          <Copy size={10} aria-hidden />
                        )}
                      </button>
                      {block.status === 'failed' && onSendOutputToAgent && (
                        <button
                          type="button"
                          onClick={() => {
                            handleFixFailedBlock(block);
                          }}
                          className="inline-flex items-center gap-0.5 font-medium text-negative hover:underline"
                        >
                          <Wrench size={9} aria-hidden /> Fix
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {session && !session.alive && (
          <p className="mt-2 px-2 text-ink-faint">
            [Process exited with code {String(session.exitCode ?? 0)}]
          </p>
        )}
      </div>

      {/* Floating Scroll-to-Bottom Pill when scrolled into history */}
      {!pinnedToBottom && !snapshot.isAlternateScreen && (
        <button
          type="button"
          onClick={() => {
            const el = viewportRef.current;
            if (el) el.scrollTop = el.scrollHeight;
            pinnedToBottomRef.current = true;
            setPinnedToBottom(true);
            viewportRef.current?.focus();
          }}
          className="absolute right-4 bottom-8 inline-flex items-center gap-1 rounded-xs border border-soft bg-raised px-2 py-1 font-sans text-[10.5px] font-medium text-ink-hi hover:bg-accent hover:text-void"
        >
          <ArrowDown size={10} aria-hidden /> Latest
        </button>
      )}

      {/* Status Micro-Footer */}
      <div className="flex h-6 shrink-0 items-center justify-between gap-2 border-t border-hair bg-base px-3 font-sans text-[10.5px] text-ink-faint">
        <div className="flex min-w-0 items-center gap-2">
          <span className="font-mono tnum">
            {String(snapshot.cols)}×{String(snapshot.rows)}
          </span>
          <span>·</span>
          <span>
            {snapshot.isAlternateScreen
              ? 'Alternate screen'
              : `${String(snapshot.scrollbackLength)} scrollback`}
          </span>
          {hasBlocks && (
            <>
              <span>·</span>
              <span>{String(snapshot.commandBlocks.length)} blocks (⌘↑/⌘↓)</span>
            </>
          )}
        </div>
        <div className="shrink-0">
          {!session?.alive
            ? 'Session exited · click Restart'
            : isFocused
              ? 'Raw VT100 input active'
              : 'Click terminal to type'}
        </div>
      </div>
    </div>
  );
}

export default InteractiveTerminalPane;
