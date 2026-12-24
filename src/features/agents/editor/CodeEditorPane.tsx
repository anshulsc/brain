import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from 'react';
import { AlertCircle, AlertTriangle, FolderOpen, Loader2, RefreshCw, Sparkles, X } from 'lucide-react';

import {
  orchestrationBridge,
  type OrchDiffSnapshot,
  type OrchFileDiagnostic,
  type OrchWorkspaceFile,
} from '@/core/desktop/orchestrationBridge';
import { cx } from '@/core/utils/cx';
import {
  CodeMirrorEditor,
  type CodeMirrorEditorHandle,
} from './CodeMirrorEditor';
import { editorBufferKey, editorBuffers } from './editorBuffers';
import { EditorFindBar, EditorFooterBar, EditorGotoBar, EditorHeaderBar } from './EditorBars';
import {
  diagnosticCodeLabel,
  isTypeScriptDiagnosticSource,
  supportsLanguageIntelligence,
} from './editorLsp';
import {
  formatFileSize,
  MD_SPLIT_KEY,
  MD_THEME_KEY,
  MD_WIDTH_KEY,
  readStoredSplitRatio,
  readStoredTheme,
  readStoredWidth,
  type EditorSurfaceMode,
  type PreviewTheme,
  type PreviewWidth,
} from './editorPrefs';
import { MarkdownPreviewPane } from './MarkdownPreviewPane';
import {
  detectLanguage,
  extractMarkdownHeadings,
  markdownStats,
} from './syntaxHighlight';

interface Props {
  workspacePath: string;
  relPath: string;
  jumpLine?: number;
  jumpNonce?: number;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: () => void;
  onCursorChange?: (info: { line: number; col: number; language: string }) => void;
  onSaveAsNode?: (payload: { title: string; body: string; tags: string[] }) => void;
  onFixDiagnosticsWithAgent?: (prompt: string) => void;
  onNavigateToFile?: (target: { relPath: string; line: number; col: number }) => void;
}

export function CodeEditorPane({
  workspacePath,
  relPath,
  jumpLine,
  jumpNonce,
  onDirtyChange,
  onSaved,
  onCursorChange,
  onSaveAsNode,
  onFixDiagnosticsWithAgent,
  onNavigateToFile,
}: Props) {
  const [loaded, setLoaded] = useState<{
    key: string;
    file: OrchWorkspaceFile | null;
    error: string | null;
  }>({ key: '', file: null, error: null });
  const [mode, setMode] = useState<EditorSurfaceMode>('edit');
  const [wordWrap, setWordWrap] = useState(false);
  const [fontSize, setFontSize] = useState(12.5);
  const [showOutline, setShowOutline] = useState(true);
  const [previewWidth, setPreviewWidth] = useState<PreviewWidth>(readStoredWidth);
  const [previewTheme, setPreviewTheme] = useState<PreviewTheme>(readStoredTheme);
  const [splitRatio, setSplitRatio] = useState<number>(readStoredSplitRatio);
  const [draggingSplit, setDraggingSplit] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);
  const [copiedMd, setCopiedMd] = useState(false);
  const [fileDiff, setFileDiff] = useState<OrchDiffSnapshot | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [replaceText, setReplaceText] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [findIndex, setFindIndex] = useState(0);
  const [gotoOpen, setGotoOpen] = useState(false);
  const [gotoDraft, setGotoDraft] = useState('');
  const [diagState, setDiagState] = useState<{
    key: string;
    items: OrchFileDiagnostic[];
  }>({ key: '', items: [] });
  const [diagNonce, setDiagNonce] = useState(0);
  const [problemsOpen, setProblemsOpen] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);

  const editorRef = useRef<CodeMirrorEditorHandle>(null);
  const previewScrollRef = useRef<HTMLDivElement>(null);
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const splitDragCleanupRef = useRef<(() => void) | null>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const gotoInputRef = useRef<HTMLInputElement>(null);
  const savingRef = useRef(false);
  const savedFlashTimerRef = useRef<number | null>(null);

  const fileKey = editorBufferKey(workspacePath, relPath);
  editorBuffers.open(workspacePath, relPath);
  const subscribeBuffer = useCallback(
    (listener: () => void) => editorBuffers.subscribe(fileKey, listener),
    [fileKey],
  );
  const getBuffer = useCallback(() => editorBuffers.get(fileKey), [fileKey]);
  const buffer = useSyncExternalStore(subscribeBuffer, getBuffer, getBuffer);
  const langInfo = useMemo(() => detectLanguage(relPath), [relPath]);
  const loading = loaded.key !== fileKey;
  const file = loaded.key === fileKey ? loaded.file : null;
  const loadError = loaded.key === fileKey ? loaded.error : null;
  const isDirty = !loading && file !== null && !file.binary && !file.truncated && buffer.dirty;

  useEffect(() => () => {
    splitDragCleanupRef.current?.();
    if (savedFlashTimerRef.current !== null) window.clearTimeout(savedFlashTimerRef.current);
  }, []);

  const updatePreviewWidth = useCallback((next: PreviewWidth) => {
    setPreviewWidth(next);
    try { window.localStorage.setItem(MD_WIDTH_KEY, next); } catch { /* ignore */ }
  }, []);

  const updatePreviewTheme = useCallback((next: PreviewTheme) => {
    setPreviewTheme(next);
    try { window.localStorage.setItem(MD_THEME_KEY, next); } catch { /* ignore */ }
  }, []);

  const updateSplitRatio = useCallback((next: number) => {
    const clamped = Math.round(Math.min(80, Math.max(20, next)) * 10) / 10;
    setSplitRatio(clamped);
    try { window.localStorage.setItem(MD_SPLIT_KEY, String(clamped)); } catch { /* ignore */ }
  }, []);

  const startSplitDrag = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      splitDragCleanupRef.current?.();
      setDraggingSplit(true);
      const onMove = (ev: PointerEvent): void => {
        const box = splitContainerRef.current?.getBoundingClientRect();
        if (!box || box.width <= 0) return;
        updateSplitRatio(((ev.clientX - box.left) / box.width) * 100);
      };
      const cleanup = (): void => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        if (splitDragCleanupRef.current === cleanup) splitDragCleanupRef.current = null;
      };
      const onUp = (): void => {
        cleanup();
        setDraggingSplit(false);
      };
      splitDragCleanupRef.current = cleanup;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [updateSplitRatio],
  );

  const loadFile = useCallback(() => {
    let active = true;
    void orchestrationBridge()
      .readWorkspaceFile(workspacePath, relPath)
      .then((res) => {
        if (!active) return;
        setLoaded({ key: fileKey, file: res, error: res ? null : 'File not found.' });
        if (res) {
          editorBuffers.loadFromDisk(fileKey, { content: res.content, mtimeMs: res.mtimeMs });
          setSaveError(null);
        }
      })
      .catch((err: unknown) => {
        if (!active) return;
        setLoaded({ key: fileKey, file: null, error: err instanceof Error ? err.message : String(err) });
      });
    return () => { active = false; };
  }, [fileKey, relPath, workspacePath]);

  useEffect(() => loadFile(), [loadFile, retryNonce]);

  const onDirtyChangeRef = useRef(onDirtyChange);
  const lastDirtyRef = useRef<boolean | null>(null);
  useEffect(() => { onDirtyChangeRef.current = onDirtyChange; }, [onDirtyChange]);
  useEffect(() => {
    if (lastDirtyRef.current === isDirty) return;
    lastDirtyRef.current = isDirty;
    onDirtyChangeRef.current(isDirty);
  }, [isDirty]);

  // Diagnostics use tsserver for JS/TS and the generic language-server bridge when available.
  const diagKey = `${fileKey}::${String(diagNonce)}`;
  useEffect(() => {
    if (!supportsLanguageIntelligence(relPath)) return;
    let active = true;
    void orchestrationBridge()
      .getFileDiagnostics(workspacePath, relPath)
      .then((res) => {
        if (active) setDiagState({ key: diagKey, items: res.diagnostics });
      })
      .catch(() => {
        if (active) setDiagState({ key: diagKey, items: [] });
      });
    return () => { active = false; };
  }, [diagKey, relPath, workspacePath]);

  const diagnostics = useMemo(
    () => (diagState.key === diagKey ? diagState.items : []),
    [diagKey, diagState],
  );
  const diagnosticsLabel = diagnostics.every((item) => isTypeScriptDiagnosticSource(item.source))
    ? 'TypeScript'
    : 'LSP';
  const primaryDiagnosticSource = diagnostics[0]?.source ?? 'language server';

  useEffect(() => {
    if (mode !== 'changes') return;
    let active = true;
    void orchestrationBridge()
      .getWorkspaceDiff(workspacePath, relPath)
      .then((snap) => {
        if (active) {
          setFileDiff(snap);
          setLoadingDiff(false);
        }
      })
      .catch(() => {
        if (active) {
          setFileDiff(null);
          setLoadingDiff(false);
        }
      });
    return () => { active = false; };
  }, [mode, relPath, workspacePath]);

  const reportCursor = useCallback((info: { line: number; col: number; language: string }) => {
    onCursorChange?.(info);
  }, [onCursorChange]);

  const cursorPosition = useMemo(() => {
    const head = buffer.selection.main.head;
    const before = buffer.text.slice(0, head);
    const line = before.split('\n').length;
    const lineStart = before.lastIndexOf('\n') + 1;
    return { line, col: head - lineStart + 1 };
  }, [buffer.selection, buffer.text]);

  const jumpToLine = useCallback((targetLine: number) => {
    editorRef.current?.jumpToLine(targetLine);
  }, []);

  useEffect(() => {
    if (!jumpLine || loading) return;
    jumpToLine(jumpLine);
  }, [jumpLine, jumpNonce, loading, jumpToLine]);

  const saveFile = useCallback(
    async (forceOverwrite = false): Promise<void> => {
      const currentBuffer = editorBuffers.get(fileKey);
      if (!file || file.binary || file.truncated || savingRef.current) return;
      savingRef.current = true;
      setSaving(true);
      setSaveError(null);
      const submittedText = currentBuffer.text;
      try {
        const res = await orchestrationBridge().writeWorkspaceFile(
          workspacePath,
          relPath,
          submittedText,
          forceOverwrite ? undefined : currentBuffer.diskMtimeMs,
        );
        if (res.saved) {
          editorBuffers.markSaved(fileKey, submittedText, res.mtimeMs);
          setLoaded((current) => current.key === fileKey && current.file
            ? { ...current, file: { ...current.file, size: res.size, mtimeMs: res.mtimeMs } }
            : current);
          setSavedFlash(true);
          if (savedFlashTimerRef.current !== null) window.clearTimeout(savedFlashTimerRef.current);
          savedFlashTimerRef.current = window.setTimeout(() => {
            savedFlashTimerRef.current = null;
            setSavedFlash(false);
          }, 1400);
          setDiagNonce((n) => n + 1);
          onSaved();
        } else {
          editorBuffers.recordConflict(fileKey, {
            content: res.diskContent,
            mtimeMs: res.diskMtimeMs,
          });
        }
      } catch (err) {
        setSaveError(err instanceof Error ? err.message : String(err));
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    },
    [file, fileKey, onSaved, relPath, workspacePath],
  );

  const lines = useMemo(() => buffer.text.split('\n'), [buffer.text]);
  const mdHeadings = useMemo(
    () => (langInfo.isMarkdown ? extractMarkdownHeadings(buffer.text) : []),
    [buffer.text, langInfo.isMarkdown],
  );
  const mdStats = useMemo(
    () => (langInfo.isMarkdown ? markdownStats(buffer.text) : null),
    [buffer.text, langInfo.isMarkdown],
  );

  const findMatches = useMemo(() => {
    if (!findQuery) return [];
    const needle = caseSensitive ? findQuery : findQuery.toLowerCase();
    const haystack = caseSensitive ? buffer.text : buffer.text.toLowerCase();
    const offsets: number[] = [];
    let pos = 0;
    while (offsets.length < 500) {
      const idx = haystack.indexOf(needle, pos);
      if (idx === -1) break;
      offsets.push(idx);
      pos = idx + Math.max(1, needle.length);
    }
    return offsets;
  }, [buffer.text, caseSensitive, findQuery]);

  const jumpToMatch = useCallback((idx: number): void => {
    if (findMatches.length === 0) return;
    const safe = ((idx % findMatches.length) + findMatches.length) % findMatches.length;
    setFindIndex(safe);
    const offset = findMatches[safe];
    if (offset !== undefined) editorRef.current?.selectRange(offset, offset + findQuery.length);
  }, [findMatches, findQuery.length]);

  const handleReplaceOne = useCallback((): void => {
    if (findMatches.length === 0 || file?.truncated) return;
    const safe = ((findIndex % findMatches.length) + findMatches.length) % findMatches.length;
    const offset = findMatches[safe];
    if (offset === undefined) return;
    editorRef.current?.replaceRanges([{
      from: offset,
      to: offset + findQuery.length,
      text: replaceText,
    }]);
  }, [file?.truncated, findIndex, findMatches, findQuery.length, replaceText]);

  const handleReplaceAll = useCallback((): void => {
    if (!findQuery || findMatches.length === 0 || file?.truncated) return;
    editorRef.current?.replaceRanges(findMatches.map((offset) => ({
      from: offset,
      to: offset + findQuery.length,
      text: replaceText,
    })));
  }, [file?.truncated, findMatches, findQuery, replaceText]);

  const openFind = useCallback((replace: boolean) => {
    setFindOpen(true);
    if (replace) setReplaceOpen(true);
    window.requestAnimationFrame(() => { findInputRef.current?.focus(); });
  }, []);

  const openGoto = useCallback(() => {
    setGotoOpen(true);
    setGotoDraft(String(cursorPosition.line));
    window.requestAnimationFrame(() => { gotoInputRef.current?.select(); });
  }, [cursorPosition.line]);

  const segments = relPath.split('/').filter(Boolean);
  const pathBase = segments.at(-1) ?? relPath;
  const docTitle = mdHeadings.find((heading) => heading.level === 1)?.text
    ?? pathBase.replace(/\.(md|mdx|markdown)$/i, '');

  const editorCanvas = (
    <div className="relative flex min-h-0 flex-1 overflow-hidden bg-void">
      <CodeMirrorEditor
        ref={editorRef}
        buffer={buffer}
        relPath={relPath}
        langInfo={langInfo}
        fontSize={fontSize}
        wordWrap={wordWrap}
        readOnly={Boolean(file?.truncated)}
        diagnostics={diagnostics}
        findOpen={findOpen}
        findQuery={findQuery}
        replaceText={replaceText}
        caseSensitive={caseSensitive}
        onBufferStateChange={(state) => { editorBuffers.updateFromState(fileKey, state); }}
        onCursorChange={reportCursor}
        onSave={() => { void saveFile(false); }}
        onFind={openFind}
        onGoto={openGoto}
        onToggleWrap={() => { setWordWrap((value) => !value); }}
        onFindNext={() => { jumpToMatch(findIndex + 1); }}
        onFindPrevious={() => { jumpToMatch(findIndex - 1); }}
        onScroll={(ratio) => {
          if (mode !== 'split' || !previewScrollRef.current) return;
          const preview = previewScrollRef.current;
          preview.scrollTop = ratio * Math.max(0, preview.scrollHeight - preview.clientHeight);
        }}
        {...(onNavigateToFile ? { onNavigateToFile } : {})}
      />
    </div>
  );

  const previewNode = (
    <MarkdownPreviewPane
      draft={buffer.text}
      mode={mode}
      previewScrollRef={previewScrollRef}
      previewWidth={previewWidth}
      previewTheme={previewTheme}
      showOutline={showOutline}
      copiedMd={copiedMd}
      mdHeadings={mdHeadings}
      mdStats={mdStats}
      onWidthChange={updatePreviewWidth}
      onThemeChange={updatePreviewTheme}
      onToggleOutline={() => { setShowOutline((value) => !value); }}
      onCopyMarkdown={() => {
        void navigator.clipboard.writeText(buffer.text).then(() => {
          setCopiedMd(true);
          window.setTimeout(() => { setCopiedMd(false); }, 1300);
        }).catch(() => undefined);
      }}
      onSelectHeading={(slug, line) => {
        previewScrollRef.current?.querySelector(`[data-heading-id="${slug}"]`)?.scrollIntoView({
          behavior: 'smooth',
          block: 'start',
        });
        if (mode === 'split') jumpToLine(line);
      }}
    />
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-void">
      <EditorHeaderBar
        segments={segments}
        langInfo={langInfo}
        copiedPath={copiedPath}
        savedFlash={savedFlash}
        truncated={Boolean(file?.truncated)}
        mode={mode}
        findOpen={findOpen}
        gotoOpen={gotoOpen}
        wordWrap={wordWrap}
        isDirty={isDirty}
        saving={saving}
        canSaveAsNode={Boolean(onSaveAsNode && file && !file.binary)}
        onCopyRelPath={() => {
          void navigator.clipboard.writeText(relPath).then(() => {
            setCopiedPath(true);
            window.setTimeout(() => { setCopiedPath(false); }, 1300);
          }).catch(() => undefined);
        }}
        onSetMode={(next) => {
          if (next === 'changes') setLoadingDiff(true);
          setMode(next);
        }}
        onToggleFind={() => {
          if (findOpen) setFindOpen(false);
          else openFind(false);
        }}
        onToggleGoto={openGoto}
        onToggleWrap={() => { setWordWrap((value) => !value); }}
        onFontDelta={(delta) => { setFontSize((size) => Math.max(10.5, Math.min(17, size + delta))); }}
        {...(onSaveAsNode
          ? {
              onSaveAsNode: () => {
                onSaveAsNode({
                  title: docTitle,
                  body: langInfo.isMarkdown
                    ? buffer.text
                    : `Source: \`${relPath}\`\n\n\`\`\`${langInfo.id}\n${buffer.text.slice(0, 14_000)}\n\`\`\``,
                  tags: [langInfo.id, 'ide-file'],
                });
              },
            }
          : {})}
        onRevealPath={() => { void orchestrationBridge().revealPath(workspacePath, relPath); }}
        onSave={() => { void saveFile(false); }}
      />

      {buffer.conflict && (
        <div
          role="alert"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-warning/40 bg-warning/12 px-3 py-2 text-xs text-ink-hi"
        >
          <span className="inline-flex items-center gap-2">
            <AlertTriangle size={14} className="shrink-0 text-warning" aria-hidden />
            <span>This file changed on disk (likely edited by an agent).</span>
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                editorBuffers.reloadConflict(fileKey);
                setSaveError(null);
              }}
              className="rounded-xs border border-soft bg-base px-2 py-1 text-2xs text-ink-hi hover:bg-raised"
            >
              Reload from Disk
            </button>
            <button
              type="button"
              onClick={() => { void saveFile(true); }}
              className="rounded-xs bg-warning px-2 py-1 text-2xs font-medium text-void hover:opacity-90"
            >
              Overwrite Disk
            </button>
          </div>
        </div>
      )}

      {saveError && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between border-b border-negative/40 bg-negative/10 px-3 py-1.5 text-xs text-negative"
        >
          <span>{saveError}</span>
          <button type="button" onClick={() => { setSaveError(null); }}>
            <X size={12} aria-hidden />
          </button>
        </div>
      )}

      {gotoOpen && (mode === 'edit' || mode === 'split') && (
        <EditorGotoBar
          gotoInputRef={gotoInputRef}
          gotoDraft={gotoDraft}
          lineCount={lines.length}
          onChange={setGotoDraft}
          onJump={jumpToLine}
          onClose={() => { setGotoOpen(false); }}
        />
      )}

      {findOpen && (mode === 'edit' || mode === 'split') && (
        <EditorFindBar
          findInputRef={findInputRef}
          findQuery={findQuery}
          replaceText={replaceText}
          replaceOpen={replaceOpen}
          caseSensitive={caseSensitive}
          matchCount={findMatches.length}
          findIndex={findIndex}
          truncated={Boolean(file?.truncated)}
          onQueryChange={(value) => { setFindQuery(value); setFindIndex(0); }}
          onReplaceTextChange={setReplaceText}
          onToggleReplace={() => { setReplaceOpen((value) => !value); }}
          onToggleCase={() => { setCaseSensitive((value) => !value); }}
          onPrev={() => { jumpToMatch(findIndex - 1); }}
          onNext={() => { jumpToMatch(findIndex + 1); }}
          onReplaceOne={handleReplaceOne}
          onReplaceAll={handleReplaceAll}
          onClose={() => { setFindOpen(false); }}
        />
      )}

      {loading ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-xs text-ink-faint">
          <Loader2 size={14} className="animate-spin" aria-hidden /> Opening {pathBase}…
        </div>
      ) : loadError || !file ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
          <p className="text-xs text-negative">{loadError ?? 'Unable to open file.'}</p>
          <button
            type="button"
            onClick={() => { setRetryNonce((nonce) => nonce + 1); }}
            className="inline-flex items-center gap-1 rounded-xs border border-hair px-2.5 py-1 text-2xs text-ink-lo hover:bg-raised hover:text-ink-hi"
          >
            <RefreshCw size={11} aria-hidden /> Retry
          </button>
        </div>
      ) : file.binary ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
          <p className="text-xs text-ink-lo">
            Binary file ({formatFileSize(file.size)}) — text editor preview unavailable.
          </p>
          <button
            type="button"
            onClick={() => { void orchestrationBridge().revealPath(workspacePath, relPath); }}
            className="inline-flex items-center gap-1.5 rounded-sm border border-soft bg-raised px-3 py-1.5 text-xs text-ink-hi"
          >
            <FolderOpen size={13} aria-hidden /> Reveal in Finder
          </button>
        </div>
      ) : mode === 'preview' && langInfo.isMarkdown ? (
        previewNode
      ) : mode === 'split' && langInfo.isMarkdown ? (
        <div
          ref={splitContainerRef}
          style={{ '--md-split': `${String(splitRatio)}%` } as CSSProperties}
          className={cx(
            'flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row',
            draggingSplit && 'cursor-col-resize select-none',
          )}
        >
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden lg:w-(--md-split) lg:flex-none">
            {editorCanvas}
          </div>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize editor and Markdown preview"
            tabIndex={0}
            title="Drag to resize editor & preview width (double-click to reset 50/50)"
            onPointerDown={startSplitDrag}
            onDoubleClick={() => { updateSplitRatio(50); }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowLeft') { event.preventDefault(); updateSplitRatio(splitRatio - 4); }
              else if (event.key === 'ArrowRight') { event.preventDefault(); updateSplitRatio(splitRatio + 4); }
            }}
            className={cx(
              'group hidden w-1.5 shrink-0 cursor-col-resize items-center justify-center border-x border-hair/70 bg-base transition-colors hover:bg-accent/20 lg:flex',
              draggingSplit && 'bg-accent/30',
            )}
          >
            <span
              aria-hidden
              className={cx('h-8 w-0.5 rounded-full bg-soft transition-colors group-hover:bg-accent', draggingSplit && 'bg-accent')}
            />
          </div>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden border-t border-hair lg:border-t-0">
            {previewNode}
          </div>
        </div>
      ) : mode === 'changes' ? (
        <div className="min-h-0 flex-1 overflow-auto p-4">
          {loadingDiff ? (
            <div className="flex items-center gap-2 text-xs text-ink-faint">
              <Loader2 size={13} className="animate-spin" aria-hidden /> Loading git diff…
            </div>
          ) : fileDiff?.diff ? (
            <pre className="rounded-sm border border-hair bg-inset p-3 font-mono text-xs leading-5">
              {fileDiff.diff.split('\n').map((line, index) => (
                <span
                  key={index}
                  className={cx(
                    'block px-1.5',
                    line.startsWith('+') && !line.startsWith('+++')
                      ? 'bg-positive/12 text-positive'
                      : line.startsWith('-') && !line.startsWith('---')
                        ? 'bg-negative/12 text-negative'
                        : line.startsWith('@@')
                          ? 'bg-accent/12 text-accent'
                          : 'text-ink-lo',
                  )}
                >
                  {line || ' '}
                </span>
              ))}
            </pre>
          ) : (
            <p className="text-xs text-ink-faint">No uncommitted git changes for {relPath}.</p>
          )}
        </div>
      ) : (
        editorCanvas
      )}

      {diagnostics.length > 0 && (
        <div className="shrink-0 border-t border-hair bg-base text-xs">
          <div className="flex items-center justify-between gap-2 px-3 py-1">
            <button
              type="button"
              onClick={() => { setProblemsOpen((value) => !value); }}
              className="inline-flex items-center gap-1.5 font-mono text-[11px] text-negative hover:underline"
            >
              <AlertCircle size={12} aria-hidden />
              <span>
                {String(diagnostics.length)} {diagnosticsLabel} {diagnostics.length === 1 ? 'problem' : 'problems'}
              </span>
            </button>
            {onFixDiagnosticsWithAgent && (
              <button
                type="button"
                onClick={() => {
                  const list = diagnostics
                    .slice(0, 12)
                    .map((item) => `- \`${item.file}:${String(item.line)}:${String(item.col)}\` [${diagnosticCodeLabel(item.code, item.source)}]: ${item.message}`)
                    .join('\n');
                  onFixDiagnosticsWithAgent(
                    `Fix these diagnostics reported by ${primaryDiagnosticSource} in \`${relPath}\`:\n\n${list}`,
                  );
                }}
                className="inline-flex items-center gap-1 rounded-xs bg-accent/15 px-2 py-0.5 text-[10.5px] font-medium text-accent hover:bg-accent/25"
              >
                <Sparkles size={10} aria-hidden /> Fix with Agent
              </button>
            )}
          </div>
          {problemsOpen && (
            <ul className="max-h-36 overflow-y-auto border-t border-hair/70 bg-inset px-2 py-1 font-mono text-[11px]">
              {diagnostics.slice(0, 20).map((item, index) => (
                <li key={`${String(item.line)}-${String(item.col)}-${String(item.code)}-${String(index)}`}>
                  <button
                    type="button"
                    onClick={() => { jumpToLine(item.line); }}
                    className="flex w-full items-start gap-2 rounded-xs px-1.5 py-0.5 text-left hover:bg-raised"
                  >
                    <span className={cx('shrink-0', item.severity === 'error' ? 'text-negative' : 'text-warning')}>
                      Ln {String(item.line)}:{String(item.col)}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-ink-hi">{item.message}</span>
                    <span className="shrink-0 text-[10px] text-ink-faint">{diagnosticCodeLabel(item.code, item.source)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {file && !file.binary && (
        <EditorFooterBar
          cursorLine={cursorPosition.line}
          cursorCol={cursorPosition.col}
          lineCount={lines.length}
          fileSize={file.size}
          langInfo={langInfo}
        />
      )}
    </div>
  );
}
