import { describe, expect, it } from 'vitest';
import { retainRunDetails } from './runDetailRetention';

function detail(id: string, updatedAt: number) {
  return { run: { id, updatedAt } };
}

describe('run detail retention', () => {
  it('retains open runs and the 16 most recently updated runs', () => {
    const details = Object.fromEntries(
      Array.from({ length: 20 }, (_, index) => {
        const id = `run-${String(index)}`;
        return [id, detail(id, index)];
      }),
    );
    const retained = retainRunDetails(details, new Set(['run-0']));
    expect(Object.keys(retained)).toHaveLength(17);
    expect(retained['run-0']).toBeDefined();
    expect(retained['run-1']).toBeUndefined();
    expect(retained['run-19']).toBeDefined();
  });

  it('retains an empty run set when no tabs are open', () => {
    const old = detail('old', 1);
    expect(retainRunDetails({ old }, new Set(), 0)).toEqual({});
  });
});
