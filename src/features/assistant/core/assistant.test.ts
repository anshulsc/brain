import { describe, expect, it } from 'vitest';

import { advance, AgentCancelled, AgentInterrupted, MAX_CALLS_PER_ROUND, MAX_ROUNDS, MAX_TOOL_CALLS, type AgentCheckpoint, type Deps, type Ran } from './agent';
import type { AiChatResponse, AiToolCall } from '@/core/desktop/aiBridge';
import { systemPrompt } from './prompt';
import { asksForPrivate, describeChange, runTool, TOOLS, type Snapshot } from './tools';
import type { BrainNode } from '@/types/node';

const node = (over: Partial<BrainNode> & Pick<BrainNode, 'id' | 'type' | 'title'>): BrainNode =>
  ({ areas: ['research'], tags: [], fields: {}, pinned: false, archived: false, ...over }) as BrainNode;

const snapshot: Snapshot = {
  nodes: [
    node({ id: 'p1', type: 'person', title: 'Ada Lovelace', fields: { institution: 'Analytical', email: 'ada@example.org', fitScore: 9 } }),
    node({ id: 't1', type: 'task', title: 'Write the proposal', status: 'todo' }),
    node({ id: 'h1', type: 'habit', title: 'Read', fields: { cadence: 'daily' } }),
  ],
  edges: [{ id: 'e1', from: 't1', to: 'p1', rel: 'about', weight: 1, confidence: 'explicit' } as Snapshot['edges'][number]],
  captures: [],
  events: [],
};
const call = (name: string, input: Record<string, unknown>): AiToolCall => ({ id: 'c1', name, input });
const content = (name: string, input: Record<string, unknown>, allowPrivate = false): string => {
  const outcome = runTool(call(name, input), snapshot, allowPrivate);
  if (outcome.kind !== 'result') throw new Error(`expected a result, got ${outcome.kind}`);
  return outcome.content;
};

describe('reads', () => {
  it('withholds emails and fit scores unless the owner asked for them', () => {
    expect(content('get_node', { id: 'p1' })).not.toMatch(/ada@example\.org|fitScore/);
    expect(content('get_node', { id: 'p1' }, true)).toContain('ada@example.org');
    expect(asksForPrivate('what is her email?')).toBe(true);
    expect(asksForPrivate('rank by fit score')).toBe(true);
    expect(asksForPrivate('who works on compilers?')).toBe(false);
  });

  it('never returns a body or a field from a search', () => {
    const rows = content('search_nodes', { query: 'ada' });
    expect(rows).toContain('"id":"p1"');
    expect(rows).not.toMatch(/email|institution|body/);
  });

  it('shows links from both ends', () => {
    expect(content('get_node', { id: 'p1' })).toContain('"direction":"in","id":"t1"');
  });
});

describe('writes are proposed, never performed', () => {
  it('turns a valid create into a change', () => {
    const outcome = runTool(
      call('create_node', { type: 'paper', title: ' Attention ', areas: ['research'], status: 'to_read', url: 'https://x.org', fields: { year: 2017 } }),
      snapshot,
      false,
    );
    expect(outcome).toEqual({
      kind: 'change',
      change: { kind: 'create', node: { type: 'paper', title: 'Attention', areas: ['research'], status: 'to_read', url: 'https://x.org', fields: { year: 2017 } } },
    });
  });

  it.each([
    ['create_node', { type: 'gadget', title: 'x', areas: ['research'] }, /type must be one of/],
    ['create_node', { type: 'paper', title: 'x', areas: ['nowhere'] }, /areas must be/],
    ['create_node', { type: 'paper', title: 'x', areas: ['research'], status: 'done' }, /status for a paper/],
    ['create_node', { type: 'paper', title: 'x', areas: ['research'], fields: { year: 'soon' } }, /fields are invalid/],
    ['update_node', { id: 'nope', title: 'x' }, /No node has id/],
    ['update_node', { id: 't1' }, /Nothing to change/],
    ['link_nodes', { from: 't1', to: 't1', rel: 'blocks' }, /itself/],
    ['link_nodes', { from: 't1', to: 'p1', rel: 'loves' }, /rel must be/],
    ['tick_habit', { id: 't1' }, /not a habit/],
    ['delete_everything', {}, /no tool named/],
  ])('rejects %s %j back to the model', (name, input, error) => {
    const outcome = runTool(call(name, input), snapshot, false);
    expect(outcome).toMatchObject({ kind: 'result', isError: true });
    expect(outcome.kind === 'result' && outcome.content).toMatch(error);
  });

  it('describes an edit in the owner’s terms', () => {
    const outcome = runTool(call('update_node', { id: 't1', status: 'done', tags: ['phd'] }), snapshot, false);
    if (outcome.kind !== 'change') throw new Error('expected a change');
    expect(describeChange(outcome.change, snapshot)).toEqual({
      verb: 'Edit task',
      title: 'Write the proposal',
      rows: [['tags', 'phd'], ['status', 'done']],
    });
  });

  it('shows collaborator names and roles on a shared-node approval', () => {
    const sharedSnapshot: Snapshot = {
      ...snapshot,
      nodes: [node({ id: 'shared', type: 'note', title: 'Shared brief', readers: ['al', 'bo'], editors: ['al'] })],
      members: [{ id: 'al', username: 'Al' }, { id: 'bo', username: 'Bo' }],
    };
    const outcome = runTool(call('update_node', { id: 'shared', summary: 'Revised' }), sharedSnapshot, false);
    if (outcome.kind !== 'change') throw new Error('expected a change');
    expect(describeChange(outcome.change, sharedSnapshot).rows).toContainEqual([
      'Shared with',
      'Al (can edit), Bo (view only)',
    ]);
  });

  it('deletes only assistant notes or explicitly reviewed external calendar events, never Brain nodes', () => {
    const destructive = TOOLS.filter((tool) => /delete|remove/.test(tool.name));
    expect(destructive.map((tool) => tool.name)).toEqual(['delete_calendar_event', 'delete_note']);
    expect(destructive.find((tool) => tool.name === 'delete_calendar_event')?.description).toContain('explicit owner approval');
  });
});

describe('the newer tools', () => {
  const day = (offset: number): string => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    return `${String(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const dated: Snapshot = {
    ...snapshot,
    nodes: [
      ...snapshot.nodes,
      node({ id: 'a1', type: 'application', title: 'ETH', status: 'preparing', fields: { university: 'ETH', deadline: day(3) } }),
      node({ id: 'a2', type: 'application', title: 'Late one', status: 'preparing', fields: { university: 'X', deadline: day(-2) } }),
      node({ id: 'a3', type: 'application', title: 'Far off', status: 'preparing', fields: { university: 'Y', deadline: day(60) } }),
      node({ id: 't9', type: 'task', title: 'Already done', status: 'done', fields: {}, dueAt: new Date() as unknown as NonNullable<BrainNode['dueAt']> }),
      node({ id: 'pr', type: 'project', title: 'Thesis', areas: ['research', 'craft'] }),
    ],
    events: [
      { id: 'e1', kind: 'habit_tick', date: day(0), nodeId: 'h1', areas: [], meta: {} },
      { id: 'e2', kind: 'habit_tick', date: day(-1), nodeId: 'h1', areas: [], meta: {} },
      { id: 'e3', kind: 'session', date: day(0), nodeId: 't1', value: 25, areas: [], meta: {} },
      { id: 'e4', kind: 'sleep', date: day(0), value: 7.5, areas: [], meta: {} },
      { id: 'e5', kind: 'habit_tick', date: day(-30), nodeId: 'h1', areas: [], meta: {} },
    ] as unknown as Snapshot['events'],
  };
  const read = (name: string, input: Record<string, unknown>): Record<string, unknown> => {
    const outcome = runTool(call(name, input), dated, false);
    if (outcome.kind !== 'result') throw new Error(`expected a result, got ${outcome.kind}`);
    return JSON.parse(outcome.content) as Record<string, unknown>;
  };

  it('lists what is due soon or overdue, earliest first, and skips what is finished or far off', () => {
    const items = read('list_due', {}).items as { id: string; overdue: boolean; what: string }[];
    expect(items.map((item) => [item.id, item.overdue, item.what])).toEqual([['a2', true, 'deadline'], ['a1', false, 'deadline']]);
    expect((read('list_due', { days: 90 }).items as unknown[]).length).toBe(3);
  });

  it('sums the recent days by habit and by focused node', () => {
    const activity = read('recent_activity', { days: 7 });
    expect(activity.habit_ticks).toEqual({ Read: 2 });
    expect(activity.focus_minutes).toEqual({ 'Write the proposal': 25 });
    expect(activity.daily).toMatchObject({ sleep: { unit: 'h', by_date: { [day(0)]: 7.5 } } });
  });

  it('hands web search, PDFs and the focus timer to the app to carry out', () => {
    expect(runTool(call('web_search', { query: ' attention paper ' }), dated, false)).toEqual({ kind: 'search', query: 'attention paper' });
    expect(runTool(call('read_pdf', { url: 'https://arxiv.org/pdf/1706.03762' }), dated, false)).toEqual({ kind: 'pdf', url: 'https://arxiv.org/pdf/1706.03762' });
    expect(runTool(call('start_focus', { node_id: 't1' }), dated, false)).toEqual({ kind: 'focus', nodeId: 't1', title: 'Write the proposal' });
    expect(runTool(call('start_focus', { node_id: 'h1' }), dated, false)).toMatchObject({ isError: true });
  });

  it('validates deep tool plans before passing them to the evidence runners', () => {
    expect(runTool(call('deep_web_search', { queries: [' agents ', 'agents', 'context'] }), dated, false)).toEqual({ kind: 'deepSearch', queries: ['agents', 'context'] });
    expect(runTool(call('deep_research', { question: ' How do agents work? ', queries: ['agents'], brain_queries: ['context'], read_sources: 99 }), dated, false)).toEqual({
      kind: 'research', question: 'How do agents work?', queries: ['agents'], brainQueries: ['context'], readSources: 5,
    });
    expect(runTool(call('deep_retrieve', { queries: ['context'], include_linked: false, limit: 2 }), dated, false)).toEqual({
      kind: 'retrieve', queries: ['context'], includeLinked: false, limit: 2,
    });
    expect(runTool(call('deep_research', { question: '', queries: [] }), dated, false)).toMatchObject({ isError: true });
  });

  it('reports a project with its checklist, what changed lately, and what is linked to nothing', () => {
    const todo = node({ id: 'td', type: 'task', title: 'Outline', status: 'todo' });
    const withTodo: Snapshot = { ...dated, nodes: [...dated.nodes, todo], edges: [...dated.edges, { id: 'x', from: 'td', to: 'pr', rel: 'part_of' } as Snapshot['edges'][number]] };
    const project = JSON.parse((runTool(call('get_project', { id: 'pr' }), withTodo, false) as { content: string }).content) as Record<string, unknown>;
    expect(project).toMatchObject({ progress: '0 of 1 done', open: [{ id: 'td', title: 'Outline' }] });
    expect(runTool(call('get_project', { id: 't1' }), withTodo, false)).toMatchObject({ isError: true });
    const loose = read('list_unlinked', {}).nodes as { id: string }[];
    expect(loose.map((item) => item.id)).toContain('pr');
    expect(loose.map((item) => item.id)).not.toContain('h1');
    expect(loose.map((item) => item.id)).not.toContain('t1');
  });

  it('asks the app what is on screen, and only unticks what is ticked', () => {
    expect(runTool(call('current_view', {}), dated, false)).toEqual({ kind: 'view' });
    expect(runTool(call('untick_habit', { id: 'h1' }), dated, false)).toMatchObject({ kind: 'change', change: { kind: 'untick', date: day(0) } });
    expect(runTool(call('untick_habit', { id: 'h1', date: day(-5) }), dated, false)).toMatchObject({ isError: true });
  });

  it('proposes a to-do inside a project, in the project’s areas', () => {
    const outcome = runTool(call('add_todo', { project_id: 'pr', title: 'Draft chapter 2' }), dated, false);
    expect(outcome).toEqual({ kind: 'change', change: { kind: 'todo', projectId: 'pr', projectTitle: 'Thesis', title: 'Draft chapter 2', areas: ['research', 'craft'] } });
    if (outcome.kind === 'change') expect(describeChange(outcome.change, dated)).toEqual({ verb: 'Add to-do', title: 'Draft chapter 2', rows: [['project', 'Thesis']] });
    expect(runTool(call('add_todo', { project_id: 't1', title: 'x' }), dated, false)).toMatchObject({ isError: true });
  });

  it('proposes a health log and refuses a value that makes no sense', () => {
    const outcome = runTool(call('log_health', { what: 'sleep', value: 7.5 }), dated, false);
    expect(outcome).toEqual({ kind: 'change', change: { kind: 'log', what: 'sleep', value: 7.5, unit: 'h', date: day(0) } });
    if (outcome.kind === 'change') expect(describeChange(outcome.change, dated)).toMatchObject({ verb: 'Log sleep', title: '7.5h' });
    expect(runTool(call('log_health', { what: 'mood', value: 9 }), dated, false)).toMatchObject({ isError: true });
    expect(runTool(call('log_health', { what: 'steps', value: 1 }), dated, false)).toMatchObject({ isError: true });
  });

  it('carries a due date on a create or an edit, and rejects a malformed one', () => {
    expect(runTool(call('update_node', { id: 't1', due: day(2) }), dated, false)).toMatchObject({ kind: 'change', change: { kind: 'update', due: day(2) } });
    expect(runTool(call('create_node', { type: 'task', title: 'x', areas: ['admin'], due: 'friday' }), dated, false)).toMatchObject({ isError: true });
  });
  it('inspects audiences and proposes one direct sharing change for an active collaborator', () => {
    const shared: Snapshot = {
      ...snapshot,
      nodes: [node({ id: 'project', type: 'project', title: 'Joint work', shares: { al: 'view' }, readers: ['al'] })],
      members: [{ id: 'al', username: 'Al' }, { id: 'inactive', username: 'Inactive', active: false }],
    };
    const inspected = runTool(call('inspect_sharing', { id: 'project' }), shared, false);
    if (inspected.kind !== 'result') throw new Error('expected sharing information');
    expect(JSON.parse(inspected.content)).toMatchObject({
      nodes: [{ id: 'project', direct_shares: { al: 'view' } }],
      collaborators: [{ id: 'al', username: 'Al' }],
    });
    expect(runTool(call('update_sharing', { id: 'project', person_id: 'al', role: 'can_edit' }), shared, false)).toEqual({
      kind: 'change',
      change: { kind: 'share', id: 'project', title: 'Joint work', personId: 'al', role: 'edit', previous: 'view' },
    });
    expect(runTool(call('update_sharing', { id: 'project', person_id: 'inactive', role: 'can_edit' }), shared, false)).toMatchObject({ isError: true });
    expect(runTool(call('update_sharing', { id: 'project', person_id: 'al', role: 'can_view' }), shared, false)).toMatchObject({ isError: true });
  });

  it('validates bounded bulk tagging and describes the affected nodes', () => {
    const outcome = runTool(call('bulk_tag_nodes', { ids: ['t1'], tag: ' Research ' }), snapshot, false);
    expect(outcome).toEqual({
      kind: 'change',
      change: { kind: 'bulkTag', ids: ['t1'], titles: ['Write the proposal'], tag: 'research', remove: false },
    });
    if (outcome.kind === 'change') {
      expect(describeChange(outcome.change, snapshot)).toMatchObject({ verb: 'Add tag on 1 node', title: '#research' });
    }
    expect(runTool(call('bulk_tag_nodes', { ids: ['missing'], tag: 'x' }), snapshot, false)).toMatchObject({ isError: true });
  });

  it('validates supplied sources for bounded comparison', () => {
    expect(runTool(call('compare_sources', { question: ' Compare methods ', urls: [' https://a.com ', 'https://b.com', 'https://b.com'] }), snapshot, false)).toEqual({
      kind: 'compare',
      question: 'Compare methods',
      urls: ['https://a.com', 'https://b.com'],
    });
    expect(runTool(call('compare_sources', { question: 'Compare', urls: ['https://a.com'] }), snapshot, false)).toMatchObject({ isError: true });
  });

  it('prepares a complete project plan in one proposed change', () => {
    const planned: Snapshot = { ...dated, nodes: dated.nodes.map((item) => item.id === 'pr' ? { ...item, readers: ['al'], editors: ['al'] } : item), members: [{ id: 'al', username: 'Al' }] };
    const outcome = runTool(call('add_project_steps', { project_id: 'pr', titles: [' Outline ', 'Draft', 'Outline'], next_action: ' Outline ' }), planned, false);
    expect(outcome).toEqual({
      kind: 'change',
      change: { kind: 'todos', projectId: 'pr', projectTitle: 'Thesis', areas: ['research', 'craft'], titles: ['Outline', 'Draft'], nextAction: 'Outline' },
    });
    if (outcome.kind === 'change') {
      expect(describeChange(outcome.change, planned).rows).toContainEqual(['Shared with', 'Al (view only)']);
    }
  });
});

describe('advance', () => {
  const reply = (over: Partial<AiChatResponse>): AiChatResponse => ({ history: ['h'], text: '', calls: [], stop: 'end', ...over });
  const deps = (replies: AiChatResponse[], run: (c: AiToolCall) => Ran, seen: unknown[] = []): Deps => ({
    system: 's',
    tools: [],
    onProgress: () => undefined,
    run: (c) => Promise.resolve(run(c)),
    chat: (request) => {
      seen.push(request.input);
      const next = replies.shift();
      if (!next) throw new Error('no more replies');
      return Promise.resolve(next);
    },
  });
  const session = { provider: 'anthropic' as const, model: 'm', thinking: 'default' as const, history: [] };
  const read: Ran = { kind: 'result', content: 'rows', note: 'searched' };

  it('feeds reads straight back and finishes', async () => {
    const seen: unknown[] = [];
    const step = await advance(
      deps([reply({ stop: 'tools', calls: [call('search_nodes', {})] }), reply({ text: 'Done.' })], () => read, seen),
      session,
      { text: 'find it' },
    );
    expect(step.stop).toBe('end');
    expect(seen[1]).toEqual({ results: [{ id: 'c1', name: 'search_nodes', content: 'rows' }] });
  });

  it('pauses on a change and keeps the results that came with it', async () => {
    const change = { kind: 'archive' as const, id: 't1', title: 'x' };
    const calls = [{ ...call('search_nodes', {}), id: 'a' }, { ...call('archive_node', {}), id: 'b' }];
    const step = await advance(
      deps([reply({ stop: 'tools', calls })], (c) => (c.id === 'b' ? { kind: 'change', change } : read)),
      session,
      { text: 'archive it' },
    );
    expect(step.stop).toBe('approval');
    expect(step.pending).toEqual([{ call: calls[1], change }]);
    expect(step.settled).toEqual([{ id: 'a', name: 'search_nodes', content: 'rows' }]);
  });

  it('runs independent reads in parallel and keeps their results in call order', async () => {
    const calls = [{ ...call('web_search', { query: 'a' }), id: 'a' }, { ...call('fetch_page', { url: 'https://example.com' }), id: 'b' }];
    const seen: unknown[] = [];
    const base = deps([reply({ stop: 'tools', calls }), reply({ text: 'Done.' })], () => read, seen);
    let active = 0;
    let mostActive = 0;
    const parallel: Deps = {
      ...base,
      run: async (toolCall) => {
        active += 1;
        mostActive = Math.max(mostActive, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active -= 1;
        return { ...read, content: toolCall.id };
      },
    };
    await advance(parallel, session, { text: 'research' });
    expect(mostActive).toBe(2);
    expect(seen[1]).toEqual({ results: [{ id: 'a', name: 'web_search', content: 'a' }, { id: 'b', name: 'fetch_page', content: 'b' }] });
  });

  it('reuses an identical read instead of repeating network or local work', async () => {
    const calls = [{ ...call('web_search', { query: 'same' }), id: 'a' }, { ...call('web_search', { query: 'same' }), id: 'b' }];
    let runs = 0;
    const step = advance(deps([reply({ stop: 'tools', calls }), reply({ text: 'Done.' })], () => { runs += 1; return read; }), session, { text: 'repeat' });
    await expect(step).resolves.toMatchObject({ stop: 'end' });
    expect(runs).toBe(1);
  });

  it('invalidates cached reads after a local write', async () => {
    const calls = [
      { ...call('read_note', { name: 'draft' }), id: 'a' },
      { ...call('write_note', { name: 'draft', content: 'new' }), id: 'b' },
      { ...call('read_note', { name: 'draft' }), id: 'c' },
    ];
    let runs = 0;
    await advance(deps([reply({ stop: 'tools', calls }), reply({ text: 'Done.' })], () => { runs += 1; return read; }), session, { text: 'refresh' });
    expect(runs).toBe(3);
  });

  it('returns actionable errors for calls above the batch limit', async () => {
    const calls = Array.from({ length: MAX_CALLS_PER_ROUND + 1 }, (_, id) => ({ ...call('get_node', { id }), id: String(id) }));
    const seen: unknown[] = [];
    let runs = 0;
    await advance(deps([reply({ stop: 'tools', calls }), reply({ text: 'Done.' })], () => { runs += 1; return read; }, seen), session, { text: 'too many' });
    expect(runs).toBe(MAX_CALLS_PER_ROUND);
    const results = (seen[1] as { results: { isError?: boolean; content: string }[] }).results;
    expect(results).toHaveLength(MAX_CALLS_PER_ROUND + 1);
    expect(results.at(-1)?.isError).toBe(true);
    expect(results.at(-1)?.content).toContain('tool limits');
  });

  it('removes tool declarations at the turn budget so the model must synthesize', async () => {
    const batches = Array.from({ length: MAX_TOOL_CALLS / MAX_CALLS_PER_ROUND }, (_, round) => reply({
      stop: 'tools',
      calls: Array.from({ length: MAX_CALLS_PER_ROUND }, (_, index) => ({ ...call('web_search', { query: `${String(round)}-${String(index)}` }), id: `${String(round)}-${String(index)}` })),
    }));
    let runs = 0;
    const base = deps([...batches, reply({ text: 'Synthesis.' })], () => { runs += 1; return read; });
    const toolCounts: number[] = [];
    await advance({ ...base, chat: (request) => { toolCounts.push(request.tools.length); return base.chat(request); } }, session, { text: 'bounded' });
    expect(runs).toBe(MAX_TOOL_CALLS);
    expect(toolCounts.at(-1)).toBe(0);
  });

  it('stops a model that never stops calling tools', async () => {
    const forever = Array.from({ length: MAX_ROUNDS + 1 }, () => reply({ stop: 'tools', calls: [call('search_nodes', {})] }));
    await expect(advance(deps(forever, () => read), session, { text: 'loop' })).rejects.toThrow(/rounds/);
  });
});

describe('durable runs', () => {
  const reply = (over: Partial<AiChatResponse>): AiChatResponse => ({ history: ['h'], text: '', calls: [], stop: 'end', ...over });
  const read: Ran = { kind: 'result', content: 'rows', note: 'read completed' };
  const session = { provider: 'openai' as const, model: 'm', thinking: 'default' as const, history: [], runId: 'r1' };
  const write = { id: 'write', name: 'write_note', input: { name: 'draft', content: 'new' } };
  const readCall = { id: 'read', name: 'read_note', input: { name: 'draft' } };

  function scripted(responses: AiChatResponse[], calls: string[], failure?: string): Deps {
    return {
      system: 's',
      tools: [],
      onProgress: () => undefined,
      run: (toolCall) => {
        calls.push(toolCall.name);
        if (failure && ((failure === 'read failed' && toolCall.name === 'read_note') || (failure === 'write failed' && toolCall.name === 'write_note'))) throw new Error(failure);
        return Promise.resolve(read);
      },
      chat: () => {
        const next = responses.shift();
        if (!next) throw new Error('no more replies');
        return Promise.resolve(next);
      },
    };
  }

  it('resumes a failed read batch without repeating its completed local action', async () => {
    const checkpoints: AgentCheckpoint[] = [];
    const firstCalls: string[] = [];
    const first = scripted([
      reply({ stop: 'tools', calls: [write, readCall], text: 'unused' }),
    ], firstCalls, 'read failed').run;
    const firstDeps = scripted([reply({ stop: 'tools', calls: [write, readCall], text: 'unused' })], firstCalls);
    firstDeps.run = first;
    await expect(advance(firstDeps, session, { text: 'edit' }, { onCheckpoint: (checkpoint) => checkpoints.push(checkpoint) })).rejects.toThrow('read failed');
    expect(firstCalls).toEqual(['write_note', 'read_note']);
    const saved = checkpoints.at(-1);
    if (!saved) throw new Error('missing checkpoint');
    expect(saved.work?.ran).toHaveLength(1);
    expect(saved.work?.activeCall).toBeNull();

    const resumeCalls: string[] = [];
    let request = '';
    const resumed = scripted([reply({ text: 'Saved.' })], resumeCalls);
    resumed.chat = (chat) => {
      request = JSON.stringify(chat.input);
      return Promise.resolve(reply({ text: 'Saved.' }));
    };
    const step = await advance(resumed, session, { text: 'edit' }, { checkpoint: saved });
    expect(step.stop).toBe('end');
    expect(resumeCalls).toEqual(['read_note']);
    expect(firstCalls.filter((name) => name === 'write_note')).toHaveLength(1);
    expect(JSON.parse(request) as unknown).toEqual({ results: [
      { id: 'write', name: 'write_note', content: 'rows' },
      { id: 'read', name: 'read_note', content: 'rows' },
    ] });
  });

  it('never retries an interrupted side effect without an owner decision', async () => {
    const checkpoints: AgentCheckpoint[] = [];
    const deps = scripted([reply({ stop: 'tools', calls: [write], text: 'unused' })], [], 'write failed');
    await expect(advance(deps, session, { text: 'edit' }, { onCheckpoint: (checkpoint) => checkpoints.push(checkpoint) })).rejects.toThrow('write failed');
    const saved = checkpoints.at(-1);
    expect(saved?.work?.activeCall?.name).toBe('write_note');
    if (!saved) throw new Error('missing checkpoint');
    await expect(advance(scripted([], []), session, { text: 'edit' }, { checkpoint: saved })).rejects.toThrow(AgentInterrupted);

    let synthesis = '';
    const resumed = scripted([reply({ text: 'Please check the note before retrying.' })], []);
    resumed.chat = (chat) => {
      synthesis = JSON.stringify(chat.input);
      return Promise.resolve(reply({ text: 'Please check the note before retrying.' }));
    };
    const ran = await advance(resumed, session, { text: 'edit' }, { checkpoint: saved, skipInterrupted: true });
    expect(ran.stop).toBe('end');
    expect(synthesis).toContain('outcome is unknown');
    expect(synthesis).toContain('do not retry');
  });

  it('cancels between tools and preserves the partial checkpoint', async () => {
    const controller = new AbortController();
    const checkpoints: AgentCheckpoint[] = [];
    const deps = scripted([reply({ stop: 'tools', calls: [write, readCall] })], []);
    deps.run = (toolCall) => {
      expect(toolCall.name).toBe('write_note');
      controller.abort();
      return Promise.resolve(read);
    };
    await expect(advance(deps, session, { text: 'start' }, { signal: controller.signal, onCheckpoint: (checkpoint) => checkpoints.push(checkpoint) })).rejects.toThrow(AgentCancelled);
    expect(checkpoints.at(-1)?.work?.activeCall?.name).toBe('write_note');
  });
});

describe('memory in the prompt', () => {
  it('does not preload facts: recall carries bounded, dated evidence instead', () => {
    const prompt = systemPrompt([]);
    expect(prompt).not.toContain('- ab12cd:');
    expect(prompt).toContain('Memory is not preloaded');
    expect(prompt).toContain('Never choose between conflicting claims');
    expect(prompt).toContain('inferred');
  });

  it('shows the notebook as an index, and refuses to write a secret into it', () => {
    const prompt = systemPrompt([], [{ name: 'about-owner', title: 'About the owner', chars: 412, updatedAt: 0 }]);
    expect(prompt).toContain('- about-owner: About the owner (412 characters)');
    expect(runTool(call('write_note', { name: 'about-owner', content: '# About\nLikes brevity.' }), snapshot, false)).toEqual({
      kind: 'note',
      request: { op: 'write', name: 'about-owner', content: '# About\nLikes brevity.' },
    });
    expect(runTool(call('write_note', { name: 'x', content: 'the password is hunter2' }), snapshot, false)).toMatchObject({ isError: true });
    expect(runTool(call('read_note', { name: 'about-owner' }), snapshot, false)).toEqual({ kind: 'note', request: { op: 'read', name: 'about-owner' } });
  });

  it('validates memory provenance, dates and bounded recall before the app runs them', () => {
    expect(runTool(call('remember', { text: ' Prefers short answers ', topic: 'response style', basis: 'inferred', valid_from: '2026-01-01' }), snapshot, false)).toEqual({
      kind: 'remember',
      origin: 'inferred',
      draft: { text: 'Prefers short answers', topic: 'response style', validFrom: '2026-01-01', validUntil: null, replaces: null },
    });
    expect(runTool(call('remember', { text: 'Missing topic' }), snapshot, false)).toMatchObject({ isError: true });
    expect(runTool(call('remember', { text: 'Bad date', topic: 'travel', valid_from: '2025-02-29' }), snapshot, false)).toMatchObject({ kind: 'remember' });
    expect(runTool(call('recall_memories', { query: 'response style', limit: 99 }), snapshot, false)).toEqual({ kind: 'recall', query: 'response style', asOf: null, includeHistory: false, limit: 12 });
    expect(runTool(call('recall_memories', { as_of: '2026-02-30' }), snapshot, false)).toMatchObject({ isError: true });
    expect(runTool(call('forget', { id: 'ab12cd' }), snapshot, false)).toEqual({ kind: 'forget', id: 'ab12cd' });
    expect(runTool(call('resolve_conflict', { keep_id: 'munich' }), snapshot, false)).toEqual({ kind: 'resolveConflict', id: 'munich' });
    expect(runTool(call('resolve_conflict', {}), snapshot, false)).toMatchObject({ isError: true });
  });
});

describe('systemPrompt', () => {
  it('teaches the vocabulary without leaking a single title', () => {
    const prompt = systemPrompt(snapshot.nodes);
    expect(prompt).toContain('paper: status to_read | reading | read | skimmed');
    expect(prompt).toContain('person 1');
    expect(prompt).not.toContain('Ada');
  });

  it('checks both kinds of today item and refuses invented completion', () => {
    const prompt = systemPrompt([]);
    expect(prompt).toContain('use list_due with days 1 and today_habits');
    expect(prompt).toContain('never falsely record completion');
    expect(prompt).toContain('confirmed by the owner or an observed result');
  });
});
