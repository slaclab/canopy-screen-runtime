// The runtime's value-set actions: `save_values` stores the present value of
// each listed channel under a name, and `restore_values` writes the values
// saved under that name back to the listed channels.
//
// The saved set outlives the screen: it is kept by the app that embeds the
// runtime (`ActionContext.valueSets`; the viewer keeps it with its host), so
// a set saved on one console is what a restore on another writes. The store
// only holds values. Which channels a press saves or writes, and in what
// order, is the action's own `pvs` list: a stored set that names other
// channels cannot make a screen write them, and a set that lacks a listed
// channel restores nothing.
//
// A restore is machine writes: one run through the write gate, which always
// asks (the values are not on the button; the dialog shows each channel's
// present value beside the saved one) and stops at the first write that is
// not confirmed. A save writes nothing to the machine.

/** A value a set holds for one channel: what a write of it sends. */
export type SavedValue = number | string;

/** Where saved sets are kept. Both calls may reject; the message is shown. */
export interface ValueSetStore {
  /** Keep `values` (channel -> value) under `name`, replacing what it held. */
  save(name: string, values: Readonly<Record<string, SavedValue>>): Promise<void>;
  /** The values kept under `name` (channel -> value, unchecked), or null when there are none. */
  load(name: string): Promise<Readonly<Record<string, unknown>> | null>;
}

interface ValueSetFields {
  /** The name the set is kept under; macros are substituted. */
  set: string;
  /** The channels saved or written, in order; macros are substituted. */
  pvs: string[];
  description?: string;
}

export interface SaveValuesAction extends ValueSetFields {
  type: 'save_values';
}

export interface RestoreValuesAction extends ValueSetFields {
  type: 'restore_values';
}

export type ValueSetAction = SaveValuesAction | RestoreValuesAction;

export function isValueSetAction(value: unknown): value is ValueSetAction {
  if (typeof value !== 'object' || value === null) return false;
  const action = value as Record<string, unknown>;
  return (
    (action.type === 'save_values' || action.type === 'restore_values') &&
    typeof action.set === 'string' &&
    action.set !== '' &&
    Array.isArray(action.pvs) &&
    action.pvs.length > 0 &&
    action.pvs.every((pv) => typeof pv === 'string' && pv !== '') &&
    (action.description === undefined || typeof action.description === 'string')
  );
}

/** A stored value as a write can send it, or null for anything else. */
export function asSavedValue(value: unknown): SavedValue | null {
  if (typeof value === 'string') return value;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
