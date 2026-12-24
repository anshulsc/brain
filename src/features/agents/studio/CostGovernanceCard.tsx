import { CircleDollarSign } from 'lucide-react';
import { cx } from '@/core/utils/cx';

export interface CostSparklinePoint {
  day: string;
  estimatedCostUsd: number;
}

export interface ModelCostBreakdown {
  model: string;
  estimatedCostUsd: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
}

export interface CostGovernanceSummary {
  estimatedCostUsd: number;
  budgetUsd: number | null;
  daily: readonly CostSparklinePoint[];
  models: readonly ModelCostBreakdown[];
  unpricedDispatches: number;
}

interface Props {
  summary: CostGovernanceSummary | null;
}

function formatUsd(value: number): string {
  if (value > 0 && value < 0.0001) return '<$0.0001';
  return `$${value.toFixed(value < 1 ? 4 : 2)}`;
}

function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(value);
}

function SpendSparkline({ points }: { points: readonly CostSparklinePoint[] }) {
  const visible = points.slice(-14);
  if (visible.length === 0) return <div className="h-9 rounded-xs bg-void/60" />;
  const max = Math.max(...visible.map((point) => point.estimatedCostUsd), 0.000001);
  const coordinates = visible.map((point, index) => {
    const x = visible.length === 1 ? 50 : (index / (visible.length - 1)) * 100;
    const y = 31 - (point.estimatedCostUsd / max) * 26;
    return { point, x, y };
  });
  const path = coordinates.map(({ x, y }) => `${String(x)},${String(y)}`).join(' ');
  return (
    <div className="flex flex-col gap-1">
      <svg
        viewBox="0 0 100 36"
        preserveAspectRatio="none"
        className="h-9 w-full overflow-visible"
        role="img"
        aria-label="Daily estimated spend"
      >
        <polyline
          points={path}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
          className="text-accent"
        />
        {coordinates.map(({ point, x, y }) => (
          <circle key={point.day} cx={x} cy={y} r="1.5" className="fill-accent">
            <title>{`${point.day}: ${formatUsd(point.estimatedCostUsd)}`}</title>
          </circle>
        ))}
      </svg>
      <div className="flex justify-between font-mono text-[9.5px] text-ink-faint">
        <span>{visible[0]?.day}</span>
        <span>{visible.at(-1)?.day}</span>
      </div>
    </div>
  );
}

export function CostBudgetPill({ summary }: Props) {
  if (!summary) return null;
  const ratio = summary.budgetUsd ? summary.estimatedCostUsd / summary.budgetUsd : null;
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] tnum',
        ratio !== null && ratio >= 1
          ? 'border-negative/40 bg-negative/10 text-negative'
          : ratio !== null && ratio >= 0.8
            ? 'border-warning/40 bg-warning/10 text-warning'
            : 'border-hair bg-inset text-ink-lo',
      )}
      title={summary.budgetUsd ? `Run budget: ${formatUsd(summary.budgetUsd)}` : 'Estimated run spend'}
    >
      <CircleDollarSign size={10} aria-hidden />
      {formatUsd(summary.estimatedCostUsd)}
      {summary.budgetUsd ? ` / ${formatUsd(summary.budgetUsd)}` : ''}
    </span>
  );
}

export function CostGovernanceCard({ summary }: Props) {
  const budgetRatio = summary?.budgetUsd
    ? summary.estimatedCostUsd / summary.budgetUsd
    : null;
  return (
    <section className="flex flex-col gap-2 rounded-sm border border-hair bg-inset p-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-ink-hi">
          <CircleDollarSign size={12} className="text-accent" aria-hidden />
          Cost &amp; Budget
        </span>
        {summary && budgetRatio !== null && (
          <span className={cx(
            'font-mono text-[10px] tnum',
            budgetRatio >= 1 ? 'text-negative' : budgetRatio >= 0.8 ? 'text-warning' : 'text-ink-faint',
          )}>
            {Math.round(budgetRatio * 100)}% of run budget
          </span>
        )}
      </div>

      {summary ? (
        <>
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-mono text-lg text-ink-hi tnum">{formatUsd(summary.estimatedCostUsd)}</span>
            <span className="font-mono text-[10px] text-ink-faint">
              {summary.budgetUsd ? `${formatUsd(summary.budgetUsd)} cap` : 'No run cap'}
            </span>
          </div>
          {budgetRatio !== null && (
            <div className="h-1.5 overflow-hidden rounded-full bg-void">
              <div
                className={cx('h-full', budgetRatio >= 1 ? 'bg-negative' : budgetRatio >= 0.8 ? 'bg-warning' : 'bg-accent')}
                style={{ width: `${String(Math.min(100, Math.max(1, budgetRatio * 100)))}%` }}
              />
            </div>
          )}
          {budgetRatio !== null && budgetRatio >= 1 && (
            <p className="text-[10.5px] text-negative">Budget exhausted · next turn requires approval.</p>
          )}
          <SpendSparkline points={summary.daily} />
          {summary.models.length > 0 && (
            <div className="flex flex-col gap-1 border-t border-hair/60 pt-1.5">
              {[...summary.models]
                .sort((a, b) => b.estimatedCostUsd - a.estimatedCostUsd)
                .slice(0, 4)
                .map((model) => (
                  <div key={model.model} className="flex items-center justify-between gap-2 font-mono text-[10px]">
                    <span className="min-w-0 truncate text-ink-lo" title={model.model}>{model.model}</span>
                    <span className="shrink-0 text-ink-faint tnum">
                      {formatTokens(model.inputTokens + model.cachedTokens + model.outputTokens)} · {formatUsd(model.estimatedCostUsd)}
                    </span>
                  </div>
                ))}
            </div>
          )}
          {summary.unpricedDispatches > 0 && (
            <p className="text-[10px] text-warning">
              {summary.unpricedDispatches} dispatch{summary.unpricedDispatches === 1 ? '' : 'es'} excluded: no pricing configured.
            </p>
          )}
        </>
      ) : (
        <p className="text-2xs text-ink-faint">Complete a priced agent turn to see spend and model analytics.</p>
      )}
    </section>
  );
}
