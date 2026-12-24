import type { OrchRunDetail } from '@/core/desktop/orchestrationBridge';
import type { NodeType } from '@/types/node';
import { repoBasename, type DiffSummary } from './agentMeta';

export interface SaveNodeDraft {
  title: string;
  body: string;
  adrBody?: string;
  summary?: string;
  tags: string[];
  defaultType?: NodeType;
  linkedNodeId?: string;
}

function sanitizeTag(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28);
}

/** Builds a concise Architecture Decision Record (ADR) draft from an orchestration run. */
export function buildAutoAdrBody(
  detail: OrchRunDetail,
  diffSummary?: DiffSummary | null,
): string {
  const { run, tasks, dispatches } = detail;
  const repoLabel = repoBasename(run.repoPath);
  const branches = Array.from(
    new Set(dispatches.map((d) => d.branchName).filter((b): b is string => Boolean(b))),
  );
  const verificationLines = dispatches
    .flatMap((d) => d.verification?.checks ?? [])
    .map((c) => `- [${c.passed ? 'PASS' : 'FAIL'}] \`${c.name}\` (\`${c.command}\`)`);

  const lines: string[] = [
    `## Status`,
    `${run.status === 'completed' ? 'Accepted' : 'Proposed'} · ${new Date(run.updatedAt).toISOString().slice(0, 10)}`,
    '',
    '## Context',
    run.objective,
    ...(run.repoPath ? ['', `Workspace: \`${repoLabel}\`${branches.length ? ` · Branch: \`${branches.join('`, `')}\`` : ''}`] : []),
    '',
    '## Decision & Implementation',
    ...tasks.map((t) => {
      const outcome = t.summary?.trim() || 'Completed without summary.';
      return `### ${t.title} (${t.agentId})\n${outcome.slice(0, 2_000)}`;
    }),
  ];

  if (diffSummary && diffSummary.files.length > 0) {
    lines.push(
      '',
      `## Files Touched (+${String(diffSummary.added)} / -${String(diffSummary.removed)})`,
      ...diffSummary.files.slice(0, 24).map((f) => `- \`${f.code}\` \`${f.path}\``),
    );
  }

  if (verificationLines.length > 0) {
    lines.push('', '## Verification Proof', ...verificationLines);
  }

  return lines.join('\n').trim();
}

/** Builds a rich Markdown Brain Node draft from an orchestration session detail. */
export function buildSessionNodeDraft(
  detail: OrchRunDetail,
  diffSummary?: DiffSummary | null,
  linkedNodeId?: string,
): SaveNodeDraft {
  const { run, tasks, dispatches, messages } = detail;
  const repoLabel = repoBasename(run.repoPath);
  const agentsUsed = Array.from(new Set(tasks.map((t) => t.agentId)));
  const branches = Array.from(
    new Set(
      dispatches
        .map((d) => d.branchName)
        .filter((b): b is string => typeof b === 'string' && b.length > 0),
    ),
  );

  const lines: string[] = [];
  lines.push('## Session Overview');
  lines.push('');
  lines.push(`- **Status:** ${run.status}`);
  if (run.repoPath) lines.push(`- **Workspace:** \`${run.repoPath}\``);
  if (branches.length > 0) lines.push(`- **Branch:** \`${branches.join('`, `')}\``);
  if (agentsUsed.length > 0) lines.push(`- **Agents:** ${agentsUsed.join(', ')}`);
  if (diffSummary && (diffSummary.files.length > 0 || diffSummary.added > 0 || diffSummary.removed > 0)) {
    lines.push(
      `- **Diff:** ${String(diffSummary.files.length)} file(s) (+${String(diffSummary.added)} / -${String(diffSummary.removed)})`,
    );
  }
  lines.push('');
  lines.push('## Objective');
  lines.push('');
  lines.push(run.objective);

  if (tasks.length > 0) {
    lines.push('');
    lines.push('## Tasks & Outcomes');
    for (const task of tasks) {
      const dispatch = dispatches.findLast((d) => d.taskId === task.id) ?? null;
      const modelNote = task.model ? ` · ${task.model}` : '';
      lines.push('');
      lines.push(`### ${task.title}`);
      lines.push(`*${task.agentId}${modelNote} — ${task.status}*`);
      lines.push('');
      if (task.spec.trim() && task.spec.trim() !== run.objective.trim()) {
        lines.push('**Prompt:**');
        lines.push(task.spec.trim());
        lines.push('');
      }
      if (task.summary?.trim()) {
        lines.push('**Summary:**');
        lines.push(task.summary.trim());
        lines.push('');
      } else if (dispatch && dispatch.lastOutputTail.trim()) {
        const tail = dispatch.lastOutputTail.trim().slice(-2400);
        lines.push('**Output Excerpt:**');
        lines.push('```');
        lines.push(tail);
        lines.push('```');
        lines.push('');
      }
      if (task.evidence?.trim()) {
        lines.push('**Verification Evidence:**');
        lines.push(task.evidence.trim());
        lines.push('');
      }
    }
  }

  const noteworthy = messages.filter((m) => m.body.trim().length > 0).slice(-12);
  if (noteworthy.length > 0) {
    lines.push('');
    lines.push('## Follow-ups & Notes');
    lines.push('');
    for (const msg of noteworthy) {
      const who =
        msg.fromHandle === 'owner'
          ? 'You'
          : msg.fromHandle === 'coordinator'
            ? 'Coordinator'
            : msg.fromHandle || 'Worker';
      lines.push(`- **${who}:** ${msg.body.trim().replace(/\n+/g, ' ')}`);
    }
  }

  const rawTags = ['agent-session', ...agentsUsed, ...(run.repoPath ? [repoLabel] : [])];
  const tags = Array.from(new Set(rawTags.map(sanitizeTag).filter(Boolean))).slice(0, 6);
  const summaryParts = [
    `${run.status} session`,
    ...(agentsUsed.length > 0 ? [`via ${agentsUsed.join(', ')}`] : []),
    ...(run.repoPath ? [`in ${repoLabel}`] : []),
  ];

  return {
    title: run.objective.slice(0, 120),
    summary: summaryParts.join(' '),
    body: lines.join('\n').trim(),
    adrBody: buildAutoAdrBody(detail, diffSummary),
    tags,
    defaultType: 'note',
    ...(linkedNodeId ? { linkedNodeId } : {}),
  };
}
