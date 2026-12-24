import { Loader2, MemoryStick, Moon, RefreshCw } from 'lucide-react';

export interface HibernationResourceView {
  id: string;
  label: string;
  kind: 'preview' | 'pty' | 'lsp' | 'watcher';
  hibernated: boolean;
  busy: boolean;
  idleMs: number;
}

export interface HibernationHudStatus {
  mainRssBytes: number;
  rendererRssBytes: number | null;
  activeRunCount: number;
  windowHidden: boolean;
  resources: readonly HibernationResourceView[];
}

interface Props {
  status: HibernationHudStatus | null;
  pending?: boolean;
  onRefresh?: () => void;
  onHibernateIdle?: () => void;
  onWake?: (resourceId: string) => void;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  return `${String(Math.round(bytes / 1024 ** 2))} MB`;
}

function formatIdle(ms: number): string {
  if (ms < 60_000) return '<1m idle';
  if (ms < 60 * 60_000) return `${String(Math.round(ms / 60_000))}m idle`;
  return `${String(Math.round(ms / 3_600_000))}h idle`;
}

export function HibernationResourcesCard({
  status,
  pending = false,
  onRefresh,
  onHibernateIdle,
  onWake,
}: Props) {
  const hibernatedCount = status?.resources.filter((resource) => resource.hibernated).length ?? 0;
  return (
    <section className="flex flex-col gap-2 rounded-sm border border-hair bg-inset p-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-ink-hi">
          <MemoryStick size={12} className="text-accent" aria-hidden />
          Memory &amp; Hibernation
        </span>
        {onRefresh && (
          <button
            type="button"
            aria-label="Refresh memory usage"
            disabled={pending}
            onClick={onRefresh}
            className="grid size-5 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi disabled:opacity-50"
          >
            <RefreshCw size={11} className={pending ? 'animate-spin' : undefined} aria-hidden />
          </button>
        )}
      </div>

      {status ? (
        <>
          <div className="grid grid-cols-2 gap-1.5 font-mono text-[10.5px] text-ink-faint">
            <div>Main RSS: <span className="text-ink-lo tnum">{formatBytes(status.mainRssBytes)}</span></div>
            <div>Renderer: <span className="text-ink-lo tnum">{status.rendererRssBytes === null ? '—' : formatBytes(status.rendererRssBytes)}</span></div>
            <div>Hibernated: <span className="text-ink-lo tnum">{hibernatedCount}</span></div>
            <div>Active runs: <span className="text-ink-lo tnum">{status.activeRunCount}</span></div>
          </div>
          <button
            type="button"
            disabled={pending || !onHibernateIdle}
            onClick={onHibernateIdle}
            className="inline-flex items-center justify-center gap-1.5 self-start rounded-xs border border-hair bg-base px-2 py-1 text-[10.5px] text-ink-hi hover:border-accent/50 disabled:opacity-40"
          >
            {pending ? <Loader2 size={10} className="animate-spin" aria-hidden /> : <Moon size={10} aria-hidden />}
            Hibernate Idle Resources
          </button>
          {status.activeRunCount > 0 && (
            <p className="text-[10px] text-ink-faint">Active agent runs and foreground work stay awake.</p>
          )}
          {status.resources.length > 0 && (
            <ul className="flex flex-col gap-1 border-t border-hair/60 pt-1.5">
              {status.resources.slice(0, 5).map((resource) => (
                <li key={resource.id} className="flex items-center justify-between gap-2 font-mono text-[10px]">
                  <span className="min-w-0 truncate text-ink-lo" title={resource.label}>
                    <span className="text-ink-faint">{resource.kind} · </span>{resource.label}
                  </span>
                  {resource.hibernated && onWake ? (
                    <button
                      type="button"
                      onClick={() => { onWake(resource.id); }}
                      className="shrink-0 rounded-xs bg-accent/10 px-1.5 py-0.5 text-accent hover:bg-accent/20"
                    >
                      Wake
                    </button>
                  ) : (
                    <span className="shrink-0 text-ink-faint">
                      {resource.busy ? 'busy' : resource.hibernated ? 'hibernated' : formatIdle(resource.idleMs)}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {status.windowHidden && <p className="text-[10px] text-ink-faint">Main window hidden · background sweep armed.</p>}
        </>
      ) : (
        <p className="text-2xs text-ink-faint">Memory and idle resource status are unavailable.</p>
      )}
    </section>
  );
}
