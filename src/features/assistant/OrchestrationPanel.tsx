import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowUpRight, Bot, Check, GitBranch, Play, RefreshCw, ShieldAlert, Square, X } from 'lucide-react';

import { ProviderIcon } from '@/components/icons/AgentIcons';
import { assistantBridge, bridgeError, type AiCliAgentInfo } from '@/core/desktop/aiBridge';
import {
  orchestrationBridge,
  type OrchRun,
  type OrchRunDetail,
} from '@/core/desktop/orchestrationBridge';
import { useUi } from '@/core/state/ui';

const REFRESH_EVENT_KINDS: ReadonlySet<string> = new Set([
  'run-updated',
  'run-deleted',
  'gate-opened',
  'gate-resolved',
]);

export function OrchestrationPanel() {
  const navigate = useNavigate();
  const closeAssistant = useUi((s) => s.closeAssistant);
  const [agents, setAgents] = useState<AiCliAgentInfo[]>([]);
  const [runs, setRuns] = useState<OrchRun[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<OrchRunDetail | null>(null);
  const [steerText, setSteerText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mountedRef = useRef(false);

  const loadAgents = useCallback(() => {
    void assistantBridge().listCliAgents().then(
      (cliList) => {
        if (!mountedRef.current) return;
        setAgents(cliList);
        setError(null);
      },
      (err: unknown) => {
        if (mountedRef.current) setError(bridgeError(err));
      },
    );
  }, []);

  const loadRuns = useCallback(() => {
    void orchestrationBridge().listRuns().then(
      (runList) => {
        if (!mountedRef.current) return;
        setRuns(runList);
        setSelectedId((prev) => prev ?? runList[0]?.id ?? null);
        setError(null);
      },
      (err: unknown) => {
        if (mountedRef.current) setError(bridgeError(err));
      },
    );
  }, []);

  const loadDetail = useCallback((runId: string | null) => {
    if (!runId) {
      if (mountedRef.current) setDetail(null);
      return;
    }
    void orchestrationBridge().getRun(runId).then(
      (next) => { if (mountedRef.current) setDetail(next); },
      (err: unknown) => { if (mountedRef.current) setError(bridgeError(err)); },
    );
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    loadAgents();
    loadRuns();
    return () => { mountedRef.current = false; };
  }, [loadAgents, loadRuns]);

  useEffect(() => {
    if (!selectedId) return;
    let active = true;
    void orchestrationBridge().getRun(selectedId).then(
      (next) => { if (active) setDetail(next); },
      (err: unknown) => { if (active) setError(bridgeError(err)); },
    );
    return () => { active = false; };
  }, [selectedId]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = orchestrationBridge().onEvent((event) => {
      if (!('runId' in event) || !REFRESH_EVENT_KINDS.has(event.kind)) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        loadRuns();
        loadDetail(selectedId);
      }, 200);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsubscribe();
    };
  }, [loadDetail, loadRuns, selectedId]);

  const resolveGate = async (gateId: string, approve: boolean): Promise<void> => {
    setBusy(true);
    try {
      const updated = await orchestrationBridge().resolveGate(gateId, approve);
      if (!mountedRef.current) return;
      if (updated) setDetail(updated);
      setError(null);
    } catch (err) {
      if (mountedRef.current) setError(bridgeError(err));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const cancelRun = async (runId: string): Promise<void> => {
    setBusy(true);
    try {
      const updated = await orchestrationBridge().cancelRun(runId);
      if (!mountedRef.current) return;
      if (updated) setDetail(updated);
      loadRuns();
    } catch (err) {
      if (mountedRef.current) setError(bridgeError(err));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const steer = async (dispatchId: string): Promise<void> => {
    const msg = steerText.trim();
    if (!msg) return;
    setBusy(true);
    try {
      const updated = await orchestrationBridge().steerDispatch(dispatchId, msg);
      if (!mountedRef.current) return;
      if (updated) setDetail(updated);
      setSteerText('');
      setError(null);
    } catch (err) {
      if (mountedRef.current) setError(bridgeError(err));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const pendingGates = detail?.gates.filter((g) => g.status === 'pending') ?? [];

  return (
    <div className="flex flex-col gap-4 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-medium text-ink-hi">
          <Bot size={14} strokeWidth={1.5} className="text-accent" aria-hidden />
          <span>Local Agent CLIs</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              closeAssistant();
              void navigate('/agents');
            }}
            className="inline-flex items-center gap-1 rounded-xs border border-hair px-2 py-0.5 text-2xs text-ink-hi hover:border-soft hover:bg-raised"
          >
            Agent Studio <ArrowUpRight size={11} aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => {
              loadAgents();
              loadRuns();
            }}
            className="inline-flex items-center gap-1 rounded-xs px-1.5 py-0.5 text-2xs text-ink-lo hover:bg-raised hover:text-ink-hi"
          >
            <RefreshCw size={11} strokeWidth={1.5} aria-hidden />
          </button>
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {agents.map((agent) => (
          <span
            key={agent.id}
            className={
              agent.installed
                ? 'inline-flex items-center gap-1.5 rounded-xs border border-hair bg-raised px-2 py-0.5 text-2xs text-ink-hi'
                : 'inline-flex items-center gap-1.5 rounded-xs border border-hair/60 bg-inset px-2 py-0.5 text-2xs text-ink-faint opacity-60'
            }
          >
            <ProviderIcon provider={agent.id} size={12} />
            <span>{agent.label}</span>
            <span className={agent.installed ? 'size-1.5 rounded-full bg-positive' : 'size-1.5 rounded-full bg-ink-faint'} />
          </span>
        ))}
      </div>

      {error && (
        <p role="alert" className="rounded-xs border border-danger/40 bg-danger/10 px-2.5 py-1.5 text-danger">
          {error}
        </p>
      )}

      {runs.length === 0 ? (
        <div className="rounded-(--radius-glass) border border-hair bg-raised/30 p-4 text-center text-ink-lo">
          No orchestrated runs yet. Ask Brain in Chat to propose a multi-agent run across installed CLIs.
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-1.5" role="list" aria-label="Orchestration runs">
            {runs.map((run) => (
              <button
                key={run.id}
                type="button"
                onClick={() => { setSelectedId(run.id); }}
                className={
                  selectedId === run.id
                    ? 'rounded-xs border border-accent bg-raised px-2 py-1 text-left text-2xs text-ink-hi'
                    : 'rounded-xs border border-hair bg-raised/40 px-2 py-1 text-left text-2xs text-ink-lo hover:text-ink-hi'
                }
              >
                <span className="font-medium">{run.objective.slice(0, 36)}</span>
                <span className="ml-1.5 text-ink-faint">({run.status})</span>
              </button>
            ))}
          </div>

          {detail && (
            <div className="flex flex-col gap-3 rounded-(--radius-glass) border border-hair bg-raised/30 p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-medium text-ink-hi">{detail.run.objective}</p>
                  <p className="text-2xs text-ink-faint">
                    {detail.run.id} · {detail.run.status} · DAG: {detail.convergence}
                  </p>
                </div>
                {detail.run.status === 'active' && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => { void cancelRun(detail.run.id); }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-xs border border-danger/40 px-2 py-1 text-2xs text-danger hover:bg-danger/10 disabled:opacity-50"
                  >
                    <Square size={10} strokeWidth={1.75} aria-hidden /> Stop run
                  </button>
                )}
              </div>

              {pendingGates.map((gate) => (
                <div key={gate.id} className="flex flex-col gap-2 rounded-xs border border-accent/50 bg-base p-2.5">
                  <div className="flex items-center gap-1.5 font-medium text-ink-hi">
                    <ShieldAlert size={13} strokeWidth={1.5} className="text-accent" aria-hidden />
                    <span>Approval gate · {gate.taskId}</span>
                  </div>
                  <p className="text-ink">{gate.question}</p>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => { void resolveGate(gate.id, true); }}
                      className="inline-flex items-center gap-1 rounded-xs bg-accent px-2.5 py-1 text-2xs font-medium text-canvas disabled:opacity-50"
                    >
                      <Check size={11} strokeWidth={2} aria-hidden /> Approve
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => { void resolveGate(gate.id, false); }}
                      className="inline-flex items-center gap-1 rounded-xs border border-hair px-2.5 py-1 text-2xs text-ink-lo hover:text-ink-hi disabled:opacity-50"
                    >
                      <X size={11} strokeWidth={2} aria-hidden /> Reject
                    </button>
                  </div>
                </div>
              ))}

              <ul className="flex flex-col gap-2">
                {detail.tasks.map((task) => {
                  const disp = detail.dispatches.findLast((d) => d.taskId === task.id);
                  return (
                    <li key={task.id} className="rounded-xs border border-hair bg-base/70 p-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-ink-hi">{task.title}</span>
                        <span className="text-2xs text-ink-faint">
                          {task.agentId} · {task.status}
                        </span>
                      </div>
                      {disp?.branchName && (
                        <p className="mt-0.5 flex items-center gap-1 font-mono text-2xs text-ink-lo">
                          <GitBranch size={11} strokeWidth={1.5} aria-hidden /> {disp.branchName}
                        </p>
                      )}
                      {task.summary && <p className="mt-1 text-ink">{task.summary}</p>}
                      {disp && (disp.status === 'running' || disp.status === 'settled') && detail.run.status === 'active' && (
                        <form
                          className="mt-2 flex gap-1.5"
                          onSubmit={(e) => {
                            e.preventDefault();
                            void steer(disp.id);
                          }}
                        >
                          <input
                            type="text"
                            value={steerText}
                            onChange={(e) => { setSteerText(e.target.value); }}
                            placeholder={`Steer ${task.agentId}…`}
                            className="min-w-0 flex-1 rounded-xs border border-hair bg-base px-2 py-1 text-2xs text-ink-hi focus:border-accent focus:outline-none"
                          />
                          <button
                            type="submit"
                            disabled={busy || !steerText.trim()}
                            className="inline-flex items-center gap-1 rounded-xs border border-hair px-2 py-1 text-2xs text-ink-hi hover:bg-raised disabled:opacity-50"
                          >
                            <Play size={10} strokeWidth={1.75} aria-hidden /> Send
                          </button>
                        </form>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
