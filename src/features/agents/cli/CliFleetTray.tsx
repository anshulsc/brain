import { useState } from 'react';
import { ChevronDown, ChevronRight, RefreshCw, Terminal } from 'lucide-react';

import { ProviderIcon } from '@/components/icons/AgentIcons';
import type { AiCliAgentInfo } from '@/core/desktop/aiBridge';
import { cx } from '@/core/utils/cx';
import type { AgentId } from '../studio/agentMeta';

export function CliFleetTray({
  agents,
  onPickAgent,
  onRefresh,
}: {
  agents: readonly AiCliAgentInfo[];
  onPickAgent: (agentId: AgentId) => void;
  onRefresh: () => void;
}) {
  const [open, setOpen] = useState(true);
  const installedCount = agents.filter((a) => a.installed).length;

  return (
    <div className="shrink-0 border-t border-hair px-2 py-2">
      <div className="flex items-center justify-between gap-1 px-1">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => { setOpen((v) => !v); }}
          className="flex min-w-0 items-center gap-1 text-2xs font-medium text-ink-lo hover:text-ink-hi"
        >
          {open ? (
            <ChevronDown size={11} className="text-ink-faint" aria-hidden />
          ) : (
            <ChevronRight size={11} className="text-ink-faint" aria-hidden />
          )}
          <Terminal size={11} className="text-ink-faint" aria-hidden />
          <span>Agents</span>
          <span className="font-mono text-[10px] text-ink-faint">
            {String(installedCount)}/{String(agents.length)}
          </span>
        </button>
        <button
          type="button"
          aria-label="Refresh CLIs and workspaces"
          title="Refresh"
          onClick={onRefresh}
          className="grid size-5 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi"
        >
          <RefreshCw size={11} aria-hidden />
        </button>
      </div>

      {open && (
        <div className="mt-1.5 flex flex-wrap gap-1 px-0.5">
          {agents.map((agent) => (
            <button
              key={agent.id}
              type="button"
              title={
                agent.installed
                  ? `New ${agent.label} session (${agent.binary}${agent.version ? ` v${agent.version}` : ''})`
                  : agent.authHint
              }
              onClick={() => { onPickAgent(agent.id); }}
              className={cx(
                'inline-flex items-center gap-1.5 rounded-xs border px-1.5 py-0.5 text-2xs transition-colors',
                agent.installed
                  ? 'border-hair bg-inset text-ink hover:border-soft hover:bg-raised hover:text-ink-hi'
                  : 'border-hair/60 text-ink-faint opacity-55 hover:opacity-90',
              )}
            >
              <ProviderIcon provider={agent.id} size={12} />
              <span>{agent.label}</span>
              {agent.installed && agent.version && (
                <span className="font-mono text-[9px] text-ink-faint">v{agent.version}</span>
              )}
              <span
                className={cx(
                  'size-1.5 rounded-full',
                  agent.installed ? 'bg-positive' : 'bg-ink-faint/60',
                )}
              />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
