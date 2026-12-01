// The runtime's `wait` action: a stated pause in an action list.
//
// A press that writes several channels can say how long to wait between two
// of them (`{ "type": "wait", "seconds": 0.2 }`), as an operator's script
// does between its steps. Between two machine writes of one gate run the
// wait belongs to the run: the gate sends the later write that long after
// the earlier one resolved, still under one confirmation and one summary.
// Anywhere else in the list `dispatchActions` waits in place.
//
// The wait is bounded: a run holds its screen's writes while it waits, and a
// sequence long enough to need more is a plan, not a press.

/** The longest wait an action list may state, in seconds. */
export const MAX_WAIT_SECONDS = 60;

export interface WaitAction {
  type: 'wait';
  /** How long to wait, in seconds: more than 0, at most `MAX_WAIT_SECONDS`. */
  seconds: number;
  description?: string;
}

export function isWaitAction(value: unknown): value is WaitAction {
  if (typeof value !== 'object' || value === null) return false;
  const action = value as Record<string, unknown>;
  return (
    action.type === 'wait' &&
    typeof action.seconds === 'number' &&
    Number.isFinite(action.seconds) &&
    action.seconds > 0 &&
    action.seconds <= MAX_WAIT_SECONDS &&
    (action.description === undefined || typeof action.description === 'string')
  );
}

/** Resolves `seconds` later. */
export function wait(seconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, seconds * 1000));
}
