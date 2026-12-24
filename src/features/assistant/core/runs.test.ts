import { describe, expect, it } from 'vitest';

import { initialCheckpoint } from './agent';
import { abandonedResults, abandonedSession, newRun, readRun, settleRun } from './runs';

const session = { provider: 'openai' as const, model: 'm', thinking: 'default' as const, history: [{ role: 'assistant', content: null, tool_calls: [] }], runId: 'run' };
const toolCall = { id: 'tool', name: 'write_note', input: { name: 'note' } };

function interruptedRun() {
  const seed = initialCheckpoint(session, { text: 'Edit the note' });
  const run = newRun('run', {
    ...seed,
    work: { calls: [toolCall], rejected: [], ran: [], activeCall: toolCall },
  });
  return run;
}

describe('run persistence', () => {
  it('normalizes a saved in-flight run into an interrupted run after a restart', () => {
    const run = interruptedRun();
    const read = readRun(JSON.parse(JSON.stringify(run)) as unknown);
    expect(read?.status).toBe('interrupted');
    expect(read?.checkpoint?.work?.activeCall?.name).toBe('write_note');
    expect(read?.steps).toEqual([]);
  });

  it('refuses malformed persisted execution state rather than replaying it', () => {
    expect(readRun({ ...interruptedRun(), checkpoint: { ...interruptedRun().checkpoint, round: -1 } })).toBeNull();
    expect(readRun({ ...interruptedRun(), checkpoint: null, steps: 'damaged' })).toBeNull();
  });

  it('drops session history only for completed or safely stopped runs', () => {
    expect(settleRun(interruptedRun(), 'interrupted').checkpoint).not.toBeNull();
    expect(settleRun(interruptedRun(), 'completed').checkpoint).toBeNull();
    expect(settleRun(interruptedRun(), 'cancelled').checkpoint).not.toBeNull();
  });
});

describe('stopped provider history', () => {
  it('reports every incomplete action as stopped, including a pending write proposal', () => {
    const run = interruptedRun();
    const results = abandonedResults(run, null);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ id: 'tool', isError: true });
    const history = abandonedSession(run, session.history, null);
    expect(history.at(-1)).toEqual({ role: 'tool', tool_call_id: 'tool', content: 'The owner stopped this run before this action was completed. Do not retry it.' });
  });

  it('retains completed reads when closing a partially stopped tool batch', () => {
    const run = interruptedRun();
    if (!run.checkpoint) throw new Error('missing checkpoint');
    run.checkpoint = {
      ...run.checkpoint,
      work: {
        calls: [{ ...toolCall, id: 'read', name: 'read_note' }, toolCall],
        rejected: [],
        ran: [{ kind: 'result', content: 'already read', note: 'Read a note' }],
        activeCall: toolCall,
      },
    };
    expect(abandonedResults(run, null)).toEqual([
      { id: 'read', name: 'read_note', content: 'already read' },
      { id: 'tool', name: 'write_note', content: 'The owner stopped this run before this action was completed. Do not retry it.', isError: true },
    ]);
  });

  it('reuses approval decisions and never needs another model call to serialize a stop', () => {
    const run = newRun('run', initialCheckpoint(session, { text: 'hello' }));
    const waiting = [{ id: 'known', name: 'search_nodes', content: 'done' }];
    expect(abandonedResults(run, waiting)).toBe(waiting);
    expect(abandonedSession({ ...run, checkpoint: null }, session.history, waiting)).toBe(session.history);
  });
});
