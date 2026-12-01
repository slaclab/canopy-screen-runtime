// The runtime's queue_plan action: the guard, and macros in its arguments.
import { describe, expect, it } from 'vitest';
import { isQueuePlanAction, mapPlanStrings } from './plan.js';
import { readNodeActions } from './staged.js';

describe('isQueuePlanAction', () => {
  it('takes a plan name, with or without arguments', () => {
    expect(isQueuePlanAction({ type: 'queue_plan', plan: 'set_mode' })).toBe(true);
    expect(
      isQueuePlanAction({
        type: 'queue_plan',
        plan: 'set_mode',
        args: { mode: 'user', steps: 12, dry: false, devices: ['${DEV}', 'B'], opt: { k: null } },
        description: 'Load the user mode',
      })
    ).toBe(true);
  });

  it('refuses anything else', () => {
    for (const value of [
      null,
      { type: 'queue_plan' },
      { type: 'queue_plan', plan: '' },
      { type: 'queue_plan', plan: '  ' },
      { type: 'queue_plan', plan: 3 },
      { type: 'queue_plan', plan: 'p', args: ['positional'] },
      { type: 'queue_plan', plan: 'p', args: 'mode=user' },
      { type: 'queue_plan', plan: 'p', args: { x: Number.NaN } },
      { type: 'queue_plan', plan: 'p', args: { f: () => 1 } },
      { type: 'queue_plan', plan: 'p', description: 3 },
      { type: 'run_plan', plan: 'p' },
    ]) {
      expect(isQueuePlanAction(value), JSON.stringify(value)).toBe(false);
    }
  });

  it('is read in a node list, and a malformed one voids the list', () => {
    const actions = [{ type: 'queue_plan', plan: 'p', args: { n: 1 } }, { type: 'close_display' }];
    expect(readNodeActions({ actions })).toEqual(actions);
    expect(
      readNodeActions({ actions: [{ type: 'queue_plan' }, { type: 'close_display' }] })
    ).toEqual([]);
  });
});

describe('mapPlanStrings', () => {
  it('substitutes in every string, at any depth, and leaves names and other values alone', () => {
    const upper = (s: string) => s.toUpperCase();
    expect(
      mapPlanStrings({ a: 'x', n: 1, list: ['y', 2, { deep: 'z', flag: true }], none: null }, upper)
    ).toEqual({
      a: 'X',
      n: 1,
      list: ['Y', 2, { deep: 'Z', flag: true }],
      none: null,
    });
  });
});
