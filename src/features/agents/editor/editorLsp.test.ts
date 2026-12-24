import { describe, expect, it } from 'vitest';
import {
  diagnosticCodeLabel,
  positionAtOffset,
  supportsLanguageIntelligence,
} from './editorLsp';

describe('editor LSP positions and labels', () => {
  it('recognizes every language supported by tsserver and the generic client', () => {
    for (const path of ['a.ts', 'a.tsx', 'a.mjs', 'a.py', 'a.pyi', 'a.rs', 'a.go', 'a.swift']) {
      expect(supportsLanguageIntelligence(path)).toBe(true);
    }
    expect(supportsLanguageIntelligence('README.md')).toBe(false);
  });

  it('maps zero-based text offsets without losing UTF-16 editor semantics', () => {
    const text = 'one\ntwo café\nlast';
    expect(positionAtOffset(text, 0)).toEqual({ offset: 0, line: 0, character: 0 });
    expect(positionAtOffset(text, 5)).toEqual({ offset: 5, line: 1, character: 1 });
    expect(positionAtOffset(text, text.length)).toEqual({ offset: text.length, line: 2, character: 4 });
    expect(positionAtOffset(text, -5)).toEqual({ offset: 0, line: 0, character: 0 });
  });

  it('distinguishes TypeScript and generic language-server diagnostic codes', () => {
    expect(diagnosticCodeLabel(2322, 'tsserver')).toBe('TS2322');
    expect(diagnosticCodeLabel('E001', 'mock-python')).toBe('mock-python E001');
    expect(diagnosticCodeLabel(0, 'gopls')).toBe('gopls');
  });
});
