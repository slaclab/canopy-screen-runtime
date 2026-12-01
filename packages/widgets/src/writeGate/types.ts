// Write-gate types: what a widget hands the gate and what the gate returns.
//
// One write's outcome is the SDK client's `WriteOutcome`, the value its
// `HarePVService.submit()` resolves to. The composition root (the viewer)
// adapts `submit()` to `WriteGateService`; nothing in this package calls it.

import type { WriteOutcome } from '@slaclab/canopy-client';

export type { WriteOutcome, WriteOutcomeKind } from '@slaclab/canopy-client';

/** A value a widget writes to a PV. */
export type WriteValue = number | string | boolean;

/** One write of a run. */
export interface WriteRequest {
  pv: string;
  value: WriteValue;
  /**
   * The text the operator typed when `value` was parsed from it (a text
   * entry's draft), for the confirmation dialog to show beside the value. It
   * is never sent: the write is `value`.
   */
  entered?: string;
  /**
   * The text of the item the operator chose when `value` is its index (an
   * enum string the channel has more than once), for the confirmation dialog
   * and the toast to show in place of the bare index. It is never sent.
   */
  chosen?: string;
  /**
   * A momentary button's release. It is sent iff the write before it resolved
   * `confirmed`, `mismatch`, `unconfirmed` or `unknown` — unlike every other
   * write, an `unknown` press does not stop it, so a held output is not left
   * pressed when the press's fate is unknown.
   */
  release?: boolean;
  /**
   * Seconds the gate waits before it sends this write, counted from when the
   * write before it resolved. A write that is not sent (the run stopped) is
   * not waited for, and the run's `check` is asked after the wait. For a
   * press that states a pause between two of its writes.
   */
  waitBefore?: number;
}

/**
 * What a run's confirmation dialog says, beyond its writes. It never decides
 * whether the dialog opens: a gate reads it only for a dialog it opens anyway.
 */
export interface WriteDialogText {
  /** The question in the title (the node's `confirmTitle`). */
  title?: string;
  /** One sentence under the title (the node's `confirmText`). */
  text?: string;
  /** The word on the confirm button (the node's `confirmVerb`). */
  verb?: string;
  /**
   * `'consequence'` (the node's `confirmKind`): the sentence is drawn as a
   * warning and the confirm button in the danger style.
   */
  kind?: 'consequence';
  /**
   * The label of the widget or node that asked. Without a `title` or a `verb`
   * the dialog builds them from it.
   */
  label?: string;
  /**
   * What the run is, for a built title: `'set'` a value the operator chose
   * for a channel, `'press'` the press of a control, `'apply'` a scope of
   * staged values.
   */
  action?: 'set' | 'press' | 'apply';
}

export interface WriteRunOptions {
  /**
   * Writes known only after the run has started: a momentary button's release
   * with confirmation off, appended when the pointer comes up. The gate sends
   * them after every listed write has resolved, under the same rules; the
   * promise never rejects and may resolve to an empty list.
   */
  tail?: Promise<readonly WriteRequest[]>;
  /**
   * The screen asks for the confirmation dialog before this run. It only adds
   * a dialog: a gate that asks on its own account (the deployment's setting,
   * a backend whose write state is `asked`) asks whatever this says.
   */
  confirm?: boolean;
  /** What the dialog says, when one opens. It does not open one. */
  dialog?: WriteDialogText;
  /**
   * Name the channel in the run's summary when a write was not confirmed, and
   * say whether its value was sent: "<channel>: not sent; <detail> (k of n
   * written)", "<channel>: sent, readback differs; <detail> ...". For a run
   * whose writes the operator did not just type one by one (a whole scope of
   * staged values).
   */
  nameStopped?: boolean;
  /**
   * Stop the run at the first write that is not confirmed, a readback
   * mismatch and an unconfirmed write included. Without it a run goes on
   * after those two, as a click's writes always have.
   */
  stopUnlessConfirmed?: boolean;
  /**
   * Asked for each listed write just before it is sent, and for all of them
   * when the dialog is confirmed: why the write must not be sent any more
   * (text for the summary), or null. A reason stops the run there; that
   * write and those after it are not sent.
   */
  check?: (write: WriteRequest, index: number) => string | null;
}

/** A plan a press asks the plan queue to take: its name and its arguments by name. */
export interface PlanRequest {
  plan: string;
  args: Readonly<Record<string, unknown>>;
}

/**
 * What became of a plan request: `'queued'` the queue took it, `'declined'`
 * the operator declined the dialog, `'refused'` nothing was queued (the gate
 * or the queue said why, where the gate shows results).
 */
export type PlanResult = 'queued' | 'declined' | 'refused';

/** `'declined'`, or the outcome of each write that was sent, in order. */
export type WriteRunResult = 'declined' | readonly WriteOutcome[];

/**
 * The gate a composition root provides for machine writes.
 *
 * `run()` takes one click's writes: at most one confirmation dialog (the
 * gate's own rule, or the run's `confirm` option), then the
 * writes in order, continuing only after `confirmed`, `mismatch` or
 * `unconfirmed` (a `release` write: see `WriteRequest.release`). It never
 * rejects.
 */
export interface WriteGateService {
  /** Whether a run opens a confirmation dialog first (read at each run). */
  confirmWrites(): boolean;
  run(writes: readonly WriteRequest[], options?: WriteRunOptions): Promise<WriteRunResult>;
  /**
   * Whether machine writes are accepted now. The same object is returned
   * while nothing changed. A gate without it makes no statement and is never
   * inert.
   */
  writes?(): WritesState;
  /** Calls `listener` when `writes()` may have changed. Returns an unsubscribe. */
  subscribeWrites?(listener: () => void): () => void;
  /**
   * Show `text` where the gate shows the results of writes, for a run that
   * was refused before it reached the gate. Sends nothing.
   */
  refused?(text: string): void;
  /**
   * Ask the plan queue to take a plan, as a run of writes is sent: refused
   * while writes are not accepted, behind the same confirmation dialog rule
   * (`options.confirm` adds the dialog, `options.dialog` words it), with the
   * result shown where write results are. Never rejects. A gate without it
   * has no plan queue.
   */
  queuePlan?(
    request: PlanRequest,
    options?: Pick<WriteRunOptions, 'confirm' | 'dialog'>
  ): Promise<PlanResult>;
  /**
   * Show `text` where the gate shows the results of writes, as done: for
   * something a press did that was not a write (a set of values saved).
   * Sends nothing.
   */
  said?(text: string): void;
}

/**
 * Whether the machine accepts writes. `disabled` widgets render inert, with
 * `reason` (never null while disabled) as their description and hover.
 */
export interface WritesState {
  readonly disabled: boolean;
  readonly reason: string | null;
}

/** The state of a gate that makes no statement, and of every local channel. */
export const WRITES_LIVE: WritesState = Object.freeze({ disabled: false, reason: null });

/** True when a run sent at least one write and every sent write was confirmed. */
export function allConfirmed(result: WriteRunResult): boolean {
  return (
    result !== 'declined' && result.length > 0 && result.every((o) => o.outcome === 'confirmed')
  );
}
