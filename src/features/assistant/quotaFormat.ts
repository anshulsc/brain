import type { AiAccountSummary } from '@/core/desktop/aiBridge';

export function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return String(tokens);
}

export function formatUsd(usd: number): string {
  if (usd <= 0) return '$0.00';
  if (usd < 0.01) return '<$0.01';
  return `$${usd.toFixed(2)}`;
}

export function formatResetCountdown(resetsAt: number | null, nowMs = Date.now()): string | null {
  if (resetsAt === null || resetsAt <= nowMs) return null;
  const sec = Math.ceil((resetsAt - nowMs) / 1000);
  if (sec < 60) return `${String(sec)}s`;
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `${String(mins)}m`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${String(hrs)}h ${String(rem)}m` : `${String(hrs)}h`;
}

export function accountQuotaPercent(account: AiAccountSummary): {
  percent: number | null;
  label: string;
} {
  const { usage } = account;
  if (usage.cooldownUntil !== null && usage.cooldownUntil > Date.now()) {
    const wait = formatResetCountdown(usage.cooldownUntil);
    return { percent: 100, label: wait ? `Rate-limited · resets ${wait}` : 'Rate-limited' };
  }
  if (
    usage.oauthSession?.usedPercent !== null &&
    usage.oauthSession?.usedPercent !== undefined
  ) {
    const wk = usage.oauthWeekly?.usedPercent;
    const label =
      wk !== null && wk !== undefined
        ? `5h ${String(usage.oauthSession.usedPercent)}% · 7d ${String(wk)}%`
        : `5h ${String(usage.oauthSession.usedPercent)}%`;
    return {
      percent: Math.max(usage.oauthSession.usedPercent, wk ?? 0),
      label,
    };
  }
  if (
    usage.oauthWeekly?.usedPercent !== null &&
    usage.oauthWeekly?.usedPercent !== undefined
  ) {
    return {
      percent: usage.oauthWeekly.usedPercent,
      label: `7d ${String(usage.oauthWeekly.usedPercent)}%`,
    };
  }
  if (usage.rateLimitTokens?.usedPercent !== null && usage.rateLimitTokens?.usedPercent !== undefined) {
    return {
      percent: usage.rateLimitTokens.usedPercent,
      label: `TPM ${String(usage.rateLimitTokens.usedPercent)}%`,
    };
  }
  if (
    usage.rateLimitRequests?.usedPercent !== null &&
    usage.rateLimitRequests?.usedPercent !== undefined
  ) {
    return {
      percent: usage.rateLimitRequests.usedPercent,
      label: `RPM ${String(usage.rateLimitRequests.usedPercent)}%`,
    };
  }
  if (usage.dailyPercent !== null) {
    return {
      percent: usage.dailyPercent,
      label: `${String(usage.dailyPercent)}% of daily cap`,
    };
  }
  return {
    percent: null,
    label: `${formatCompactTokens(usage.inputTokensToday + usage.outputTokensToday)} today`,
  };
}

export function quotaBarTone(percent: number): string {
  if (percent >= 90) return 'bg-negative';
  if (percent >= 70) return 'bg-warning';
  return 'bg-positive';
}

export function isLoginRunning(
  login: { phase: string } | null,
): boolean {
  return (
    login !== null &&
    (login.phase === 'starting' || login.phase === 'waiting' || login.phase === 'verifying')
  );
}
