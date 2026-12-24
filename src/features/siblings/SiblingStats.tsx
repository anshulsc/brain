import { useQuery } from '@tanstack/react-query';
import { Dumbbell, ExternalLink, Wallet } from 'lucide-react';

import { fetchSiblingStats, type GymStats, type MoneyStats } from '@/core/domain/siblings';
import { cx } from '@/core/utils/cx';

/**
 * The two sibling ASCA apps' headline numbers.
 *
 * ADR 0002 §F4/§F5: Vault owns money and Asca Gym owns workouts, and Brain must
 * not rebuild either. This is the compromise the ADR actually proposed — Brain
 * shows the number and links out to whoever owns it. Everything here is
 * read-only and deliberately shallow: the moment it starts to look like a
 * budgeting screen it has become the thing the ADR forbids.
 *
 * Staleness is fine. This is another app's data, changing on its own schedule,
 * and refetching it on every focus would be noise for a panel you glance at.
 */
const HOUR = 60 * 60 * 1000;

const GYM_URL = (import.meta.env.VITE_GYM_URL || '').trim();
const VAULT_URL = (import.meta.env.VITE_VAULT_URL || '').trim();

export function SiblingStats() {
  const q = useQuery({
    queryKey: ['siblings'],
    queryFn: () => fetchSiblingStats(),
    staleTime: HOUR,
    // A sibling app being unreachable is not an error worth retrying hard, and
    // never worth blocking the dashboard on.
    retry: 1,
  });

  // No skeleton: this is a secondary panel, and a placeholder that resolves to
  // "nothing to show" is worse than the panel simply appearing when it can.
  if (q.isPending || q.isError) return null;
  const { gym, money } = q.data;
  if (!gym && !money) return null;

  return (
    <section aria-labelledby="siblings-h" className="flex flex-col gap-4">
      <div className="flex items-baseline justify-between gap-4 border-b border-hair pb-2">
        <h2 id="siblings-h" className="text-2xs uppercase tracking-[0.14em] text-ink-lo">
          Elsewhere
        </h2>
        <span className="text-2xs text-ink-faint">read-only</span>
      </div>

      <div className="flex flex-col gap-5">
        {gym && <GymPanel stats={gym} />}
        {money && <MoneyPanel stats={money} />}
      </div>
    </section>
  );
}

function PanelHead({
  icon,
  name,
  href,
}: {
  icon: React.ReactNode;
  name: string;
  href: string;
}) {
  if (!href) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-ink">
        {icon}
        {name}
      </span>
    );
  }
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className={cx(
        'group inline-flex items-center gap-1.5 text-xs text-ink',
        'hover:text-accent transition-colors duration-(--duration-micro)',
      )}
    >
      {icon}
      {name}
      <ExternalLink
        size={11}
        strokeWidth={1.5}
        aria-hidden
        className="text-ink-faint group-hover:text-accent"
      />
    </a>
  );
}

/** One number and its label. Tabular so a column of them lines up. */
function Stat({ value, label, tone }: { value: string; label: string; tone?: 'warn' }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span
        className={cx(
          'text-sm tabular-nums',
          tone === 'warn' ? 'text-warning' : 'text-ink-hi',
        )}
      >
        {value}
      </span>
      <span className="text-2xs text-ink-faint">{label}</span>
    </div>
  );
}

function GymPanel({ stats }: { stats: GymStats }) {
  return (
    <div className="flex flex-col gap-2.5">
      <PanelHead
        icon={<Dumbbell size={12} strokeWidth={1.5} aria-hidden />}
        name="Workouts"
        href={GYM_URL}
      />
      <div className="grid grid-cols-3 gap-3">
        <Stat value={String(stats.last7)} label="this week" />
        <Stat value={String(stats.last30)} label="last 30 days" />
        <Stat
          value={stats.volume7 > 0 ? `${(stats.volume7 / 1000).toFixed(1)}t` : '—'}
          label="volume, 7d"
        />
      </div>
      {stats.last && (
        <p className="text-2xs text-ink-faint">
          Last: {stats.last.dayType ?? 'session'} on {stats.last.date} · {stats.days} days logged
        </p>
      )}
    </div>
  );
}

function MoneyPanel({ stats }: { stats: MoneyStats }) {
  // Over budget is the one thing worth colouring: it is the only state here
  // that asks you to do something.
  const over = stats.budget > 0 && stats.spent > stats.budget;
  const pct = stats.budget > 0 ? Math.round((stats.spent / stats.budget) * 100) : null;

  return (
    <div className="flex flex-col gap-2.5">
      <PanelHead
        icon={<Wallet size={12} strokeWidth={1.5} aria-hidden />}
        name="Vault"
        href={VAULT_URL}
      />
      <div className="grid grid-cols-3 gap-3">
        <Stat value={`€${String(stats.spent)}`} label="cycle spend" {...(over ? { tone: 'warn' as const } : {})} />
        <Stat value={stats.budget > 0 ? `€${String(stats.budget)}` : '—'} label="budgeted" />
        <Stat
          value={pct === null ? '—' : `${String(pct)}%`}
          label="of budget"
          {...(over ? { tone: 'warn' as const } : {})}
        />
      </div>
      <p className="text-2xs text-ink-faint">
        Since {stats.cycleStart}
        {stats.top && ` · most on ${stats.top.name} (€${String(stats.top.amount)})`}
      </p>
    </div>
  );
}
