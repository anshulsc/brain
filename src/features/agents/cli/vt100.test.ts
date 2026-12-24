import { describe, expect, it } from 'vitest';

import {
  DEFAULT_MAX_COMMAND_BLOCKS,
  DEFAULT_MAX_SCROLLBACK,
  encodeTerminalKey,
  encodeTerminalPaste,
  resolveAnsi256Color,
  resolveAnsiRgbColor,
  Vt100Emulator,
} from './vt100';

describe('Vt100Emulator', () => {
  it('handles CR, LF, BS, TAB, cursor overwrite, and cursor movement (CUP/CUU/CUD/CUF/CUB/CHA)', () => {
    const term = new Vt100Emulator({ cols: 40, rows: 6 });

    // CR overwrite (progress bar pattern)
    term.write('Loading 10%\rLoading 100%\r\n');
    // BS + overwrite
    term.write('hellx\bo\r\n');
    // TAB stops at 8-column boundaries
    term.write('a\tb\r\n');

    expect(term.getScreenLines()[0]).toBe('Loading 100%');
    expect(term.getScreenLines()[1]).toBe('hello');
    expect(term.getScreenLines()[2]).toBe('a       b');

    // CUP (1-based row;col), CUF, CUB, CUU, CUD, CHA
    term.write('\x1b[4;5Hworld');
    term.write('\x1b[4;1Hhi');
    term.write('\x1b[1Cthere');
    expect(term.getScreenLines()[3]).toBe('hi thered');

    // CHA moves to column 4 (1-based) on current row
    term.write('\x1b[4GXYZ');
    expect(term.getScreenLines()[3]).toBe('hi XYZred');

    // CUU + CUD + CUB
    term.write('\x1b[1A\x1b[3D!');
    expect(term.getScreenLines()[2]?.slice(0, 9)).toBe('a  !    b');
  });

  it('supports erase in display (ED 0/1/2/3) and erase in line (EL 0/1/2)', () => {
    const term = new Vt100Emulator({ cols: 20, rows: 4 });
    term.write('line0-abcdef\r\nline1-abcdef\r\nline2-abcdef\r\nline3-abcdef');

    // EL 0: erase from cursor to end of line
    term.write('\x1b[2;6H\x1b[K');
    expect(term.getScreenLines()[1]).toBe('line1');

    // EL 1: erase from start of line through cursor
    term.write('\x1b[3;5H\x1b[1K');
    expect(term.getScreenLines()[2]).toBe('     -abcdef');

    // EL 2: erase entire line
    term.write('\x1b[4;3H\x1b[2K');
    expect(term.getScreenLines()[3]).toBe('');

    // ED 2: erase whole visible screen
    term.write('\x1b[2J');
    expect(term.getScreenLines()).toEqual(['', '', '', '']);
  });

  it('switches cleanly between primary and alternate screen (?1049h / ?1049l) preserving primary buffer and cursor', () => {
    const term = new Vt100Emulator({ cols: 30, rows: 5 });
    term.write('primary-line-1\r\nprimary-line-2');
    const savedCursor = term.getSnapshot().cursor;
    expect(savedCursor.row).toBe(1);
    expect(savedCursor.col).toBe(14);

    // Enter alt screen (vim / fzf)
    term.write('\x1b[?1049h');
    expect(term.isAlternateScreen).toBe(true);
    expect(term.getScreenLines()[0]).toBe('');
    term.write('\x1b[2;3H-- VIM TUI --');
    expect(term.getScreenLines()[1]).toBe('  -- VIM TUI --');
    // Alt screen writes must NOT pollute primary scrollback
    expect(term.getSnapshot().scrollbackLength).toBe(0);

    // Leave alt screen and restore primary contents + cursor
    term.write('\x1b[?1049l');
    expect(term.isAlternateScreen).toBe(false);
    expect(term.getScreenLines()[0]).toBe('primary-line-1');
    expect(term.getScreenLines()[1]).toBe('primary-line-2');
    expect(term.getSnapshot().cursor.row).toBe(1);
    expect(term.getSnapshot().cursor.col).toBe(14);
  });

  it('parses SGR 16-color, 256-color, 24-bit RGB truecolor, and text attributes across split chunks', () => {
    const term = new Vt100Emulator({ cols: 60, rows: 4 });

    // Split an RGB SGR sequence across multiple write() calls to verify stateful parsing.
    term.write('\x1b[1;3;4;31mRed');
    term.write('\x1b[0m ');
    term.write('\x1b[38;5;196;48;5;236mCube');
    term.write('\x1b[0;7mInv');
    term.write('\x1b[0;38;2;12');
    term.write(';34;56;2mRGB\x1b[0m');

    const line = term.getLine(0);
    expect(line.text).toBe('Red CubeInvRGB');
    expect(line.runs).toHaveLength(5);

    expect(line.runs[0]).toMatchObject({
      text: 'Red',
      style: {
        fg: 'var(--color-negative)',
        bg: null,
        bold: true,
        italic: true,
        underline: true,
        dim: false,
        inverse: false,
      },
    });
    expect(line.runs[1]?.text).toBe(' ');
    expect(line.runs[2]).toMatchObject({
      text: 'Cube',
      style: {
        fg: resolveAnsi256Color(196),
        bg: resolveAnsi256Color(236),
      },
    });
    expect(line.runs[2]?.style.fg).toBe('rgb(255, 0, 0)');
    expect(line.runs[2]?.style.bg).toBe('rgb(48, 48, 48)');
    expect(line.runs[3]).toMatchObject({
      text: 'Inv',
      style: { inverse: true },
    });
    expect(line.runs[4]).toMatchObject({
      text: 'RGB',
      style: {
        fg: resolveAnsiRgbColor(12, 34, 56),
        dim: true,
      },
    });
    expect(line.runs[4]?.style.fg).toBe('rgb(12, 34, 56)');
  });

  it('enforces the 2,000-line scrollback ring buffer cap and tracks scrollbackBase accurately', () => {
    const term = new Vt100Emulator({ cols: 40, rows: 5 });
    expect(DEFAULT_MAX_SCROLLBACK).toBe(2_000);

    // Emit 2,200 lines so > 2,000 lines scroll off the 5-row screen.
    const totalProduced = 2_200;
    const chunks: string[] = [];
    for (let i = 0; i < totalProduced; i += 1) {
      chunks.push(`row-${String(i)}\r\n`);
    }
    term.write(chunks.join(''));

    const snap = term.getSnapshot();
    expect(snap.scrollbackLength).toBe(2_000);
    expect(snap.totalLines).toBe(2_005);
    expect(snap.scrollbackBase).toBeGreaterThan(0);

    // Oldest retained line in scrollback should match scrollbackBase
    expect(term.getLine(0).text).toBe(`row-${String(snap.scrollbackBase)}`);
    // Most recent non-empty written line is at totalProduced - 1
    expect(term.getLine(snap.totalLines - 2).text).toBe(`row-${String(totalProduced - 1)}`);

    // CSI 3 J clears scrollback while preserving visible screen
    term.write('\x1b[3J');
    expect(term.getSnapshot().scrollbackLength).toBe(0);
    expect(term.getScreenLines()[3]).toBe(`row-${String(totalProduced - 1)}`);
  });

  it('tracks OSC 133 A/B/C/D command blocks with exit codes, durations, output extraction, and 200-block cap', () => {
    let clock = 1_000;
    const term = new Vt100Emulator({
      cols: 60,
      rows: 10,
      now: () => clock,
    });

    // Block 1: passing command (BEL terminator)
    term.write('\x1b]133;A\x07$ \x1b]133;B\x07npm test\x1b]133;C\x07\r\n');
    clock = 1_450;
    term.write('PASS vt100.test.ts\r\nAll green\r\n');
    term.write('\x1b]133;D;0\x07');

    // Block 2: failing command (ST `ESC \` terminator + extra metadata after exit code)
    clock = 2_000;
    term.write('\x1b]133;A\x1b\\$ \x1b]133;B\x1b\\npm run typecheck\x1b]133;C\x1b\\\r\n');
    clock = 3_250;
    term.write('src/App.tsx:42:5 - error TS2322\r\n');
    term.write('\x1b]133;D;2;aid=123\x1b\\');

    const blocks = term.commandBlocks;
    expect(blocks).toHaveLength(2);

    expect(blocks[0]).toMatchObject({
      command: 'npm test',
      exitCode: 0,
      status: 'success',
      durationMs: 450,
    });
    expect(term.getBlockOutput(blocks[0]?.id ?? '')).toContain('PASS vt100.test.ts');
    expect(term.getBlockOutput(blocks[0]?.id ?? '')).toContain('All green');

    expect(blocks[1]).toMatchObject({
      command: 'npm run typecheck',
      exitCode: 2,
      status: 'failed',
      durationMs: 1_250,
    });
    expect(term.getBlockOutput(blocks[1]?.id ?? '')).toContain('src/App.tsx:42:5 - error TS2322');

    // Verify 200-block cap
    expect(DEFAULT_MAX_COMMAND_BLOCKS).toBe(200);
    for (let i = 0; i < 210; i += 1) {
      clock += 10;
      term.write(`\x1b]133;A\x07$ \x1b]133;B\x07echo ${String(i)}\x1b]133;C\x07\r\n${String(i)}\r\n\x1b]133;D;0\x07`);
    }
    expect(term.commandBlocks).toHaveLength(200);
    expect(term.commandBlocks[term.commandBlocks.length - 1]?.command).toBe('echo 209');
  });

  it('tracks DEC private modes (?1h app cursor keys, ?25l hidden cursor, ?2004h bracketed paste) and OSC window title', () => {
    const term = new Vt100Emulator({ cols: 40, rows: 6 });
    term.write('\x1b]2;zsh — brain\x07\x1b[?1;2004h\x1b[?25l');

    const snap = term.getSnapshot();
    expect(snap.title).toBe('zsh — brain');
    expect(snap.applicationCursorKeys).toBe(true);
    expect(snap.bracketedPaste).toBe(true);
    expect(snap.cursor.visible).toBe(false);

    term.write('\x1b[?1;2004l\x1b[?25h');
    const snap2 = term.getSnapshot();
    expect(snap2.applicationCursorKeys).toBe(false);
    expect(snap2.bracketedPaste).toBe(false);
    expect(snap2.cursor.visible).toBe(true);
  });

  it('encodes raw VT100 keyboard sequences and bracketed paste cleanly', () => {
    // Normal cursor keys
    expect(encodeTerminalKey({ key: 'ArrowUp' })).toBe('\x1b[A');
    expect(encodeTerminalKey({ key: 'ArrowDown' })).toBe('\x1b[B');
    expect(encodeTerminalKey({ key: 'ArrowRight' })).toBe('\x1b[C');
    expect(encodeTerminalKey({ key: 'ArrowLeft' })).toBe('\x1b[D');

    // Application cursor mode (?1h)
    expect(encodeTerminalKey({ key: 'ArrowUp' }, true)).toBe('\x1bOA');
    expect(encodeTerminalKey({ key: 'Home' }, true)).toBe('\x1bOH');
    expect(encodeTerminalKey({ key: 'End' }, true)).toBe('\x1bOF');

    // Navigation & editing
    expect(encodeTerminalKey({ key: 'Home' })).toBe('\x1b[H');
    expect(encodeTerminalKey({ key: 'End' })).toBe('\x1b[F');
    expect(encodeTerminalKey({ key: 'PageUp' })).toBe('\x1b[5~');
    expect(encodeTerminalKey({ key: 'PageDown' })).toBe('\x1b[6~');
    expect(encodeTerminalKey({ key: 'Delete' })).toBe('\x1b[3~');
    expect(encodeTerminalKey({ key: 'Backspace' })).toBe('\x7f');
    expect(encodeTerminalKey({ key: 'Tab' })).toBe('\t');
    expect(encodeTerminalKey({ key: 'Tab', shiftKey: true })).toBe('\x1b[Z');
    expect(encodeTerminalKey({ key: 'Escape' })).toBe('\x1b');
    expect(encodeTerminalKey({ key: 'Enter' })).toBe('\r');

    // Control chords
    expect(encodeTerminalKey({ key: 'c', ctrlKey: true })).toBe('\x03');
    expect(encodeTerminalKey({ key: 'd', ctrlKey: true })).toBe('\x04');
    expect(encodeTerminalKey({ key: 'z', ctrlKey: true })).toBe('\x1a');
    expect(encodeTerminalKey({ key: 'l', ctrlKey: true })).toBe('\x0c');

    // Modifier arrows
    expect(encodeTerminalKey({ key: 'ArrowRight', ctrlKey: true })).toBe('\x1b[1;5C');
    expect(encodeTerminalKey({ key: 'ArrowLeft', altKey: true })).toBe('\x1b[1;3D');

    // macOS Cmd shortcuts must not be swallowed
    expect(encodeTerminalKey({ key: 'c', metaKey: true })).toBeNull();
    expect(encodeTerminalKey({ key: 'ArrowUp', metaKey: true })).toBeNull();
    expect(encodeTerminalKey({ key: 'Shift' })).toBeNull();

    // Printable & Alt+char
    expect(encodeTerminalKey({ key: 'a' })).toBe('a');
    expect(encodeTerminalKey({ key: 'b', altKey: true })).toBe('\x1bb');

    // Bracketed paste sanitization
    expect(encodeTerminalPaste('line1\r\nline2', false)).toBe('line1\rline2');
    expect(encodeTerminalPaste('echo hi\n\x1b[201~evil', true)).toBe('\x1b[200~echo hi\revil\x1b[201~');
  });
});
