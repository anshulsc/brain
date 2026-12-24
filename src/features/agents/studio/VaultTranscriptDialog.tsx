import { useEffect, useState } from 'react';
import { FileCheck2, Loader2, Play, TerminalSquare } from 'lucide-react';

import { Markdown } from '@/components/Markdown';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import {
  orchestrationBridge,
  type OrchVaultEntryDetail,
  type OrchVaultTurn,
} from '@/core/desktop/orchestrationBridge';
import type { SaveNodeDraft } from './sessionNodeDraft';

const ROLE_LABELS: Record<OrchVaultTurn['role'], string> = {
  user: 'You',
  assistant: 'Assistant',
  system: 'System',
  tool: 'Tool',
};

function transcriptMarkdown(detail: OrchVaultEntryDetail): string {
  return [
    `## ${detail.agentId} Session`,
    detail.workspacePath ? `- **Workspace:** \`${detail.workspacePath}\`` : '',
    detail.branchName ? `- **Branch:** \`${detail.branchName}\`` : '',
    detail.sessionId ? `- **Session ID:** \`${detail.sessionId}\`` : '',
    `- **Messages:** ${String(detail.messageCount)}`,
    '',
    '## Transcript',
    ...detail.turns.flatMap((turn) => ['', `### ${ROLE_LABELS[turn.role]}`, '', turn.text]),
  ].filter((line, index) => line || index >= 4).join('\n');
}

function buildVaultNodeDraft(detail: OrchVaultEntryDetail): SaveNodeDraft {
  const body = transcriptMarkdown(detail);
  const firstUser = detail.turns.find((turn) => turn.role === 'user')?.text ?? detail.snippet;
  const firstAssistant = detail.turns.find((turn) => turn.role === 'assistant')?.text ?? '';
  return {
    title: detail.title.slice(0, 120),
    summary: `Imported from ${detail.agentId} session${detail.workspacePath ? ` in ${detail.workspacePath}` : ''}`,
    body,
    adrBody: [
      '## Status',
      'Proposed',
      '',
      '## Context',
      firstUser.slice(0, 4_000),
      '',
      '## Decision',
      firstAssistant.slice(0, 4_000) || 'Review the linked session and record the decision.',
      '',
      '## Session',
      body.slice(0, 12_000),
    ].join('\n'),
    tags: ['session-vault', detail.agentId],
    defaultType: 'note',
  };
}

interface Props {
  entryId: string;
  onClose: () => void;
  onResume: (detail: OrchVaultEntryDetail) => void;
  onOpenPty: (detail: OrchVaultEntryDetail) => void;
  onSave: (draft: SaveNodeDraft) => void;
}

export default function VaultTranscriptDialog({ entryId, onClose, onResume, onOpenPty, onSave }: Props) {
  const [state, setState] = useState<{
    entryId: string;
    detail: OrchVaultEntryDetail | null;
    error: string | null;
  }>({ entryId: '', detail: null, error: null });

  useEffect(() => {
    let active = true;
    void orchestrationBridge().getVaultEntry(entryId).then(
      (detail) => {
        if (active) {
          setState({
            entryId,
            detail,
            error: detail ? null : 'This session transcript is no longer available.',
          });
        }
      },
      (error: unknown) => {
        if (active) {
          setState({ entryId, detail: null, error: error instanceof Error ? error.message : String(error) });
        }
      },
    );
    return () => { active = false; };
  }, [entryId]);

  const current = state.entryId === entryId ? state : null;
  const detail = current?.detail ?? null;
  const canResume = Boolean(detail?.workspacePath);

  return (
    <Dialog
      open
      onClose={onClose}
      title={detail?.title ?? 'Session transcript'}
      wide
      heading={<span className="block truncate text-sm font-medium text-ink-hi">{detail?.title ?? 'Session transcript'}</span>}
      footer={(
        <>
          <span className="mr-auto text-2xs text-ink-faint">
            {detail && !canResume ? 'Resume needs a workspace path in the transcript.' : ''}
          </span>
          <Button variant="ghost" disabled={!detail} onClick={() => { if (detail) onSave(buildVaultNodeDraft(detail)); }}>
            <FileCheck2 size={13} aria-hidden /> Save as Node / ADR
          </Button>
          <Button variant="ghost" disabled={!canResume} onClick={() => { if (detail) onOpenPty(detail); }}>
            <TerminalSquare size={13} aria-hidden /> Open in PTY
          </Button>
          <Button variant="accent" disabled={!canResume} onClick={() => { if (detail) onResume(detail); }}>
            <Play size={13} aria-hidden /> Resume in Agent Studio
          </Button>
        </>
      )}
    >
      {!current ? (
        <div className="flex min-h-56 items-center justify-center gap-2 text-xs text-ink-faint">
          <Loader2 size={15} className="animate-spin" aria-hidden /> Loading full transcript…
        </div>
      ) : current.error ? (
        <p role="alert" className="rounded-sm border border-negative/30 bg-negative/5 p-3 text-xs text-negative">
          {current.error}
        </p>
      ) : detail ? (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-2xs text-ink-faint">
            <span>{detail.agentId} · {String(detail.messageCount)} messages</span>
            {detail.workspacePath && <span className="truncate" title={detail.workspacePath}>{detail.workspacePath}</span>}
            {detail.branchName && <span>{detail.branchName}</span>}
            {detail.sessionId && <span>Session {detail.sessionId}</span>}
          </div>
          {detail.truncated && (
            <p className="rounded-sm bg-warning/10 px-3 py-2 text-2xs text-warning">
              This transcript exceeds 256 KiB. The oldest retained portion is shown.
            </p>
          )}
          {detail.turns.length === 0 ? (
            <p className="py-8 text-center text-xs text-ink-faint">No readable messages in this transcript.</p>
          ) : detail.turns.map((turn, index) => (
            <article key={`${String(index)}:${turn.role}`} className="border-l-2 border-hair pl-3">
              <h3 className="mb-2 text-2xs font-semibold uppercase tracking-[0.14em] text-ink-faint">
                {ROLE_LABELS[turn.role]}
              </h3>
              <Markdown source={turn.text} variant="document" />
            </article>
          ))}
        </div>
      ) : null}
    </Dialog>
  );
}
