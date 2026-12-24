import { useMemo, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Clock,
  Download,
  Flag,
  GitCommitHorizontal,
  ShieldAlert,
  Webhook,
  XCircle,
} from 'lucide-react';

import { Button } from '@/components/ui/Button';
import type {
  OrchCheckpoint,
  OrchDispatch,
  OrchRunDetail,
} from '@/core/desktop/orchestrationBridge';
import { toastError } from '@/core/state/toast';
import { cx } from '@/core/utils/cx';
import { AGENT_BRAND, statusDotClass, statusLabel } from './agentMeta';

type LaneFilter = 'all' | 'dispatch' | 'hook' | 'verify' | 'checkpoint' | 'gate';

interface TimelineEntry {
  id: string;
  lane: Exclude<LaneFilter, 'all'>;
  label: string;
  sublabel: string;
  startMs: number;
  endMs: number;
  tone: 'positive' | 'negative' | 'warning' | 'accent' | 'neutral';
  dispatchId?: string;
  checkpoint?: OrchCheckpoint;
  detailText: string;
}

export interface RunTimelinePaneProps {
  detail: OrchRunDetail | null;
  onSelectDispatch?: (dispatchId: string) => void;
  onSelectCheckpoint?: (checkpoint: OrchCheckpoint) => void;
  onExportTrace?: (detail: OrchRunDetail) => Promise<void> | void;
}

const LANE_FILTERS: ReadonlyArray<{ id: LaneFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'dispatch', label: 'Dispatches' },
  { id: 'hook', label: 'Hooks' },
  { id: 'verify', label: 'Verify' },
  { id: 'checkpoint', label: 'Checkpoints' },
  { id: 'gate', label: 'Gates' },
];

function formatDuration(ms: number): string {
  if (ms < 1_000) return `${String(Math.round(ms))}ms`;
  const secs = ms / 1_000;
  if (secs < 60) return `${secs.toFixed(1)}s`;
  const mins = Math.floor(secs / 60);
  const rem = Math.round(secs % 60);
  return `${String(mins)}m ${String(rem)}s`;
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function barToneClass(tone: TimelineEntry['tone']): string {
  switch (tone) {
    case 'positive':
      return 'bg-positive/75 border-positive text-void';
    case 'negative':
      return 'bg-negative/75 border-negative text-void';
    case 'warning':
      return 'bg-warning/75 border-warning text-void';
    case 'accent':
      return 'bg-accent/80 border-accent text-void';
    default:
      return 'bg-soft border-hair text-ink-hi';
  }
}

function redactClientTraceString(raw: string): string {
  return raw
    .replace(/\/Users\/[^/\s"'\\]+/g, '~')
    .replace(/\/home\/[^/\s"'\\]+/g, '~')
    .replace(/\bsk-ant-[A-Za-z0-9_-]{12,}\b/g, '[REDACTED:ANTHROPIC_KEY]')
    .replace(/\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g, '[REDACTED:API_KEY]')
    .replace(/\b(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '[REDACTED:GITHUB_TOKEN]')
    .replace(/\bAIza[0-9A-Za-z_-]{30,}\b/g, '[REDACTED:GOOGLE_KEY]')
    .replace(/(\b(?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]{12,}/gi, '$1[REDACTED:AUTH_TOKEN]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED:JWT]');
}

function downloadFallbackTrace(detail: OrchRunDetail): void {
  const payload = {
    schemaVersion: 1,
    exportedAt: Date.now(),
    run: detail.run,
    tasks: detail.tasks,
    dispatches: detail.dispatches,
    messages: detail.messages,
    gates: detail.gates,
    checkpoints: detail.checkpoints,
    convergence: detail.convergence,
  };
  const sanitized = redactClientTraceString(JSON.stringify(payload, null, 2));
  const blob = new Blob([`${sanitized}\n`], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${detail.run.id}.brain-trace.json`;
  anchor.click();
  window.setTimeout(() => { URL.revokeObjectURL(url); }, 1_000);
}

function dispatchTone(d: OrchDispatch): TimelineEntry['tone'] {
  if (d.status === 'settled') return 'positive';
  if (d.status === 'failed') return 'negative';
  if (d.status === 'waiting_gate') return 'warning';
  if (d.status === 'running' || d.status === 'starting') return 'accent';
  return 'neutral';
}

export default function RunTimelinePane({
  detail,
  onSelectDispatch,
  onSelectCheckpoint,
  onExportTrace,
}: RunTimelinePaneProps) {
  const [filter, setFilter] = useState<LaneFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [scrubPct, setScrubPct] = useState(100);
  const [exporting, setExporting] = useState(false);

  const timeline = useMemo(() => {
    if (!detail) {
      return {
        entries: [] as TimelineEntry[],
        originMs: 0,
        spanMs: 1,
        totalTokens: 0,
        turnsCount: 0,
      };
    }

    const taskById = new Map(detail.tasks.map((t) => [t.id, t]));
    const entries: TimelineEntry[] = [];
    let totalTokens = 0;
    let turnsCount = 0;

    for (const d of detail.dispatches) {
      const task = taskById.get(d.taskId);
      const t = d.telemetry;
      if (t) {
        totalTokens += t.inputTokens + t.outputTokens + t.cachedTokens;
        turnsCount += t.turnsCount;
      }
      entries.push({
        id: `disp:${d.id}`,
        lane: 'dispatch',
        label: task?.title ?? d.taskId,
        sublabel: `${AGENT_BRAND[d.agentId].short} · ${statusLabel(d.status)}${t ? ` · ${String(t.turnsCount)}t` : ''}`,
        startMs: d.createdAt,
        endMs: Math.max(d.createdAt + 200, d.updatedAt),
        tone: dispatchTone(d),
        dispatchId: d.id,
        detailText: [
          `Dispatch ${d.id} (${d.agentId}${t?.model ? ` / ${t.model}` : ''})`,
          `Status: ${d.status} · Duration: ${formatDuration(Math.max(0, d.updatedAt - d.createdAt))}`,
          ...(t
            ? [
                `Tokens: ${formatTokens(t.inputTokens)} in / ${formatTokens(t.outputTokens)} out / ${formatTokens(t.cachedTokens)} cached`,
                `Rules/Instructions: ${t.instructionFiles.join(', ') || 'none'}`,
              ]
            : []),
        ].join('\n'),
      });

      if (t) {
        for (const [idx, hook] of t.hooks.entries()) {
          entries.push({
            id: `hook:${d.id}:${String(idx)}`,
            lane: 'hook',
            label: `${hook.event}: ${hook.name}`,
            sublabel: `${hook.passed ? 'PASS' : `EXIT ${String(hook.exitCode)}`} · ${formatDuration(hook.durationMs)}`,
            startMs: hook.ranAt,
            endMs: hook.ranAt + Math.max(150, hook.durationMs),
            tone: hook.passed ? 'positive' : hook.action === 'warn' ? 'warning' : 'negative',
            dispatchId: d.id,
            detailText: `Command: ${hook.command}\nAction: ${hook.action}\nOutput:\n${hook.outputTail || '(empty)'}`,
          });
        }
      }

      if (d.verification && d.verification.checks.length > 0) {
        const totalVerifyDur = d.verification.checks.reduce((s, c) => s + c.durationMs, 0);
        const end = d.verification.updatedAt;
        const start = Math.max(d.createdAt, end - Math.max(250, totalVerifyDur));
        entries.push({
          id: `verify:${d.id}`,
          lane: 'verify',
          label: `Verify attempt ${String(d.verification.attempt)}/${String(d.verification.maxAttempts)}`,
          sublabel: `${d.verification.status.toUpperCase()} (${String(d.verification.checks.length)} checks)`,
          startMs: start,
          endMs: end,
          tone:
            d.verification.status === 'passed'
              ? 'positive'
              : d.verification.status === 'failed'
                ? 'negative'
                : 'accent',
          dispatchId: d.id,
          detailText: d.verification.checks
            .map((c) => `[${c.passed ? 'PASS' : 'FAIL'}] ${c.name} (${formatDuration(c.durationMs)}) — ${c.command}`)
            .join('\n'),
        });
      }
    }

    for (const cp of detail.checkpoints) {
      entries.push({
        id: `cp:${cp.id}`,
        lane: 'checkpoint',
        label: `Turn ${String(cp.turnIndex)} · ${cp.label}`,
        sublabel: `${String(cp.fileCount)} files · ${cp.commitSha.slice(0, 7)}`,
        startMs: cp.createdAt,
        endMs: cp.createdAt + 200,
        tone: cp.restoredAt ? 'warning' : 'neutral',
        dispatchId: cp.dispatchId,
        checkpoint: cp,
        detailText: `Checkpoint ${cp.id}\nRef: ${cp.refName}\nFiles captured: ${String(cp.fileCount)}`,
      });
    }

    for (const gate of detail.gates) {
      entries.push({
        id: `gate:${gate.id}`,
        lane: 'gate',
        label: gate.question.slice(0, 64),
        sublabel: gate.status.toUpperCase(),
        startMs: gate.createdAt,
        endMs: gate.decidedAt ?? Math.max(gate.createdAt + 400, detail.run.updatedAt),
        tone: gate.status === 'approved' ? 'positive' : gate.status === 'rejected' ? 'negative' : 'warning',
        dispatchId: gate.dispatchId,
        detailText: `Decision Gate (${gate.status})\nQuestion: ${gate.question}${gate.decision ? `\nDecision: ${gate.decision}` : ''}`,
      });
    }

    entries.sort((a, b) => a.startMs - b.startMs);

    const minMs = Math.min(
      detail.run.createdAt,
      ...entries.map((e) => e.startMs),
    );
    const maxMs = Math.max(
      detail.run.updatedAt,
      minMs + 1_000,
      ...entries.map((e) => e.endMs),
    );

    return {
      entries,
      originMs: minMs,
      spanMs: Math.max(1, maxMs - minMs),
      totalTokens,
      turnsCount,
    };
  }, [detail]);

  const visibleEntries = useMemo(
    () =>
      filter === 'all'
        ? timeline.entries
        : timeline.entries.filter((e) => e.lane === filter),
    [filter, timeline.entries],
  );

  const cursorMs = timeline.originMs + (timeline.spanMs * scrubPct) / 100;

  const activeEntry = useMemo(() => {
    if (selectedId) {
      const exact = visibleEntries.find((e) => e.id === selectedId);
      if (exact) return exact;
    }
    return (
      visibleEntries.find((e) => cursorMs >= e.startMs && cursorMs <= e.endMs) ??
      visibleEntries.at(-1) ??
      null
    );
  }, [selectedId, visibleEntries, cursorMs]);

  const handleExport = async (): Promise<void> => {
    if (!detail) return;
    setExporting(true);
    try {
      if (onExportTrace) {
        await onExportTrace(detail);
      } else {
        downloadFallbackTrace(detail);
      }
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Could not export trace.');
    } finally {
      setExporting(false);
    }
  };

  if (!detail) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-xs text-ink-faint">
        <Activity size={20} className="text-ink-lo" aria-hidden />
        <p>Select a run to scrub its execution timeline, hooks, verification checks, and checkpoints.</p>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-base text-xs text-ink">
      {/* Header & Metrics */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-hair px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className={cx('size-2 shrink-0 rounded-full', statusDotClass(detail.run.status))} />
          <span className="truncate font-medium text-ink-hi">{detail.run.objective}</span>
          <span className="shrink-0 font-mono text-2xs text-ink-faint tnum">
            {formatDuration(timeline.spanMs)} · {formatTokens(timeline.totalTokens)} tok · {String(timeline.turnsCount)} turns
          </span>
        </div>
        <Button size="sm" variant="quiet" disabled={exporting} onClick={() => { void handleExport(); }}>
          <Download size={12} aria-hidden />
          {exporting ? 'Exporting…' : 'Export .brain-trace.json'}
        </Button>
      </header>

      {/* Filter pills & Timeline scrubber */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hair bg-inset/60 px-3 py-1.5">
        <div className="flex flex-wrap items-center gap-1">
          {LANE_FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => { setFilter(item.id); }}
              className={cx(
                'rounded-xs px-2 py-0.5 text-2xs transition-colors',
                filter === item.id
                  ? 'bg-raised font-medium text-ink-hi'
                  : 'text-ink-lo hover:bg-raised/60 hover:text-ink-hi',
              )}
            >
              {item.label}
            </button>
          ))}
        </div>

        <label className="flex items-center gap-2 font-mono text-2xs text-ink-lo">
          <Clock size={11} aria-hidden />
          <span className="w-14 text-right tnum">+{formatDuration(cursorMs - timeline.originMs)}</span>
          <input
            type="range"
            aria-label="Timeline scrubber"
            min={0}
            max={100}
            value={scrubPct}
            onChange={(e) => {
              setScrubPct(Number(e.target.value));
              setSelectedId(null);
            }}
            className="h-1.5 w-32 accent-accent"
          />
        </label>
      </div>

      {/* Gantt swimlanes */}
      <div className="relative min-h-0 grow overflow-y-auto px-3 py-2">
        {visibleEntries.length === 0 ? (
          <p className="py-8 text-center text-2xs text-ink-faint">No events recorded in this lane.</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {visibleEntries.map((entry) => {
              const leftPct = Math.max(0, Math.min(96, ((entry.startMs - timeline.originMs) / timeline.spanMs) * 100));
              const rawWidth = ((entry.endMs - entry.startMs) / timeline.spanMs) * 100;
              const widthPct = Math.max(2.5, Math.min(100 - leftPct, rawWidth));
              const isSelected = activeEntry?.id === entry.id;

              return (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(entry.id);
                    if (entry.checkpoint && onSelectCheckpoint) {
                      onSelectCheckpoint(entry.checkpoint);
                    } else if (entry.dispatchId && onSelectDispatch) {
                      onSelectDispatch(entry.dispatchId);
                    }
                  }}
                  className={cx(
                    'grid grid-cols-[170px_1fr] items-center gap-3 rounded-xs border px-2 py-1 text-left transition-colors',
                    isSelected
                      ? 'border-accent/60 bg-raised'
                      : 'border-hair/60 bg-inset/40 hover:border-soft hover:bg-raised/60',
                  )}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1 truncate text-2xs font-medium text-ink-hi">
                      {entry.lane === 'hook' && <Webhook size={10} className="shrink-0 text-ink-lo" aria-hidden />}
                      {entry.lane === 'checkpoint' && <GitCommitHorizontal size={10} className="shrink-0 text-accent" aria-hidden />}
                      {entry.lane === 'gate' && <ShieldAlert size={10} className="shrink-0 text-warning" aria-hidden />}
                      {entry.lane === 'verify' && (
                        entry.tone === 'positive'
                          ? <CheckCircle2 size={10} className="shrink-0 text-positive" aria-hidden />
                          : <XCircle size={10} className="shrink-0 text-negative" aria-hidden />
                      )}
                      {entry.lane === 'dispatch' && <Flag size={10} className="shrink-0 text-ink-lo" aria-hidden />}
                      <span className="truncate">{entry.label}</span>
                    </div>
                    <div className="truncate font-mono text-[10px] text-ink-faint">{entry.sublabel}</div>
                  </div>

                  <div className="relative h-5 w-full overflow-hidden rounded-xs bg-void/70">
                    {/* Scrubber playhead */}
                    <div
                      aria-hidden
                      className="pointer-events-none absolute inset-y-0 w-px bg-accent/80"
                      style={{ left: `${String(scrubPct)}%` }}
                    />
                    {/* Span bar */}
                    <div
                      className={cx(
                        'absolute top-1 h-3 rounded-xs border',
                        barToneClass(entry.tone),
                      )}
                      style={{
                        left: `${leftPct.toFixed(2)}%`,
                        width: `${widthPct.toFixed(2)}%`,
                      }}
                    />
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Selected segment detail drawer */}
      {activeEntry && (
        <footer className="flex flex-col gap-1.5 border-t border-hair bg-inset px-3 py-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-ink-hi">{activeEntry.label}</span>
            <div className="flex items-center gap-1.5">
              {activeEntry.checkpoint && onSelectCheckpoint && (
                <Button
                  size="sm"
                  variant="quiet"
                  onClick={() => { if (activeEntry.checkpoint) onSelectCheckpoint(activeEntry.checkpoint); }}
                >
                  Inspect Checkpoint
                </Button>
              )}
              {activeEntry.dispatchId && onSelectDispatch && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => { if (activeEntry.dispatchId) onSelectDispatch(activeEntry.dispatchId); }}
                >
                  Open Dispatch
                </Button>
              )}
            </div>
          </div>
          <pre className="max-h-24 overflow-y-auto whitespace-pre-wrap rounded-xs border border-hair bg-void px-2 py-1.5 font-mono text-[10.5px] leading-4 text-ink-lo">
            {activeEntry.detailText}
          </pre>
        </footer>
      )}
    </div>
  );
}
