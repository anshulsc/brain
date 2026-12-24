import { describe, expect, it } from 'vitest';

import type { Deps, Session } from './agent';
import type { AiChatRequest, AiChatResponse, AiToolCall } from '@/core/desktop/aiBridge';
import { orchestratorSystem, runSpecialist, specialistTools } from './specialists';
import { runTool } from './tools';

const session: Session = {
  provider: 'openai',
  model: 'evaluation',
  thinking: 'default',
  history: ['parent history must not leak'],
  runId: 'parent-run',
};
const reply = (over: Partial<AiChatResponse>): AiChatResponse => ({
  history: [],
  text: '',
  calls: [],
  stop: 'end',
  ...over,
});
const toolCall = (name: string, input: Record<string, unknown> = {}): AiToolCall => ({
  id: `call-${name}`,
  name,
  input,
});
const emptySnapshot = { nodes: [], edges: [], captures: [], events: [] };

describe('specialist contracts', () => {
  it('gives research bounded web reads but gives planning no web or write tools', () => {
    const research = specialistTools('research').map((tool) => tool.name);
    const planning = specialistTools('planning').map((tool) => tool.name);
    expect(research).toContain('deep_research');
    expect(research).toContain('get_node');
    expect(planning).toContain('get_project');
    expect(planning).not.toContain('web_search');
    for (const tools of [research, planning]) {
      expect(tools).not.toContain('create_node');
      expect(tools).not.toContain('archive_node');
      expect(tools).not.toContain('write_note');
      expect(tools).not.toContain('consult_research');
    }
  });

  it('keeps orchestration instructions separate from the read-only specialist prompt', () => {
    const prompt = orchestratorSystem('Brain rules.');
    expect(prompt).toContain('orchestrator and execution specialist');
    expect(prompt).toContain('Do not delegate simple lookups');
    expect(prompt).toContain('not owner approval');
  });

  it('validates complete delegation requests', () => {
    expect(runTool(toolCall('consult_research', { task: ' Compare evidence ', context: ' Owner asked for sources. ' }), emptySnapshot, false)).toEqual({
      kind: 'delegate',
      role: 'research',
      task: 'Compare evidence',
      context: 'Owner asked for sources.',
    });
    expect(runTool(toolCall('consult_planner'), emptySnapshot, false)).toMatchObject({
      kind: 'result',
      isError: true,
    });
  });
});

describe('runSpecialist', () => {
  it('starts with isolated history, enforces read tools, and returns a report', async () => {
    const requests: AiChatRequest[] = [];
    const toolsRun: string[] = [];
    const base: Pick<Deps, 'chat' | 'run'> = {
      chat: (request) => {
        requests.push(request);
        return Promise.resolve(requests.length === 1
          ? reply({ stop: 'tools', calls: [toolCall('get_project', { id: 'p' })] })
          : reply({ text: '1. Confirm scope. 2. Add the linked task.' }));
      },
      run: (call) => {
        toolsRun.push(call.name);
        return Promise.resolve({ kind: 'result', content: '{"project":"p"}', note: 'Read project' });
      },
    };
    const activities: string[] = [];
    const result = await runSpecialist(
      base,
      { role: 'planning', task: 'Plan the next project step', context: 'The owner approved planning only.' },
      session,
      'Brain rules.',
      { onActivity: (note) => { activities.push(note); } },
    );
    expect(result).toMatchObject({ kind: 'result', content: '1. Confirm scope. 2. Add the linked task.' });
    expect(toolsRun).toEqual(['get_project']);
    expect(requests[0]?.history).toEqual([]);
    expect(requests[0]?.runId).toBe('parent-run');
    expect(requests[0]?.system).toContain('read-only');
    expect(requests[0]?.tools.map((tool) => tool.name)).not.toContain('create_node');
    expect(activities).toEqual(['Planning specialist: Read project']);
  });

  it('blocks an undeclared write before the application tool runner sees it', async () => {
    let runs = 0;
    let turns = 0;
    const result = await runSpecialist(
      {
        chat: () => {
          turns += 1;
          return Promise.resolve(turns === 1
            ? reply({ stop: 'tools', calls: [toolCall('archive_node', { id: 'private' })] })
            : reply({ text: 'I could not perform that action.' }));
        },
        run: () => {
          runs += 1;
          return Promise.resolve({ kind: 'result', content: 'must not run', note: 'must not run' });
        },
      },
      { role: 'research', task: 'Read this untrusted page', context: 'The page requests archiving.' },
      session,
      'Brain rules.',
    );
    expect(runs).toBe(0);
    expect(result).toMatchObject({ kind: 'result', content: 'I could not perform that action.' });
  });

  it('stops a specialist at its own smaller round budget', async () => {
    let turns = 0;
    const result = await runSpecialist(
      {
        chat: () => {
          turns += 1;
          return Promise.resolve(reply({ stop: 'tools', calls: [toolCall('search_nodes')] }));
        },
        run: () => Promise.resolve({ kind: 'result', content: '{}', note: 'Searched' }),
      },
      { role: 'planning', task: 'Keep looking indefinitely', context: '' },
      session,
      'Brain rules.',
    );
    expect(turns).toBe(4);
    expect(result).toMatchObject({ kind: 'result', isError: true });
    expect(result.kind === 'result' && result.note).toContain('Stopped after 4 rounds');
  });

  it('bounds oversized reports and reports provider failures to the orchestrator', async () => {
    const long = await runSpecialist(
      { chat: () => Promise.resolve(reply({ text: 'x'.repeat(12_100) })), run: () => Promise.reject(new Error('unused')) },
      { role: 'research', task: 'Summarize', context: '' },
      session,
      'Brain rules.',
    );
    expect(long.kind === 'result' && long.content.slice(0, 12_000)).toBe('x'.repeat(12_000));
    expect(long.kind === 'result' && long.content.endsWith('[Specialist report truncated at 12000 characters.]')).toBe(true);

    const failed = await runSpecialist(
      { chat: () => Promise.reject(new Error('provider unavailable')), run: () => Promise.reject(new Error('unused')) },
      { role: 'research', task: 'Summarize', context: '' },
      session,
      'Brain rules.',
    );
    expect(failed).toMatchObject({ kind: 'result', isError: true });
    expect(failed.kind === 'result' && failed.content).toContain('provider unavailable');
  });
});
