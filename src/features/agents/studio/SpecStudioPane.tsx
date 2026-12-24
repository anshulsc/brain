import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Eye,
  FolderKanban,
  Loader2,
  PenLine,
  Play,
  Save,
  Sparkles,
} from 'lucide-react';

import { Markdown } from '@/components/Markdown';
import { Button } from '@/components/ui/Button';
import { useEdges, useNodes } from '@/core/data/queries';
import type { AiCliAgentInfo } from '@/core/desktop/aiBridge';
import { orchestrationBridge, type OrchCreateRunInput } from '@/core/desktop/orchestrationBridge';
import { toastError } from '@/core/state/toast';
import { cx } from '@/core/utils/cx';
import type { AgentId } from './agentMeta';
import { synthesizeNodeAgentSpec } from './nodeSpecSynthesis';
import { SpecStudioHeader } from './SpecStudioHeader';
import {
  buildSpecDraftPrompt,
  buildSpecStarter,
  compileSpecStudioRun,
  emptySpecDocuments,
  parseSpecDagPreview,
  slugifySpecTitle,
  SPEC_STAGES,
  type SpecDocuments,
  type SpecStage,
} from './specStudioModel';
import { SpecTaskDagPreview } from './SpecTaskDagPreview';

export interface SpecStudioPaneProps {
  workspacePath: string | null;
  agents?: readonly AiCliAgentInfo[];
  defaultAgentId?: AgentId;
  onLaunchDag?: (input: OrchCreateRunInput) => Promise<void> | void;
  onDraftWithAgent?: (params: {
    slug: string;
    stage: SpecStage;
    prompt: string;
    permissionMode: 'read-only';
  }) => Promise<void> | void;
  onOpenRun?: (runId: string) => void;
}

type DirtyStages = Record<SpecStage, boolean>;
type ArtifactMtimes = Partial<Record<SpecStage, number>>;

function cleanDirtyStages(): DirtyStages {
  return { requirements: false, design: false, tasks: false };
}

export default function SpecStudioPane({
  workspacePath,
  agents = [],
  defaultAgentId = 'claude',
  onLaunchDag,
  onDraftWithAgent,
  onOpenRun,
}: SpecStudioPaneProps) {
  const [slugs, setSlugs] = useState<string[]>([]);
  const [activeSlug, setActiveSlug] = useState('');
  const [stage, setStage] = useState<SpecStage>('requirements');
  const [viewMode, setViewMode] = useState<'write' | 'preview'>('write');
  const [docs, setDocs] = useState<SpecDocuments>(emptySpecDocuments);
  const [dirtyStages, setDirtyStages] = useState<DirtyStages>(cleanDirtyStages);
  const [artifactMtimes, setArtifactMtimes] = useState<ArtifactMtimes>({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [selectedNodeId, setSelectedNodeId] = useState('');
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const { data: allNodes } = useNodes();
  const { data: allEdges } = useEdges();
  const importableNodes = useMemo(
    () =>
      allNodes
        .filter(
          (node) =>
            !node.archived &&
            (node.type === 'project' || node.type === 'idea' || node.type === 'task' || node.type === 'note'),
        )
        .slice(0, 60),
    [allNodes],
  );
  const preferredAgent = useMemo(
    () =>
      agents.find((agent) => agent.installed && agent.id === defaultAgentId)?.id ??
      agents.find((agent) => agent.installed)?.id ??
      defaultAgentId,
    [agents, defaultAgentId],
  );
  const parsedDag = useMemo(() => parseSpecDagPreview(docs.tasks), [docs.tasks]);
  const dirtyCount = Object.values(dirtyStages).filter(Boolean).length;

  const refreshSpecs = useCallback(async () => {
    if (!workspacePath) {
      setSlugs([]);
      setActiveSlug('');
      return;
    }
    setLoading(true);
    try {
      const entries = await orchestrationBridge().listTree(workspacePath, true);
      const found = new Set<string>();
      for (const entry of entries) {
        const match = /^\.brain\/specs\/([a-z0-9][a-z0-9_-]{0,63})(?:\/|$)/.exec(entry.path);
        if (match?.[1]) found.add(match[1]);
      }
      const sorted = Array.from(found).sort();
      setSlugs(sorted);
      setActiveSlug((previous) => (previous && sorted.includes(previous) ? previous : (sorted[0] ?? '')));
    } catch (error) {
      setSlugs([]);
      setStatusNote(error instanceof Error ? error.message : 'Could not list workspace specs.');
    } finally {
      setLoading(false);
    }
  }, [workspacePath]);

  useEffect(() => {
    void Promise.resolve().then(refreshSpecs);
  }, [refreshSpecs]);

  useEffect(() => {
    let active = true;
    if (!workspacePath || !activeSlug) {
      queueMicrotask(() => {
        if (!active) return;
        setDocs(emptySpecDocuments());
        setDirtyStages(cleanDirtyStages());
        setArtifactMtimes({});
      });
      return () => { active = false; };
    }
    queueMicrotask(() => {
      if (!active) return;
      setLoading(true);
      setDocs(emptySpecDocuments());
      setDirtyStages(cleanDirtyStages());
      setArtifactMtimes({});
    });
    void Promise.all(
      SPEC_STAGES.map((specStage) =>
        orchestrationBridge().readWorkspaceFile(
          workspacePath,
          `.brain/specs/${activeSlug}/${specStage.file}`,
        ),
      ),
    ).then(([requirements, design, tasks]) => {
      if (!active) return;
      setDocs({
        requirements: requirements?.content ?? '',
        design: design?.content ?? '',
        tasks: tasks?.content ?? '',
      });
      setArtifactMtimes({
        ...(requirements ? { requirements: requirements.mtimeMs } : {}),
        ...(design ? { design: design.mtimeMs } : {}),
        ...(tasks ? { tasks: tasks.mtimeMs } : {}),
      });
      setDirtyStages(cleanDirtyStages());
      setStatusNote(null);
    }).catch((error: unknown) => {
      if (!active) return;
      setStatusNote(error instanceof Error ? error.message : 'Could not read this spec.');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [workspacePath, activeSlug]);

  const saveStages = useCallback(async (stages: readonly SpecStage[]): Promise<boolean> => {
    if (!workspacePath || !activeSlug) return false;
    const stagesToSave = stages.filter((specStage) => dirtyStages[specStage]);
    if (stagesToSave.length === 0) return true;
    setSaving(true);
    try {
      const savedFiles: string[] = [];
      for (const specStage of stagesToSave) {
        const meta = SPEC_STAGES.find((candidate) => candidate.id === specStage);
        if (!meta) continue;
        const result = await orchestrationBridge().writeWorkspaceFile(
          workspacePath,
          `.brain/specs/${activeSlug}/${meta.file}`,
          docs[specStage],
          artifactMtimes[specStage],
        );
        if (!result.saved) {
          toastError(`${meta.file} changed on disk. Reload the spec before saving again.`);
          return false;
        }
        setArtifactMtimes((previous) => ({ ...previous, [specStage]: result.mtimeMs }));
        setDirtyStages((previous) => ({ ...previous, [specStage]: false }));
        savedFiles.push(meta.file);
      }
      setStatusNote(`Saved ${savedFiles.join(', ')}`);
      return true;
    } catch (error) {
      toastError(error instanceof Error ? error.message : 'Could not save spec artifacts.');
      return false;
    } finally {
      setSaving(false);
    }
  }, [workspacePath, activeSlug, docs, dirtyStages, artifactMtimes]);

  const handleCreateSpec = async (): Promise<void> => {
    if (!workspacePath) return;
    if (dirtyCount > 0) {
      toastError('Save all edited stages before creating another spec.');
      return;
    }
    const title = newTitle.trim();
    const slug = slugifySpecTitle(title);
    if (!slug) {
      toastError('Enter a valid spec name.');
      return;
    }
    if (slugs.includes(slug)) {
      toastError(`Spec "${slug}" already exists.`);
      return;
    }
    setSaving(true);
    try {
      const created = await orchestrationBridge().createEntry(workspacePath, `.brain/specs/${slug}`, 'dir');
      if (!created) throw new Error('The spec directory could not be created.');
      for (const specStage of SPEC_STAGES) {
        const result = await orchestrationBridge().writeWorkspaceFile(
          workspacePath,
          `.brain/specs/${slug}/${specStage.file}`,
          buildSpecStarter(specStage.id, title, preferredAgent),
        );
        if (!result.saved) throw new Error(`Could not create ${specStage.file}.`);
      }
      setNewTitle('');
      setCreating(false);
      await refreshSpecs();
      setActiveSlug(slug);
      setStage('requirements');
      setStatusNote(`Created .brain/specs/${slug}`);
    } catch (error) {
      toastError(error instanceof Error ? error.message : 'Could not create spec.');
    } finally {
      setSaving(false);
    }
  };

  const handleImportNode = (): void => {
    const node = importableNodes.find((candidate) => candidate.id === selectedNodeId);
    if (!node) return;
    const sourceContext = synthesizeNodeAgentSpec(node, allEdges, allNodes);
    setDocs((previous) => ({
      ...previous,
      requirements: buildSpecStarter('requirements', node.title, preferredAgent, sourceContext),
    }));
    setDirtyStages((previous) => ({ ...previous, requirements: true }));
    setStage('requirements');
    setStatusNote(`Imported "${node.title}" into requirements.md — save when ready.`);
  };

  const handleDraftWithAgent = async (): Promise<void> => {
    if (!workspacePath || !activeSlug) return;
    const prompt = buildSpecDraftPrompt({
      slug: activeSlug,
      stage,
      agentId: preferredAgent,
      documents: docs,
    });
    setDrafting(true);
    try {
      if (onDraftWithAgent) {
        await onDraftWithAgent({ slug: activeSlug, stage, prompt, permissionMode: 'read-only' });
      } else {
        const stageMeta = SPEC_STAGES.find((candidate) => candidate.id === stage);
        const detail = await orchestrationBridge().createRun({
          objective: `Draft spec ${activeSlug} (${stageMeta?.label ?? stage})`,
          repoPath: workspacePath,
          tasks: [{
            id: `draft-${stage}`,
            title: `Draft ${stageMeta?.file ?? `${stage}.md`}`,
            spec: prompt,
            agentId: preferredAgent,
            mode: stage === 'requirements' ? 'plan' : 'architect',
            permissionMode: 'read-only',
            worktreeMode: 'current',
          }],
        });
        onOpenRun?.(detail.run.id);
      }
      setStatusNote(`Started a read-only ${stage} drafting run.`);
    } catch (error) {
      toastError(error instanceof Error ? error.message : 'Could not start drafting agent.');
    } finally {
      setDrafting(false);
    }
  };

  const handleLaunchDag = async (): Promise<void> => {
    if (!workspacePath || !activeSlug || parsedDag.errors.length > 0 || parsedDag.pendingTasks.length === 0) {
      return;
    }
    setLaunching(true);
    try {
      if (!(await saveStages(SPEC_STAGES.map((specStage) => specStage.id)))) return;
      const input = compileSpecStudioRun({
        slug: activeSlug,
        repoPath: workspacePath,
        documents: docs,
        defaultAgentId: preferredAgent,
      });
      if (onLaunchDag) await onLaunchDag(input);
      else {
        const detail = await orchestrationBridge().createRun(input);
        onOpenRun?.(detail.run.id);
      }
      setStatusNote(`Launched ${String(input.tasks.length)} unchecked task(s) from ${activeSlug}.`);
    } catch (error) {
      toastError(error instanceof Error ? error.message : 'Could not launch DAG run.');
    } finally {
      setLaunching(false);
    }
  };

  if (!workspacePath) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-xs text-ink-faint">
        <FolderKanban size={20} className="text-ink-lo" aria-hidden />
        <p>Select a workspace to author `.brain/specs/` and compile DAG runs.</p>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-base text-xs text-ink">
      <SpecStudioHeader
        slugs={slugs}
        activeSlug={activeSlug}
        specSelectionDisabled={dirtyCount > 0}
        onSelectSpec={(slug) => { setActiveSlug(slug); setStage('requirements'); }}
        creating={creating}
        newTitle={newTitle}
        saving={saving}
        loading={loading}
        onToggleCreating={() => {
          if (dirtyCount > 0) toastError('Save all edited stages before creating another spec.');
          else setCreating((previous) => !previous);
        }}
        onNewTitleChange={setNewTitle}
        onCreate={() => { void handleCreateSpec(); }}
        onRefresh={() => { void refreshSpecs(); }}
        importableNodes={importableNodes}
        selectedNodeId={selectedNodeId}
        onSelectNode={setSelectedNodeId}
        onImportNode={handleImportNode}
      />

      <nav aria-label="Spec stages" className="flex flex-wrap items-center justify-between gap-2 border-b border-hair bg-inset/60 px-3 py-1.5">
        <div className="flex items-center gap-1">
          {SPEC_STAGES.map((specStage) => (
            <button
              key={specStage.id}
              type="button"
              onClick={() => { setStage(specStage.id); }}
              className={cx(
                'inline-flex items-center gap-1.5 rounded-xs border px-2.5 py-1 text-2xs font-medium transition-colors',
                stage === specStage.id
                  ? 'border-accent/60 bg-accent-soft text-ink-hi'
                  : 'border-transparent text-ink-lo hover:bg-raised hover:text-ink-hi',
              )}
            >
              <span className={cx(
                'grid size-4 place-items-center rounded-xs font-mono text-[10px]',
                docs[specStage.id].trim() ? 'bg-positive/20 text-positive' : 'bg-raised text-ink-faint',
              )}>
                {docs[specStage.id].trim() ? <Check size={10} aria-hidden /> : specStage.step}
              </span>
              <span>{specStage.label}{dirtyStages[specStage.id] ? ' •' : ''}</span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5">
          <div className="inline-flex rounded-xs border border-hair bg-base p-0.5">
            <button type="button" onClick={() => { setViewMode('write'); }} className={cx('inline-flex items-center gap-1 rounded-xs px-2 py-0.5 text-2xs', viewMode === 'write' ? 'bg-raised text-ink-hi' : 'text-ink-faint')}>
              <PenLine size={10} aria-hidden /> Edit
            </button>
            <button type="button" onClick={() => { setViewMode('preview'); }} className={cx('inline-flex items-center gap-1 rounded-xs px-2 py-0.5 text-2xs', viewMode === 'preview' ? 'bg-raised text-ink-hi' : 'text-ink-faint')}>
              <Eye size={10} aria-hidden /> Preview
            </button>
          </div>
          <Button size="sm" variant="quiet" disabled={!activeSlug || drafting || launching} onClick={() => { void handleDraftWithAgent(); }}>
            {drafting ? <Loader2 size={11} className="animate-spin" aria-hidden /> : <Sparkles size={11} aria-hidden />}
            {drafting ? 'Drafting…' : 'Draft with Agent'}
          </Button>
          <Button size="sm" variant="quiet" disabled={!activeSlug || dirtyCount === 0 || saving || launching} onClick={() => { void saveStages(SPEC_STAGES.map((specStage) => specStage.id)); }}>
            <Save size={11} aria-hidden /> {saving ? 'Saving…' : `Save All${dirtyCount > 0 ? ` (${String(dirtyCount)})` : ''}`}
          </Button>
          {stage === 'tasks' && (
            <Button size="sm" variant="accent" disabled={!activeSlug || launching || saving || parsedDag.errors.length > 0 || parsedDag.pendingTasks.length === 0} onClick={() => { void handleLaunchDag(); }}>
              {launching ? <Loader2 size={11} className="animate-spin" aria-hidden /> : <Play size={11} aria-hidden />}
              Launch DAG ({String(parsedDag.pendingTasks.length)})
            </Button>
          )}
        </div>
      </nav>

      {!activeSlug ? (
        <div className="flex grow flex-col items-center justify-center gap-3 p-6 text-center text-ink-faint">
          <p>Create a spec to go from EARS requirements to a launch-ready agent DAG.</p>
          <Button variant="accent" size="sm" onClick={() => { setCreating(true); }}>Create Spec</Button>
        </div>
      ) : (
        <div className={cx('grid min-h-0 grow', stage === 'tasks' ? 'grid-cols-1 lg:grid-cols-[1.25fr_1fr]' : 'grid-cols-1')}>
          <div className="flex min-h-0 flex-col border-hair lg:border-r">
            {viewMode === 'write' ? (
              <textarea
                aria-label={`${stage} markdown editor`}
                value={docs[stage]}
                onChange={(event) => {
                  const value = event.target.value;
                  setDocs((previous) => ({ ...previous, [stage]: value }));
                  setDirtyStages((previous) => ({ ...previous, [stage]: true }));
                }}
                className="min-h-0 grow resize-none bg-inset p-3 font-mono text-xs leading-5 text-ink-hi placeholder:text-ink-faint focus:outline-none"
                placeholder={`Write ${stage}.md…`}
              />
            ) : (
              <div className="min-h-0 grow overflow-y-auto bg-inset p-4">
                {docs[stage].trim() ? <Markdown source={docs[stage]} variant="document" /> : <p className="italic text-ink-faint">Nothing written for this stage yet.</p>}
              </div>
            )}
          </div>
          {stage === 'tasks' && <SpecTaskDagPreview preview={parsedDag} preferredAgent={preferredAgent} />}
        </div>
      )}

      <footer className="border-t border-hair bg-inset px-3 py-1 text-2xs text-ink-lo">
        {statusNote ?? (dirtyCount > 0 ? 'Save all edited stages before switching specs or launching.' : `.brain/specs/${activeSlug || '<slug>'}/{requirements,design,tasks}.md`)}
      </footer>
    </div>
  );
}
