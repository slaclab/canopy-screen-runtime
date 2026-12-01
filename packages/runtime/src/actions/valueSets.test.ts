// The runtime's value-set actions: the guard, and reading them in a node's list.
import { describe, expect, it } from 'vitest';
import { readNodeActions } from './staged.js';
import { isValueSetAction } from './valueSets.js';

describe('isValueSetAction', () => {
  it('takes save_values and restore_values with a set name and channels', () => {
    expect(isValueSetAction({ type: 'save_values', set: 'user', pvs: ['A', 'B'] })).toBe(true);
    expect(
      isValueSetAction({ type: 'restore_values', set: '${DEV}-user', pvs: ['A'], description: 'x' })
    ).toBe(true);
  });

  it('refuses anything else', () => {
    for (const value of [
      null,
      'save_values',
      { type: 'save_values', pvs: ['A'] },
      { type: 'save_values', set: '', pvs: ['A'] },
      { type: 'save_values', set: 'user' },
      { type: 'save_values', set: 'user', pvs: [] },
      { type: 'save_values', set: 'user', pvs: ['A', ''] },
      { type: 'save_values', set: 'user', pvs: ['A', 3] },
      { type: 'save_values', set: 'user', pvs: 'A' },
      { type: 'restore_values', set: 'user', pvs: ['A'], description: 3 },
      { type: 'recall_values', set: 'user', pvs: ['A'] },
    ]) {
      expect(isValueSetAction(value), JSON.stringify(value)).toBe(false);
    }
  });
});

describe('readNodeActions', () => {
  it('takes value-set actions beside the others', () => {
    const actions = [
      { type: 'save_values', set: 'user', pvs: ['A', 'B'] },
      { type: 'wait', seconds: 1 },
      { type: 'restore_values', set: 'user', pvs: ['A', 'B'] },
    ];
    expect(readNodeActions({ actions })).toEqual(actions);
  });

  it('reads no action from a list with a malformed value-set action', () => {
    expect(
      readNodeActions({
        actions: [{ type: 'close_display' }, { type: 'restore_values', set: 'user' }],
      })
    ).toEqual([]);
  });
});
