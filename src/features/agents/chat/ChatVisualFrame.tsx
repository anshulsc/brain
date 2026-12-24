import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Sparkles } from 'lucide-react';
import { resolveTheme, useTheme } from '@/core/state/theme';
import type { ChatVisualDirective } from './visualDirectives';
import { trustedVisualResizeHeight } from './visualMessage';

function readHostThemeTokens(): { scheme: 'dark' | 'light'; tokens: Record<string, string> } {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string, fallback: string): string => style.getPropertyValue(name).trim() || fallback;
  const themeAttr = document.documentElement.getAttribute('data-theme');
  const scheme: 'dark' | 'light' = themeAttr === 'light' || themeAttr === 'paper' ? 'light' : 'dark';
  return {
    scheme,
    tokens: {
      '--background': read('--bg-void', '#141416'),
      '--foreground': read('--ink-hi', '#ececef'),
      '--card': read('--bg-base', '#1b1c20'),
      '--card-foreground': read('--ink-hi', '#ececef'),
      '--muted': read('--bg-raised', '#24262b'),
      '--muted-foreground': read('--ink-lo', '#9ca0ab'),
      '--accent': read('--accent', '#d97757'),
      '--border': read('--border-hair', 'rgba(255,255,255,0.1)'),
      '--positive': read('--positive', '#34d399'),
      '--negative': read('--negative', '#f87171'),
      '--warning': read('--warning', '#fbbf24'),
      '--font-sans': read('--font-sans', '-apple-system, BlinkMacSystemFont, sans-serif'),
      '--font-mono': read('--font-mono', 'ui-monospace, SFMono-Regular, monospace'),
    },
  };
}

export function ChatVisualFrame({
  dispatchId,
  directive,
}: {
  dispatchId: string;
  directive: ChatVisualDirective;
}) {
  const frameId = useId();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [open, setOpen] = useState(true);
  const [height, setHeight] = useState(260);
  const theme = useTheme((state) => resolveTheme(state.theme));

  const syncTheme = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    const payload = readHostThemeTokens();
    win.postMessage({ type: 'brain-visual:theme', ...payload }, '*');
  }, []);

  useEffect(() => {
    if (!open) return;
    const onMessage = (event: MessageEvent): void => {
      const nextHeight = trustedVisualResizeHeight(event, iframeRef.current?.contentWindow ?? null, frameId);
      if (nextHeight !== null) setHeight(nextHeight);
    };
    window.addEventListener('message', onMessage);
    return () => { window.removeEventListener('message', onMessage); };
  }, [frameId, open]);

  useEffect(() => {
    if (open) syncTheme();
  }, [open, syncTheme, theme]);

  const src = `brain-visual://asset/${encodeURIComponent(dispatchId)}/${encodeURIComponent(directive.file)}?fid=${encodeURIComponent(frameId)}`;

  return (
    <figure className="my-2 overflow-hidden rounded-xl border border-soft/75 bg-base/80 font-sans">
      <figcaption className="flex items-center justify-between gap-2 border-b border-hair/70 px-3 py-1.5 text-2xs text-ink-lo">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => { setOpen((v) => !v); }}
          className="inline-flex min-w-0 items-center gap-1.5 text-left font-medium text-ink-hi hover:text-accent"
        >
          {open ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
          <Sparkles size={11} className="shrink-0 text-accent" aria-hidden />
          <span className="truncate">{directive.title}</span>
        </button>
        <span className="shrink-0 font-mono text-[10px] text-ink-faint">
          {directive.file} · sandboxed
        </span>
      </figcaption>
      {open && (
        <iframe
          ref={iframeRef}
          title={directive.title}
          src={src}
          sandbox="allow-scripts"
          onLoad={syncTheme}
          style={{ height: `${String(height)}px` }}
          className="block w-full border-0 bg-void"
        />
      )}
    </figure>
  );
}
