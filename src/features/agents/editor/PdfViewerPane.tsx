import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignLeft,
  BookmarkPlus,
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  Eye,
  FileText,
  FolderOpen,
  ListTree,
  Loader2,
  Maximize2,
  Minus,
  Moon,
  Plus,
  RefreshCw,
  Sun,
} from 'lucide-react';

import {
  orchestrationBridge,
  type OrchPdfInfo,
  type OrchPdfPageRender,
} from '@/core/desktop/orchestrationBridge';
import { cx } from '@/core/utils/cx';

type PdfThemeFilter = 'paper' | 'sepia' | 'night';

const PDF_THEME_KEY = 'brain.ide.pdfTheme.v1';

function readStoredPdfTheme(): PdfThemeFilter {
  try {
    const raw = window.localStorage.getItem(PDF_THEME_KEY);
    if (raw === 'paper' || raw === 'sepia' || raw === 'night') return raw;
  } catch { /* ignore */ }
  return 'paper';
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${String(bytes)} B`;
}

interface Props {
  workspacePath: string;
  relPath: string;
  onSaveAsNode?: (payload: { title: string; body: string; tags: string[] }) => void;
}

/**
 * Native macOS PDFKit PDF viewer rendered right inside an IDE editor tab.
 * Supports crisp Retina page rendering, a six-page cache + next-page prefetch,
 * zoom & fit-width, embedded PDF outline bookmarks, Paper/Sepia/Night reading modes,
 * selectable Text View, and one-click Save as Brain Node.
 */
export function PdfViewerPane({ workspacePath, relPath, onSaveAsNode }: Props) {
  const [infoState, setInfoState] = useState<{
    key: string;
    info: OrchPdfInfo | null;
    error: string | null;
  }>({ key: '', info: null, error: null });
  const [pageIndex, setPageIndex] = useState(0);
  const [pageInput, setPageInput] = useState('1');
  const [zoomPct, setZoomPct] = useState(100);
  const [fitWidth, setFitWidth] = useState(true);
  const [viewMode, setViewMode] = useState<'render' | 'text'>('render');
  const [pdfTheme, setPdfTheme] = useState<PdfThemeFilter>(readStoredPdfTheme);
  const [showOutline, setShowOutline] = useState(true);
  const [renderState, setRenderState] = useState<{
    key: string;
    render: OrchPdfPageRender | null;
    error: string | null;
  }>({ key: '', render: null, error: null });
  const [copiedText, setCopiedText] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);

  const pageCacheRef = useRef<Map<string, OrchPdfPageRender>>(new Map());
  const inFlightRef = useRef<Map<string, Promise<OrchPdfPageRender | null>>>(new Map());
  const generationRef = useRef(0);
  const copiedTimerRef = useRef<number | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const docKey = `${workspacePath}::${relPath}`;
  const loadingInfo = infoState.key !== docKey;
  const info = infoState.key === docKey ? infoState.info : null;
  const infoError = infoState.key === docKey ? infoState.error : null;

  const fileName = useMemo(() => relPath.split('/').at(-1) ?? relPath, [relPath]);
  const docTitle = info?.title ?? fileName.replace(/\.pdf$/i, '');

  const loadInfo = useCallback(() => {
    let active = true;
    pageCacheRef.current.clear();
    void orchestrationBridge()
      .readPdfInfo(workspacePath, relPath)
      .then((res) => {
        if (!active) return;
        setInfoState({
          key: docKey,
          info: res,
          error: res ? null : 'Could not open PDF document.',
        });
      })
      .catch((err: unknown) => {
        if (!active) return;
        setInfoState({
          key: docKey,
          info: null,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    return () => { active = false; };
  }, [docKey, relPath, workspacePath]);

  useEffect(() => {
    generationRef.current += 1;
    pageCacheRef.current.clear();
    inFlightRef.current.clear();
  }, [docKey]);

  useEffect(() => loadInfo(), [loadInfo, retryNonce]);

  useEffect(() => () => {
    generationRef.current += 1;
    pageCacheRef.current.clear();
    inFlightRef.current.clear();
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
  }, []);

  const renderScale = zoomPct >= 150 ? 2.5 : zoomPct <= 80 ? 1.5 : 2;
  const clampedPage = info && info.pageCount > 0
    ? Math.max(0, Math.min(info.pageCount - 1, pageIndex))
    : 0;
  const activeRenderKey = info && info.pageCount > 0
    ? `${docKey}::${String(clampedPage)}@${String(renderScale)}`
    : '';
  const rendering = Boolean(activeRenderKey) && renderState.key !== activeRenderKey;
  const pageRender = renderState.render;
  const renderError = renderState.key === activeRenderKey ? renderState.error : null;

  const renderAndCache = useCallback((page: number, key: string) => {
    const cached = pageCacheRef.current.get(key);
    if (cached) return Promise.resolve(cached);
    const inFlight = inFlightRef.current.get(key);
    if (inFlight) return inFlight;
    const generation = generationRef.current;
    const request = orchestrationBridge()
      .renderPdfPage(workspacePath, relPath, page, renderScale)
      .then((rendered) => {
        if (rendered && generationRef.current === generation) {
          while (pageCacheRef.current.size >= 6) {
            const firstKey = pageCacheRef.current.keys().next().value;
            if (firstKey === undefined) break;
            pageCacheRef.current.delete(firstKey);
          }
          pageCacheRef.current.set(key, rendered);
        }
        return rendered;
      })
      .finally(() => {
        if (inFlightRef.current.get(key) === request) inFlightRef.current.delete(key);
      });
    inFlightRef.current.set(key, request);
    return request;
  }, [relPath, renderScale, workspacePath]);

  // Render active page and prefetch its successor through the same bounded request cache.
  useEffect(() => {
    if (!info || info.pageCount <= 0 || !activeRenderKey) return;
    let active = true;
    const cached = pageCacheRef.current.get(activeRenderKey);

    const prefetchNext = (): void => {
      const nextIdx = clampedPage + 1;
      if (nextIdx >= info.pageCount) return;
      const nextKey = `${docKey}::${String(nextIdx)}@${String(renderScale)}`;
      void renderAndCache(nextIdx, nextKey).catch(() => undefined);
    };

    if (cached) {
      void Promise.resolve().then(() => {
        if (active) setRenderState({ key: activeRenderKey, render: cached, error: null });
      });
      prefetchNext();
      return () => { active = false; };
    }

    void renderAndCache(clampedPage, activeRenderKey)
      .then((rendered) => {
        if (!active) return;
        if (rendered) {
          setRenderState({ key: activeRenderKey, render: rendered, error: null });
          prefetchNext();
        } else {
          setRenderState({
            key: activeRenderKey,
            render: null,
            error: 'Could not render this PDF page.',
          });
        }
      })
      .catch((err: unknown) => {
        if (!active) return;
        setRenderState({
          key: activeRenderKey,
          render: null,
          error: err instanceof Error ? err.message : String(err),
        });
      });

    return () => { active = false; };
  }, [activeRenderKey, clampedPage, docKey, info, relPath, renderAndCache, renderScale, retryNonce]);

  const goToPage = useCallback(
    (nextIndex: number) => {
      if (!info || info.pageCount <= 0) return;
      const clamped = Math.max(0, Math.min(info.pageCount - 1, nextIndex));
      setPageIndex(clamped);
      setPageInput(String(clamped + 1));
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
    },
    [info],
  );

  const onViewerKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
    ) return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown') {
      if (info && pageIndex < info.pageCount - 1) {
        e.preventDefault();
        goToPage(pageIndex + 1);
      }
    } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      if (info && pageIndex > 0) {
        e.preventDefault();
        goToPage(pageIndex - 1);
      }
    }
  };

  const updatePdfTheme = (next: PdfThemeFilter): void => {
    setPdfTheme(next);
    try { window.localStorage.setItem(PDF_THEME_KEY, next); } catch { /* ignore */ }
  };

  const copyPageText = (): void => {
    if (!pageRender?.text) return;
    void navigator.clipboard.writeText(pageRender.text).then(() => {
      setCopiedText(true);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null;
        setCopiedText(false);
      }, 1400);
    }).catch(() => undefined);
  };

  const imageFilterClass =
    pdfTheme === 'night'
      ? 'invert-[.88] hue-rotate-180 contrast-95'
      : pdfTheme === 'sepia'
        ? 'sepia-[.24] brightness-95'
        : '';

  return (
    <div tabIndex={0} onKeyDown={onViewerKeyDown} className="flex min-h-0 min-w-0 flex-1 flex-col bg-void">
      {/* PDF Viewer Pro Toolbar */}
      <div className="flex h-9 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-hair bg-base/85 px-3">
        <div className="flex min-w-0 items-center gap-2">
          <FileText size={13} className="shrink-0 text-negative" aria-hidden />
          <span className="truncate font-mono text-2xs font-medium text-ink-hi" title={relPath}>
            {fileName}
          </span>
          {info && (
            <span className="hidden shrink-0 font-mono text-[10px] text-ink-faint sm:inline tnum">
              {String(info.pageCount)} {info.pageCount === 1 ? 'page' : 'pages'} · {formatSize(info.size)}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {/* Page Navigation */}
          {info && info.pageCount > 0 && (
            <div className="flex items-center gap-0.5 rounded-xs border border-hair bg-inset px-1 py-0.5 font-mono text-[11px] tnum">
              <button
                type="button"
                title="Previous page (←)"
                aria-label="Previous page"
                disabled={pageIndex <= 0}
                onClick={() => { goToPage(pageIndex - 1); }}
                className="grid size-5 place-items-center rounded-xs text-ink-lo hover:bg-raised hover:text-ink-hi disabled:opacity-35"
              >
                <ChevronLeft size={12} aria-hidden />
              </button>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const parsed = Number.parseInt(pageInput, 10);
                  if (Number.isFinite(parsed)) goToPage(parsed - 1);
                  else setPageInput(String(pageIndex + 1));
                }}
                className="flex items-center gap-1 px-1"
              >
                <input
                  type="text"
                  inputMode="numeric"
                  aria-label="Page number"
                  value={pageInput}
                  onChange={(e) => { setPageInput(e.target.value); }}
                  onBlur={() => {
                    const parsed = Number.parseInt(pageInput, 10);
                    if (Number.isFinite(parsed)) goToPage(parsed - 1);
                    else setPageInput(String(pageIndex + 1));
                  }}
                  className="w-8 rounded-xs bg-base px-1 text-center text-[11px] text-ink-hi focus:outline-none"
                />
                <span className="text-ink-faint">/ {String(info.pageCount)}</span>
              </form>
              <button
                type="button"
                title="Next page (→)"
                aria-label="Next page"
                disabled={pageIndex >= info.pageCount - 1}
                onClick={() => { goToPage(pageIndex + 1); }}
                className="grid size-5 place-items-center rounded-xs text-ink-lo hover:bg-raised hover:text-ink-hi disabled:opacity-35"
              >
                <ChevronRight size={12} aria-hidden />
              </button>
            </div>
          )}

          {/* Zoom & Fit Width */}
          <div className="hidden items-center rounded-xs border border-hair bg-inset p-0.5 font-mono text-[10px] sm:flex tnum">
            <button
              type="button"
              title="Zoom out"
              aria-label="Zoom out"
              onClick={() => {
                setFitWidth(false);
                setZoomPct((z) => Math.max(60, z - 20));
              }}
              className="grid size-5 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi"
            >
              <Minus size={10} aria-hidden />
            </button>
            <button
              type="button"
              title="Toggle Fit Width / 100%"
              onClick={() => {
                setFitWidth((v) => !v);
                setZoomPct(100);
              }}
              className={cx(
                'inline-flex h-5 items-center gap-1 rounded-xs px-1.5 transition-colors',
                fitWidth ? 'bg-raised text-ink-hi' : 'text-ink-lo hover:text-ink-hi',
              )}
            >
              <Maximize2 size={9} aria-hidden />
              <span>{fitWidth ? 'Fit' : `${String(zoomPct)}%`}</span>
            </button>
            <button
              type="button"
              title="Zoom in"
              aria-label="Zoom in"
              onClick={() => {
                setFitWidth(false);
                setZoomPct((z) => Math.min(220, z + 20));
              }}
              className="grid size-5 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi"
            >
              <Plus size={10} aria-hidden />
            </button>
          </div>

          {/* Page View vs Extracted Text View */}
          <div className="flex items-center rounded-xs border border-hair bg-inset p-0.5">
            <button
              type="button"
              title="Rendered PDF page"
              onClick={() => { setViewMode('render'); }}
              className={cx(
                'inline-flex h-5 items-center gap-1 rounded-xs px-1.5 text-[10px] transition-colors',
                viewMode === 'render' ? 'bg-raised text-ink-hi' : 'text-ink-faint hover:text-ink-hi',
              )}
            >
              <Eye size={10} aria-hidden /> Page
            </button>
            <button
              type="button"
              title="Selectable extracted page text"
              onClick={() => { setViewMode('text'); }}
              className={cx(
                'inline-flex h-5 items-center gap-1 rounded-xs px-1.5 text-[10px] transition-colors',
                viewMode === 'text' ? 'bg-raised text-ink-hi' : 'text-ink-faint hover:text-ink-hi',
              )}
            >
              <AlignLeft size={10} aria-hidden /> Text
            </button>
          </div>

          {/* Reading Filter: Paper | Sepia | Night */}
          {viewMode === 'render' && (
            <div
              role="group"
              aria-label="PDF reading mode"
              className="hidden items-center rounded-xs border border-hair bg-inset p-0.5 md:flex"
            >
              {(
                [
                  ['paper', 'Light paper', Sun],
                  ['sepia', 'Warm sepia', BookOpen],
                  ['night', 'Night invert', Moon],
                ] as const
              ).map(([id, label, Icon]) => (
                <button
                  key={id}
                  type="button"
                  title={label}
                  aria-label={label}
                  aria-pressed={pdfTheme === id}
                  onClick={() => { updatePdfTheme(id); }}
                  className={cx(
                    'grid size-5 place-items-center rounded-xs transition-colors',
                    pdfTheme === id ? 'bg-raised text-ink-hi' : 'text-ink-faint hover:text-ink-hi',
                  )}
                >
                  <Icon size={10} aria-hidden />
                </button>
              ))}
            </div>
          )}

          {info && info.outline.length > 0 && (
            <button
              type="button"
              title="Toggle PDF outline"
              onClick={() => { setShowOutline((v) => !v); }}
              className={cx(
                'grid size-6 place-items-center rounded-xs transition-colors',
                showOutline ? 'bg-raised text-ink-hi' : 'text-ink-faint hover:bg-raised hover:text-ink-hi',
              )}
            >
              <ListTree size={12} aria-hidden />
            </button>
          )}

          {onSaveAsNode && info && (
            <button
              type="button"
              title="Save PDF note as Brain Node"
              aria-label="Save PDF as Brain Node"
              onClick={() => {
                const snippet = pageRender?.text
                  ? `\n\n## Page ${String(pageIndex + 1)} Excerpt\n\n${pageRender.text.slice(0, 6000)}`
                  : '';
                const authorLine = info.author ? `\n- **Author:** ${info.author}` : '';
                onSaveAsNode({
                  title: docTitle,
                  body: `## PDF Document\n\n- **File:** \`${relPath}\`${authorLine}\n- **Pages:** ${String(info.pageCount)}${snippet}`,
                  tags: ['pdf', 'paper'],
                });
              }}
              className="grid size-6 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-accent"
            >
              <BookmarkPlus size={12} aria-hidden />
            </button>
          )}

          <button
            type="button"
            title="Open in macOS Preview"
            aria-label="Open in Preview"
            onClick={() => { void orchestrationBridge().openExternalPath(workspacePath, relPath); }}
            className="grid size-6 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi"
          >
            <ExternalLink size={12} aria-hidden />
          </button>

          <button
            type="button"
            title="Reveal in Finder"
            aria-label="Reveal in Finder"
            onClick={() => { void orchestrationBridge().revealPath(workspacePath, relPath); }}
            className="grid size-6 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi"
          >
            <FolderOpen size={12} aria-hidden />
          </button>
        </div>
      </div>

      {/* Main PDF Surface + Optional Outline Rail */}
      {loadingInfo ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-xs text-ink-faint">
          <Loader2 size={14} className="animate-spin" aria-hidden /> Opening {fileName}…
        </div>
      ) : infoError || !info ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
          <p className="text-xs text-negative">{infoError ?? 'Unable to open PDF.'}</p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => { setRetryNonce((nonce) => nonce + 1); }}
              className="inline-flex items-center gap-1 rounded-xs border border-hair px-2.5 py-1 text-2xs text-ink-lo hover:bg-raised hover:text-ink-hi"
            >
              <RefreshCw size={11} aria-hidden /> Retry
            </button>
            <button
              type="button"
              onClick={() => { void orchestrationBridge().openExternalPath(workspacePath, relPath); }}
              className="inline-flex items-center gap-1 rounded-xs border border-soft bg-raised px-2.5 py-1 text-2xs text-ink-hi"
            >
              <ExternalLink size={11} aria-hidden /> Open in Preview
            </button>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {showOutline && info.outline.length > 0 && (
            <aside
              aria-label="PDF table of contents"
              className="hidden w-56 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-hair bg-base/75 p-2.5 lg:flex"
            >
              <span className="mb-1 px-1 text-[10px] font-medium uppercase tracking-wider text-ink-faint">
                Contents ({String(info.outline.length)})
              </span>
              {info.outline.map((item, i) => (
                <button
                  key={`${String(item.pageIndex)}-${String(i)}`}
                  type="button"
                  onClick={() => { goToPage(item.pageIndex); }}
                  style={{ paddingLeft: `${String(item.level * 10 + 6)}px` }}
                  className={cx(
                    'flex items-center justify-between gap-2 rounded-xs py-1 pr-1.5 text-left text-2xs transition-colors',
                    item.pageIndex === pageIndex
                      ? 'bg-raised font-medium text-ink-hi'
                      : 'text-ink-lo hover:bg-raised/60 hover:text-ink-hi',
                  )}
                >
                  <span className="min-w-0 flex-1 truncate">{item.title}</span>
                  <span className="shrink-0 font-mono text-[10px] text-ink-faint tnum">
                    {String(item.pageIndex + 1)}
                  </span>
                </button>
              ))}
            </aside>
          )}

          <div
            ref={scrollRef}
            className="min-h-0 flex-1 overflow-auto bg-inset/50 px-6 py-6"
          >
            {viewMode === 'text' ? (
              <div className="mx-auto flex max-w-4xl flex-col gap-3">
                <div className="flex items-center justify-between border-b border-hair pb-2">
                  <span className="font-mono text-2xs text-ink-lo">
                    Extracted text · Page {String(pageIndex + 1)} of {String(info.pageCount)}
                  </span>
                  {pageRender?.text && (
                    <button
                      type="button"
                      onClick={copyPageText}
                      className="inline-flex items-center gap-1 rounded-xs border border-hair bg-base px-2 py-0.5 text-2xs text-ink-lo hover:text-ink-hi"
                    >
                      {copiedText ? <Check size={11} className="text-positive" aria-hidden /> : <Copy size={11} aria-hidden />}
                      {copiedText ? 'Copied' : 'Copy page text'}
                    </button>
                  )}
                </div>
                {rendering ? (
                  <div className="flex items-center gap-2 py-8 text-xs text-ink-faint">
                    <Loader2 size={13} className="animate-spin" aria-hidden /> Extracting text…
                  </div>
                ) : pageRender?.text ? (
                  <pre className="whitespace-pre-wrap break-words rounded-sm border border-hair bg-base p-4 font-sans text-sm leading-relaxed text-ink">
                    {pageRender.text}
                  </pre>
                ) : (
                  <p className="py-8 text-xs text-ink-faint">
                    No selectable text found on page {String(pageIndex + 1)} (likely a scanned image page).
                  </p>
                )}
              </div>
            ) : (
              <div className="flex min-h-full flex-col items-center justify-start gap-4">
                {renderError ? (
                  <p className="py-12 text-xs text-negative">{renderError}</p>
                ) : pageRender ? (
                  <div
                    className={cx(
                      'relative overflow-hidden rounded-sm border border-hair/80 bg-white shadow-(--shadow-overlay) transition-opacity',
                      rendering && 'opacity-70',
                    )}
                    style={
                      fitWidth
                        ? { width: 'min(100%, 960px)' }
                        : { width: `${String(Math.round((pageRender.width / renderScale) * (zoomPct / 100)))}px`, maxWidth: 'none' }
                    }
                  >
                    <img
                      src={`data:${pageRender.mimeType};base64,${pageRender.imageBase64}`}
                      alt={`${docTitle} — Page ${String(pageIndex + 1)}`}
                      draggable={false}
                      className={cx('block h-auto w-full select-none', imageFilterClass)}
                    />
                    {rendering && (
                      <div className="absolute right-3 top-3 inline-flex items-center gap-1.5 rounded-full bg-void/80 px-2.5 py-1 text-[10px] text-ink-hi">
                        <Loader2 size={10} className="animate-spin" aria-hidden /> Rendering…
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex items-center gap-2 py-20 text-xs text-ink-faint">
                    <Loader2 size={14} className="animate-spin" aria-hidden />
                    Rendering page {String(pageIndex + 1)}…
                  </div>
                )}

                {/* Bottom Quick Page Nav */}
                {info.pageCount > 1 && (
                  <div className="flex items-center gap-2 pb-4 font-mono text-2xs text-ink-faint">
                    <button
                      type="button"
                      disabled={pageIndex <= 0}
                      onClick={() => { goToPage(pageIndex - 1); }}
                      className="inline-flex items-center gap-1 rounded-xs border border-hair bg-base px-2.5 py-1 text-ink-lo hover:bg-raised hover:text-ink-hi disabled:opacity-35"
                    >
                      <ChevronLeft size={11} aria-hidden /> Prev
                    </button>
                    <span className="tnum">
                      Page {String(pageIndex + 1)} of {String(info.pageCount)}
                    </span>
                    <button
                      type="button"
                      disabled={pageIndex >= info.pageCount - 1}
                      onClick={() => { goToPage(pageIndex + 1); }}
                      className="inline-flex items-center gap-1 rounded-xs border border-hair bg-base px-2.5 py-1 text-ink-lo hover:bg-raised hover:text-ink-hi disabled:opacity-35"
                    >
                      Next <ChevronRight size={11} aria-hidden />
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* PDF Footer Strip */}
      <div className="flex h-6 shrink-0 items-center justify-between gap-3 border-t border-hair bg-base/65 px-3 font-mono text-[10px] text-ink-faint select-none tnum">
        <span className="truncate">
          {docTitle}
          {info?.author ? ` · ${info.author}` : ''}
        </span>
        <span>PDFKit Native · ←/→ Page</span>
      </div>
    </div>
  );
}
