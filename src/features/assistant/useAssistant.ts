import { useCallback, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';

import { nanoid } from 'nanoid';

import { advance, AgentCancelled, initialCheckpoint, type AgentCheckpoint, type Deps, type Ran } from '@/features/assistant/core/agent';
import { assistantBridge, bridgeError as message, type AiInput, type AiTool, type AiToolCall } from '@/core/desktop/aiBridge';
import { orchestrationBridge } from '@/core/desktop/orchestrationBridge';
import { useMemory, type MemorySourceConversation } from '@/features/assistant/core/memory';
import { captureMemory } from '@/features/assistant/core/memoryActions';
import { recallMemories } from '@/features/assistant/core/memoryRetrieval';
import { systemPrompt } from '@/features/assistant/core/prompt';
import { compareSources, deepResearch, deepWebSearch } from '@/features/assistant/core/research';
import { deepRetrieve } from '@/features/assistant/core/retrieval';
import {
  abandonedSession,
  checkpoint as saveCheckpoint,
  modelCompleted,
  newRun,
  settleRun,
  trace,
  uncertainAction,
  type AgentRun,
} from '@/features/assistant/core/runs';
import { useAssistantStore, type ChatAttachmentMeta } from '@/features/assistant/core/store';
import { isDelegationCall, orchestratorSystem, runSpecialist } from '@/features/assistant/core/specialists';
import { runCalendarTool } from '@/features/assistant/core/calendar';
import { calendarBridge } from '@/core/desktop/calendarBridge';
import { asksForPrivate, describeChange, listRegisteredAssistantTools, ORCHESTRATOR_TOOLS, runTool, type Change, type Snapshot } from '@/features/assistant/core/tools';
import { dailyId, eventWindowStart, tickId } from '@/core/domain/events';
import {
  bulkPatch,
  createProjectSteps,
  useArchiveNode,
  useCreateCapture,
  useCreateEdge,
  useCreateLinkedNode,
  useCreateNode,
  useDeleteEvent,
  useLogEvent,
  usePromoteCapture,
  useUpdateNode,
} from '@/core/data/mutations';
import { useCaptures, useEdges, useEvents, useMembers, useNodes } from '@/core/data/queries';
import { startSession } from '@/core/state/session';
import { openNode, useUi } from '@/core/state/ui';


/** Midday, so the date is the same date in every timezone the owner might open it in. */
const noon = (date: string): Date => new Date(`${date}T12:00:00`);

/** Builds the live Assistant LLM tool list including dynamically registered extension tools (FEAT-01). */
export function buildAssistantTools(): AiTool[] {
  const registered = listRegisteredAssistantTools();
  if (registered.length === 0) return ORCHESTRATOR_TOOLS;
  const seen = new Set(ORCHESTRATOR_TOOLS.map((tool) => tool.name));
  return [
    ...ORCHESTRATOR_TOOLS,
    ...registered.filter((tool) => !seen.has(tool.name)),
  ];
}

/** Every write the assistant can make, through the same mutations the rest of the app uses. */
function useApplyChange(snapshot: { current: Snapshot }) {
  const capture = useCreateCapture();
  const create = useCreateNode();
  const promote = usePromoteCapture();
  const update = useUpdateNode();
  const link = useCreateEdge();
  const log = useLogEvent();
  const archive = useArchiveNode();
  const todo = useCreateLinkedNode();
  const unlog = useDeleteEvent();

  return async (change: Change): Promise<{ text: string; nodeId?: string }> => {
    switch (change.kind) {
      case 'capture':
        return { text: `Captured to the inbox, id ${await capture.mutateAsync({ text: change.text, ...(change.url ? { url: change.url } : {}) })}.` };
      case 'create': {
        const id = change.captureId
          ? await promote.mutateAsync({ captureId: change.captureId, node: change.node })
          : await create.mutateAsync(change.node);
        if (change.due) await update.mutateAsync({ id, type: change.node.type, patch: {}, dates: { dueAt: noon(change.due) } });
        return { text: `Created the ${change.node.type}, id ${id}.`, nodeId: id };
      }
      case 'update': {
        // Read again at the moment of writing: the owner may have edited it since.
        const current = snapshot.current.nodes.find((node) => node.id === change.id);
        if (!current) throw new Error('That node no longer exists.');
        const patch = change.patch.fields
          ? { ...change.patch, fields: { ...current.fields, ...change.patch.fields } }
          : change.patch;
        // Finishing a task is also the moment it was finished; the history is read from that.
        const finishing = current.type === 'task' && patch.status === 'done' && current.status !== 'done';
        const dates = { ...(change.due ? { dueAt: noon(change.due) } : {}), ...(finishing ? { completedAt: new Date() } : {}) };
        await update.mutateAsync({ id: change.id, type: current.type, patch, ...(Object.keys(dates).length > 0 ? { dates } : {}) });
        return { text: 'Saved the edit.', nodeId: change.id };
      }
      case 'todo': {
        const id = await todo.mutateAsync({
          node: { type: 'task', title: change.title, areas: change.areas, status: 'todo' },
          to: change.projectId,
          rel: 'part_of',
        });
        return { text: `Added the to-do, id ${id}.`, nodeId: change.projectId };
      }
      case 'todos': {
        const project = snapshot.current.nodes.find((node) => node.id === change.projectId);
        if (project?.type !== 'project') throw new Error('That project no longer exists.');
        await createProjectSteps({
          projectId: change.projectId,
          titles: change.titles,
          areas: change.areas,
          ...(change.nextAction ? { nextAction: change.nextAction } : {}),
        });
        return {
          text: `Added ${String(change.titles.length)} steps to “${change.projectTitle}”.`,
          nodeId: change.projectId,
        };
      }
      case 'log':
        await log.mutateAsync({
          id: dailyId(change.what, change.date),
          kind: change.what,
          date: change.date,
          areas: ['health'],
          value: change.value,
          unit: change.unit,
        });
        return { text: 'Logged.' };
      case 'link':
        await link.mutateAsync({ from: change.from, to: change.to, rel: change.rel, ...(change.note ? { note: change.note } : {}) });
        return { text: 'Linked.', nodeId: change.from };
      case 'tick':
        await log.mutateAsync({
          id: tickId(change.habit.id, change.date),
          kind: 'habit_tick',
          date: change.date,
          nodeId: change.habit.id,
          areas: change.habit.areas,
          value: 1,
        });
        return { text: 'Ticked.' };
      case 'untick':
        await unlog.mutateAsync(tickId(change.habit.id, change.date));
        return { text: 'Unticked.' };
      case 'share': {
        const current = snapshot.current.nodes.find((node) => node.id === change.id);
        if (!current || (current.type !== 'project' && current.type !== 'note')) {
          throw new Error('That shared node no longer exists.');
        }
        const shares = change.role
          ? { ...current.shares, [change.personId]: change.role }
          : Object.fromEntries(Object.entries(current.shares ?? {}).filter(([uid]) => uid !== change.personId));
        await bulkPatch([{ id: change.id, patch: { shares: Object.keys(shares).length ? shares : '' } }]);
        return { text: `Updated sharing for “${change.title}”.`, nodeId: change.id };
      }
      case 'bulkTag': {
        const selected = change.ids.map((id) => {
          const node = snapshot.current.nodes.find((candidate) => candidate.id === id);
          if (!node) throw new Error(`Node ${id} no longer exists.`);
          return node;
        });
        await bulkPatch(selected.map((node) => ({
          id: node.id,
          patch: {
            tags: change.remove
              ? node.tags.filter((tag) => tag !== change.tag)
              : node.tags.includes(change.tag) ? node.tags : [...node.tags, change.tag],
          },
        })));
        return { text: `${change.remove ? 'Removed' : 'Added'} #${change.tag} on ${String(selected.length)} nodes.` };
      }
      case 'archive':
        await archive.mutateAsync({ id: change.id, archived: true });
        return { text: 'Archived.' };
      case 'calendar':
        return calendarBridge().apply(change.mutation);
      case 'orchestrate': {
        const started = await orchestrationBridge().createRun(change.input);
        return {
          text: `Started orchestration run ${started.run.id} (${String(started.tasks.length)} tasks). Inspect progress or resolve gates in the Agents view.`,
        };
      }
      case 'mcpTool': {
        const result = await orchestrationBridge().callMcpTool({
          workspacePath: change.workspacePath,
          serverName: change.serverName,
          toolName: change.toolName,
          arguments: change.arguments,
        });
        return { text: result.text };
      }
    }
  };
}

export function useAssistant() {
  const nodes = useNodes();
  const edges = useEdges();
  const captures = useCaptures({ untriagedOnly: true });
  const events = useEvents({ since: eventWindowStart() });
  const members = useMembers();
  const navigate = useNavigate();

  // The loop outlives renders; it reads whatever the listeners hold at that moment.
  const snapshot = useRef<Snapshot>({ nodes: [], edges: [], captures: [], events: [], members: [] });
  useEffect(() => {
    snapshot.current = { nodes: nodes.data, edges: edges.data, captures: captures.data, events: events.data, members: members.data };
  }, [nodes.data, edges.data, captures.data, events.data, members.data]);
  const apply = useApplyChange(snapshot);
  const active = useRef<{ id: string; conversationId: string; controller: AbortController } | null>(null);
  const ownerInput = useRef<(MemorySourceConversation & { text: string }) | null>(null);

  const isActive = (id: string, conversationId: string): boolean =>
    active.current?.id === id && active.current.conversationId === conversationId && useAssistantStore.getState().id === conversationId;

  const updateRun = useCallback((id: string, change: (current: AgentRun) => AgentRun): void => {
    const store = useAssistantStore.getState();
    if (store.run?.id !== id) return;
    store.patch({ run: change(store.run) });
  }, []);

  const cancel = useCallback((): void => {
    const store = useAssistantStore.getState();
    const current = store.run;
    if (!current || ['cancelled', 'completed'].includes(current.status)) return;
    const running = active.current;
    running?.controller.abort();
    active.current = null;
    if (running) {
      void assistantBridge().cancelChat(running.id).catch(() => undefined);
      void assistantBridge().computerCancel().catch(() => undefined);
    }
    if (store.waiting) {
      for (const item of store.items) {
        if (item.kind === 'change' && (item.state === 'pending' || item.state === 'uncertain')) {
          store.settle(item.call.id, 'declined', {
            id: item.call.id,
            name: item.call.name,
            content: 'The run was stopped before this change was approved. Do not retry it.',
            isError: true,
          });
        }
      }
    }
    const saved = useAssistantStore.getState();
    const checkpoint = saved.run?.checkpoint ?? null;
    const history = abandonedSession(current, checkpoint?.session.history ?? saved.history, saved.waiting);
    saved.patch({ history, waiting: null, busy: false, error: null, run: settleRun(current, 'cancelled') });
  }, []);

  // The notebook index goes into every prompt, so it is fetched once up front.
  useEffect(() => {
    void assistantBridge().notes({ op: 'list' }).then(({ notes }) => { useMemory.getState().setNotes(notes); });
  }, []);

  const runCall = useCallback(async (call: AiToolCall, suppliedSource?: MemorySourceConversation & { text: string }): Promise<Ran> => {
    const calendarOutcome = await runCalendarTool(call);
    if (calendarOutcome) return calendarOutcome;
    const allowPrivate = useAssistantStore.getState().items.some((item) => item.kind === 'user' && asksForPrivate(item.text));
    const outcome = runTool(call, snapshot.current, allowPrivate);
    if (outcome.kind === 'page') {
      try {
        const page = await assistantBridge().fetchPage(outcome.url);
        return { kind: 'result', content: JSON.stringify(page), note: `Read ${page.title || page.url}` };
      } catch (error) {
        return { kind: 'result', content: message(error), note: `Could not read ${outcome.url}`, isError: true };
      }
    }
    if (outcome.kind === 'search') {
      try {
        const found = await assistantBridge().search(outcome.query);
        return { kind: 'result', content: JSON.stringify(found), note: `Searched the web${found.engine ? ` (${found.engine})` : ''}: ${outcome.query}` };
      } catch (error) {
        return { kind: 'result', content: message(error), note: 'The web search failed', isError: true };
      }
    }
    if (outcome.kind === 'deepSearch') {
      try {
        const bridge = assistantBridge();
        const report = await deepWebSearch(outcome.queries, async (query) => {
          try {
            return await bridge.search(query);
          } catch (error) {
            throw new Error(message(error), { cause: error });
          }
        });
        return {
          kind: 'result',
          content: JSON.stringify(report),
          note: `Deep web search: ${String(report.sources.length)} unique sources from ${String(outcome.queries.length)} angles`,
          ...(report.sources.length === 0 ? { isError: true } : {}),
        };
      } catch (error) {
        return { kind: 'result', content: message(error), note: 'The deep web search failed', isError: true };
      }
    }
    if (outcome.kind === 'compare') {
      const bridge = assistantBridge();
      const report = await compareSources(outcome.question, outcome.urls, async (url) => {
        try {
          return /\.pdf(?:$|[?#])|\/pdf\//i.test(url)
            ? await bridge.readPdf(url)
            : await bridge.fetchPage(url);
        } catch (error) {
          throw new Error(message(error), { cause: error });
        }
      });
      return {
        kind: 'result',
        content: JSON.stringify(report),
        note: `Compared ${String(report.evidence.length)} of ${String(outcome.urls.length)} sources`,
        ...(report.evidence.length === 0 ? { isError: true } : {}),
      };
    }
    if (outcome.kind === 'research') {
      try {
        const bridge = assistantBridge();
        const search = async (query: string) => {
          try {
            return await bridge.search(query);
          } catch (error) {
            throw new Error(message(error), { cause: error });
          }
        };
        const read = async (url: string) => {
          try {
            return /\.pdf(?:$|[?#])|\/pdf\//i.test(url) ? await bridge.readPdf(url) : await bridge.fetchPage(url);
          } catch (error) {
            throw new Error(message(error), { cause: error });
          }
        };
        const report = await deepResearch(outcome.question, outcome.queries, search, read, outcome.readSources);
        const brain = outcome.brainQueries.length > 0
          ? deepRetrieve(snapshot.current, outcome.brainQueries, allowPrivate)
          : null;
        return {
          kind: 'result',
          content: JSON.stringify({ ...report, brain }),
          note: `Deep research: read ${String(report.evidence.length)} of ${String(report.sources.length)} sources${brain ? ', with Brain context' : ''}`,
          ...(report.sources.length === 0 ? { isError: true } : {}),
        };
      } catch (error) {
        return { kind: 'result', content: message(error), note: 'The deep research failed', isError: true };
      }
    }
    if (outcome.kind === 'retrieve') {
      try {
        const report = deepRetrieve(snapshot.current, outcome.queries, allowPrivate, outcome.includeLinked, outcome.limit);
        return { kind: 'result', content: JSON.stringify(report), note: `Deep retrieval: ${String(report.total_matches)} matches across ${String(outcome.queries.length)} queries` };
      } catch (error) {
        return { kind: 'result', content: message(error), note: 'Deep retrieval failed', isError: true };
      }
    }
    if (outcome.kind === 'pdf') {
      try {
        const pdf = await assistantBridge().readPdf(outcome.url);
        return { kind: 'result', content: JSON.stringify(pdf), note: `Read the PDF ${pdf.title || outcome.url}` };
      } catch (error) {
        return { kind: 'result', content: message(error), note: `Could not read ${outcome.url}`, isError: true };
      }
    }
    if (outcome.kind === 'delegate') {
      return {
        kind: 'result',
        content: 'Specialist delegation is available only in an orchestrated typed-chat run.',
        note: 'Specialist delegation is unavailable in this run',
        isError: true,
      };
    }
    if (outcome.kind === 'computer') {
      try {
        const result = await assistantBridge().computerTask(outcome.goal);
        return { kind: 'result', content: result.text, note: result.note, ...(result.isError ? { isError: true } : {}) };
      } catch (error) {
        return { kind: 'result', content: message(error), note: 'Computer use could not start', isError: true };
      }
    }
    if (outcome.kind === 'listCliAgents') {
      try {
        const agents = await assistantBridge().listCliAgents();
        return {
          kind: 'result',
          content: JSON.stringify(agents),
          note: `Checked local CLIs (${String(agents.filter((a) => a.installed).length)} installed)`,
        };
      } catch (error) {
        return { kind: 'result', content: message(error), note: 'Could not list local CLI agents', isError: true };
      }
    }
    if (outcome.kind === 'listOrchRuns') {
      try {
        const runs = await orchestrationBridge().listRuns();
        return {
          kind: 'result',
          content: JSON.stringify(runs),
          note: `Listed ${String(runs.length)} orchestration ${runs.length === 1 ? 'run' : 'runs'}`,
        };
      } catch (error) {
        return { kind: 'result', content: message(error), note: 'Could not list orchestration runs', isError: true };
      }
    }
    if (outcome.kind === 'inspectOrchRun') {
      try {
        const detail = await orchestrationBridge().getRun(outcome.runId);
        if (!detail) return { kind: 'result', content: `No run found with id ${outcome.runId}.`, note: 'Orchestration run not found', isError: true };
        return {
          kind: 'result',
          content: JSON.stringify(detail),
          note: `Inspected run ${detail.run.id} (${detail.run.status})`,
        };
      } catch (error) {
        return { kind: 'result', content: message(error), note: 'Could not inspect orchestration run', isError: true };
      }
    }
    if (outcome.kind === 'view') {
      const open = snapshot.current.nodes.find((node) => node.id === useUi.getState().openNodeId);
      const screen = window.location.hash.replace(/^#/, '') || '/';
      return {
        kind: 'result',
        content: JSON.stringify({ screen, open_node: open ? { id: open.id, type: open.type, title: open.title } : null }),
        note: open ? `Looked at what is open: “${open.title}”` : `Looked at the current screen (${screen})`,
      };
    }
    if (outcome.kind === 'recall') {
      const recalled = recallMemories(useMemory.getState().memories, outcome);
      return {
        kind: 'result',
        content: JSON.stringify(recalled),
        note: `Recalled ${String(recalled.matches.length)} ${recalled.matches.length === 1 ? 'memory' : 'memories'}${recalled.conflicts.length > 0 ? ' with unresolved conflicts' : ''}`,
      };
    }
    if (outcome.kind === 'remember') {
      const store = useAssistantStore.getState();
      const source = suppliedSource ?? ownerInput.current ?? {
        kind: 'conversation' as const,
        conversationId: store.id,
        text: store.items.findLast((item) => item.kind === 'user')?.text ?? '',
      };
      const result = captureMemory(useMemory.getState().memories, outcome.draft, outcome.origin, source);
      if (!result.ok) return { kind: 'result', content: result.error, note: result.error, isError: true };
      const refused = useMemory.getState().remember(result);
      return refused === null
        ? { kind: 'result', content: result.content, note: result.note }
        : { kind: 'result', content: refused, note: refused, isError: true };
    }
    if (outcome.kind === 'resolveConflict') {
      const refused = useMemory.getState().resolve(outcome.id);
      return refused === null
        ? { kind: 'result', content: 'The owner-selected memory is active; alternatives remain in history.', note: 'Resolved a memory conflict by owner selection' }
        : { kind: 'result', content: refused, note: refused, isError: true };
    }
    if (outcome.kind === 'forget') {
      return useMemory.getState().forget(outcome.id)
        ? { kind: 'result', content: 'Forgotten.', note: 'Forgot a memory' }
        : { kind: 'result', content: `No memory has id ${outcome.id}.`, note: 'Nothing to forget', isError: true };
    }
    if (outcome.kind === 'note') {
      const { request } = outcome;
      try {
        const answer = await assistantBridge().notes(request);
        useMemory.getState().setNotes(answer.notes);
        if (request.op === 'read') return { kind: 'result', content: answer.text ?? '', note: `Read its note ${request.name}` };
        return { kind: 'result', content: 'Done.', note: request.op === 'write' ? `Updated its note ${request.name}` : `Deleted its note ${request.name}` };
      } catch (error) {
        return { kind: 'result', content: message(error), note: message(error), isError: true };
      }
    }
    if (outcome.kind === 'focus') {
      startSession(outcome.nodeId, outcome.title);
      return { kind: 'result', content: 'The timer is running.', note: `Started a focus timer on “${outcome.title}”`, nodeId: outcome.nodeId };
    }
    if (outcome.kind === 'open') {
      if (outcome.nodeId) openNode(outcome.nodeId);
      else if (outcome.route) void navigate(outcome.route);
      return { kind: 'result', content: 'Shown.', note: 'Opened it in the app' };
    }
    return outcome;
  }, [navigate]);

  const run = useCallback(
    async (input: AiInput, resume?: AgentCheckpoint, ownerText?: string) => {
      const initial = useAssistantStore.getState();
      if (initial.busy || active.current) return;
      const bridge = assistantBridge();
      const runId = resume?.session.runId ?? nanoid(10);
      const conversationId = initial.id;
      ownerInput.current = {
        kind: 'conversation',
        conversationId,
        text: ownerText ?? (resume && 'text' in resume.input ? resume.input.text : 'text' in input ? input.text : ''),
      };
      const checkpoint = resume ?? initialCheckpoint({
        provider: initial.provider,
        model: initial.models[initial.provider],
        thinking: initial.thinking,
        history: initial.history,
        runId,
      }, input);
      let current = initial.run?.id === runId ? initial.run : newRun(runId, checkpoint);
      current = { ...current, status: 'running', checkpoint, error: null };
      const controller = new AbortController();
      active.current = { id: runId, conversationId, controller };
      initial.patch({ busy: true, error: null, waiting: null, run: current });

      const baseSystem = systemPrompt(snapshot.current.nodes, useMemory.getState().notes);
      const deps: Deps = {
        chat: async (request, onDelta) => {
          const response = await bridge.chat(request, onDelta);
          if (isActive(runId, conversationId)) updateRun(runId, (run) => modelCompleted(run, response));
          return response;
        },
        system: orchestratorSystem(baseSystem),
        tools: buildAssistantTools(),
        onProgress: (progress) => {
          if (!isActive(runId, conversationId)) return;
          const store = useAssistantStore.getState();
          if (progress.kind === 'delta' || progress.kind === 'text') {
            store.write(progress.text, progress.kind === 'delta' ? 'more' : 'whole');
            return;
          }
          // A standing notice (a model detour) is said once, not on every step.
          const said = store.items.some((item) => item.kind === 'activity' && item.note === progress.note);
          if (!said || progress.isError) store.add(progress);
        },
        run: async (call) => {
          if (!isDelegationCall(call)) return runCall(call);
          const outcome = runTool(call, snapshot.current, false);
          if (outcome.kind === 'result') return outcome;
          if (outcome.kind !== 'delegate') throw new Error('The specialist request is invalid.');
          return runSpecialist(
            { chat: bridge.chat, run: runCall },
            outcome,
            { ...checkpoint.session, runId },
            baseSystem,
            {
              signal: controller.signal,
              onActivity: (note, isError) => {
                if (isActive(runId, conversationId)) {
                  updateRun(runId, (run) => trace(run, 'tool', note, isError));
                }
              },
            },
          );
        },
      };
      updateRun(runId, (run) => trace(run, 'status', 'Run started'));

      try {
        const step = await advance(deps, checkpoint.session, input, {
          signal: controller.signal,
          checkpoint,
          ...(resume !== undefined ? { skipInterrupted: true } : {}),
          onCheckpoint: (next) => {
            if (isActive(runId, conversationId)) updateRun(runId, (run) => saveCheckpoint(run, next));
          },
        });
        if (!isActive(runId, conversationId)) return;
        const store = useAssistantStore.getState();
        for (const { call, change } of step.pending) {
          store.add({ kind: 'change', call, change, card: describeChange(change, snapshot.current), state: 'pending' });
          updateRun(runId, (run) => trace(run, 'approval', `Approval needed: ${call.name}`));
        }
        if (step.stop === 'limit') store.add({ kind: 'activity', note: 'The reply was cut off at the length limit.', isError: true });
        if (step.stop === 'refusal') store.add({ kind: 'activity', note: 'The model declined this request.', isError: true });
        const latest = useAssistantStore.getState().run ?? current;
        store.patch({
          history: step.history,
          waiting: step.stop === 'approval' ? step.settled : null,
          run: step.stop === 'approval'
            ? { ...latest, status: 'waiting_for_approval', updatedAt: Date.now() }
            : settleRun(latest, 'completed'),
        });
      } catch (error) {
        if (!isActive(runId, conversationId)) return;
        if (error instanceof AgentCancelled) {
          cancel();
          return;
        }
        const latest = useAssistantStore.getState().run ?? current;
        useAssistantStore.getState().patch({
          error: message(error),
          run: settleRun(latest, uncertainAction(latest) ? 'interrupted' : 'failed', message(error).slice(0, 1000)),
        });
      } finally {
        active.current = null;
        if (useAssistantStore.getState().run?.id === runId) useAssistantStore.getState().patch({ busy: false });
      }
    },
    [cancel, runCall, updateRun],
  );

  /** Once the last pending change is decided, everything goes back to the model in one message. */
  const resumeIfDecided = useCallback(() => {
    const { items, waiting, run: current } = useAssistantStore.getState();
    if (waiting && current?.checkpoint && !items.some((item) => item.kind === 'change' && (item.state === 'pending' || item.state === 'uncertain'))) {
      void run({ results: waiting }, current.checkpoint);
    }
  }, [run]);

  const decide = async (callId: string, approve: boolean): Promise<void> => {
    const store = useAssistantStore.getState();
    const item = store.items.find((entry) => entry.kind === 'change' && entry.call.id === callId && (entry.state === 'pending' || entry.state === 'uncertain'));
    if (item?.kind !== 'change') return;
    const base = { id: item.call.id, name: item.call.name };
    store.begin(callId);
    if (store.run) updateRun(store.run.id, (run) => trace(run, 'approval', `${approve ? 'Approved' : 'Declined'} ${item.call.name}`));
    if (!approve) {
      store.settle(callId, 'declined', { ...base, content: 'The owner declined this change. Do not retry it.', isError: true });
    } else {
      try {
        const { text, nodeId } = await apply(item.change);
        store.settle(callId, 'approved', { ...base, content: text }, nodeId !== undefined ? { nodeId } : {});
      } catch (error) {
        store.settle(callId, 'failed', { ...base, content: `Failed: ${message(error)}`, isError: true }, { detail: message(error) });
      }
    }
    resumeIfDecided();
  };

  return {
    ready: nodes.hydrated,
    runCall,
    applyChange: apply,
    getSystem: () => systemPrompt(snapshot.current.nodes, useMemory.getState().notes),
    getSnapshot: () => snapshot.current,
    cancel,
    resume: (id: string) => {
      const store = useAssistantStore.getState();
      if (store.id !== id || store.run?.status === 'waiting_for_approval') return;
      const checkpoint = store.run?.checkpoint;
      if (checkpoint) void run(checkpoint.input, checkpoint);
    },
    open: (id: string) => {
      if (useAssistantStore.getState().busy) return;
      useAssistantStore.getState().open(id);
    },
    reset: () => {
      if (useAssistantStore.getState().busy) cancel();
      useAssistantStore.getState().reset();
    },
    /** `prompt` is what the model receives when it differs from what was typed: a skill or attached files. */
    send: (text: string, prompt = text, attachments?: readonly ChatAttachmentMeta[]) => {
      useAssistantStore.getState().add({
        kind: 'user',
        text,
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
      });
      void run({ text: prompt }, undefined, text);
    },
    decide,
    decideAll: async (approve: boolean) => {
      for (const item of useAssistantStore.getState().items) {
        if (item.kind === 'change' && item.state === 'pending') await decide(item.call.id, approve);
      }
    },
  };
}
