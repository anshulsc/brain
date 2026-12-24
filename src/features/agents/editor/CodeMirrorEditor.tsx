import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  toggleComment,
} from '@codemirror/commands';
import {
  bracketMatching,
  codeFolding,
  defaultHighlightStyle,
  foldGutter,
  foldKeymap,
  HighlightStyle,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
} from '@codemirror/language';
import { lintGutter, lintKeymap, setDiagnostics, type Diagnostic } from '@codemirror/lint';
import { highlightSelectionMatches, search, setSearchQuery, SearchQuery } from '@codemirror/search';
import { Compartment, EditorSelection, EditorState, Prec, type Extension } from '@codemirror/state';
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  hoverTooltip,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view';
import { tags } from '@lezer/highlight';

import { orchestrationBridge, type OrchFileDiagnostic } from '@/core/desktop/orchestrationBridge';
import {
  diagnosticCodeLabel,
  positionAtOffset,
  supportsLanguageIntelligence,
  type EditorLspBridge,
} from './editorLsp';
import { loadLanguage } from './editorLanguages';
import type { EditorBufferSnapshot } from './editorBuffers';
import type { LanguageInfo } from './syntaxHighlight';

export interface EditorReplacement {
  from: number;
  to: number;
  text: string;
}

export interface CodeMirrorEditorHandle {
  focus: () => void;
  jumpToLine: (line: number, col?: number) => void;
  selectRange: (from: number, to: number) => void;
  replaceRanges: (replacements: readonly EditorReplacement[]) => void;
}

interface Props {
  buffer: EditorBufferSnapshot;
  relPath: string;
  langInfo: LanguageInfo;
  fontSize: number;
  wordWrap: boolean;
  readOnly: boolean;
  diagnostics: readonly OrchFileDiagnostic[];
  findOpen: boolean;
  findQuery: string;
  replaceText: string;
  caseSensitive: boolean;
  onBufferStateChange: (state: EditorState) => void;
  onCursorChange?: (info: { line: number; col: number; language: string }) => void;
  onSave: () => void;
  onFind: (replace: boolean) => void;
  onGoto: () => void;
  onToggleWrap: () => void;
  onFindNext: () => void;
  onFindPrevious: () => void;
  onScroll?: (ratio: number) => void;
  onNavigateToFile?: (target: { relPath: string; line: number; col: number }) => void;
}

const highlightStyle = HighlightStyle.define([
  { tag: tags.comment, color: 'var(--color-ink-faint)', fontStyle: 'italic' },
  { tag: [tags.string, tags.special(tags.string)], color: 'var(--color-positive)' },
  { tag: [tags.keyword, tags.modifier, tags.controlKeyword], color: 'var(--color-accent)', fontWeight: '500' },
  { tag: [tags.number, tags.bool, tags.null], color: 'var(--color-warning)' },
  { tag: [tags.typeName, tags.className, tags.namespace], color: 'var(--color-area-research)' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: 'var(--color-area-career)' },
  { tag: [tags.propertyName, tags.attributeName], color: 'var(--color-area-health)' },
  { tag: [tags.meta, tags.annotation, tags.processingInstruction], color: 'var(--color-area-culture)' },
  { tag: tags.operator, color: 'var(--color-ink-lo)' },
  { tag: tags.heading, color: 'var(--color-ink-hi)', fontWeight: '600' },
  { tag: tags.link, color: 'var(--color-area-culture)', textDecoration: 'underline' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: '600' },
  { tag: tags.invalid, color: 'var(--color-negative)' },
]);

const editorBaseTheme = EditorView.theme({
  '&': {
    height: '100%',
    backgroundColor: 'var(--color-void)',
    color: 'var(--color-ink)',
  },
  '.cm-scroller': {
    overflow: 'auto',
    fontFamily: 'var(--font-mono)',
    lineHeight: '1.68',
  },
  '.cm-content': {
    padding: '12px 0',
    caretColor: 'var(--color-accent)',
  },
  '.cm-line': { padding: '0 14px' },
  '.cm-gutters': {
    backgroundColor: 'var(--color-base)',
    color: 'var(--color-ink-faint)',
    borderRight: '1px solid var(--color-hair)',
  },
  '.cm-lineNumbers .cm-gutterElement': {
    minWidth: '44px',
    padding: '0 12px 0 8px',
  },
  '.cm-activeLine': { backgroundColor: 'var(--color-accent-soft)' },
  '.cm-activeLineGutter': {
    backgroundColor: 'var(--color-raised)',
    color: 'var(--color-ink-hi)',
  },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--color-accent)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'var(--color-accent-soft) !important',
  },
  '.cm-selectionMatch': { backgroundColor: 'color-mix(in srgb, var(--color-accent) 15%, transparent)' },
  '.cm-searchMatch': {
    backgroundColor: 'color-mix(in srgb, var(--color-warning) 22%, transparent)',
    outline: '1px solid color-mix(in srgb, var(--color-warning) 40%, transparent)',
  },
  '.cm-searchMatch-selected': { backgroundColor: 'color-mix(in srgb, var(--color-accent) 35%, transparent)' },
  '.cm-matchingBracket, .cm-nonmatchingBracket': {
    backgroundColor: 'var(--color-accent-soft)',
    outline: '1px solid var(--color-accent)',
  },
  '.cm-tooltip': {
    maxWidth: '520px',
    maxHeight: '260px',
    overflow: 'auto',
    border: '1px solid var(--color-soft)',
    borderRadius: 'var(--radius-sm)',
    backgroundColor: 'var(--color-raised)',
    color: 'var(--color-ink-hi)',
    boxShadow: 'var(--shadow-overlay)',
    padding: '8px 10px',
    fontFamily: 'var(--font-mono)',
    fontSize: 'var(--text-2xs)',
    whiteSpace: 'pre-wrap',
  },
  '.cm-tooltip-lint': { padding: '4px 8px' },
  '.cm-diagnostic': { textDecoration: 'underline wavy var(--color-warning) 1px' },
  '.cm-diagnostic-error': { textDecorationColor: 'var(--color-negative)' },
  '.cm-diagnostic-info, .cm-diagnostic-hint': { textDecorationColor: 'var(--color-area-research)' },
  '.cm-lint-marker-error': { content: 'var(--color-negative)' },
  '.cm-panels': {
    backgroundColor: 'var(--color-base)',
    color: 'var(--color-ink)',
  },
  '.cm-foldPlaceholder': {
    backgroundColor: 'var(--color-raised)',
    color: 'var(--color-ink-faint)',
    border: '1px solid var(--color-hair)',
  },
});

function fontTheme(fontSize: number): Extension {
  return EditorView.theme({ '&': { fontSize: `${String(fontSize)}px` } });
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

function diagnosticsForState(
  state: EditorState,
  diagnostics: readonly OrchFileDiagnostic[],
): Diagnostic[] {
  return diagnostics.map((item) => {
    const startLine = state.doc.line(clamp(item.line, 1, state.doc.lines));
    const endLine = state.doc.line(clamp(item.endLine, 1, state.doc.lines));
    const from = clamp(startLine.from + item.col - 1, startLine.from, startLine.to);
    const rawTo = clamp(endLine.from + item.endCol - 1, endLine.from, endLine.to);
    return {
      from,
      to: Math.max(from, rawTo),
      severity: item.severity,
      source: diagnosticCodeLabel(item.code, item.source),
      message: item.message,
    };
  });
}

export const CodeMirrorEditor = forwardRef<CodeMirrorEditorHandle, Props>(function CodeMirrorEditor(
  props,
  forwardedRef,
) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const languageCompartment = useRef(new Compartment());
  const fontCompartment = useRef(new Compartment());
  const wrapCompartment = useRef(new Compartment());
  const readOnlyCompartment = useRef(new Compartment());

  const jumpToPosition = (lineNumber: number, col = 1): void => {
    const view = viewRef.current;
    if (!view) return;
    const line = view.state.doc.line(clamp(Math.floor(lineNumber), 1, view.state.doc.lines));
    const position = clamp(line.from + Math.max(0, Math.floor(col) - 1), line.from, line.to);
    view.focus();
    view.dispatch({
      selection: EditorSelection.single(position),
      effects: EditorView.scrollIntoView(position, { y: 'center' }),
    });
  };

  useImperativeHandle(forwardedRef, () => ({
    focus: () => { viewRef.current?.focus(); },
    jumpToLine: jumpToPosition,
    selectRange: (from, to) => {
      const view = viewRef.current;
      if (!view) return;
      const anchor = clamp(from, 0, view.state.doc.length);
      const head = clamp(to, 0, view.state.doc.length);
      view.focus();
      view.dispatch({
        selection: EditorSelection.single(anchor, head),
        effects: EditorView.scrollIntoView(EditorSelection.range(anchor, head), { y: 'center' }),
      });
    },
    replaceRanges: (replacements) => {
      const view = viewRef.current;
      if (!view || replacements.length === 0 || propsRef.current.readOnly) return;
      view.dispatch({
        changes: [...replacements]
          .sort((a, b) => a.from - b.from)
          .map(({ from, to, text }) => ({ from, to, insert: text })),
      });
      view.focus();
    },
  }));

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const currentProps = propsRef.current;
    let requestGeneration = 0;
    const onDefinition = async (view: EditorView, position: number): Promise<void> => {
      if (!supportsLanguageIntelligence(currentProps.relPath)) return;
      const bridge = orchestrationBridge() as EditorLspBridge;
      const cursor = positionAtOffset(view.state.doc.toString(), position);
      try {
        const locations = await bridge.getFileDefinition(
          currentProps.buffer.workspacePath,
          currentProps.buffer.relPath,
          cursor.line,
          cursor.character,
        );
        const target = locations[0];
        if (!target) return;
        if (target.file !== currentProps.buffer.relPath) {
          propsRef.current.onNavigateToFile?.({
            relPath: target.file,
            line: target.line,
            col: target.col,
          });
        } else {
          jumpToPosition(target.line, target.col);
        }
      } catch {
        return;
      }
    };

    const customKeymap = Prec.high(keymap.of([
      { key: 'Mod-s', run: () => { propsRef.current.onSave(); return true; } },
      { key: 'Mod-f', run: () => { propsRef.current.onFind(false); return true; } },
      { key: 'Mod-Alt-f', run: () => { propsRef.current.onFind(true); return true; } },
      { key: 'Mod-g', run: () => { propsRef.current.onGoto(); return true; } },
      { key: 'Alt-z', run: () => { propsRef.current.onToggleWrap(); return true; } },
      { key: 'F3', run: () => { propsRef.current.onFindNext(); return true; } },
      { key: 'Shift-F3', run: () => { propsRef.current.onFindPrevious(); return true; } },
      { key: 'Mod-/', run: toggleComment },
    ]));

    const state = EditorState.create({
      doc: currentProps.buffer.text,
      selection: currentProps.buffer.selection,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        history(),
        codeFolding(),
        foldGutter(),
        drawSelection(),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        autocompletion(),
        rectangularSelection(),
        crosshairCursor(),
        highlightActiveLine(),
        highlightSelectionMatches({ maxMatches: 500 }),
        search({ literal: true }),
        lintGutter(),
        customKeymap,
        keymap.of([
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...completionKeymap,
          ...foldKeymap,
          ...historyKeymap,
          ...lintKeymap,
          indentWithTab,
        ]),
        languageCompartment.current.of([]),
        fontCompartment.current.of(fontTheme(currentProps.fontSize)),
        wrapCompartment.current.of(currentProps.wordWrap ? EditorView.lineWrapping : []),
        readOnlyCompartment.current.of([
          EditorState.readOnly.of(currentProps.readOnly),
          EditorView.editable.of(!currentProps.readOnly),
        ]),
        indentUnit.of('  '),
        EditorState.tabSize.of(2),
        editorBaseTheme,
        syntaxHighlighting(highlightStyle, { fallback: true }),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        hoverTooltip(async (view, position, side) => {
          if (!supportsLanguageIntelligence(currentProps.buffer.relPath)) return null;
          const bridge = orchestrationBridge() as EditorLspBridge;
          const generation = ++requestGeneration;
          const cursor = positionAtOffset(view.state.doc.toString(), position);
          try {
            const result = await bridge.getFileHover(
              currentProps.buffer.workspacePath,
              currentProps.buffer.relPath,
              cursor.line,
              cursor.character,
            );
            if (!result || generation !== requestGeneration) return null;
            return {
              pos: position,
              end: Math.min(view.state.doc.length, position + 1),
              above: true,
              side,
              create: () => {
                const dom = document.createElement('div');
                dom.className = 'brain-editor-lsp-hover';
                dom.textContent = result.contents;
                return { dom };
              },
            };
          } catch {
            return null;
          }
        }, { hoverTime: 350 }),
        EditorView.domEventHandlers({
          click: (event, view) => {
            if ((!event.metaKey && !event.ctrlKey) || event.button !== 0) return false;
            const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
            if (position === null) return false;
            event.preventDefault();
            void onDefinition(view, position);
            return true;
          },
          scroll: (_event, view) => {
            requestGeneration += 1;
            const scroller = view.scrollDOM;
            propsRef.current.onScroll?.(
              scroller.scrollTop / Math.max(1, scroller.scrollHeight - scroller.clientHeight),
            );
          },
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged || update.selectionSet || update.transactions.length > 0) {
            propsRef.current.onBufferStateChange(update.state);
          }
          if (update.docChanged || update.selectionSet || update.focusChanged) {
            const head = update.state.selection.main.head;
            const line = update.state.doc.lineAt(head);
            propsRef.current.onCursorChange?.({
              line: line.number,
              col: head - line.from + 1,
              language: propsRef.current.langInfo.label,
            });
          }
        }),
        EditorView.contentAttributes.of({
          'aria-label': `Code editor for ${currentProps.relPath}`,
          spellcheck: 'false',
          autocapitalize: 'off',
          autocorrect: 'off',
          autocomplete: 'off',
        }),
      ],
    });
    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    view.dispatch(setDiagnostics(view.state, diagnosticsForState(view.state, currentProps.diagnostics)));

    let active = true;
    void loadLanguage(currentProps.langInfo.id, currentProps.relPath).then((extension) => {
      if (!active || viewRef.current !== view) return;
      view.dispatch({ effects: languageCompartment.current.reconfigure(extension) });
    }).catch(() => undefined);

    return () => {
      active = false;
      requestGeneration += 1;
      view.destroy();
      viewRef.current = null;
    };
  }, [props.buffer.key]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const currentText = view.state.doc.toString();
    const docChanged = currentText !== props.buffer.text;
    const selectionChanged = !view.state.selection.eq(props.buffer.selection);
    if (!docChanged && !selectionChanged) return;
    view.dispatch({
      ...(docChanged
        ? { changes: { from: 0, to: view.state.doc.length, insert: props.buffer.text } }
        : {}),
      ...(selectionChanged ? { selection: props.buffer.selection } : {}),
    });
  }, [props.buffer]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: fontCompartment.current.reconfigure(fontTheme(props.fontSize)),
    });
  }, [props.fontSize]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: wrapCompartment.current.reconfigure(props.wordWrap ? EditorView.lineWrapping : []),
    });
  }, [props.wordWrap]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: readOnlyCompartment.current.reconfigure([
        EditorState.readOnly.of(props.readOnly),
        EditorView.editable.of(!props.readOnly),
      ]),
    });
  }, [props.readOnly]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch(setDiagnostics(view.state, diagnosticsForState(view.state, props.diagnostics)));
  }, [props.diagnostics]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: setSearchQuery.of(new SearchQuery({
        search: props.findOpen ? props.findQuery : '',
        replace: props.replaceText,
        caseSensitive: props.caseSensitive,
        literal: true,
      })),
    });
  }, [props.caseSensitive, props.findOpen, props.findQuery, props.replaceText]);

  return <div ref={hostRef} className="min-h-0 min-w-0 flex-1 overflow-hidden" />;
});
