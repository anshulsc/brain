import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUp,
  AtSign,
  Bug,
  Check,
  CheckCircle2,
  Compass,
  FileText,
  FolderGit2,
  GitBranch,
  Hash,
  Loader2,
  Plus,
  Search,
  SearchCheck,
  Shield,
  Sparkles,
  X,
} from 'lucide-react';

import { ProviderIcon } from '@/components/icons/AgentIcons';
import type { AiCliAgentInfo } from '@/core/desktop/aiBridge';
import {
  orchestrationBridge,
  type OrchPermissionMode,
  type OrchRepoSelection,
  type OrchWorkspaceSkill,
  type OrchWorktreeMode,
} from '@/core/desktop/orchestrationBridge';
import { SkillSlashPopover } from '../studio/RuleSkillPopover';
import { cx } from '@/core/utils/cx';
import { TYPE_META } from '@/core/domain/nodeMeta';
import { useUi } from '@/core/state/ui';
import type { BrainNode } from '@/types/node';
import {
  EFFORT_CHOICES,
  PERMISSION_CHOICES,
  permissionBadgeClass,
  permissionMeta,
  type AgentId,
  type EffortChoice,
} from '../studio/agentMeta';
import {
  BRAIN_FILE_DRAG_MIME,
  chipLabel,
  makeFileChip,
  makeRepoMapChip,
  type WorkspaceContextChip,
} from './contextChips';

const PROMPT_PRESETS = [
  {
    id: 'plan',
    label: 'Plan',
    icon: Compass,
    template:
      'Inspect the codebase and write a concrete, step-by-step implementation plan with exact file paths, edge cases, and a verification strategy before editing files.\n\nGoal: ',
  },
  {
    id: 'bug',
    label: 'Fix Bug',
    icon: Bug,
    template:
      'Reproduce and diagnose the root cause, implement a minimal targeted fix, add a regression test, and verify the test suite and typecheck pass.\n\nIssue: ',
  },
  {
    id: 'review',
    label: 'Code Review',
    icon: SearchCheck,
    template:
      'Audit the target code or recent git diff for correctness bugs, security issues, performance regressions, and missing test coverage. Report prioritized findings with exact file paths and line references.\n\nScope: ',
  },
  {
    id: 'tests',
    label: 'Write Tests',
    icon: CheckCircle2,
    template:
      'Write focused unit and integration tests covering happy paths, edge cases, and error paths. Run the test suite to verify every test passes.\n\nTarget: ',
  },
  {
    id: 'refactor',
    label: 'Refactor',
    icon: Sparkles,
    template:
      'Refactor the target module for clarity, modularity, and strict typing without changing external behavior. Verify typecheck, lint, and tests remain green.\n\nTarget: ',
  },
  {
    id: 'docs',
    label: 'Docs',
    icon: FileText,
    template:
      'Write crisp, structured Markdown documentation covering architecture, key interfaces, and usage examples grounded directly in the code.\n\nTopic: ',
  },
] as const;

interface Props {
  agents: readonly AiCliAgentInfo[];
  repo: OrchRepoSelection | null;
  selectedAgents: readonly AgentId[];
  modelByAgent: Partial<Record<AgentId, string>>;
  effortByAgent: Partial<Record<AgentId, EffortChoice>>;
  permissionMode: OrchPermissionMode;
  worktreeMode: OrchWorktreeMode;
  prompt: string;
  brainNodes: readonly BrainNode[];
  attachedNodeIds: readonly string[];
  contextChips?: readonly WorkspaceContextChip[];
  busy: boolean;
  onPickFolder: () => void;
  onPermissionChange: (mode: OrchPermissionMode) => void;
  onWorktreeChange: (mode: OrchWorktreeMode) => void;
  onPromptChange: (value: string) => void;
  onToggleNode: (nodeId: string) => void;
  onAddContextChip?: (chip: WorkspaceContextChip) => void;
  onRemoveContextChip?: (chipId: string) => void;
  onToggleAgent: (id: AgentId, multi: boolean) => void;
  onModelChange: (agentId: AgentId, value: string) => void;
  onEffortChange: (agentId: AgentId, value: EffortChoice) => void;
  onSubmit: () => void;
}

export function QuickLaunchComposer({
  agents,
  repo,
  selectedAgents,
  modelByAgent,
  effortByAgent,
  permissionMode,
  worktreeMode,
  prompt,
  brainNodes,
  attachedNodeIds,
  contextChips = [],
  busy,
  onPickFolder,
  onPermissionChange,
  onWorktreeChange,
  onPromptChange,
  onToggleNode,
  onAddContextChip,
  onRemoveContextChip,
  onToggleAgent,
  onModelChange,
  onEffortChange,
  onSubmit,
}: Props) {
  const [nodePickerOpen, setNodePickerOpen] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [nodeQuery, setNodeQuery] = useState('');
  const [skills, setSkills] = useState<OrchWorkspaceSkill[]>([]);
  const [skillPickerDismissed, setSkillPickerDismissed] = useState(false);
  const [pickerPos, setPickerPos] = useState<{ top: number; left: number } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const nodeBtnRef = useRef<HTMLButtonElement>(null);
  const nodeMenuRef = useRef<HTMLDivElement>(null);
  const openNewNode = useUi((s) => s.openNewNode);

  const primaryAgentId = selectedAgents[0] ?? agents.find((a) => a.installed)?.id ?? 'kimi';
  const primaryMeta = agents.find((a) => a.id === primaryAgentId);
  const primaryModels = primaryMeta?.models ?? [{ id: '', label: 'CLI default' }];
  const currentModel = modelByAgent[primaryAgentId] ?? '';
  const isCustomModel = currentModel !== '' && !primaryModels.some((m) => m.id === currentModel);
  const currentEffort = effortByAgent[primaryAgentId] ?? 'default';

  const attachedNodes = useMemo(() => {
    const idSet = new Set(attachedNodeIds);
    return brainNodes.filter((n) => idSet.has(n.id));
  }, [attachedNodeIds, brainNodes]);

  useEffect(() => {
    let active = true;
    void orchestrationBridge()
      .listWorkspaceRulesAndSkills(repo?.path ?? null)
      .then((result) => {
        if (active) setSkills(result.skills);
      })
      .catch(() => {
        if (active) setSkills([]);
      });
    return () => { active = false; };
  }, [repo?.path]);

  const filteredNodes = useMemo(() => {
    const q = nodeQuery.trim().toLowerCase();
    const list = q
      ? brainNodes.filter(
          (n) =>
            n.title.toLowerCase().includes(q) ||
            n.type.toLowerCase().includes(q) ||
            n.tags.some((t) => t.toLowerCase().includes(q)),
        )
      : brainNodes;
    return list.slice(0, 14);
  }, [brainNodes, nodeQuery]);

  useEffect(() => {
    if (!nodePickerOpen) return;
    const updatePos = (): void => {
      const btn = nodeBtnRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const width = 300;
      const maxLeft = Math.max(12, window.innerWidth - width - 12);
      const left = Math.min(Math.max(12, rect.right - width), maxLeft);
      const top = Math.min(rect.bottom + 6, Math.max(12, window.innerHeight - 320));
      setPickerPos({ top, left });
    };
    updatePos();

    const onMouseDown = (e: MouseEvent): void => {
      const target = e.target as Node | null;
      if (!target) return;
      if (nodeBtnRef.current?.contains(target) || nodeMenuRef.current?.contains(target)) return;
      setNodePickerOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setNodePickerOpen(false);
    };
    window.addEventListener('resize', updatePos);
    window.addEventListener('scroll', updatePos, true);
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('resize', updatePos);
      window.removeEventListener('scroll', updatePos, true);
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [nodePickerOpen]);

  const applyPreset = (template: string): void => {
    const current = prompt.trim();
    const next = current && !current.startsWith(template.slice(0, 24))
      ? `${template}${current}`
      : template;
    onPromptChange(next);
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(next.length, next.length);
    });
  };

  return (
    <div className="flex flex-col gap-2">
      {/* Prompt template presets */}
      <div className="flex flex-wrap items-center gap-1.5">
        {PROMPT_PRESETS.map((preset) => {
          const Icon = preset.icon;
          return (
            <button
              key={preset.id}
              type="button"
              onClick={() => { applyPreset(preset.template); }}
              className="inline-flex items-center gap-1 rounded-full border border-hair bg-base px-2.5 py-1 text-[11px] text-ink-lo transition-colors hover:border-soft hover:bg-raised hover:text-ink-hi"
            >
              <Icon size={11} className="text-accent" aria-hidden />
              <span>{preset.label}</span>
            </button>
          );
        })}
      </div>

      <div
        onDragOver={(e) => {
          if (onAddContextChip && e.dataTransfer.types.includes(BRAIN_FILE_DRAG_MIME)) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
            if (!dragActive) setDragActive(true);
          }
        }}
        onDragLeave={() => { setDragActive(false); }}
        onDrop={(e) => {
          const rel = e.dataTransfer.getData(BRAIN_FILE_DRAG_MIME);
          setDragActive(false);
          if (!rel || !onAddContextChip) return;
          e.preventDefault();
          onAddContextChip(makeFileChip(rel));
        }}
        className={cx(
          'chat-box flex flex-col overflow-hidden rounded-md border bg-inset transition-[border-color,box-shadow] duration-(--duration-std)',
          dragActive ? 'border-accent' : 'border-soft',
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hair px-3 py-2">
          <button
            type="button"
            onClick={onPickFolder}
            className="inline-flex min-w-0 items-center gap-1.5 rounded-xs px-1.5 py-0.5 text-xs text-ink-lo hover:bg-raised hover:text-ink-hi"
          >
            <FolderGit2 size={13} className="shrink-0 text-ink-faint" aria-hidden />
            <span className="truncate font-medium text-ink-hi">
              {repo ? repo.name : 'Attach repository…'}
            </span>
            {repo?.branch && (
              <span className="inline-flex items-center gap-1 font-mono text-2xs text-ink-faint">
                <GitBranch size={10} aria-hidden /> {repo.branch}
              </span>
            )}
          </button>

          <div className="flex items-center gap-1.5">
            {repo && onAddContextChip && (
              <button
                type="button"
                title="Attach workspace git diff (#diff) to prompt"
                onClick={() => { onAddContextChip({ id: 'diff', kind: 'diff' }); }}
                className={cx(
                  'inline-flex items-center gap-1 rounded-xs border px-2 py-0.5 text-2xs transition-colors',
                  contextChips.some((c) => c.kind === 'diff')
                    ? 'border-accent/45 bg-accent/10 text-ink-hi'
                    : 'border-hair text-ink-lo hover:bg-raised hover:text-ink-hi',
                )}
              >
                <Hash size={11} className="text-accent" aria-hidden />
                <span>diff</span>
              </button>
            )}

            {repo && onAddContextChip && (
              <button
                type="button"
                title="Attach ranked repository symbols and architecture (#repomap) to prompt"
                onClick={() => { onAddContextChip(makeRepoMapChip()); }}
                className={cx(
                  'inline-flex items-center gap-1 rounded-xs border px-2 py-0.5 text-2xs transition-colors',
                  contextChips.some((c) => c.kind === 'repomap')
                    ? 'border-accent/45 bg-accent/10 text-ink-hi'
                    : 'border-hair text-ink-lo hover:bg-raised hover:text-ink-hi',
                )}
              >
                <Hash size={11} className="text-accent" aria-hidden />
                <span>repomap</span>
              </button>
            )}

            <button
              ref={nodeBtnRef}
              type="button"
              aria-haspopup="dialog"
              aria-expanded={nodePickerOpen}
              title="Attach Brain Nodes as prompt context"
              onClick={() => { setNodePickerOpen((v) => !v); }}
              className={cx(
                'inline-flex items-center gap-1 rounded-xs border px-2 py-0.5 text-2xs transition-colors',
                attachedNodes.length > 0 || nodePickerOpen
                  ? 'border-accent/45 bg-accent/10 text-ink-hi'
                  : 'border-hair text-ink-lo hover:bg-raised hover:text-ink-hi',
              )}
            >
              <AtSign size={11} className="text-accent" aria-hidden />
              <span>Brain Node</span>
              {attachedNodes.length > 0 && (
                <span className="rounded-full bg-accent px-1 font-mono text-[10px] font-medium text-void">
                  {String(attachedNodes.length)}
                </span>
              )}
            </button>

            <label
              title={permissionMeta(permissionMode)?.description}
              className={cx(
                'inline-flex items-center gap-1 rounded-xs border px-1.5 py-0.5 text-2xs font-medium transition-colors',
                permissionBadgeClass(permissionMode),
              )}
            >
              <Shield size={10} className="shrink-0" aria-hidden />
              <select
                aria-label="Agent permission level"
                value={permissionMode}
                onChange={(e) => { onPermissionChange(e.target.value as OrchPermissionMode); }}
                className="bg-transparent text-[11px] focus:outline-none"
              >
                {PERMISSION_CHOICES.map((p) => (
                  <option key={p.id} value={p.id} className="bg-base text-ink-hi">
                    {p.label}
                  </option>
                ))}
              </select>
            </label>

            <select
              aria-label="Worktree isolation"
              value={worktreeMode}
              onChange={(e) => { onWorktreeChange(e.target.value as OrchWorktreeMode); }}
              className="rounded-xs px-1.5 py-0.5 text-2xs text-ink-lo hover:bg-raised hover:text-ink-hi focus:outline-none"
            >
              <option value="new-branch" disabled={!repo?.isGitRepo}>Isolated worktree</option>
              <option value="current">Shared folder</option>
              <option value="none">No repo</option>
            </select>
          </div>
        </div>

        {/* Attached Brain Node & Workspace # Context chips */}
        {(attachedNodes.length > 0 || contextChips.length > 0) && (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-hair/70 bg-base/45 px-3 py-1.5">
            <span className="text-[10px] uppercase tracking-[0.12em] text-ink-faint">Context:</span>
            {contextChips.map((chip) => (
              <span
                key={chip.id}
                className="inline-flex max-w-52 items-center gap-1 rounded-xs border border-soft bg-raised px-1.5 py-0.5 font-mono text-[11px] text-ink-hi"
              >
                <span className="truncate">{chipLabel(chip)}</span>
                {onRemoveContextChip && (
                  <button
                    type="button"
                    aria-label={`Remove ${chipLabel(chip)}`}
                    onClick={() => { onRemoveContextChip(chip.id); }}
                    className="text-ink-faint hover:text-ink-hi"
                  >
                    <X size={10} aria-hidden />
                  </button>
                )}
              </span>
            ))}
            {attachedNodes.map((node) => (
              <span
                key={node.id}
                className="inline-flex max-w-52 items-center gap-1 rounded-xs border border-accent/30 bg-accent/10 px-1.5 py-0.5 text-[11px] text-ink-hi"
              >
                <span className="font-mono text-[9px] uppercase text-accent">
                  {TYPE_META[node.type].label}
                </span>
                <span className="truncate">{node.title}</span>
                <button
                  type="button"
                  aria-label={`Remove ${node.title}`}
                  onClick={() => { onToggleNode(node.id); }}
                  className="text-ink-faint hover:text-ink-hi"
                >
                  <X size={10} aria-hidden />
                </button>
              </span>
            ))}
          </div>
        )}

        <div className="relative">
          <SkillSlashPopover
            open={!skillPickerDismissed && prompt.startsWith('/')}
            query={prompt.split('\n')[0] ?? ''}
            skills={skills}
            onClose={() => { setSkillPickerDismissed(true); }}
            onSelect={(skill) => {
              onPromptChange(`/${skill.name} `);
              setSkillPickerDismissed(true);
              window.requestAnimationFrame(() => {
                textareaRef.current?.focus();
                textareaRef.current?.setSelectionRange(skill.name.length + 2, skill.name.length + 2);
              });
            }}
            className="absolute bottom-full left-3 z-40 mb-2 max-w-[calc(100%-1.5rem)]"
          />
          <textarea
            ref={textareaRef}
            rows={5}
            value={prompt}
            data-autofocus
            onChange={(e) => {
              setSkillPickerDismissed(false);
              onPromptChange(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                onSubmit();
              }
            }}
            placeholder="Ask an agent to build a feature, fix a bug, or pick a prompt template above…"
            className="w-full resize-none bg-transparent px-3.5 py-3 text-sm leading-relaxed text-ink-hi placeholder:text-ink-faint focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hair px-2.5 py-2">
          <div className="flex flex-wrap items-center gap-1">
            {agents.map((agent) => {
              const active = selectedAgents.includes(agent.id);
              return (
                <button
                  key={agent.id}
                  type="button"
                  title={
                    agent.installed
                      ? `${agent.label}${agent.version ? ` v${agent.version}` : ''} · ⇧/⌘-click to fan-out in parallel`
                      : `${agent.label} not installed — ${agent.authHint}`
                  }
                  onClick={(e) => { onToggleAgent(agent.id, e.metaKey || e.shiftKey || e.ctrlKey); }}
                  className={cx(
                    'inline-flex items-center gap-1.5 rounded-xs border px-2 py-1 text-2xs transition-colors',
                    active
                      ? 'border-soft bg-raised text-ink-hi'
                      : agent.installed
                        ? 'border-transparent text-ink-lo hover:bg-raised/60 hover:text-ink-hi'
                        : 'border-transparent text-ink-faint opacity-50 hover:opacity-85',
                  )}
                >
                  <ProviderIcon provider={agent.id} size={13} />
                  <span>{agent.label}</span>
                  <span
                    className={cx('size-1.5 rounded-full', agent.installed ? 'bg-positive' : 'bg-ink-faint/60')}
                  />
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1.5">
            <select
              aria-label="Model selection"
              value={isCustomModel ? '__custom__' : currentModel}
              onChange={(e) => {
                const val = e.target.value;
                onModelChange(primaryAgentId, val === '__custom__' ? 'custom-model' : val);
              }}
              className="max-w-36 truncate rounded-xs border border-hair bg-base px-2 py-1 text-2xs text-ink-lo hover:text-ink-hi focus:border-soft focus:outline-none"
            >
              {primaryModels.map((m) => (
                <option key={m.id || 'default'} value={m.id}>
                  {m.label}{m.tag ? ` · ${m.tag}` : ''}
                </option>
              ))}
              <option value="__custom__">Custom model…</option>
            </select>

            {isCustomModel && (
              <input
                type="text"
                value={currentModel}
                onChange={(e) => { onModelChange(primaryAgentId, e.target.value); }}
                placeholder="model-id"
                className="w-28 rounded-xs border border-soft bg-base px-2 py-1 font-mono text-2xs text-ink-hi focus:outline-none"
              />
            )}

            {primaryMeta?.supportsEffort && (
              <select
                aria-label="Reasoning effort"
                value={currentEffort}
                onChange={(e) => { onEffortChange(primaryAgentId, e.target.value as EffortChoice); }}
                className="rounded-xs border border-hair bg-base px-1.5 py-1 text-2xs text-ink-lo hover:text-ink-hi focus:border-soft focus:outline-none"
              >
                {EFFORT_CHOICES.map((level) => (
                  <option key={level.id} value={level.id}>{level.label}</option>
                ))}
              </select>
            )}

            <button
              type="button"
              aria-label="Launch workspace"
              disabled={busy || !prompt.trim()}
              onClick={onSubmit}
              className="grid size-7 shrink-0 place-items-center rounded-full bg-accent text-void transition-colors hover:bg-accent/90 disabled:bg-raised disabled:text-ink-faint"
            >
              {busy ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <ArrowUp size={15} strokeWidth={2} aria-hidden />}
            </button>
          </div>
        </div>
      </div>

      <div className="flex items-center justify-between px-1 text-2xs text-ink-faint">
        <span>
          {selectedAgents.length > 1
            ? `Parallel fan-out: ${String(selectedAgents.length)} isolated agents`
            : '⇧-click agents to run multiple CLIs in parallel'}
        </span>
        <span className="font-mono">Enter to launch · ⇧Enter newline</span>
      </div>

      {nodePickerOpen && pickerPos && createPortal(
        <div
          ref={nodeMenuRef}
          role="dialog"
          aria-label="Attach Brain Node context"
          style={{ top: pickerPos.top, left: pickerPos.left }}
          className="fixed z-[90] w-[300px] overflow-hidden rounded-md border border-soft bg-base shadow-(--shadow-overlay)"
        >
          <div className="flex items-center gap-1.5 border-b border-hair px-2.5 py-2">
            <Search size={12} className="shrink-0 text-ink-faint" aria-hidden />
            <input
              type="text"
              autoFocus
              value={nodeQuery}
              onChange={(e) => { setNodeQuery(e.target.value); }}
              placeholder="Search Brain nodes…"
              className="min-w-0 flex-1 bg-transparent text-xs text-ink-hi placeholder:text-ink-faint focus:outline-none"
            />
            <button
              type="button"
              title="Create a new Brain Node"
              onClick={() => {
                setNodePickerOpen(false);
                openNewNode();
              }}
              className="inline-flex items-center gap-0.5 rounded-xs border border-hair px-1.5 py-0.5 text-[10px] text-ink-lo hover:bg-raised hover:text-ink-hi"
            >
              <Plus size={10} aria-hidden /> New
            </button>
          </div>

          <div className="max-h-60 overflow-y-auto p-1">
            {filteredNodes.length === 0 ? (
              <div className="px-3 py-5 text-center text-2xs text-ink-faint">
                {brainNodes.length === 0 ? 'No Brain nodes yet.' : 'No matching nodes.'}
              </div>
            ) : (
              filteredNodes.map((node) => {
                const attached = attachedNodeIds.includes(node.id);
                return (
                  <button
                    key={node.id}
                    type="button"
                    onClick={() => { onToggleNode(node.id); }}
                    className={cx(
                      'flex w-full items-center gap-2 rounded-xs px-2 py-1.5 text-left text-xs transition-colors',
                      attached
                        ? 'bg-accent/12 text-ink-hi'
                        : 'text-ink-lo hover:bg-raised hover:text-ink-hi',
                    )}
                  >
                    <span className="w-12 shrink-0 truncate font-mono text-[9px] uppercase text-ink-faint">
                      {TYPE_META[node.type].label}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{node.title}</span>
                    {attached && <Check size={12} className="shrink-0 text-accent" aria-hidden />}
                  </button>
                );
              })
            )}
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
