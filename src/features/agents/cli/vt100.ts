/**
 * Compact zero-dependency VT100 / ANSI / CSI / OSC 133 screen-buffer terminal emulator.
 *
 * Supports:
 * - Primary + Alternate screen buffers (`?1049h`/`?1049l`, `?1047h`/`?1047l`, `?47h`/`?47l`)
 * - O(1) circular scrollback ring buffer (default 2,000 lines)
 * - Cursor moves (`CUP`, `HVP`, `CUU`, `CUD`, `CUF`, `CUB`, `CNL`, `CPL`, `CHA`, `VPA`, `DECSC`/`DECRC`)
 * - Screen & line erase (`ED` 0/1/2/3, `EL` 0/1/2, `ECH`), scroll margins (`DECSTBM`), insert/delete lines & chars
 * - SGR attributes: 16 ANSI colors (mapped to Brain CSS tokens), 256-color palette, 24-bit RGB truecolor,
 *   plus bold, dim, italic, underline, inverse, and strikethrough
 * - Control characters (`CR`, `LF`, `BS`, `TAB`, `BEL`) and deferred right-margin autowrap
 * - Bracketed paste (`?2004h`/`?2004l`), application cursor keys (`?1h`/`?1l`), cursor visibility (`?25h`/`?25l`)
 * - Warp-style OSC `133;A|B|C|D;<exit>` semantic command block tracking (capped to 200 blocks)
 * - Raw VT100 keyboard & paste sequence encoders
 */

export const DEFAULT_MAX_SCROLLBACK = 2_000;
export const DEFAULT_MAX_COMMAND_BLOCKS = 200;
const MAX_OSC_BUFFER_CHARS = 4_096;
const MAX_CSI_PARAMS = 32;

// 16 standard ANSI colors mapped directly to Brain's theme-aware CSS custom properties.
const ANSI_16_VARS: readonly string[] = [
  'var(--color-inset)',         // 0: black
  'var(--color-negative)',      // 1: red
  'var(--color-positive)',      // 2: green
  'var(--color-warning)',       // 3: yellow
  'var(--color-area-career)',   // 4: blue
  'var(--color-area-culture)',  // 5: magenta
  'var(--color-area-craft)',    // 6: cyan
  'var(--color-ink)',           // 7: white
  'var(--color-ink-faint)',     // 8: bright black
  'var(--color-negative)',      // 9: bright red
  'var(--color-positive)',      // 10: bright green
  'var(--color-warning)',       // 11: bright yellow
  'var(--color-area-research)', // 12: bright blue
  'var(--color-area-culture)',  // 13: bright magenta
  'var(--color-area-craft)',    // 14: bright cyan
  'var(--color-ink-hi)',        // 15: bright white
];

const CUBE_LEVELS = [0, 95, 135, 175, 215, 255] as const;

export interface VtCellStyle {
  fg: string | null;
  bg: string | null;
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
  inverse: boolean;
  strikethrough: boolean;
}

export interface VtStyledRun {
  text: string;
  style: VtCellStyle;
  startCol: number;
}

export interface VtRenderedLine {
  /** Monotonic absolute line index across scrollback + screen. */
  absRow: number;
  text: string;
  runs: VtStyledRun[];
}

export type TerminalCommandBlockStatus = 'running' | 'success' | 'failed';

export interface TerminalCommandBlock {
  id: string;
  command: string;
  /** Absolute line index where the block begins (prompt row or command row). */
  startRow: number;
  /** Absolute line index where command output begins (OSC 133;C). */
  outputStartRow: number;
  /** Absolute line index where the block ends (updated live until OSC 133;D). */
  endRow: number;
  startedAt: number;
  finishedAt: number | null;
  durationMs: number | null;
  exitCode: number | null;
  status: TerminalCommandBlockStatus;
}

export interface Vt100Options {
  cols?: number;
  rows?: number;
  maxScrollback?: number;
  maxCommandBlocks?: number;
  now?: () => number;
}

export interface Vt100CursorSnapshot {
  row: number;
  col: number;
  /** Absolute line index of the cursor (in primary mode; equals `row` in alternate mode). */
  absRow: number;
  visible: boolean;
}

export interface Vt100Snapshot {
  cols: number;
  rows: number;
  isAlternateScreen: boolean;
  bracketedPaste: boolean;
  applicationCursorKeys: boolean;
  title: string;
  cursor: Vt100CursorSnapshot;
  /** Absolute line index of virtual row 0 (0 until scrollback overflows `maxScrollback`). */
  scrollbackBase: number;
  scrollbackLength: number;
  totalLines: number;
  commandBlocks: readonly TerminalCommandBlock[];
}

interface VtCell {
  ch: string;
  style: VtCellStyle;
}

interface VtRow {
  cells: VtCell[];
  cachedText: string | null;
  cachedRuns: VtStyledRun[] | null;
}

interface SavedCursorState {
  row: number;
  col: number;
  style: VtCellStyle;
  pendingWrap: boolean;
}

interface PendingPromptState {
  promptRow: number;
  commandRow: number | null;
  commandCol: number | null;
}

type ParserState =
  | 'ground'
  | 'escape'
  | 'esc-intermediate'
  | 'csi'
  | 'osc'
  | 'osc-esc'
  | 'dcs'
  | 'dcs-esc';

const DEFAULT_STYLE: VtCellStyle = Object.freeze({
  fg: null,
  bg: null,
  bold: false,
  dim: false,
  italic: false,
  underline: false,
  inverse: false,
  strikethrough: false,
});

function cloneStyle(style: VtCellStyle): VtCellStyle {
  return {
    fg: style.fg,
    bg: style.bg,
    bold: style.bold,
    dim: style.dim,
    italic: style.italic,
    underline: style.underline,
    inverse: style.inverse,
    strikethrough: style.strikethrough,
  };
}

function stylesEqual(a: VtCellStyle, b: VtCellStyle): boolean {
  return (
    a.fg === b.fg &&
    a.bg === b.bg &&
    a.bold === b.bold &&
    a.dim === b.dim &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.inverse === b.inverse &&
    a.strikethrough === b.strikethrough
  );
}

function isDefaultStyle(style: VtCellStyle): boolean {
  return stylesEqual(style, DEFAULT_STYLE);
}

function clampByte(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(255, Math.trunc(n)));
}

/** Converts an xterm 256-color index to a Brain CSS var token (0–15) or `rgb(r, g, b)` string (16–255). */
export function resolveAnsi256Color(index: number): string {
  const idx = clampByte(index);
  if (idx < 16) {
    return ANSI_16_VARS[idx] ?? 'var(--color-ink)';
  }
  if (idx < 232) {
    const n = idx - 16;
    const r = CUBE_LEVELS[Math.floor(n / 36)] ?? 0;
    const g = CUBE_LEVELS[Math.floor((n % 36) / 6)] ?? 0;
    const b = CUBE_LEVELS[n % 6] ?? 0;
    return `rgb(${String(r)}, ${String(g)}, ${String(b)})`;
  }
  const gray = 8 + (idx - 232) * 10;
  return `rgb(${String(gray)}, ${String(gray)}, ${String(gray)})`;
}

/** Converts a 24-bit RGB triple into a clamped CSS `rgb(r, g, b)` string. */
export function resolveAnsiRgbColor(r: number, g: number, b: number): string {
  return `rgb(${String(clampByte(r))}, ${String(clampByte(g))}, ${String(clampByte(b))})`;
}

function makeBlankCell(bg: string | null = null): VtCell {
  if (bg === null) {
    return { ch: ' ', style: DEFAULT_STYLE };
  }
  return {
    ch: ' ',
    style: { ...DEFAULT_STYLE, bg },
  };
}

function makeRow(cols: number, bg: string | null = null): VtRow {
  const cells: VtCell[] = new Array<VtCell>(cols);
  for (let c = 0; c < cols; c += 1) {
    cells[c] = makeBlankCell(bg);
  }
  return { cells, cachedText: null, cachedRuns: null };
}

function invalidateRow(row: VtRow): void {
  row.cachedText = null;
  row.cachedRuns = null;
}

function computeRowTrimLength(row: VtRow): number {
  let end = row.cells.length;
  while (end > 0) {
    const cell = row.cells[end - 1];
    if (!cell || cell.ch !== ' ' || !isDefaultStyle(cell.style)) break;
    end -= 1;
  }
  return end;
}

function getRowText(row: VtRow): string {
  if (row.cachedText !== null) return row.cachedText;
  const end = computeRowTrimLength(row);
  if (end === 0) {
    row.cachedText = '';
    return '';
  }
  let out = '';
  for (let i = 0; i < end; i += 1) {
    out += row.cells[i]?.ch ?? ' ';
  }
  row.cachedText = out;
  return out;
}

function getRowRuns(row: VtRow): VtStyledRun[] {
  if (row.cachedRuns !== null) return row.cachedRuns;
  const end = computeRowTrimLength(row);
  if (end === 0) {
    row.cachedRuns = [];
    return row.cachedRuns;
  }
  const runs: VtStyledRun[] = [];
  let runStart = 0;
  let runStyle = row.cells[0]?.style ?? DEFAULT_STYLE;
  let runText = row.cells[0]?.ch ?? ' ';

  for (let i = 1; i < end; i += 1) {
    const cell = row.cells[i];
    if (!cell) continue;
    if (stylesEqual(cell.style, runStyle)) {
      runText += cell.ch;
    } else {
      runs.push({ text: runText, style: runStyle, startCol: runStart });
      runStart = i;
      runStyle = cell.style;
      runText = cell.ch;
    }
  }
  runs.push({ text: runText, style: runStyle, startCol: runStart });
  row.cachedRuns = runs;
  return runs;
}

/** O(1) circular ring buffer storing scrolled-off primary screen rows. */
class ScrollbackRing {
  private readonly capacity: number;
  private readonly slots: Array<VtRow | undefined>;
  private head = 0;
  private count = 0;

  constructor(capacity: number) {
    this.capacity = Math.max(0, Math.trunc(capacity));
    this.slots = new Array<VtRow | undefined>(this.capacity);
  }

  get length(): number {
    return this.count;
  }

  push(row: VtRow): void {
    if (this.capacity === 0) return;
    if (this.count < this.capacity) {
      const idx = (this.head + this.count) % this.capacity;
      this.slots[idx] = row;
      this.count += 1;
    } else {
      this.slots[this.head] = row;
      this.head = (this.head + 1) % this.capacity;
    }
  }

  get(index: number): VtRow | undefined {
    if (index < 0 || index >= this.count || this.capacity === 0) return undefined;
    return this.slots[(this.head + index) % this.capacity];
  }

  clear(): void {
    this.slots.fill(undefined);
    this.head = 0;
    this.count = 0;
  }
}

export class Vt100Emulator {
  private cols: number;
  private rows: number;
  private readonly maxCommandBlocks: number;
  private readonly now: () => number;

  private primaryScreen: VtRow[];
  private alternateScreen: VtRow[];
  private scrollback: ScrollbackRing;
  private totalLinesScrolled = 0;

  private isAlt = false;
  private cursorRow = 0;
  private cursorCol = 0;
  private pendingWrap = false;
  private scrollTop = 0;
  private scrollBottom: number;

  private currentStyle: VtCellStyle = cloneStyle(DEFAULT_STYLE);
  private savedPrimary: SavedCursorState | null = null;
  private savedCursor: SavedCursorState | null = null;

  private cursorVisible = true;
  private bracketedPaste = false;
  private appCursorKeys = false;
  private windowTitle = '';

  // Stateful escape parser fields (safe across arbitrary chunk boundaries).
  private parserState: ParserState = 'ground';
  private csiPrivate = '';
  private csiParams = '';
  private csiIntermediate = '';
  private oscBuffer = '';

  // OSC 133 command-block tracking.
  private readonly blocks: TerminalCommandBlock[] = [];
  private activeBlock: TerminalCommandBlock | null = null;
  private pendingPrompt: PendingPromptState | null = null;
  private blockSeq = 0;

  constructor(options: Vt100Options = {}) {
    this.cols = Math.max(20, Math.min(400, Math.trunc(options.cols ?? 100)));
    this.rows = Math.max(4, Math.min(200, Math.trunc(options.rows ?? 30)));
    this.maxCommandBlocks = Math.max(1, Math.trunc(options.maxCommandBlocks ?? DEFAULT_MAX_COMMAND_BLOCKS));
    this.now = options.now ?? (() => Date.now());
    this.scrollBottom = this.rows - 1;
    this.scrollback = new ScrollbackRing(options.maxScrollback ?? DEFAULT_MAX_SCROLLBACK);
    this.primaryScreen = this.createEmptyScreen(this.cols, this.rows);
    this.alternateScreen = this.createEmptyScreen(this.cols, this.rows);
  }

  private createEmptyScreen(cols: number, rows: number): VtRow[] {
    const grid: VtRow[] = new Array<VtRow>(rows);
    for (let r = 0; r < rows; r += 1) {
      grid[r] = makeRow(cols);
    }
    return grid;
  }

  private activeScreen(): VtRow[] {
    return this.isAlt ? this.alternateScreen : this.primaryScreen;
  }

  /** Absolute line index of virtual row 0 in primary mode. */
  get scrollbackBase(): number {
    return this.totalLinesScrolled - this.scrollback.length;
  }

  get isAlternateScreen(): boolean {
    return this.isAlt;
  }

  get isBracketedPaste(): boolean {
    return this.bracketedPaste;
  }

  get applicationCursorKeys(): boolean {
    return this.appCursorKeys;
  }

  get title(): string {
    return this.windowTitle;
  }

  get dimensions(): { cols: number; rows: number } {
    return { cols: this.cols, rows: this.rows };
  }

  get commandBlocks(): readonly TerminalCommandBlock[] {
    return this.blocks;
  }

  get totalLineCount(): number {
    return this.isAlt ? this.rows : this.scrollback.length + this.rows;
  }

  /** Current absolute line index of the cursor (in primary mode). */
  private currentAbsRow(): number {
    return this.isAlt ? this.cursorRow : this.totalLinesScrolled + this.cursorRow;
  }

  /** Feeds a raw PTY output chunk into the VT100 state machine. */
  write(chunk: string): void {
    if (!chunk) return;
    for (let i = 0; i < chunk.length; i += 1) {
      const code = chunk.charCodeAt(i);
      const ch = chunk[i] ?? '';

      switch (this.parserState) {
        case 'ground':
          this.handleGround(code, ch);
          break;
        case 'escape':
          this.handleEscape(code, ch);
          break;
        case 'esc-intermediate':
          // Final byte for 3-byte ESC sequences like `ESC ( B` is in 0x30–0x7E.
          if (code >= 0x30 && code <= 0x7e) {
            this.parserState = 'ground';
          } else if (code === 0x1b) {
            this.parserState = 'escape';
          }
          break;
        case 'csi':
          this.handleCsi(code, ch);
          break;
        case 'osc':
          this.handleOsc(code, ch);
          break;
        case 'osc-esc':
          if (ch === '\\') {
            this.dispatchOsc(this.oscBuffer);
            this.oscBuffer = '';
            this.parserState = 'ground';
          } else {
            // Unexpected ESC inside OSC — finish OSC and re-handle ESC byte.
            this.oscBuffer = '';
            this.parserState = 'escape';
            this.handleEscape(code, ch);
          }
          break;
        case 'dcs':
          if (code === 0x1b) {
            this.parserState = 'dcs-esc';
          } else if (code === 0x07) {
            this.parserState = 'ground';
          }
          break;
        case 'dcs-esc':
          this.parserState = ch === '\\' ? 'ground' : 'dcs';
          break;
      }
    }

    // Keep an actively running block's endRow aligned with output progress.
    if (!this.isAlt && this.activeBlock && this.activeBlock.status === 'running') {
      const abs = this.currentAbsRow();
      if (abs > this.activeBlock.endRow) {
        this.activeBlock.endRow = abs;
      }
    }
  }

  /** Resizes both primary and alternate screens while preserving content. */
  resize(newCols: number, newRows: number): void {
    const cols = Math.max(20, Math.min(400, Math.trunc(newCols)));
    const rows = Math.max(4, Math.min(200, Math.trunc(newRows)));
    if (cols === this.cols && rows === this.rows) return;

    this.primaryScreen = this.resizeGrid(this.primaryScreen, cols, rows);
    this.alternateScreen = this.resizeGrid(this.alternateScreen, cols, rows);
    this.cols = cols;
    this.rows = rows;
    this.scrollTop = 0;
    this.scrollBottom = rows - 1;
    this.cursorRow = Math.max(0, Math.min(rows - 1, this.cursorRow));
    this.cursorCol = Math.max(0, Math.min(cols - 1, this.cursorCol));
    this.pendingWrap = false;
  }

  private resizeGrid(oldGrid: VtRow[], newCols: number, newRows: number): VtRow[] {
    const next: VtRow[] = new Array<VtRow>(newRows);
    const keepRows = Math.min(oldGrid.length, newRows);
    for (let r = 0; r < newRows; r += 1) {
      const row = makeRow(newCols);
      if (r < keepRows) {
        const src = oldGrid[r];
        if (src) {
          const keepCols = Math.min(src.cells.length, newCols);
          for (let c = 0; c < keepCols; c += 1) {
            const cell = src.cells[c];
            if (cell) row.cells[c] = cell;
          }
        }
      }
      next[r] = row;
    }
    return next;
  }

  /** Clears screen, scrollback, and command blocks (hard reset). */
  clearAll(): void {
    this.primaryScreen = this.createEmptyScreen(this.cols, this.rows);
    this.alternateScreen = this.createEmptyScreen(this.cols, this.rows);
    this.scrollback.clear();
    this.totalLinesScrolled = 0;
    this.cursorRow = 0;
    this.cursorCol = 0;
    this.pendingWrap = false;
    this.scrollTop = 0;
    this.scrollBottom = this.rows - 1;
    this.currentStyle = cloneStyle(DEFAULT_STYLE);
    this.blocks.length = 0;
    this.activeBlock = null;
    this.pendingPrompt = null;
  }

  /** Reads a virtualized line by 0-based index into the current view (`0 .. totalLineCount - 1`). */
  getLine(virtualIndex: number): VtRenderedLine {
    const row = this.getRowByVirtualIndex(virtualIndex);
    const absRow = this.isAlt ? virtualIndex : this.scrollbackBase + virtualIndex;
    if (!row) {
      return { absRow, text: '', runs: [] };
    }
    return {
      absRow,
      text: getRowText(row),
      runs: getRowRuns(row),
    };
  }

  /** Returns plain text for every visible line on the active screen (`0 .. rows - 1`). */
  getScreenLines(): string[] {
    const screen = this.activeScreen();
    return screen.map((row) => getRowText(row));
  }

  /** Returns plain text for all lines currently in scrollback + active primary screen. */
  getAllLines(): string[] {
    const count = this.totalLineCount;
    const out: string[] = new Array<string>(count);
    for (let i = 0; i < count; i += 1) {
      out[i] = this.getLine(i).text;
    }
    return out;
  }

  /** Returns plain text for a specific OSC 133 command block (clamped to retained scrollback). */
  getBlockOutput(blockId: string, maxChars = 16_000): string {
    const block = this.blocks.find((b) => b.id === blockId);
    if (!block) return '';
    return this.extractAbsRangeText(block.outputStartRow, block.endRow, maxChars);
  }

  /** Maps a command block's absolute row span to current virtual line indices, or `null` if evicted. */
  getBlockVirtualRange(block: TerminalCommandBlock): { startIndex: number; endIndex: number } | null {
    if (this.isAlt) return null;
    const base = this.scrollbackBase;
    const maxAbs = this.totalLinesScrolled + this.rows - 1;
    if (block.endRow < base || block.startRow > maxAbs) return null;
    const startIndex = Math.max(0, block.startRow - base);
    const endIndex = Math.min(this.totalLineCount - 1, block.endRow - base);
    return startIndex <= endIndex ? { startIndex, endIndex } : null;
  }

  getSnapshot(): Vt100Snapshot {
    return {
      cols: this.cols,
      rows: this.rows,
      isAlternateScreen: this.isAlt,
      bracketedPaste: this.bracketedPaste,
      applicationCursorKeys: this.appCursorKeys,
      title: this.windowTitle,
      cursor: {
        row: this.cursorRow,
        col: this.cursorCol,
        absRow: this.currentAbsRow(),
        visible: this.cursorVisible,
      },
      scrollbackBase: this.scrollbackBase,
      scrollbackLength: this.scrollback.length,
      totalLines: this.totalLineCount,
      commandBlocks: this.blocks.map((b) => ({ ...b })),
    };
  }

  private getRowByVirtualIndex(virtualIndex: number): VtRow | undefined {
    if (virtualIndex < 0) return undefined;
    if (this.isAlt) {
      return this.alternateScreen[virtualIndex];
    }
    const sbLen = this.scrollback.length;
    if (virtualIndex < sbLen) {
      return this.scrollback.get(virtualIndex);
    }
    return this.primaryScreen[virtualIndex - sbLen];
  }

  private getRowByAbsIndex(absRow: number): VtRow | undefined {
    const virtualIndex = absRow - this.scrollbackBase;
    if (virtualIndex < 0) return undefined;
    const sbLen = this.scrollback.length;
    if (virtualIndex < sbLen) {
      return this.scrollback.get(virtualIndex);
    }
    return this.primaryScreen[virtualIndex - sbLen];
  }

  private extractAbsRangeText(startAbs: number, endAbs: number, maxChars: number): string {
    const minAbs = this.scrollbackBase;
    const maxAbs = this.totalLinesScrolled + this.rows - 1;
    const from = Math.max(minAbs, startAbs);
    const to = Math.min(maxAbs, endAbs);
    if (from > to) return '';
    const lines: string[] = [];
    for (let r = from; r <= to; r += 1) {
      const row = this.getRowByAbsIndex(r);
      lines.push(row ? getRowText(row) : '');
    }
    // Trim trailing empty lines for crisp Copy Output / Fix with Agent payloads.
    while (lines.length > 0 && lines[lines.length - 1] === '') {
      lines.pop();
    }
    const joined = lines.join('\n');
    return joined.length > maxChars ? joined.slice(-maxChars) : joined;
  }

  private extractCommandText(startAbs: number, startCol: number, endAbs: number, endCol: number): string {
    const minAbs = this.scrollbackBase;
    const from = Math.max(minAbs, startAbs);
    const to = Math.max(from, endAbs);
    const parts: string[] = [];
    for (let r = from; r <= to; r += 1) {
      const row = this.getRowByAbsIndex(r);
      if (!row) continue;
      const text = getRowText(row);
      const colStart = r === startAbs ? Math.max(0, startCol) : 0;
      const colEnd = r === endAbs ? Math.min(text.length, Math.max(colStart, endCol)) : text.length;
      parts.push(text.slice(colStart, colEnd));
    }
    return parts.join('\n').trim();
  }

  /* ── Parser State Handlers ─────────────────────────────────────────────── */

  private handleGround(code: number, ch: string): void {
    if (code === 0x1b) {
      this.parserState = 'escape';
      return;
    }
    if (code === 0x0d) {
      // CR
      this.cursorCol = 0;
      this.pendingWrap = false;
      return;
    }
    if (code === 0x0a || code === 0x0b || code === 0x0c) {
      // LF / VT / FF
      this.lineFeed();
      return;
    }
    if (code === 0x08) {
      // BS
      if (this.pendingWrap) {
        this.pendingWrap = false;
      } else if (this.cursorCol > 0) {
        this.cursorCol -= 1;
      }
      return;
    }
    if (code === 0x09) {
      // TAB
      this.pendingWrap = false;
      const nextStop = (Math.floor(this.cursorCol / 8) + 1) * 8;
      this.cursorCol = Math.min(this.cols - 1, nextStop);
      return;
    }
    if (code < 0x20 || code === 0x7f) {
      // Other C0 control / DEL (including BEL 0x07) — ignore cleanly.
      return;
    }
    this.putChar(ch);
  }

  private handleEscape(code: number, ch: string): void {
    if (ch === '[') {
      this.parserState = 'csi';
      this.csiPrivate = '';
      this.csiParams = '';
      this.csiIntermediate = '';
      return;
    }
    if (ch === ']') {
      this.parserState = 'osc';
      this.oscBuffer = '';
      return;
    }
    if (ch === 'P' || ch === '_' || ch === '^') {
      this.parserState = 'dcs';
      return;
    }
    if (ch === '(' || ch === ')' || ch === '*' || ch === '+' || ch === '#') {
      this.parserState = 'esc-intermediate';
      return;
    }
    if (ch === '7') {
      this.savedCursor = this.captureCursorState();
    } else if (ch === '8') {
      this.restoreCursorState(this.savedCursor);
    } else if (ch === 'D') {
      this.lineFeed();
    } else if (ch === 'E') {
      this.cursorCol = 0;
      this.pendingWrap = false;
      this.lineFeed();
    } else if (ch === 'M') {
      this.reverseIndex();
    } else if (ch === 'c') {
      this.resetTerminalModes();
    } else if (code === 0x1b) {
      this.parserState = 'escape';
      return;
    }
    this.parserState = 'ground';
  }

  private handleCsi(code: number, ch: string): void {
    if (code === 0x1b) {
      this.parserState = 'escape';
      return;
    }
    // Parameter bytes: 0x30–0x3F (`0-9`, `;`, `:`, `<`, `=`, `>`, `?`)
    if (code >= 0x30 && code <= 0x3f) {
      if (this.csiParams.length === 0 && this.csiPrivate === '' && (ch === '?' || ch === '>' || ch === '<' || ch === '=')) {
        this.csiPrivate = ch;
      } else if (this.csiParams.length < 128) {
        this.csiParams += ch;
      }
      return;
    }
    // Intermediate bytes: 0x20–0x2F
    if (code >= 0x20 && code <= 0x2f) {
      if (this.csiIntermediate.length < 8) {
        this.csiIntermediate += ch;
      }
      return;
    }
    // Final byte: 0x40–0x7E
    if (code >= 0x40 && code <= 0x7e) {
      this.dispatchCsi(ch, this.csiPrivate, this.csiParams);
      this.parserState = 'ground';
      return;
    }
    // Execute embedded C0 controls inside CSI cleanly (standard VT100 behavior).
    if (code === 0x0d) {
      this.cursorCol = 0;
      this.pendingWrap = false;
    } else if (code === 0x0a) {
      this.lineFeed();
    } else if (code === 0x08 && this.cursorCol > 0) {
      this.cursorCol -= 1;
    }
  }

  private handleOsc(code: number, ch: string): void {
    if (code === 0x07) {
      this.dispatchOsc(this.oscBuffer);
      this.oscBuffer = '';
      this.parserState = 'ground';
      return;
    }
    if (code === 0x1b) {
      this.parserState = 'osc-esc';
      return;
    }
    if (this.oscBuffer.length < MAX_OSC_BUFFER_CHARS) {
      this.oscBuffer += ch;
    } else {
      // Unterminated or oversized OSC — bail out safely to ground state.
      this.oscBuffer = '';
      this.parserState = 'ground';
    }
  }

  /* ── Screen Manipulation Primitives ────────────────────────────────────── */

  private putChar(ch: string): void {
    if (this.pendingWrap) {
      this.cursorCol = 0;
      this.pendingWrap = false;
      this.lineFeed();
    }
    const row = this.activeScreen()[this.cursorRow];
    if (!row) return;
    row.cells[this.cursorCol] = {
      ch,
      style: isDefaultStyle(this.currentStyle) ? DEFAULT_STYLE : cloneStyle(this.currentStyle),
    };
    invalidateRow(row);
    if (this.cursorCol >= this.cols - 1) {
      this.pendingWrap = true;
    } else {
      this.cursorCol += 1;
    }
  }

  private lineFeed(): void {
    this.pendingWrap = false;
    if (this.cursorRow === this.scrollBottom) {
      this.scrollRegionUp(1);
    } else if (this.cursorRow < this.rows - 1) {
      this.cursorRow += 1;
    }
  }

  private reverseIndex(): void {
    this.pendingWrap = false;
    if (this.cursorRow === this.scrollTop) {
      this.scrollRegionDown(1);
    } else if (this.cursorRow > 0) {
      this.cursorRow -= 1;
    }
  }

  private scrollRegionUp(count: number): void {
    const screen = this.activeScreen();
    const top = this.scrollTop;
    const bottom = this.scrollBottom;
    const span = bottom - top + 1;
    const n = Math.max(1, Math.min(span, count));
    const pushToScrollback = !this.isAlt && top === 0 && bottom === this.rows - 1;

    for (let i = 0; i < n; i += 1) {
      const removed = screen.splice(top, 1)[0];
      if (pushToScrollback && removed) {
        this.scrollback.push(removed);
        this.totalLinesScrolled += 1;
      }
      screen.splice(bottom, 0, makeRow(this.cols, this.currentStyle.bg));
    }
  }

  private scrollRegionDown(count: number): void {
    const screen = this.activeScreen();
    const top = this.scrollTop;
    const bottom = this.scrollBottom;
    const span = bottom - top + 1;
    const n = Math.max(1, Math.min(span, count));
    for (let i = 0; i < n; i += 1) {
      screen.splice(bottom, 1);
      screen.splice(top, 0, makeRow(this.cols, this.currentStyle.bg));
    }
  }

  private captureCursorState(): SavedCursorState {
    return {
      row: this.cursorRow,
      col: this.cursorCol,
      style: cloneStyle(this.currentStyle),
      pendingWrap: this.pendingWrap,
    };
  }

  private restoreCursorState(state: SavedCursorState | null): void {
    if (!state) return;
    this.cursorRow = Math.max(0, Math.min(this.rows - 1, state.row));
    this.cursorCol = Math.max(0, Math.min(this.cols - 1, state.col));
    this.currentStyle = cloneStyle(state.style);
    this.pendingWrap = state.pendingWrap;
  }

  private resetTerminalModes(): void {
    this.isAlt = false;
    this.primaryScreen = this.createEmptyScreen(this.cols, this.rows);
    this.alternateScreen = this.createEmptyScreen(this.cols, this.rows);
    this.cursorRow = 0;
    this.cursorCol = 0;
    this.pendingWrap = false;
    this.scrollTop = 0;
    this.scrollBottom = this.rows - 1;
    this.currentStyle = cloneStyle(DEFAULT_STYLE);
    this.cursorVisible = true;
    this.bracketedPaste = false;
    this.appCursorKeys = false;
  }

  private enterAlternateScreen(saveCursor: boolean): void {
    if (this.isAlt) return;
    if (saveCursor) {
      this.savedPrimary = this.captureCursorState();
    }
    this.isAlt = true;
    this.alternateScreen = this.createEmptyScreen(this.cols, this.rows);
    this.cursorRow = 0;
    this.cursorCol = 0;
    this.pendingWrap = false;
    this.scrollTop = 0;
    this.scrollBottom = this.rows - 1;
  }

  private leaveAlternateScreen(restoreCursor: boolean): void {
    if (!this.isAlt) return;
    this.isAlt = false;
    this.scrollTop = 0;
    this.scrollBottom = this.rows - 1;
    if (restoreCursor && this.savedPrimary) {
      this.restoreCursorState(this.savedPrimary);
      this.savedPrimary = null;
    } else {
      this.cursorRow = Math.max(0, Math.min(this.rows - 1, this.cursorRow));
      this.cursorCol = Math.max(0, Math.min(this.cols - 1, this.cursorCol));
      this.pendingWrap = false;
    }
  }

  /* ── CSI Dispatch ──────────────────────────────────────────────────────── */

  private parseCsiNumbers(raw: string): number[] {
    if (!raw) return [];
    // Normalize colon sub-parameters (e.g. `38:2:255:0:0`) into semicolons for SGR compatibility.
    const parts = raw.replace(/:/g, ';').split(';');
    const out: number[] = [];
    const limit = Math.min(parts.length, MAX_CSI_PARAMS);
    for (let i = 0; i < limit; i += 1) {
      const token = parts[i] ?? '';
      const val = token === '' ? 0 : Number.parseInt(token, 10);
      out.push(Number.isNaN(val) ? 0 : val);
    }
    return out;
  }

  private paramOrDefault(params: readonly number[], index: number, fallback: number): number {
    const val = params[index];
    return val === undefined || val === 0 ? fallback : val;
  }

  private dispatchCsi(final: string, privatePrefix: string, rawParams: string): void {
    const params = this.parseCsiNumbers(rawParams);

    if (privatePrefix === '?') {
      if (final === 'h' || final === 'l') {
        const enabled = final === 'h';
        for (const mode of params) {
          this.handleDecPrivateMode(mode, enabled);
        }
      }
      return;
    }
    if (privatePrefix !== '') {
      // Secondary DA (`>c`), kitty keyboard protocol, etc. — ignore cleanly.
      return;
    }

    switch (final) {
      case 'A': {
        // CUU: Cursor Up
        const n = this.paramOrDefault(params, 0, 1);
        const minRow = this.cursorRow >= this.scrollTop ? this.scrollTop : 0;
        this.cursorRow = Math.max(minRow, this.cursorRow - n);
        this.pendingWrap = false;
        break;
      }
      case 'B': {
        // CUD: Cursor Down
        const n = this.paramOrDefault(params, 0, 1);
        const maxRow = this.cursorRow <= this.scrollBottom ? this.scrollBottom : this.rows - 1;
        this.cursorRow = Math.min(maxRow, this.cursorRow + n);
        this.pendingWrap = false;
        break;
      }
      case 'C': {
        // CUF: Cursor Forward
        const n = this.paramOrDefault(params, 0, 1);
        this.cursorCol = Math.min(this.cols - 1, this.cursorCol + n);
        this.pendingWrap = false;
        break;
      }
      case 'D': {
        // CUB: Cursor Back
        const n = this.paramOrDefault(params, 0, 1);
        this.cursorCol = Math.max(0, this.cursorCol - n);
        this.pendingWrap = false;
        break;
      }
      case 'E': {
        // CNL: Cursor Next Line
        const n = this.paramOrDefault(params, 0, 1);
        this.cursorRow = Math.min(this.rows - 1, this.cursorRow + n);
        this.cursorCol = 0;
        this.pendingWrap = false;
        break;
      }
      case 'F': {
        // CPL: Cursor Previous Line
        const n = this.paramOrDefault(params, 0, 1);
        this.cursorRow = Math.max(0, this.cursorRow - n);
        this.cursorCol = 0;
        this.pendingWrap = false;
        break;
      }
      case 'G':
      case '`': {
        // CHA / HPA: Cursor Horizontal Absolute (1-based)
        const col = this.paramOrDefault(params, 0, 1) - 1;
        this.cursorCol = Math.max(0, Math.min(this.cols - 1, col));
        this.pendingWrap = false;
        break;
      }
      case 'd': {
        // VPA: Vertical Line Position Absolute (1-based)
        const row = this.paramOrDefault(params, 0, 1) - 1;
        this.cursorRow = Math.max(0, Math.min(this.rows - 1, row));
        this.pendingWrap = false;
        break;
      }
      case 'H':
      case 'f': {
        // CUP / HVP: Cursor Position (1-based row;col)
        const row = this.paramOrDefault(params, 0, 1) - 1;
        const col = this.paramOrDefault(params, 1, 1) - 1;
        this.cursorRow = Math.max(0, Math.min(this.rows - 1, row));
        this.cursorCol = Math.max(0, Math.min(this.cols - 1, col));
        this.pendingWrap = false;
        break;
      }
      case 'J': {
        // ED: Erase in Display
        const mode = params[0] ?? 0;
        this.eraseInDisplay(mode);
        break;
      }
      case 'K': {
        // EL: Erase in Line
        const mode = params[0] ?? 0;
        this.eraseInLine(mode);
        break;
      }
      case 'X': {
        // ECH: Erase Characters
        const n = this.paramOrDefault(params, 0, 1);
        const row = this.activeScreen()[this.cursorRow];
        if (row) {
          const end = Math.min(this.cols, this.cursorCol + n);
          for (let c = this.cursorCol; c < end; c += 1) {
            row.cells[c] = makeBlankCell(this.currentStyle.bg);
          }
          invalidateRow(row);
        }
        break;
      }
      case 'L': {
        // IL: Insert Lines
        if (this.cursorRow >= this.scrollTop && this.cursorRow <= this.scrollBottom) {
          const screen = this.activeScreen();
          const n = Math.min(this.scrollBottom - this.cursorRow + 1, this.paramOrDefault(params, 0, 1));
          for (let i = 0; i < n; i += 1) {
            screen.splice(this.scrollBottom, 1);
            screen.splice(this.cursorRow, 0, makeRow(this.cols, this.currentStyle.bg));
          }
        }
        break;
      }
      case 'M': {
        // DL: Delete Lines
        if (this.cursorRow >= this.scrollTop && this.cursorRow <= this.scrollBottom) {
          const screen = this.activeScreen();
          const n = Math.min(this.scrollBottom - this.cursorRow + 1, this.paramOrDefault(params, 0, 1));
          for (let i = 0; i < n; i += 1) {
            screen.splice(this.cursorRow, 1);
            screen.splice(this.scrollBottom, 0, makeRow(this.cols, this.currentStyle.bg));
          }
        }
        break;
      }
      case '@': {
        // ICH: Insert Characters
        const row = this.activeScreen()[this.cursorRow];
        if (row) {
          const n = Math.min(this.cols - this.cursorCol, this.paramOrDefault(params, 0, 1));
          for (let i = 0; i < n; i += 1) {
            row.cells.pop();
            row.cells.splice(this.cursorCol, 0, makeBlankCell(this.currentStyle.bg));
          }
          invalidateRow(row);
        }
        break;
      }
      case 'P': {
        // DCH: Delete Characters
        const row = this.activeScreen()[this.cursorRow];
        if (row) {
          const n = Math.min(this.cols - this.cursorCol, this.paramOrDefault(params, 0, 1));
          row.cells.splice(this.cursorCol, n);
          for (let i = 0; i < n; i += 1) {
            row.cells.push(makeBlankCell(this.currentStyle.bg));
          }
          invalidateRow(row);
        }
        break;
      }
      case 'S': {
        // SU: Scroll Up
        this.scrollRegionUp(this.paramOrDefault(params, 0, 1));
        break;
      }
      case 'T': {
        // SD: Scroll Down
        this.scrollRegionDown(this.paramOrDefault(params, 0, 1));
        break;
      }
      case 'r': {
        // DECSTBM: Set Top and Bottom Margins
        const top = Math.max(0, Math.min(this.rows - 1, this.paramOrDefault(params, 0, 1) - 1));
        const bottom = Math.max(0, Math.min(this.rows - 1, this.paramOrDefault(params, 1, this.rows) - 1));
        if (top < bottom) {
          this.scrollTop = top;
          this.scrollBottom = bottom;
        } else {
          this.scrollTop = 0;
          this.scrollBottom = this.rows - 1;
        }
        this.cursorRow = 0;
        this.cursorCol = 0;
        this.pendingWrap = false;
        break;
      }
      case 's': {
        this.savedCursor = this.captureCursorState();
        break;
      }
      case 'u': {
        this.restoreCursorState(this.savedCursor);
        break;
      }
      case 'm': {
        this.applySgr(params.length === 0 ? [0] : params);
        break;
      }
      default:
        break;
    }
  }

  private handleDecPrivateMode(mode: number, enabled: boolean): void {
    switch (mode) {
      case 1:
        this.appCursorKeys = enabled;
        break;
      case 25:
        this.cursorVisible = enabled;
        break;
      case 47:
      case 1047:
        if (enabled) this.enterAlternateScreen(false);
        else this.leaveAlternateScreen(false);
        break;
      case 1049:
        if (enabled) this.enterAlternateScreen(true);
        else this.leaveAlternateScreen(true);
        break;
      case 2004:
        this.bracketedPaste = enabled;
        break;
      default:
        break;
    }
  }

  private eraseInDisplay(mode: number): void {
    const screen = this.activeScreen();
    const bg = this.currentStyle.bg;
    if (mode === 0) {
      this.eraseInLine(0);
      for (let r = this.cursorRow + 1; r < this.rows; r += 1) {
        screen[r] = makeRow(this.cols, bg);
      }
    } else if (mode === 1) {
      for (let r = 0; r < this.cursorRow; r += 1) {
        screen[r] = makeRow(this.cols, bg);
      }
      this.eraseInLine(1);
    } else if (mode === 2) {
      for (let r = 0; r < this.rows; r += 1) {
        screen[r] = makeRow(this.cols, bg);
      }
    } else if (mode === 3 && !this.isAlt) {
      this.scrollback.clear();
    }
  }

  private eraseInLine(mode: number): void {
    const row = this.activeScreen()[this.cursorRow];
    if (!row) return;
    const bg = this.currentStyle.bg;
    if (mode === 0) {
      for (let c = this.cursorCol; c < this.cols; c += 1) {
        row.cells[c] = makeBlankCell(bg);
      }
    } else if (mode === 1) {
      const end = Math.min(this.cols - 1, this.cursorCol);
      for (let c = 0; c <= end; c += 1) {
        row.cells[c] = makeBlankCell(bg);
      }
    } else if (mode === 2) {
      for (let c = 0; c < this.cols; c += 1) {
        row.cells[c] = makeBlankCell(bg);
      }
    }
    invalidateRow(row);
  }

  private applySgr(codes: readonly number[]): void {
    for (let i = 0; i < codes.length; i += 1) {
      const code = codes[i] ?? 0;
      if (code === 0) {
        this.currentStyle = cloneStyle(DEFAULT_STYLE);
      } else if (code === 1) {
        this.currentStyle.bold = true;
      } else if (code === 2) {
        this.currentStyle.dim = true;
      } else if (code === 3) {
        this.currentStyle.italic = true;
      } else if (code === 4) {
        this.currentStyle.underline = true;
      } else if (code === 7) {
        this.currentStyle.inverse = true;
      } else if (code === 9) {
        this.currentStyle.strikethrough = true;
      } else if (code === 22) {
        this.currentStyle.bold = false;
        this.currentStyle.dim = false;
      } else if (code === 23) {
        this.currentStyle.italic = false;
      } else if (code === 24) {
        this.currentStyle.underline = false;
      } else if (code === 27) {
        this.currentStyle.inverse = false;
      } else if (code === 29) {
        this.currentStyle.strikethrough = false;
      } else if (code >= 30 && code <= 37) {
        this.currentStyle.fg = resolveAnsi256Color(code - 30);
      } else if (code === 39) {
        this.currentStyle.fg = null;
      } else if (code >= 40 && code <= 47) {
        this.currentStyle.bg = resolveAnsi256Color(code - 40);
      } else if (code === 49) {
        this.currentStyle.bg = null;
      } else if (code >= 90 && code <= 97) {
        this.currentStyle.fg = resolveAnsi256Color(code - 90 + 8);
      } else if (code >= 100 && code <= 107) {
        this.currentStyle.bg = resolveAnsi256Color(code - 100 + 8);
      } else if (code === 38 || code === 48) {
        const isFg = code === 38;
        const mode = codes[i + 1];
        if (mode === 5 && codes[i + 2] !== undefined) {
          const color = resolveAnsi256Color(codes[i + 2] ?? 0);
          if (isFg) this.currentStyle.fg = color;
          else this.currentStyle.bg = color;
          i += 2;
        } else if (mode === 2 && codes[i + 4] !== undefined) {
          const color = resolveAnsiRgbColor(codes[i + 2] ?? 0, codes[i + 3] ?? 0, codes[i + 4] ?? 0);
          if (isFg) this.currentStyle.fg = color;
          else this.currentStyle.bg = color;
          i += 4;
        }
      }
    }
  }

  /* ── OSC & OSC 133 Command Block Dispatch ──────────────────────────────── */

  private dispatchOsc(payload: string): void {
    const sepIdx = payload.indexOf(';');
    if (sepIdx < 0) return;
    const code = payload.slice(0, sepIdx);
    const body = payload.slice(sepIdx + 1);

    if (code === '0' || code === '2') {
      this.windowTitle = body.trim().slice(0, 120);
      return;
    }

    if (code === '133' && !this.isAlt) {
      this.handleOsc133(body);
    }
  }

  private handleOsc133(body: string): void {
    const parts = body.split(';');
    const marker = parts[0]?.trim() ?? '';
    const absRow = this.currentAbsRow();

    if (marker === 'A') {
      // Prompt start: close any dangling running block cleanly if shell skipped `D`.
      if (this.activeBlock && this.activeBlock.status === 'running') {
        const end = Math.max(
          this.activeBlock.outputStartRow,
          this.cursorCol === 0 && absRow > this.activeBlock.outputStartRow ? absRow - 1 : absRow,
        );
        this.activeBlock.endRow = end;
      }
      this.pendingPrompt = {
        promptRow: absRow,
        commandRow: null,
        commandCol: null,
      };
      return;
    }

    if (marker === 'B') {
      // Command input start (end of prompt).
      if (!this.pendingPrompt) {
        this.pendingPrompt = {
          promptRow: absRow,
          commandRow: absRow,
          commandCol: this.cursorCol,
        };
      } else {
        this.pendingPrompt.commandRow = absRow;
        this.pendingPrompt.commandCol = this.cursorCol;
      }
      return;
    }

    if (marker === 'C') {
      // Command execution start (output begins).
      const prompt = this.pendingPrompt;
      const inlineCmd = parts[1]?.trim() ?? '';
      let command = inlineCmd;
      if (!command && prompt && prompt.commandRow !== null && prompt.commandCol !== null) {
        command = this.extractCommandText(prompt.commandRow, prompt.commandCol, absRow, this.cursorCol);
      }
      const startRow = prompt?.promptRow ?? absRow;
      // Output typically begins on the next line after Enter, or on the current line if already advanced.
      const outputStartRow = absRow;
      this.blockSeq += 1;
      const block: TerminalCommandBlock = {
        id: `blk_${String(this.blockSeq)}`,
        command,
        startRow,
        outputStartRow,
        endRow: outputStartRow,
        startedAt: this.now(),
        finishedAt: null,
        durationMs: null,
        exitCode: null,
        status: 'running',
      };
      this.blocks.push(block);
      while (this.blocks.length > this.maxCommandBlocks) {
        this.blocks.shift();
      }
      this.activeBlock = block;
      this.pendingPrompt = null;
      return;
    }

    if (marker === 'D') {
      // Command finished with optional exit code (`133;D` or `133;D;0` or `133;D;1;aid=...`).
      if (!this.activeBlock) return;
      const rawExit = parts[1]?.trim();
      const parsedExit = rawExit !== undefined && rawExit !== '' ? Number.parseInt(rawExit, 10) : 0;
      const exitCode = Number.isNaN(parsedExit) ? 0 : parsedExit;
      const finishedAt = this.now();
      const endRow = Math.max(
        this.activeBlock.outputStartRow,
        this.cursorCol === 0 && absRow > this.activeBlock.outputStartRow ? absRow - 1 : absRow,
      );
      this.activeBlock.endRow = endRow;
      this.activeBlock.finishedAt = finishedAt;
      this.activeBlock.durationMs = Math.max(0, finishedAt - this.activeBlock.startedAt);
      this.activeBlock.exitCode = exitCode;
      this.activeBlock.status = exitCode === 0 ? 'success' : 'failed';
      this.activeBlock = null;
    }
  }
}

/* ── Raw VT100 Keyboard & Paste Encoders ─────────────────────────────────── */

export interface TerminalKeyInput {
  key: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
}

const FUNCTION_KEY_MAP: Readonly<Record<string, string>> = {
  F1: '\x1bOP',
  F2: '\x1bOQ',
  F3: '\x1bOR',
  F4: '\x1bOS',
  F5: '\x1b[15~',
  F6: '\x1b[17~',
  F7: '\x1b[18~',
  F8: '\x1b[19~',
  F9: '\x1b[20~',
  F10: '\x1b[21~',
  F11: '\x1b[23~',
  F12: '\x1b[24~',
};

function computeXtermModifier(input: TerminalKeyInput): number {
  let mod = 1;
  if (input.shiftKey) mod += 1;
  if (input.altKey) mod += 2;
  if (input.ctrlKey) mod += 4;
  return mod;
}

/**
 * Encodes a DOM KeyboardEvent-like input into raw VT100/xterm PTY bytes.
 * Returns `null` when the key should not be forwarded (e.g., macOS `⌘` shortcuts or bare modifiers).
 */
export function encodeTerminalKey(
  input: TerminalKeyInput,
  applicationCursorKeys = false,
): string | null {
  // Never swallow macOS Cmd shortcuts (Cmd+C, Cmd+V, Cmd+K, Cmd+Up/Down, etc.).
  if (input.metaKey) return null;

  const { key } = input;
  const mod = computeXtermModifier(input);

  // Cursor arrow keys
  if (key === 'ArrowUp' || key === 'ArrowDown' || key === 'ArrowRight' || key === 'ArrowLeft') {
    const suffix =
      key === 'ArrowUp' ? 'A' : key === 'ArrowDown' ? 'B' : key === 'ArrowRight' ? 'C' : 'D';
    if (mod > 1) return `\x1b[1;${String(mod)}${suffix}`;
    return applicationCursorKeys ? `\x1bO${suffix}` : `\x1b[${suffix}`;
  }

  // Navigation & editing keys
  if (key === 'Home') {
    if (mod > 1) return `\x1b[1;${String(mod)}H`;
    return applicationCursorKeys ? '\x1bOH' : '\x1b[H';
  }
  if (key === 'End') {
    if (mod > 1) return `\x1b[1;${String(mod)}F`;
    return applicationCursorKeys ? '\x1bOF' : '\x1b[F';
  }
  if (key === 'PageUp') return mod > 1 ? `\x1b[5;${String(mod)}~` : '\x1b[5~';
  if (key === 'PageDown') return mod > 1 ? `\x1b[6;${String(mod)}~` : '\x1b[6~';
  if (key === 'Insert') return mod > 1 ? `\x1b[2;${String(mod)}~` : '\x1b[2~';
  if (key === 'Delete') return mod > 1 ? `\x1b[3;${String(mod)}~` : '\x1b[3~';

  if (key === 'Enter') return input.altKey ? '\x1b\r' : '\r';
  if (key === 'Backspace') return input.altKey ? '\x1b\x7f' : '\x7f';
  if (key === 'Tab') return input.shiftKey ? '\x1b[Z' : '\t';
  if (key === 'Escape') return '\x1b';

  const fnSeq = FUNCTION_KEY_MAP[key];
  if (fnSeq !== undefined) return fnSeq;

  // Control key combinations (Ctrl+A .. Ctrl+Z and punctuation controls)
  if (input.ctrlKey) {
    if (key.length === 1) {
      const upper = key.toUpperCase();
      const code = upper.charCodeAt(0);
      if (code >= 65 && code <= 90) {
        return String.fromCharCode(code - 64);
      }
      if (key === ' ' || key === '@') return '\x00';
      if (key === '[') return '\x1b';
      if (key === '\\') return '\x1c';
      if (key === ']') return '\x1d';
      if (key === '^' || key === '6') return '\x1e';
      if (key === '_' || key === '-') return '\x1f';
    }
    return null;
  }

  // Printable characters (with optional Alt prefix for readline/emacs bindings)
  if (key.length === 1) {
    return input.altKey ? `\x1b${key}` : key;
  }

  return null;
}

/** Encodes clipboard text for PTY paste, honoring VT200 bracketed paste mode (`?2004h`). */
export function encodeTerminalPaste(text: string, bracketedPaste: boolean): string {
  if (!text) return '';
  const normalized = text.replace(/\r\n/g, '\r').replace(/\n/g, '\r');
  if (!bracketedPaste) return normalized;
  // Strip embedded bracketed-paste markers to prevent paste escape injection.
  const safe = normalized.split('\x1b[200~').join('').split('\x1b[201~').join('');
  return `\x1b[200~${safe}\x1b[201~`;
}
