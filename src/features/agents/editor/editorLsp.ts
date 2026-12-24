import type { OrchBridge } from '@/core/desktop/orchestrationBridge';

export interface EditorLspLocation {
  file: string;
  uri: string;
  line: number;
  col: number;
  endLine: number;
  endCol: number;
}

export interface EditorLspHover {
  contents: string;
  line?: number;
  col?: number;
  endLine?: number;
  endCol?: number;
}

export type EditorLspBridge = OrchBridge & {
  getFileDefinition?: (
    workspacePath: string,
    relPath: string,
    line: number,
    character: number,
  ) => Promise<EditorLspLocation[]>;
  getFileHover?: (
    workspacePath: string,
    relPath: string,
    line: number,
    character: number,
  ) => Promise<EditorLspHover | null>;
};

export interface EditorTextPosition {
  offset: number;
  line: number;
  character: number;
}

export function supportsLanguageIntelligence(relPath: string): boolean {
  return /\.(?:[cm]?[jt]sx?|pyi?|rs|go|swift)$/i.test(relPath);
}

export function positionAtOffset(value: string, offset: number): EditorTextPosition {
  const safeOffset = Math.max(0, Math.min(Math.floor(offset), value.length));
  const before = value.slice(0, safeOffset);
  const line = before.split('\n').length - 1;
  const lineStart = before.lastIndexOf('\n') + 1;
  return { offset: safeOffset, line, character: safeOffset - lineStart };
}

export function isTypeScriptDiagnosticSource(source: string): boolean {
  return source === 'tsserver' || source === 'tsc';
}

export function diagnosticCodeLabel(code: string | number, source: string): string {
  if (code === 0 || code === '') return source;
  return isTypeScriptDiagnosticSource(source) ? `TS${String(code)}` : `${source} ${String(code)}`;
}
