import { memo, useEffect, useRef, useState } from 'react';
import { Check, Code2, Copy, Sigma } from 'lucide-react';

import { cx } from '@/core/utils/cx';

type TemmlApi = typeof import('temml').default;

let temmlCached: TemmlApi | null = null;
let temmlLoadPromise: Promise<TemmlApi> | null = null;

/** Loader factory exposed for unit tests verifying rejection recovery. */
export async function loadTemmlWith(
  importer: () => Promise<TemmlApi>,
): Promise<TemmlApi> {
  if (temmlCached) return temmlCached;
  if (!temmlLoadPromise) {
    temmlLoadPromise = importer()
      .then((api) => {
        temmlCached = api;
        return api;
      })
      .catch((err: unknown) => {
        temmlLoadPromise = null;
        throw err;
      });
  }
  return temmlLoadPromise;
}

export function resetTemmlCacheForTest(): void {
  temmlCached = null;
  temmlLoadPromise = null;
}

function loadTemml(): Promise<TemmlApi> {
  return loadTemmlWith(() =>
    Promise.all([
      import('temml'),
      import('temml/dist/Temml-Local.css'),
    ]).then(([mod]) => mod.default),
  );
}

interface Props {
  tex: string;
  display?: boolean;
  /** True when rendered inside a paragraph (`<p>`) so only phrasing elements (`<span>`) are emitted. */
  inlineContainer?: boolean;
  /** True when rendered from a ```math / ```latex fenced block so the header stays visible. */
  fenced?: boolean;
  className?: string;
}

/**
 * Lazy-loaded TeX -> native MathML Core renderer powered by Temml.
 * Uses imperative DOM mounting (`temml.render`) into an empty ref host so
 * React never reconciles MathML children and `dangerouslySetInnerHTML` is never used.
 */
export const LatexMath = memo(function LatexMath({
  tex,
  display = false,
  inlineContainer = false,
  fenced = false,
  className,
}: Props) {
  const hostRef = useRef<HTMLSpanElement>(null);
  const copyTimerRef = useRef<number | null>(null);
  const [ready, setReady] = useState(() => temmlCached !== null);
  const [showSource, setShowSource] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    if (showSource) return;
    let active = true;

    const renderIntoHost = (api: TemmlApi): void => {
      const host = hostRef.current;
      if (!active || !host) return;
      try {
        api.render(tex, host, {
          displayMode: display,
          throwOnError: false,
          trust: false,
          colorIsTextColor: true,
          errorColor: 'var(--color-negative)',
        });
      } catch {
        host.textContent = tex;
      }
      setReady(true);
    };

    if (temmlCached) {
      renderIntoHost(temmlCached);
    } else {
      void loadTemml()
        .then(renderIntoHost)
        .catch(() => {
          if (active && hostRef.current) {
            hostRef.current.textContent = tex;
            setReady(true);
          }
        });
    }

    return () => {
      active = false;
    };
  }, [display, showSource, tex]);

  const copyTex = (): void => {
    void navigator.clipboard.writeText(tex).then(() => {
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1400);
    }).catch(() => undefined);
  };

  if (!display || inlineContainer) {
    return (
      <span
        className={cx(
          display
            ? 'md-math-block my-1.5 block overflow-x-auto rounded-sm border border-hair/80 bg-inset/45 px-4 py-3 text-center text-ink-hi'
            : 'md-math-inline inline-block align-baseline text-ink-hi',
          className,
        )}
        title={tex}
      >
        <span ref={hostRef} className={display ? 'inline-block max-w-full' : undefined} />
        {!ready && (
          <code className="rounded-xs bg-inset/80 px-1 font-mono text-2xs text-ink-lo">
            {tex}
          </code>
        )}
      </span>
    );
  }

  return (
    <div
      className={cx(
        'group/math md-math-block relative my-1 overflow-hidden rounded-sm border border-hair/80 bg-inset/45',
        className,
      )}
    >
      <div
        className={cx(
          'flex items-center justify-between gap-2 px-2.5 py-1 transition-opacity',
          fenced
            ? 'border-b border-hair bg-base/80'
            : 'pointer-events-none absolute right-1 top-1 z-10 opacity-0 group-hover/math:pointer-events-auto group-hover/math:opacity-100 group-focus-within/math:pointer-events-auto group-focus-within/math:opacity-100',
        )}
      >
        {fenced && (
          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-ink-lo">
            <Sigma size={11} className="text-accent" aria-hidden />
            <span className="font-medium text-ink-hi">LaTeX</span>
          </span>
        )}
        <div
          className={cx(
            'flex items-center gap-0.5',
            !fenced && 'rounded-xs border border-hair bg-base/95 p-0.5 shadow-xs backdrop-blur-xs',
          )}
        >
          <button
            type="button"
            title={showSource ? 'Show rendered equation' : 'View LaTeX source'}
            onClick={() => { setShowSource((v) => !v); }}
            className={cx(
              'inline-flex items-center gap-1 rounded-xs px-1.5 py-0.5 font-sans text-[10px] transition-colors',
              showSource
                ? 'bg-raised text-ink-hi'
                : 'text-ink-faint hover:bg-raised hover:text-ink-hi',
            )}
          >
            <Code2 size={10} aria-hidden />
            <span>{showSource ? 'Rendered' : 'TeX'}</span>
          </button>
          <button
            type="button"
            title="Copy LaTeX source"
            onClick={copyTex}
            className="inline-flex items-center gap-1 rounded-xs px-1.5 py-0.5 font-sans text-[10px] text-ink-faint transition-colors hover:bg-raised hover:text-ink-hi"
          >
            {copied ? <Check size={10} className="text-positive" aria-hidden /> : <Copy size={10} aria-hidden />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      </div>

      {showSource ? (
        <pre className="overflow-x-auto px-4 py-3 text-left font-mono text-2xs leading-5 text-ink-lo">
          <code>{tex}</code>
        </pre>
      ) : (
        <div className="overflow-x-auto px-4 py-3.5 text-center text-ink-hi">
          <span ref={hostRef} className="inline-block max-w-full" />
          {!ready && (
            <code className="font-mono text-xs text-ink-lo">{tex}</code>
          )}
        </div>
      )}
    </div>
  );
});
