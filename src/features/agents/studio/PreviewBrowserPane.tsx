import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  Crosshair,
  ExternalLink,
  Globe,
  Loader2,
  RotateCw,
  Send,
  X,
} from 'lucide-react';

import {
  orchestrationBridge,
  type OrchPreviewAction,
  type OrchPreviewBounds,
  type OrchPreviewElementPick,
  type OrchPreviewState,
  type OrchWorkspacePort,
} from '@/core/desktop/orchestrationBridge';
import { cx } from '@/core/utils/cx';
import { normalizePreviewBounds, samePreviewBounds } from './previewGeometry';
import { PreviewHibernationBadge } from './PreviewHibernationBadge';

function formatPickedElementPrompt(pick: OrchPreviewElementPick): string {
  const styles = Object.entries(pick.computedStyles)
    .filter(([, v]) => v && v !== '0px' && v !== 'normal' && v !== 'none')
    .map(([k, v]) => `${k}: ${v}`)
    .join('; ');
  return [
    `Inspect & update this DOM element captured in Design Mode (${pick.url}):`,
    `- Selector: \`${pick.selector}\``,
    pick.reactComponentHint ? `- React component: \`<${pick.reactComponentHint} />\`` : '',
    `- Dimensions: ${String(pick.rect.width)}×${String(pick.rect.height)}`,
    styles ? `- Computed CSS: ${styles}` : '',
    pick.textSnippet ? `- Text: "${pick.textSnippet}"` : '',
    '```html',
    pick.outerHTML.slice(0, 1_200),
    '```',
  ]
    .filter(Boolean)
    .join('\n');
}

interface Props {
  tabId: string;
  initialUrl: string;
  workspacePath: string | null;
  ports: readonly OrchWorkspacePort[];
  /** Temporarily hide native WebContentsView whenever modals/dialogs sit above the pane. */
  overlayHidden: boolean;
  onUrlChange?: (tabId: string, url: string) => void;
  onSendToAgent: (prompt: string) => void;
}

export function PreviewBrowserPane({
  tabId,
  initialUrl,
  workspacePath,
  ports,
  overlayHidden,
  onUrlChange,
  onSendToAgent,
}: Props) {
  const [urlDraft, setUrlDraft] = useState(initialUrl);
  const [previewState, setPreviewState] = useState<OrchPreviewState>({
    open: false,
    url: initialUrl,
    title: '',
    loading: false,
    canGoBack: false,
    canGoForward: false,
    designMode: false,
    hibernated: false,
  });
  const [picked, setPicked] = useState<OrchPreviewElementPick | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  const onUrlChangeRef = useRef(onUrlChange);
  const boundsFrameRef = useRef(0);
  const lastBoundsRef = useRef<OrchPreviewBounds | null>(null);

  const measureBounds = useCallback(() => {
    const el = hostRef.current;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width < 20 || r.height < 20) return null;
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  }, []);

  const openUrl = useCallback(
    (target: string) => {
      const bounds = measureBounds();
      if (!bounds) return;
      setError(null);
      void orchestrationBridge()
        .previewOpen({ tabId, url: target, bounds })
        .then((next) => {
          if (!mountedRef.current) return;
          setPreviewState(next);
          if (next.url) {
            setUrlDraft(next.url);
            onUrlChangeRef.current?.(tabId, next.url);
          }
          if (next.error) setError(next.error);
        })
        .catch((err: unknown) => {
          if (mountedRef.current) setError(err instanceof Error ? err.message : String(err));
        });
    },
    [measureBounds, tabId],
  );

  useEffect(() => {
    onUrlChangeRef.current = onUrlChange;
  }, [onUrlChange]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Subscribe to native WebContentsView state & Design Mode element picks.
  useEffect(() => {
    return orchestrationBridge().onEvent((event) => {
      if (event.kind === 'preview-state') {
        if (event.tabId !== tabId) return;
        setPreviewState(event.state);
        if (event.state.url) setUrlDraft(event.state.url);
        if (event.state.error) setError(event.state.error);
      } else if (event.kind === 'preview-element-picked') {
        if (event.tabId !== tabId) return;
        setPicked(event.element);
      }
    });
  }, [tabId]);

  // Open initial localhost URL once mounted & clean up WebContentsView on unmount.
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      openUrl(initialUrl);
    });
    return () => {
      window.cancelAnimationFrame(frame);
      void orchestrationBridge().previewAction(tabId, { kind: 'close' }).catch(() => undefined);
    };
  }, [initialUrl, openUrl, tabId]);

  // Keep native WebContentsView geometry aligned with host slot and hidden during modal overlays.
  useEffect(() => {
    const sync = (): void => {
      if (boundsFrameRef.current) return;
      boundsFrameRef.current = window.requestAnimationFrame(() => {
        boundsFrameRef.current = 0;
        const measured = overlayHidden ? null : measureBounds();
        const bounds = normalizePreviewBounds(measured);
        if (samePreviewBounds(lastBoundsRef.current, bounds)) return;
        lastBoundsRef.current = bounds;
        void orchestrationBridge().previewBounds(tabId, bounds).catch(() => undefined);
      });
    };
    sync();
    const el = hostRef.current;
    if (!el) return;
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    window.addEventListener('resize', sync);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', sync);
      if (boundsFrameRef.current) window.cancelAnimationFrame(boundsFrameRef.current);
      boundsFrameRef.current = 0;
    };
  }, [measureBounds, overlayHidden, tabId]);

  const runPreviewAction = (action: OrchPreviewAction): void => {
    setError(null);
    void orchestrationBridge()
      .previewAction(tabId, action)
      .then((next) => {
        setPreviewState(next);
        if (next.error) setError(next.error);
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : String(err));
      });
  };

  const sendPromptWithAttachment = async (prompt: string, dataUrl?: string): Promise<boolean> => {
    if (!workspacePath || !dataUrl) {
      setError('No workspace or screenshot is available to attach.');
      return false;
    }
    try {
      const attachment = await orchestrationBridge().savePreviewAttachment(workspacePath, dataUrl);
      onSendToAgent(`${prompt}\n\n${attachment.chip}`);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-void">
      {/* Browser Navigation + Design Mode Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-hair bg-base px-2.5 py-1.5">
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            disabled={!previewState.canGoBack}
            aria-label="Preview back"
            onClick={() => { runPreviewAction({ kind: 'back' }); }}
            className="grid size-6 place-items-center rounded-xs text-ink-lo hover:bg-raised hover:text-ink-hi disabled:opacity-35"
          >
            <ArrowLeft size={12} aria-hidden />
          </button>
          <button
            type="button"
            disabled={!previewState.canGoForward}
            aria-label="Preview forward"
            onClick={() => { runPreviewAction({ kind: 'forward' }); }}
            className="grid size-6 place-items-center rounded-xs text-ink-lo hover:bg-raised hover:text-ink-hi disabled:opacity-35"
          >
            <ArrowRight size={12} aria-hidden />
          </button>
          <button
            type="button"
            aria-label="Reload preview"
            onClick={() => { runPreviewAction({ kind: 'reload' }); }}
            className="grid size-6 place-items-center rounded-xs text-ink-lo hover:bg-raised hover:text-ink-hi"
          >
            {previewState.loading ? (
              <Loader2 size={12} className="animate-spin text-accent" aria-hidden />
            ) : (
              <RotateCw size={12} aria-hidden />
            )}
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            openUrl(urlDraft);
          }}
          className="flex min-w-44 flex-1 items-center gap-1.5 rounded-sm border border-hair bg-inset px-2 py-1 focus-within:border-accent/60"
        >
          <Globe size={11} className="shrink-0 text-ink-faint" aria-hidden />
          <input
            type="text"
            value={urlDraft}
            onChange={(e) => { setUrlDraft(e.target.value); }}
            placeholder="http://localhost:5173"
            aria-label="Preview localhost URL"
            className="min-w-0 flex-1 bg-transparent font-mono text-[11px] text-ink-hi placeholder:text-ink-faint focus:outline-none"
          />
        </form>

        {ports.slice(0, 3).map((p) => (
          <button
            key={`${String(p.port)}-${String(p.pid)}`}
            type="button"
            onClick={() => { openUrl(p.url); }}
            className="rounded-xs border border-hair bg-inset px-1.5 py-0.5 font-mono text-[10px] text-ink-lo hover:border-accent/50 hover:text-accent"
          >
            :{String(p.port)}
          </button>
        ))}

        <button
          type="button"
          aria-pressed={previewState.designMode}
          title="Design Mode: hover and click any DOM element to capture HTML, CSS, React hint, and screenshot for your agent"
          onClick={() => { runPreviewAction({ kind: 'design-mode', enabled: !previewState.designMode }); }}
          className={cx(
            'inline-flex h-6.5 items-center gap-1 rounded-xs px-2 text-[11px] font-medium transition-colors',
            previewState.designMode
              ? 'bg-accent text-void'
              : 'border border-hair bg-inset text-ink-lo hover:bg-raised hover:text-ink-hi',
          )}
        >
          <Crosshair size={11} aria-hidden />
          <span>Design Mode</span>
        </button>

        <button
          type="button"
          title="Capture page screenshot & describe to Agent"
          onClick={() => {
            void orchestrationBridge()
              .previewAction(tabId, { kind: 'screenshot' })
              .then((next) => {
                setPreviewState(next);
                const prompt = `Please review the current Preview Browser screen at ${next.url} (title: "${next.title || 'Untitled'}") and suggest or apply UI/layout improvements.`;
                void sendPromptWithAttachment(prompt, next.screenshotDataUrl);
              })
              .catch(() => undefined);
          }}
          className="grid size-6.5 place-items-center rounded-xs border border-hair bg-inset text-ink-lo hover:bg-raised hover:text-ink-hi"
        >
          <Camera size={11} aria-hidden />
        </button>

        <button
          type="button"
          title="Open in external browser"
          aria-label="Open in external browser"
          onClick={() => { void orchestrationBridge().openLocalUrl(previewState.url || urlDraft).catch(() => undefined); }}
          className="grid size-6.5 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi"
        >
          <ExternalLink size={11} aria-hidden />
        </button>
      </div>

      {error && (
        <div className="flex shrink-0 items-center justify-between border-b border-negative/40 bg-negative/10 px-3 py-1 text-2xs text-negative">
          <span>{error}</span>
          <button type="button" onClick={() => { setError(null); }}>
            <X size={11} aria-hidden />
          </button>
        </div>
      )}

      {/* Native WebContentsView Viewport Slot */}
      <div
        ref={hostRef}
        className="relative min-h-0 flex-1 bg-inset/40"
      >
        {overlayHidden ? (
          <div className="flex h-full items-center justify-center text-xs text-ink-faint">
            Preview paused while dialog is open…
          </div>
        ) : (
          <PreviewHibernationBadge
            hibernated={previewState.hibernated}
            onWake={() => { runPreviewAction({ kind: 'wake' }); }}
          />
        )}
      </div>

      {/* Design Mode Captured Element Tray */}
      {picked && (
        <div className="flex shrink-0 flex-col gap-2 border-t border-accent/40 bg-base px-3 py-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2 font-mono text-[11px]">
              <Crosshair size={12} className="shrink-0 text-accent" aria-hidden />
              <span className="truncate font-semibold text-ink-hi">{picked.selector}</span>
              {picked.reactComponentHint && (
                <span className="rounded-xs bg-accent/15 px-1.5 py-0.25 text-[10px] text-accent">
                  &lt;{picked.reactComponentHint} /&gt;
                </span>
              )}
              <span className="text-[10px] text-ink-faint">
                {String(picked.rect.width)}×{String(picked.rect.height)}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  void sendPromptWithAttachment(formatPickedElementPrompt(picked), picked.screenshotDataUrl).then((sent) => {
                    if (sent) setPicked(null);
                  });
                }}
                className="inline-flex items-center gap-1 rounded-xs bg-accent px-2.5 py-1 text-[11px] font-medium text-void hover:opacity-90"
              >
                <Send size={10} aria-hidden /> Send to Agent
              </button>
              <button
                type="button"
                aria-label="Dismiss picked element"
                onClick={() => { setPicked(null); }}
                className="grid size-6 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi"
              >
                <X size={12} aria-hidden />
              </button>
            </div>
          </div>
          <div className="flex items-start gap-2.5">
            {picked.screenshotDataUrl && (
              <img
                src={picked.screenshotDataUrl}
                alt="Captured element preview"
                className="max-h-16 max-w-28 shrink-0 rounded-xs border border-hair object-contain bg-void"
              />
            )}
            <pre className="max-h-16 min-w-0 flex-1 overflow-auto rounded-xs border border-hair bg-inset p-1.5 font-mono text-[10.5px] text-ink-lo">
              {picked.outerHTML}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
