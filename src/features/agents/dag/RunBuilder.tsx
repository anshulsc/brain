import { useState } from 'react';
import { ArrowUp, FolderGit2, Layers, Loader2, Zap } from 'lucide-react';

import type { AiCliAgentInfo } from '@/core/desktop/aiBridge';
import {
  orchestrationBridge,
  type OrchCreateRunInput,
  type OrchPermissionMode,
  type OrchRepoSelection,
  type OrchRunDetail,
  type OrchWorkerMode,
  type OrchWorktreeMode,
} from '@/core/desktop/orchestrationBridge';
import { cx } from '@/core/utils/cx';
import { TYPE_META } from '@/core/domain/nodeMeta';
import { useNodes } from '@/core/data/queries';
import type { BrainNode } from '@/types/node';
import { repoBasename, type AgentId, type EffortChoice } from '../studio/agentMeta';
import {
  addContextChip,
  formatWorkspaceContextChips,
  type WorkspaceContextChip,
} from '../chat/contextChips';
import { DagTaskEditor, type DraftDagTask } from './DagTaskEditor';
import { QuickLaunchComposer } from '../chat/QuickLaunchComposer';

function formatAttachedNodesContext(nodes: readonly BrainNode[]): string {
  if (nodes.length === 0) return '';
  const blocks = nodes.map((n) => {
    const parts = [`### ${n.title} (${TYPE_META[n.type].label})`];
    if (n.tags.length > 0) parts.push(`Tags: ${n.tags.join(', ')}`);
    if (n.summary?.trim()) parts.push(`Summary: ${n.summary.trim()}`);
    if (n.body?.trim()) parts.push(n.body.trim().slice(0, 4000));
    return parts.join('\n');
  });
  return `\n\n## Attached Brain Context\n\n${blocks.join('\n\n---\n\n')}`;
}

type LaunchMode = 'quick' | 'dag';

interface Props {
  agents: readonly AiCliAgentInfo[];
  initialAgent?: AgentId;
  initialRepoPath?: string | null;
  initialPrompt?: string;
  initialAttachedNodeIds?: readonly string[];
  defaultMode?: LaunchMode;
  onCreated: (detail: OrchRunDetail) => void;
  onCancel?: () => void;
}

function firstInstalled(agents: readonly AiCliAgentInfo[]): AgentId {
  return agents.find((a) => a.installed)?.id ?? 'kimi';
}

export function RunBuilder({
  agents,
  initialAgent,
  initialRepoPath,
  initialPrompt = '',
  initialAttachedNodeIds = [],
  defaultMode = 'quick',
  onCreated,
  onCancel,
}: Props) {
  const [mode, setMode] = useState<LaunchMode>(defaultMode);
  const [transport, setTransport] = useState<'cli' | 'acp'>('cli');
  const [workerMode, setWorkerMode] = useState<OrchWorkerMode>('code');
  const [repo, setRepo] = useState<OrchRepoSelection | null>(() =>
    initialRepoPath
      ? { path: initialRepoPath, name: repoBasename(initialRepoPath), isGitRepo: true, branch: null }
      : null,
  );
  const [selectedAgents, setSelectedAgents] = useState<AgentId[]>(() => [
    initialAgent ?? firstInstalled(agents),
  ]);
  const [modelByAgent, setModelByAgent] = useState<Partial<Record<AgentId, string>>>({});
  const [effortByAgent, setEffortByAgent] = useState<Partial<Record<AgentId, EffortChoice>>>({});
  const [permissionMode, setPermissionMode] = useState<OrchPermissionMode>('workspace-write');
  const [worktreeMode, setWorktreeMode] = useState<OrchWorktreeMode>('current');
  const [prompt, setPrompt] = useState(initialPrompt);
  const [attachedNodeIds, setAttachedNodeIds] = useState<string[]>(() => [...initialAttachedNodeIds]);
  const [contextChips, setContextChips] = useState<WorkspaceContextChip[]>([]);
  const [objective, setObjective] = useState('');
  const { data: brainNodes } = useNodes();
  const [dagTasks, setDagTasks] = useState<DraftDagTask[]>(() => [
    {
      id: 't1',
      title: '',
      spec: '',
      agentId: initialAgent ?? firstInstalled(agents),
      model: '',
      effort: 'default',
      worktreeMode: 'new-branch',
      deps: [],
    },
  ]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const readOnlyWorkerMode = workerMode === 'plan' || workerMode === 'architect' || workerMode === 'review';

  const pickFolder = async (): Promise<void> => {
    try {
      const picked = await orchestrationBridge().pickRepo();
      if (!picked) return;
      setRepo(picked);
      if (!picked.isGitRepo) {
        setWorktreeMode('current');
        setDagTasks((prev) =>
          prev.map((t) => (t.worktreeMode === 'new-branch' ? { ...t, worktreeMode: 'current' } : t)),
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const runCreate = async (input: OrchCreateRunInput): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      onCreated(await orchestrationBridge().createRun({ ...input, transport }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const submitQuick = (): void => {
    const cleanPrompt = prompt.trim();
    if (!cleanPrompt || busy) return;
    const effectiveMode: OrchWorktreeMode = repo?.isGitRepo
      ? worktreeMode
      : worktreeMode === 'new-branch'
        ? 'current'
        : worktreeMode;
    const attachedSet = new Set(attachedNodeIds);
    const attachedNodes = brainNodes.filter((n) => attachedSet.has(n.id));
    const shortTitle = cleanPrompt.split('\n')[0]?.slice(0, 72) || 'Agent task';
    void (async () => {
      const wsContext = await formatWorkspaceContextChips(repo?.path ?? null, contextChips);
      const fullSpec = `${cleanPrompt}${formatAttachedNodesContext(attachedNodes)}${wsContext}`;
      await runCreate({
        objective: shortTitle,
        ...(repo ? { repoPath: repo.path } : {}),
        tasks: selectedAgents.map((agentId, index) => {
          const model = modelByAgent[agentId]?.trim();
          const effort = effortByAgent[agentId];
          const label = agents.find((a) => a.id === agentId)?.label ?? agentId;
          return {
            id: `w${String(index + 1)}`,
            title: selectedAgents.length > 1 ? `${label}: ${shortTitle}` : shortTitle,
            spec: fullSpec,
            agentId,
            mode: workerMode,
            permissionMode,
            worktreeMode: effectiveMode,
            ...(model ? { model } : {}),
            ...(effort && effort !== 'default' ? { effort } : {}),
          };
        }),
      });
    })();
  };

  const submitDag = (): void => {
    if (busy) return;
    const cleanObjective = objective.trim() || dagTasks[0]?.title.trim() || '';
    if (!cleanObjective) { setError('Add an objective or first step title.'); return; }
    if (dagTasks.some((t) => !t.title.trim() || !t.spec.trim())) {
      setError('Every DAG step needs a title and instructions.');
      return;
    }
    void runCreate({
      objective: cleanObjective,
      ...(repo ? { repoPath: repo.path } : {}),
      tasks: dagTasks.map((t) => ({
        id: t.id,
        title: t.title.trim(),
        spec: t.spec.trim(),
        agentId: t.agentId,
        mode: workerMode,
        permissionMode,
        worktreeMode: repo?.isGitRepo
          ? t.worktreeMode
          : t.worktreeMode === 'new-branch'
            ? 'current'
            : t.worktreeMode,
        ...(t.model.trim() ? { model: t.model.trim() } : {}),
        ...(t.effort !== 'default' ? { effort: t.effort } : {}),
        ...(t.deps.length > 0 ? { deps: t.deps } : {}),
      })),
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto px-6 py-8">
      <div className={cx('mx-auto flex w-full max-w-2xl flex-col gap-5', mode === 'quick' && 'my-auto pb-10')}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="font-display text-xl text-ink-hi">New workspace</h1>
            <p className="mt-0.5 text-xs text-ink-lo">
              Launch an isolated coding agent or fan out across multiple CLIs.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div role="tablist" aria-label="Launch mode" className="glide relative flex rounded-sm border border-hair bg-base p-0.5">
              {([['quick', 'Agent', Zap], ['dag', 'Task DAG', Layers]] as const).map(([id, label, Icon]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={mode === id}
                  onClick={() => { setMode(id); }}
                  className={cx(
                    'inline-flex items-center gap-1 rounded-xs px-2.5 py-1 text-2xs transition-colors',
                    mode === id ? 'bg-raised text-ink-hi' : 'text-ink-lo hover:text-ink-hi',
                  )}
                >
                  <Icon size={11} aria-hidden /> {label}
                </button>
              ))}
            </div>
            {onCancel && (
              <button
                type="button"
                onClick={onCancel}
                className="rounded-sm px-2.5 py-1 text-xs text-ink-lo hover:bg-raised hover:text-ink-hi"
              >
                Cancel
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-2 rounded-sm border border-hair bg-inset px-3 py-1.5 text-2xs text-ink-lo">
            Agent mode
            <select
              aria-label="Worker mode"
              value={workerMode}
              onChange={(event) => {
                const next = event.target.value as OrchWorkerMode;
                setWorkerMode(next);
                if (next === 'plan' || next === 'architect' || next === 'review') {
                  setPermissionMode('read-only');
                } else if (permissionMode === 'read-only' && next === 'code') {
                  setPermissionMode('workspace-write');
                }
              }}
              className="bg-base text-ink-hi focus:outline-none"
            >
              <option value="code">Coder</option>
              <option value="plan">Plan · read-only</option>
              <option value="architect">Architect · read-only</option>
              <option value="review">Reviewer · read-only</option>
              <option value="debug">Debugger</option>
            </select>
          </label>
          {readOnlyWorkerMode && (
            <span className="text-2xs text-ink-faint">Read-only sandbox enforced for every task</span>
          )}
          <label className="inline-flex items-center gap-2 rounded-sm border border-hair bg-inset px-3 py-1.5 text-2xs text-ink-lo">
            <input
              type="checkbox"
              checked={transport === 'acp'}
              onChange={(event) => { setTransport(event.target.checked ? 'acp' : 'cli'); }}
              className="accent-current"
            />
            Use ACP when supported <span className="text-ink-faint">(falls back to CLI streaming)</span>
          </label>
        </div>

        {mode === 'quick' ? (
          <QuickLaunchComposer
            agents={agents}
            repo={repo}
            selectedAgents={selectedAgents}
            modelByAgent={modelByAgent}
            effortByAgent={effortByAgent}
            permissionMode={permissionMode}
            worktreeMode={worktreeMode}
            prompt={prompt}
            brainNodes={brainNodes}
            attachedNodeIds={attachedNodeIds}
            contextChips={contextChips}
            busy={busy}
            onPickFolder={() => { void pickFolder(); }}
            onPermissionChange={(next) => {
              if (!readOnlyWorkerMode) setPermissionMode(next);
            }}
            onWorktreeChange={setWorktreeMode}
            onPromptChange={setPrompt}
            onToggleNode={(nodeId) => {
              setAttachedNodeIds((prev) =>
                prev.includes(nodeId) ? prev.filter((id) => id !== nodeId) : [...prev, nodeId],
              );
            }}
            onAddContextChip={(chip) => {
              setContextChips((prev) => addContextChip(prev, chip));
            }}
            onRemoveContextChip={(chipId) => {
              setContextChips((prev) => prev.filter((c) => c.id !== chipId));
            }}
            onToggleAgent={(id, multi) => {
              setSelectedAgents((prev) => {
                if (!multi) return [id];
                if (prev.includes(id)) return prev.length > 1 ? prev.filter((x) => x !== id) : prev;
                return [...prev, id];
              });
            }}
            onModelChange={(agentId, value) => {
              setModelByAgent((prev) => ({ ...prev, [agentId]: value }));
            }}
            onEffortChange={(agentId, value) => {
              setEffortByAgent((prev) => ({ ...prev, [agentId]: value }));
            }}
            onSubmit={submitQuick}
          />
        ) : (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-hair bg-inset px-3 py-2">
              <button
                type="button"
                onClick={() => { void pickFolder(); }}
                className="inline-flex min-w-0 items-center gap-1.5 text-xs text-ink-hi hover:text-accent"
              >
                <FolderGit2 size={13} className="shrink-0 text-ink-faint" aria-hidden />
                <span className="truncate">{repo ? repo.name : 'Choose repository…'}</span>
              </button>
              {repo && <span className="truncate font-mono text-2xs text-ink-faint">{repo.path}</span>}
            </div>
            <input
              type="text"
              value={objective}
              onChange={(e) => { setObjective(e.target.value); }}
              placeholder="Pipeline objective (e.g., Audit auth, patch bug, add tests)"
              className="rounded-md border border-hair bg-inset px-3.5 py-2 text-sm text-ink-hi focus:border-soft focus:outline-none"
            />
            <DagTaskEditor
              agents={agents}
              tasks={dagTasks}
              hasGitRepo={repo?.isGitRepo === true}
              onAdd={() => {
                setDagTasks((prev) => [
                  ...prev,
                  {
                    id: `t${String(prev.length + 1)}`,
                    title: '',
                    spec: '',
                    agentId: firstInstalled(agents),
                    model: '',
                    effort: 'default',
                    worktreeMode: repo?.isGitRepo ? 'new-branch' : 'current',
                    deps: [],
                  },
                ]);
              }}
              onUpdate={(index, patch) => {
                setDagTasks((prev) => prev.map((item, idx) => (idx === index ? { ...item, ...patch } : item)));
              }}
              onToggleDep={(index, depId) => {
                setDagTasks((prev) =>
                  prev.map((item, idx) =>
                    idx !== index
                      ? item
                      : {
                          ...item,
                          deps: item.deps.includes(depId)
                            ? item.deps.filter((d) => d !== depId)
                            : [...item.deps, depId],
                        },
                  ),
                );
              }}
              onRemove={(index) => {
                const removed = dagTasks[index]?.id;
                setDagTasks((prev) =>
                  prev
                    .filter((_, idx) => idx !== index)
                    .map((t) => (removed ? { ...t, deps: t.deps.filter((d) => d !== removed) } : t)),
                );
              }}
            />
            <div className="flex justify-end">
              <button
                type="button"
                disabled={busy}
                onClick={submitDag}
                className="inline-flex items-center gap-1.5 rounded-sm bg-accent px-3.5 py-1.5 text-xs font-medium text-void hover:bg-accent/90 disabled:opacity-50"
              >
                {busy ? <Loader2 size={13} className="animate-spin" aria-hidden /> : <ArrowUp size={13} aria-hidden />}
                {busy ? 'Launching…' : 'Launch Task DAG'}
              </button>
            </div>
          </div>
        )}

        {error && (
          <p role="alert" className="rounded-sm border border-negative/40 bg-negative/10 px-3 py-2 text-xs text-negative">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
