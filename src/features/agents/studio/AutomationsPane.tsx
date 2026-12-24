import { useCallback, useEffect, useState } from 'react';
import {
  Bell,
  BellOff,
  Bot,
  Clock,
  FileText,
  Inbox,
  Play,
  Plus,
  Trash2,
} from 'lucide-react';

import type { AiCliAgentInfo } from '@/core/desktop/aiBridge';
import {
  orchestrationBridge,
  type OrchAutomation,
  type OrchPermissionMode,
} from '@/core/desktop/orchestrationBridge';
import { cx } from '@/core/utils/cx';
import { repoBasename, type AgentId } from './agentMeta';

const CRON_PRESETS = [
  { label: 'Weekdays 8:30', value: '@weekdays' },
  { label: 'Daily 9:00', value: '@daily' },
  { label: 'Hourly', value: '@hourly' },
  { label: 'Weekly Mon 9:00', value: '@weekly' },
] as const;

interface Props {
  workspacePath: string | null;
  agents: readonly AiCliAgentInfo[];
  defaultAgentId: AgentId;
  onOpenBotFile: (workspacePath: string, relPath: string) => void;
  onOpenRun: (runId: string) => void;
}

export function AutomationsPane({
  workspacePath,
  agents,
  defaultAgentId,
  onOpenBotFile,
  onOpenRun,
}: Props) {
  const [items, setItems] = useState<OrchAutomation[]>([]);
  const [view, setView] = useState<'scheduled' | 'review'>('scheduled');
  const [notificationsMuted, setNotificationsMuted] = useState(() => window.localStorage.getItem('brain.notifications.muted') === 'true');
  const [name, setName] = useState('');
  const [cron, setCron] = useState('@weekdays');
  const [agentId, setAgentId] = useState<AgentId>(defaultAgentId);
  const [permissionMode, setPermissionMode] = useState<OrchPermissionMode>('workspace-write');
  const [prompt, setPrompt] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    void orchestrationBridge()
      .listAutomations()
      .then((list) => { setItems(list); })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    load();
    return orchestrationBridge().onEvent((ev) => {
      if (ev.kind === 'automations-changed') load();
    });
  }, [load]);

  const handleCreate = (e: React.SyntheticEvent): void => {
    e.preventDefault();
    if (!name.trim() || !prompt.trim()) return;
    setError(null);
    void orchestrationBridge()
      .saveAutomation({
        name: name.trim(),
        cron: cron.trim() || '@daily',
        enabled: true,
        workspacePath,
        agentId,
        permissionMode,
        prompt: prompt.trim(),
      })
      .then(() => {
        setName('');
        setPrompt('');
        load();
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : String(err));
      });
  };

  const handleToggle = (item: OrchAutomation): void => {
    void orchestrationBridge()
      .saveAutomation({
        id: item.id,
        name: item.name,
        cron: item.cron,
        enabled: !item.enabled,
        workspacePath: item.workspacePath,
        agentId: item.agentId,
        model: item.model,
        permissionMode: item.permissionMode,
        prompt: item.prompt,
      })
      .then(load)
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : String(err));
      });
  };

  const handleRunNow = (item: OrchAutomation): void => {
    setBusyId(item.id);
    setError(null);
    void orchestrationBridge()
      .runAutomationNow(item.id)
      .then((detail) => {
        load();
        if (detail) onOpenRun(detail.run.id);
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => { setBusyId(null); });
  };

  const handleDelete = (id: string): void => {
    void orchestrationBridge()
      .deleteAutomation(id)
      .then(load)
      .catch(() => undefined);
  };

  const reviewItems = items.filter((item) => item.lastRunId && item.lastStatus !== 'running' && item.lastStatus !== 'idle' && item.reviewedAt === null);

  const toggleNotifications = (): void => {
    const next = !notificationsMuted;
    void orchestrationBridge().setNotificationsMuted(next).then(() => {
      window.localStorage.setItem('brain.notifications.muted', String(next));
      setNotificationsMuted(next);
    }).catch((err: unknown) => { setError(err instanceof Error ? err.message : String(err)); });
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-void px-6 py-5">
      <div className="mx-auto flex max-w-3xl flex-col gap-5">
        <header className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <Bot size={16} className="text-accent" aria-hidden />
            <h2 className="font-display text-base font-medium text-ink-hi">
              Scheduled Automations &amp; Markdown Bots
            </h2>
          </div>
          <p className="text-xs text-ink-lo">
            Run recurring background agents on a local cron schedule. Each bot stores its editable persona
            and rolling learnings in plain <code className="font-mono text-ink-hi">SOUL.md</code> and{' '}
            <code className="font-mono text-ink-hi">MEMORY.md</code> files.
          </p>
        </header>

        <div className="flex items-center justify-between gap-2">
          <div role="tablist" aria-label="Automation views" className="glide relative flex rounded-sm border border-hair bg-base p-0.5">
            <button type="button" role="tab" aria-selected={view === 'scheduled'} onClick={() => { setView('scheduled'); }} className={cx('rounded-xs px-3 py-1 text-2xs', view === 'scheduled' ? 'bg-raised text-ink-hi' : 'text-ink-faint')}>Scheduled</button>
            <button type="button" role="tab" aria-selected={view === 'review'} onClick={() => { setView('review'); }} className={cx('inline-flex items-center gap-1.5 rounded-xs px-3 py-1 text-2xs', view === 'review' ? 'bg-raised text-ink-hi' : 'text-ink-faint')}>
              <Inbox size={11} aria-hidden /> Review Inbox ({String(reviewItems.length)})
            </button>
          </div>
          <button type="button" aria-label={notificationsMuted ? 'Unmute agent notifications' : 'Mute agent notifications'} onClick={toggleNotifications} className="inline-flex items-center gap-1.5 rounded-sm border border-hair px-2.5 py-1 text-2xs text-ink-lo">
            {notificationsMuted ? <BellOff size={12} aria-hidden /> : <Bell size={12} aria-hidden />}
            {notificationsMuted ? 'Muted' : 'Notifications'}
          </button>
        </div>

        {view === 'review' ? (
          <section aria-label="Automation review inbox" className="flex flex-col gap-2">
            {reviewItems.length === 0 ? (
              <p className="rounded-md border border-dashed border-hair py-10 text-center text-xs text-ink-faint">No completed background runs awaiting review.</p>
            ) : reviewItems.map((item) => (
              <article key={item.id} className="flex items-center justify-between gap-3 rounded-md border border-hair bg-base p-3.5">
                <div>
                  <h3 className="text-xs font-medium text-ink-hi">{item.name}</h3>
                  <p className="mt-0.5 text-2xs text-ink-faint">{item.lastStatus} · run {item.lastRunId}</p>
                </div>
                <button type="button" onClick={() => {
                  if (item.lastRunId) onOpenRun(item.lastRunId);
                  void orchestrationBridge().reviewAutomation(item.id).then(load).catch(() => undefined);
                }} className="rounded-xs bg-accent px-3 py-1.5 text-2xs font-medium text-void">Review run</button>
              </article>
            ))}
          </section>
        ) : null}

        {/* Create New Automation Form */}
        <form
          onSubmit={handleCreate}
          className={cx('flex flex-col gap-3 rounded-md border border-hair bg-base p-4', view === 'review' && 'hidden')}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-ink-hi">New Scheduled Bot</span>
            <div className="flex flex-wrap gap-1">
              {CRON_PRESETS.map((p) => (
                <button
                  key={p.value}
                  type="button"
                  onClick={() => { setCron(p.value); }}
                  className={cx(
                    'rounded-xs px-1.5 py-0.5 font-mono text-[10px]',
                    cron === p.value
                      ? 'bg-accent/18 text-accent'
                      : 'bg-inset text-ink-faint hover:text-ink-hi',
                  )}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid gap-2 sm:grid-cols-3">
            <input
              type="text"
              value={name}
              onChange={(e) => { setName(e.target.value); }}
              placeholder="Bot name (e.g. Morning Health Sweep)"
              className="rounded-sm border border-hair bg-inset px-2.5 py-1.5 text-xs text-ink-hi placeholder:text-ink-faint focus:border-soft focus:outline-none sm:col-span-2"
            />
            <input
              type="text"
              value={cron}
              onChange={(e) => { setCron(e.target.value); }}
              placeholder="30 8 * * 1-5 or @daily"
              className="rounded-sm border border-hair bg-inset px-2.5 py-1.5 font-mono text-xs text-ink-hi placeholder:text-ink-faint focus:border-soft focus:outline-none"
            />
          </div>

          <textarea
            rows={3}
            value={prompt}
            onChange={(e) => { setPrompt(e.target.value); }}
            placeholder="What should this bot check, summarize, or fix on every scheduled run?"
            className="resize-none rounded-sm border border-hair bg-inset px-2.5 py-2 text-xs text-ink-hi placeholder:text-ink-faint focus:border-soft focus:outline-none"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <select
                value={agentId}
                onChange={(e) => { setAgentId(e.target.value as AgentId); }}
                className="rounded-xs border border-hair bg-inset px-2 py-1 text-2xs text-ink-hi focus:outline-none"
              >
                {(agents.length > 0 ? agents : [{ id: defaultAgentId, label: defaultAgentId }]).map((a) => (
                  <option key={a.id} value={a.id} className="bg-base">
                    {a.label}
                  </option>
                ))}
              </select>
              <select
                value={permissionMode}
                onChange={(e) => { setPermissionMode(e.target.value as OrchPermissionMode); }}
                className="rounded-xs border border-hair bg-inset px-2 py-1 text-2xs text-ink-hi focus:outline-none"
              >
                <option value="read-only" className="bg-base">Read-only (Seatbelt)</option>
                <option value="workspace-write" className="bg-base">Workspace write</option>
                <option value="ask" className="bg-base">Ask</option>
              </select>
              <span className="font-mono text-[10.5px] text-ink-faint">
                {workspacePath ? `Folder: ${repoBasename(workspacePath)}` : 'No folder attached'}
              </span>
            </div>

            <button
              type="submit"
              disabled={!name.trim() || !prompt.trim()}
              className="inline-flex items-center gap-1.5 rounded-sm bg-accent px-3 py-1.5 text-xs font-medium text-void hover:opacity-90 disabled:opacity-40"
            >
              <Plus size={12} aria-hidden /> Create Automation
            </button>
          </div>
          {error && <p className="text-2xs text-negative">{error}</p>}
        </form>

        {/* Active Automations List */}
        {view === 'scheduled' && (items.length === 0 ? (
          <p className="rounded-md border border-dashed border-hair py-10 text-center text-xs text-ink-faint">
            No scheduled bots yet. Create one above to scaffold its <code className="font-mono">SOUL.md</code> &amp;{' '}
            <code className="font-mono">MEMORY.md</code>.
          </p>
        ) : (
          <ul className="flex flex-col gap-2.5">
            {items.map((item) => {
              const soulRel =
                item.workspacePath && item.soulPath.startsWith(`${item.workspacePath}/`)
                  ? item.soulPath.slice(item.workspacePath.length + 1)
                  : null;
              const memRel =
                item.workspacePath && item.memoryPath.startsWith(`${item.workspacePath}/`)
                  ? item.memoryPath.slice(item.workspacePath.length + 1)
                  : null;
              return (
                <li
                  key={item.id}
                  className="flex flex-col gap-2 rounded-md border border-hair bg-base p-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={item.enabled}
                        onClick={() => { handleToggle(item); }}
                        className={cx(
                          'h-4 w-7 shrink-0 rounded-full p-0.5 transition-colors',
                          item.enabled ? 'bg-positive' : 'bg-hair',
                        )}
                      >
                        <span
                          className={cx(
                            'block size-3 rounded-full bg-void transition-transform',
                            item.enabled && 'translate-x-3',
                          )}
                        />
                      </button>
                      <span className="truncate text-xs font-semibold text-ink-hi">{item.name}</span>
                      <span className="rounded-xs bg-inset px-1.5 py-0.5 font-mono text-[10px] text-accent">
                        {item.cron}
                      </span>
                      <span className="font-mono text-[10px] text-ink-faint">{item.agentId}</span>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() => { handleRunNow(item); }}
                        className="inline-flex h-6 items-center gap-1 rounded-xs border border-soft bg-raised px-2 text-[11px] text-ink-hi hover:border-accent disabled:opacity-50"
                      >
                        <Play size={10} aria-hidden /> Run now
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete ${item.name}`}
                        onClick={() => { handleDelete(item.id); }}
                        className="grid size-6 place-items-center rounded-xs text-ink-faint hover:bg-negative/15 hover:text-negative"
                      >
                        <Trash2 size={11} aria-hidden />
                      </button>
                    </div>
                  </div>

                  <p className="line-clamp-2 text-xs text-ink-lo">{item.prompt}</p>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hair/60 pt-2 font-mono text-[10.5px] text-ink-faint">
                    <span className="inline-flex items-center gap-1.5">
                      <Clock size={10} aria-hidden />
                      {item.nextRunAt
                        ? `Next: ${new Date(item.nextRunAt).toLocaleString()}`
                        : 'Paused'}
                      {item.lastRunId && (
                        <button
                          type="button"
                          onClick={() => { onOpenRun(item.lastRunId as string); }}
                          className="ml-2 text-accent hover:underline"
                        >
                          Last run ({item.lastStatus})
                        </button>
                      )}
                    </span>

                    <div className="flex items-center gap-1.5">
                      {item.workspacePath && soulRel && (
                        <button
                          type="button"
                          onClick={() => { onOpenBotFile(item.workspacePath as string, soulRel); }}
                          className="inline-flex items-center gap-1 rounded-xs border border-hair bg-inset px-1.5 py-0.5 text-ink-lo hover:text-ink-hi"
                        >
                          <FileText size={10} aria-hidden /> SOUL.md
                        </button>
                      )}
                      {item.workspacePath && memRel && (
                        <button
                          type="button"
                          onClick={() => { onOpenBotFile(item.workspacePath as string, memRel); }}
                          className="inline-flex items-center gap-1 rounded-xs border border-hair bg-inset px-1.5 py-0.5 text-ink-lo hover:text-ink-hi"
                        >
                          <FileText size={10} aria-hidden /> MEMORY.md
                        </button>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        ))}
      </div>
    </div>
  );
}
