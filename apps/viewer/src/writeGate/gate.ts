// The viewer's write gate: one per open screen, over the hare base only.
//
// It adapts the SDK's `submit()` to the widgets' `WriteGateService`.
//
// A run that sends nothing ends in one of these refusals, named by the toast
// it shows (the SDK's clientOutcome texts):
//
//   "target changed"   clientOutcome('target-changed'): "the control target or its write
//                      state changed; nothing written". The socket closed, the
//                      binding changed, or no heartbeat came in time.
//   "writes changed"   clientOutcome('write-state-changed', label): "the write state of
//                      <label> changed; nothing written". The live socket's
//                      statement says `off`, `locked`, `held` or a word this
//                      client does not know, or it changed under an open
//                      dialog.
//   "coalesced"        WRITE_OUTCOME_COALESCED_TOAST: a newer value replaced the write.
//
// The gate's rules:
//
//   writes()      inert while the live socket's statement is neither `on` nor
//                 `asked` (its reason, else a sentence naming the label; at
//                 `held`, a watchdog's hold on the session, the reason is the
//                 hold's), and while no heartbeat is seen on an open socket
//                 once the page has seen a statement ("Reconnecting to
//                 <label>"). A null statement on a live socket is a legacy
//                 frame: live. Before any statement the page is live, and
//                 run() answers "target changed" as below.
//   run(writes)   refused while writes() is inert: nothing sent, no dialog, one
//                 toast ("writes changed" for a statement, "target changed" for
//                 a closed socket). A run queued behind an open dialog is
//                 re-checked when its turn comes. Otherwise at most one
//                 confirmation dialog (iff confirmWrites, always under
//                 `asked`, and whenever the run asks for it with its `confirm`
//                 option: a screen can add the dialog, never remove it),
//                 opened only with a seen heartbeat and the link up
//                 (else "target changed"); the binding and statement are
//                 captured when it opens. While it is open, nothing is sent
//                 if: the binding changes on a live socket ("target changed"
//                 at once); a live frame for its binding says a word other
//                 than the one it opened under (`off`, `locked`, `held`, a word
//                 this client does not know, `asked` -> `on` and `on` ->
//                 `asked` alike: "writes changed" at once); the socket closes,
//                 or a live frame says `applying` (either cause). The last two close it
//                 at once and the run answers "target changed" with no toast of
//                 its own: the toast waits for the next socket's first
//                 heartbeat, "writes changed" when it carries the same binding
//                 and a different write state than the dialog opened under,
//                 else "target changed". It is "target changed" too when that
//                 heartbeat is later than FIRST_HEARTBEAT_BOUND_MS after the
//                 next socket opens or CLOSE_TOAST_BOUND_MS after the close.
//                 Runs queued behind a dialog closed this way share its toast:
//                 one for them all. confirm() re-checks all of this, the write
//                 statement included. Then the writes in order, each with the
//                 screen's origin, the captured binding and, after a confirmed
//                 dialog, `confirmed: true` (the `tail` and a momentary release
//                 included), continuing only
//                 after `confirmed`, `mismatch` or `unconfirmed` (a release
//                 write: also after `unknown`), and never after a coalesced
//                 result (it counts as not written). A write with `waitBefore`
//                 is sent that many seconds after the write before it
//                 resolved; the wait is part of the run (the run stays busy
//                 and serialised through it), is skipped when the run has
//                 stopped, and comes before the write's `check`. A `tail` is sent after the
//                 listed writes under the same rule. One summary toast, which
//                 leaves on its own (WRITTEN_TOAST_MS for "written", TOAST_MS
//                 otherwise), stays while held (hovered or focused), and is one
//                 of at most TOAST_CAP: a newer one drops the oldest.
//   queuePlan     a press that asks the plan queue to take a plan (present only
//                 over a backend with a plan queue). It goes the way of a
//                 run that writes: refused while writes() is inert or the
//                 guard is armed, the same dialog rule and the same slot (the
//                 dialog state carries the plan in place of writes), the
//                 same reasons to close an open dialog unsent, and the
//                 captured binding handed on with the request. The queue
//                 answers whether it took the plan; one toast says so
//                 ("queued: <plan>", or the queue's reason). A queue that
//                 does not answer leaves it unknown, and the toast says that.
//   dialogs       one slot per gate: further runs queue FIFO, never stacked.
//                 The dialog state carries what the view words it with: the
//                 target's name, its kind and notice where the backend states
//                 them, and what the run says (its `dialog` option: the
//                 screen's title, sentence, button word and kind, the
//                 widget's label). None of it decides whether a dialog opens
//                 or what is sent.
//   serialising   multi-write runs (more than one write, or a tail) run one
//                 at a time per screen; a single write goes straight to the
//                 SDK, whose per-PV slot coalesces it.
//   input guard   a run that starts while the window's guard is armed
//                 (guard.ts) sends nothing and opens no dialog; it shows the
//                 notice GUARD_NOTICE and resolves 'declined'. Only the start
//                 is checked: a run already started completes.
//   busy          an open or queued dialog, or a multi-write run (a held
//                 momentary press included) from its start to its end; the
//                 transitions are reported to the window's guard.
//   dispose()     drops queued runs and an open dialog (resolved 'declined',
//                 nothing sent, nothing shown); runs already sending finish
//                 without a toast.
//
// Local channels (loc://, formula://) never reach a gate: the widgets' hook and
// dispatchActions keep them on the instance router.

import { WRITE_OUTCOME_COALESCED_TOAST, clientOutcome } from '@slaclab/canopy-client';
import type {
  HareHeartbeatState,
  HareWrites,
  PVWriteOrigin,
  SubmitOptions,
  WriteOutcome as SdkWriteOutcome,
} from '@slaclab/canopy-client';
import type {
  WriteDialogText,
  WriteGateService,
  WriteOutcome,
  PlanRequest,
  PlanResult,
  WriteOutcomeKind,
  WriteRequest,
  WriteRunOptions,
  WriteRunResult,
  WriteValue,
} from '@slaclab/canopy-screen-widgets';
import { GUARD_NOTICE, windowGuard } from './guard.js';
import type { WriteGuard } from './guard.js';

/** The gate's writes state (the widgets' `WritesState`). */
type WritesState = ReturnType<NonNullable<WriteGateService['writes']>>;

/** The write statement as the page knows it. */
export interface WritesStatement {
  /** The current socket's statement; null before one, on a legacy frame, or after a close. */
  readonly writes: HareWrites | null;
  /** Whether this page has seen a statement on any socket. */
  readonly seen: boolean;
}

/** What a gate needs from the page's Hare connection and config. */
export interface WriteBackend {
  /** The current socket's heartbeat state (`HarePVService.heartbeat()`). */
  heartbeat(): HareHeartbeatState;
  /** True while the Hare socket is connected. */
  linkUp(): boolean;
  /** `HarePVService.submit()`: never rejects. */
  submit(pv: string, value: WriteValue, options: SubmitOptions): Promise<SdkWriteOutcome>;
  /** Heartbeat changes: first heartbeat, binding change, socket close. Returns an unsubscribe. */
  onHeartbeat(listener: (state: HareHeartbeatState) => void): () => void;
  /** The live confirmWrites value (pending or failed re-reads read true). */
  confirmWrites(): boolean;
  /** The machine the writes go to, for the dialog (DATA's label), or null. */
  machineLabel(): string | null;
  /**
   * What kind of target that is, for the dialog's marker; null, or a backend
   * without it, where only the name is known.
   */
  targetKind?(): WriteTargetKind | null;
  /** Why the target is not served as configured (the heartbeat's notice), or null. */
  targetNotice?(): WriteTargetNotice;
  /** The control limits the channel states, or null where it states none. */
  controlLimits?(pv: string): ControlLimits | null;
  /** The write statement; a backend without it makes none (every socket reads legacy). */
  writes?(): WritesStatement;
  /** Statement changes (a new statement, a close clearing it). Returns an unsubscribe. */
  onWrites?(listener: () => void): () => void;
  /**
   * Ask the plan queue to take `request`; absent where there is no plan
   * queue. Resolves to whether the queue took it, with its reason when it
   * did not; a rejection reads as "not known".
   */
  queuePlan?(request: PlanRequest, options: PlanSubmitOptions): Promise<PlanAnswer>;
}

/** What travels with a plan request: where it came from and what it was confirmed against. */
export interface PlanSubmitOptions {
  origin: PVWriteOrigin;
  /** The control target the operator saw when the press was accepted. */
  binding: string | null;
  /** Present and true after a confirmed dialog. */
  confirmed?: true;
}

/** The plan queue's answer to a request. */
export interface PlanAnswer {
  queued: boolean;
  /** The queue's own words: why not, or what it queued. */
  detail: string;
}

/**
 * What a write target is: the real machine, a simulation of it, or a test
 * target (a bench, a stand-in).
 */
export type WriteTargetKind = 'machine' | 'simulation' | 'test';

/** The heartbeat's notice on a target that is not served as configured. */
export type WriteTargetNotice = 'fallback' | 'unservable' | null;

/** The range of values a channel accepts, as the channel states it. */
export interface ControlLimits {
  readonly low: number;
  readonly high: number;
}

/**
 * The control limits a channel's metadata states, or null where it states
 * none: both bounds are numbers and the low one is below the high one (a
 * channel with no limits set reads 0 and 0).
 */
export function statedLimits(
  meta: { controlLow?: number | null; controlHigh?: number | null } | null | undefined
): ControlLimits | null {
  const low = meta?.controlLow;
  const high = meta?.controlHigh;
  if (typeof low !== 'number' || typeof high !== 'number') return null;
  if (!Number.isFinite(low) || !Number.isFinite(high) || low >= high) return null;
  return { low, high };
}

/** The open confirmation dialog. */
export interface WriteDialogState {
  readonly id: number;
  readonly writes: readonly WriteRequest[];
  /** The plan the dialog asks about, with no writes; null for a run of writes. */
  readonly plan: PlanRequest | null;
  /** The target's name, or null where it has none. */
  readonly machine: string | null;
  /** The target's kind, or null where only its name is known. */
  readonly targetKind: WriteTargetKind | null;
  readonly targetNotice: WriteTargetNotice;
  /** What the run says in the dialog, or null. */
  readonly say: WriteDialogText | null;
}

/**
 * One summary toast. `outcome` is 'confirmed' for "written", 'coalesced' for a
 * coalesce stop, 'guarded' for a run the input guard refused.
 */
export interface WriteToastState {
  readonly id: number;
  readonly outcome: WriteOutcomeKind | 'coalesced' | 'guarded';
  readonly text: string;
}

/** How long a "written" toast stays, and how long any other does, unless held. */
export const WRITTEN_TOAST_MS = 6000;
export const TOAST_MS = 8000;
/** Toasts shown at once; a new one past this drops the oldest. */
export const TOAST_CAP = 3;
/** The broker's heartbeat interval (canopy's hare `heartbeat_interval_s`). */
export const HEARTBEAT_INTERVAL_MS = 5000;
/** How long after the next socket opens its first heartbeat may still choose a closed dialog's toast. */
export const FIRST_HEARTBEAT_BOUND_MS = HEARTBEAT_INTERVAL_MS + 1000;
/** How long after the close a closed dialog's toast may wait at all. */
export const CLOSE_TOAST_BOUND_MS = 30000;

export interface WriteGateState {
  readonly dialog: WriteDialogState | null;
  readonly toasts: readonly WriteToastState[];
}

/** A screen's gate: the widgets' service plus the state its dialog and toasts render. */
export interface ScreenWriteGate extends WriteGateService {
  writes(): WritesState;
  subscribeWrites(listener: () => void): () => void;
  subscribe(listener: () => void): () => void;
  getSnapshot(): WriteGateState;
  /** An open or queued dialog, or a multi-write run in flight. */
  isBusy(): boolean;
  /** The control limits `pv` states, or null: for the dialog's limits row. */
  controlLimits(pv: string): ControlLimits | null;
  /** Answer the open dialog `id` (a stale id is ignored). */
  confirm(id: number): void;
  decline(id: number): void;
  dismissToast(id: number): void;
  /** Keep toast `id` until released: the pointer is over it, or it has focus. */
  holdToast(id: number): void;
  /** Let a held toast leave after its full time again. */
  releaseToast(id: number): void;
  /** The origin later writes carry (the screen and its revision). */
  setOrigin(origin: PVWriteOrigin): void;
  /** (Re)activate after a dispose (React effects may run twice). */
  activate(): void;
  /** Drop queued runs and the open dialog; no further toasts. */
  dispose(): void;
}

/** Outcomes after which the next write of a run is sent. */
const CONTINUES: ReadonlySet<WriteOutcomeKind> = new Set(['confirmed', 'mismatch', 'unconfirmed']);

/**
 * Whether `next` is sent after `prev` resolved. A `strict` run (its
 * `stopUnlessConfirmed` option) goes on after a confirmed write only.
 */
function continuesAfter(prev: WriteOutcome, next: WriteRequest, strict = false): boolean {
  if (prev.coalesced) return false;
  if (strict) return prev.outcome === 'confirmed';
  if (CONTINUES.has(prev.outcome)) return true;
  return next.release === true && prev.outcome === 'unknown';
}

/** A write that counts as written: k of "(k of n written)". */
function counted(o: WriteOutcome): boolean {
  return !o.coalesced && CONTINUES.has(o.outcome);
}

function localOutcome(o: SdkWriteOutcome): WriteOutcome {
  return {
    outcome: o.outcome,
    row: o.row,
    code: o.code,
    status: o.status,
    detail: o.detail,
    coalesced: o.coalesced,
  };
}

/** In plain words, whether the value of a write that was not confirmed was sent. */
function whetherSent(o: WriteOutcome): string {
  if (o.coalesced) return 'not sent';
  switch (o.outcome) {
    case 'mismatch':
      return 'sent, readback differs';
    case 'unconfirmed':
      return 'sent, not confirmed';
    case 'unknown':
      return 'may have been sent';
    default:
      return 'not sent';
  }
}

/**
 * The one summary toast of a run of `n` writes that resolved `outcomes`, or
 * null when none is shown: a single coalesced write (the value that replaced
 * it has its own toast). "written" only when all n were confirmed; otherwise
 * the first non-confirmed write's detail (the "coalesced" text for a
 * coalesced one), with "(k of n written)" when n > 1. With `writes` (the
 * run's writes, for a run that asked to have the channel named), that detail
 * is headed by the channel of the write it belongs to and whether its value
 * was sent: "<channel>: not sent; <detail>".
 */
export function summarize(
  outcomes: readonly WriteOutcome[],
  n: number,
  writes?: readonly WriteRequest[],
  at?: number
): Omit<WriteToastState, 'id'> | null {
  if (n === 1 && outcomes.length === 1 && outcomes[0].coalesced) return null;
  const first = outcomes.find((o) => o.coalesced || o.outcome !== 'confirmed');
  if (first === undefined && outcomes.length === n && n > 0) {
    return { outcome: 'confirmed', text: 'written' };
  }
  // Fewer outcomes than writes with none failing cannot happen (a run only
  // stops on a failing outcome); read it as nothing written.
  const stop = first ?? localOutcome(clientOutcome('target-changed'));
  const said: Omit<WriteToastState, 'id'> = stop.coalesced
    ? { outcome: 'coalesced', text: WRITE_OUTCOME_COALESCED_TOAST }
    : { outcome: stop.outcome, text: stop.detail };
  // `at`: the index in `writes` of the stopping write, when it is not its
  // index in `outcomes` (a run refused before anything was sent).
  const channel = first === undefined ? undefined : writes?.[at ?? outcomes.indexOf(first)]?.pv;
  const base =
    channel === undefined
      ? said
      : { ...said, text: `${channel}: ${whetherSent(stop)}; ${said.text}` };
  if (n <= 1) return base;
  const k = outcomes.filter(counted).length;
  return { ...base, text: `${base.text} (${k} of ${n} written)` };
}

type DialogAnswer =
  | { kind: 'confirmed'; binding: string | null }
  | { kind: 'declined' }
  | { kind: 'dropped' }
  | { kind: 'target_changed' }
  | { kind: 'inert'; outcome: WriteOutcome }
  /** Closed by a socket close or an `applying` frame: "target changed", the toast deferred. */
  | { kind: 'closed' };

interface QueuedDialog {
  writes: readonly WriteRequest[];
  plan: PlanRequest | null;
  say: WriteDialogText | null;
  resolve(answer: DialogAnswer): void;
}

interface OpenDialog extends QueuedDialog {
  id: number;
  binding: string | null;
  /** The write state it opened under (a legacy null reads `on`). */
  said: string;
}

/** The one toast of the dialogs a close (or `applying` frame) closed, until it is chosen. */
interface Deferral {
  readonly binding: string | null;
  readonly said: string;
  readonly n: number;
  /** The socket the dialog opened on has closed. */
  closed: boolean;
  /** The next socket is up (its first heartbeat not yet seen). */
  opened: boolean;
  readonly timers: ReturnType<typeof setTimeout>[];
  readonly off: (() => void)[];
}

/** A statement's write state word; a legacy (null) statement is `on`. */
function stateWord(writes: HareWrites | null | undefined): string {
  return writes?.state ?? 'on';
}

/** The words under which writes are accepted: `asked` asks first. */
const LIVE_WORDS: ReadonlySet<string> = new Set(['on', 'asked']);

const EMPTY: WriteGateState = Object.freeze({ dialog: null, toasts: Object.freeze([]) });

const LIVE: WritesState = Object.freeze({ disabled: false, reason: null });

/** The hover of an inert statement: its reason, else a sentence naming the target. */
function statementReason(writes: HareWrites, label: string | null): string {
  if (writes.reason != null) return writes.reason;
  const target = label ?? 'this target';
  if (writes.state === 'off') return `Writes are off for ${target}`;
  if (writes.state === 'held') return `Writes are held for ${target}`;
  if (writes.state === 'applying') return `Applying the new write state for ${target}`;
  // `locked`, and any word this client does not know.
  return `Writes are locked for ${target}`;
}

export function createWriteGate(
  backend: WriteBackend,
  initialOrigin: PVWriteOrigin,
  guard: WriteGuard = windowGuard
): ScreenWriteGate {
  let origin = initialOrigin;
  let state: WriteGateState = EMPTY;
  let active = true;
  let nextId = 1;
  const listeners = new Set<() => void>();
  const queue: QueuedDialog[] = [];
  let open: OpenDialog | null = null;
  let unwatch: (() => void) | null = null;
  let deferred: Deferral | null = null;
  // Tail of the per-screen chain of multi-write runs.
  let serial: Promise<void> = Promise.resolve();
  // One leave-clock per shown toast, by id; cleared on dismiss, hold and dispose.
  const timers = new Map<number, ReturnType<typeof setTimeout>>();
  // Runs holding the gate busy: from the start of a run with a dialog (until
  // its answer) or of a multi-write run (until it ends). Counted at the run,
  // not read off the dialog slot, so a confirmed multi-write run stays busy
  // across the step from its dialog to its writes.
  let holds = 0;
  let busy = false;
  const self = {};

  function updateBusy(): void {
    const next = holds > 0 || open !== null || queue.length > 0;
    if (next === busy) return;
    busy = next;
    guard.reportBusy(self, busy);
  }

  function hold(delta: 1 | -1): void {
    holds += delta;
    updateBusy();
  }

  function setState(next: WriteGateState): void {
    state = next;
    for (const l of [...listeners]) l();
  }

  /** A heartbeat seen on an open socket: writes may be offered. */
  function ready(): HareHeartbeatState | null {
    const hb = backend.heartbeat();
    return hb.seen && backend.linkUp() ? hb : null;
  }

  let writesState: WritesState = LIVE;

  /** The current writes state, and the refusal a run gets while it is inert. */
  function statement(): { state: WritesState; refusal: WriteOutcome | null } {
    const said = backend.writes?.() ?? { writes: null, seen: false };
    const label = backend.machineLabel();
    let next: { disabled: boolean; reason: string | null } = LIVE;
    let refusal: WriteOutcome | null = null;
    if (ready() !== null) {
      if (said.writes !== null && !LIVE_WORDS.has(said.writes.state)) {
        next = { disabled: true, reason: statementReason(said.writes, label) };
        refusal = localOutcome(clientOutcome('write-state-changed', label));
      }
    } else if (said.seen) {
      next = { disabled: true, reason: `Reconnecting to ${label ?? 'this target'}` };
      refusal = localOutcome(clientOutcome('target-changed'));
    }
    if (next.disabled !== writesState.disabled || next.reason !== writesState.reason) {
      writesState = next.disabled ? Object.freeze(next) : LIVE;
    }
    return { state: writesState, refusal };
  }

  /** Whether a run opens the dialog: the page's confirmWrites, and always under `asked`. */
  function asks(): boolean {
    return backend.confirmWrites() || stateWord(backend.writes?.().writes) === 'asked';
  }

  /** The one toast and result of a run that sent nothing. */
  function unsent(o: WriteOutcome, n: number): WriteRunResult {
    const outcomes = [o];
    toast(summarize(outcomes, Math.max(n, 1)));
    return outcomes;
  }

  /** Why the open dialog `d` must close now, or null while it may stay open. */
  function verdict(d: OpenDialog): DialogAnswer | null {
    const hb = ready();
    if (hb === null) return { kind: 'closed' };
    if (hb.binding !== d.binding) return { kind: 'target_changed' };
    const word = stateWord(backend.writes?.().writes);
    if (word === d.said) return null;
    if (word === 'applying') return { kind: 'closed' };
    return {
      kind: 'inert',
      outcome: localOutcome(clientOutcome('write-state-changed', backend.machineLabel())),
    };
  }

  /** Show the deferred toast ("writes changed" when `changed`) and stop waiting. */
  function decide(g: Deferral, changed: boolean): void {
    if (deferred !== g) return;
    deferred = null;
    for (const t of g.timers) clearTimeout(t);
    for (const off of g.off) off();
    const o = changed
      ? clientOutcome('write-state-changed', backend.machineLabel())
      : clientOutcome('target-changed');
    toast(summarize([localOutcome(o)], Math.max(g.n, 1)));
  }

  /** Wait for the next socket's first heartbeat to choose `d`'s toast. */
  function defer(d: OpenDialog): void {
    if (deferred !== null) return; // the same close: one toast already waits
    const g: Deferral = {
      binding: d.binding,
      said: d.said,
      n: d.writes.length,
      closed: false,
      opened: false,
      timers: [],
      off: [],
    };
    deferred = g;
    const check = () => {
      if (deferred !== g) return;
      if (!backend.linkUp()) {
        g.closed = true;
        g.opened = false;
        return;
      }
      if (!g.closed) return;
      const hb = backend.heartbeat();
      if (hb.seen) {
        decide(g, hb.binding === g.binding && stateWord(backend.writes?.().writes) !== g.said);
      } else if (!g.opened) {
        g.opened = true;
        g.timers.push(setTimeout(() => decide(g, false), FIRST_HEARTBEAT_BOUND_MS));
      }
    };
    g.timers.push(setTimeout(() => decide(g, false), CLOSE_TOAST_BOUND_MS));
    const offWrites = backend.onWrites?.(check);
    if (offWrites) g.off.push(offWrites);
    g.off.push(backend.onHeartbeat(check));
    check();
  }

  function dropDeferral(): void {
    const g = deferred;
    if (g === null) return;
    deferred = null;
    for (const t of g.timers) clearTimeout(t);
    for (const off of g.off) off();
  }

  function closeDialog(answer: DialogAnswer): void {
    const d = open;
    if (d === null) return;
    open = null;
    unwatch?.();
    unwatch = null;
    if (active) setState({ ...state, dialog: null });
    if (answer.kind === 'closed' && active) {
      defer(d);
      // Runs queued behind it are closed by the same close.
      for (const q of queue.splice(0)) q.resolve({ kind: 'closed' });
    }
    d.resolve(answer);
    pump();
  }

  function pump(): void {
    if (open !== null || !active) return;
    const next = queue.shift();
    if (next === undefined) return;
    const { refusal } = statement();
    if (refusal !== null) {
      next.resolve({ kind: 'inert', outcome: refusal });
      pump();
      return;
    }
    const hb = ready();
    if (hb === null) {
      next.resolve({ kind: 'target_changed' });
      pump();
      return;
    }
    const d: OpenDialog = {
      ...next,
      id: nextId++,
      binding: hb.binding,
      said: stateWord(backend.writes?.().writes),
    };
    open = d;
    const offHeartbeat = backend.onHeartbeat((s) => {
      if (open !== d) return;
      if (!s.seen || !backend.linkUp()) closeDialog({ kind: 'closed' });
      else if (s.binding !== d.binding) closeDialog({ kind: 'target_changed' });
    });
    // A frame announces its statement before its heartbeat is noted: judge a
    // live statement once the same frame's binding is known.
    const offWrites = backend.onWrites?.(() => {
      if (open !== d) return;
      if (!backend.linkUp()) {
        closeDialog({ kind: 'closed' });
        return;
      }
      void Promise.resolve().then(() => {
        if (open !== d) return;
        const v = verdict(d);
        if (v !== null) closeDialog(v);
      });
    });
    unwatch = () => {
      offHeartbeat();
      offWrites?.();
    };
    setState({
      ...state,
      dialog: {
        id: d.id,
        writes: d.writes,
        plan: d.plan,
        machine: backend.machineLabel(),
        targetKind: backend.targetKind?.() ?? null,
        targetNotice: backend.targetNotice?.() ?? null,
        say: d.say,
      },
    });
  }

  function askFirst(
    writes: readonly WriteRequest[],
    say: WriteDialogText | null,
    plan: PlanRequest | null = null
  ): Promise<DialogAnswer> {
    return new Promise((resolve) => {
      queue.push({ writes, plan, say, resolve });
      pump();
    });
  }

  function clearToastTimer(id: number): void {
    const timer = timers.get(id);
    if (timer !== undefined) clearTimeout(timer);
    timers.delete(id);
  }

  function removeToast(id: number): void {
    clearToastTimer(id);
    if (!state.toasts.some((t) => t.id === id)) return;
    setState({ ...state, toasts: state.toasts.filter((t) => t.id !== id) });
  }

  function scheduleToast(t: WriteToastState): void {
    clearToastTimer(t.id);
    const ms = t.outcome === 'confirmed' ? WRITTEN_TOAST_MS : TOAST_MS;
    timers.set(
      t.id,
      setTimeout(() => removeToast(t.id), ms)
    );
  }

  function toast(summary: Omit<WriteToastState, 'id'> | null): void {
    if (summary === null || !active) return;
    const next: WriteToastState = { id: nextId++, ...summary };
    const kept = [...state.toasts, next];
    for (const dropped of kept.splice(0, Math.max(0, kept.length - TOAST_CAP))) {
      clearToastTimer(dropped.id);
    }
    setState({ ...state, toasts: kept });
    scheduleToast(next);
  }

  /** The local refusal of a write its run's `check` no longer lets through, or null. */
  function unsendable(
    check: WriteRunOptions['check'],
    w: WriteRequest,
    index: number
  ): WriteOutcome | null {
    if (check === undefined) return null;
    let reason: string | null;
    try {
      reason = check(w, index);
    } catch {
      reason = 'could not be checked';
    }
    return reason === null
      ? null
      : {
          outcome: 'refused',
          // The row a local service gives a write it refuses itself.
          row: 'connector-refused',
          code: null,
          status: null,
          detail: reason,
          coalesced: false,
        };
  }

  async function send(
    listed: readonly WriteRequest[],
    tail: Promise<readonly WriteRequest[]> | undefined,
    binding: string | null,
    confirmed: boolean,
    strict: boolean,
    check: WriteRunOptions['check']
  ): Promise<{ outcomes: WriteOutcome[]; n: number }> {
    const outcomes: WriteOutcome[] = [];
    let n = listed.length;
    let prev: WriteOutcome | null = null;
    // A backend fault ends the run: nothing follows it, a release included.
    let faulted = false;
    const sendOne = async (w: WriteRequest, index?: number): Promise<boolean> => {
      if (faulted) return false;
      if (prev !== null && !continuesAfter(prev, w, strict)) return false;
      // The pause the run states before this write, then the check: what was
      // true before the wait may not be after it.
      if (w.waitBefore !== undefined && w.waitBefore > 0) {
        await new Promise((resolve) => setTimeout(resolve, w.waitBefore! * 1000));
      }
      const gone = index === undefined ? null : unsendable(check, w, index);
      if (gone !== null) {
        outcomes.push(gone);
        prev = gone;
        faulted = true;
        return false;
      }
      const options: SubmitOptions = { origin: { ...origin }, binding };
      if (confirmed) options.confirmed = true;
      // A backend that throws is one write of unknown outcome: the outcomes
      // already known stay known, and the stop rule decides what follows.
      let o: WriteOutcome;
      try {
        o = localOutcome(await backend.submit(w.pv, w.value, options));
      } catch {
        o = localOutcome(clientOutcome('client-unknown'));
        faulted = true;
      }
      outcomes.push(o);
      prev = o;
      return true;
    };
    for (const [i, w] of listed.entries()) {
      if (!(await sendOne(w, i))) return { outcomes, n };
    }
    if (tail !== undefined) {
      // Wait for the tail only when a release could still follow.
      const last: WriteOutcome | null = prev;
      if (
        faulted ||
        (last !== null && !continuesAfter(last, { pv: '', value: 0, release: true }, strict))
      ) {
        return { outcomes, n };
      }
      let more: readonly WriteRequest[];
      try {
        more = await tail;
      } catch {
        more = [];
      }
      n += more.length;
      for (const w of more) {
        if (!(await sendOne(w))) break;
      }
    }
    return { outcomes, n };
  }

  async function run(
    writes: readonly WriteRequest[],
    options?: WriteRunOptions
  ): Promise<WriteRunResult> {
    const listed = [...writes];
    const tail = options?.tail;
    if (!active) return 'declined';
    if (listed.length === 0 && tail === undefined) return [];
    if (guard.isArmed()) {
      toast({ outcome: 'guarded', text: GUARD_NOTICE });
      return 'declined';
    }
    const { refusal } = statement();
    if (refusal !== null) return unsent(refusal, listed.length);

    // The run's own request only adds a dialog; it never removes the gate's.
    const dialog = asks() || options?.confirm === true;
    const multi = listed.length > 1 || tail !== undefined;
    let held = dialog || multi;
    if (held) hold(1);
    try {
      let binding: string | null;
      if (dialog) {
        const answer = await askFirst(listed, options?.dialog ?? null);
        if (!multi) {
          held = false;
          hold(-1);
        }
        if (answer.kind === 'declined' || answer.kind === 'dropped') return 'declined';
        if (answer.kind === 'inert') return unsent(answer.outcome, listed.length);
        if (answer.kind === 'target_changed') {
          return unsent(localOutcome(clientOutcome('target-changed')), listed.length);
        }
        if (answer.kind === 'closed') return [localOutcome(clientOutcome('target-changed'))];
        binding = answer.binding;
        // What the operator confirmed must still be what would be sent.
        for (const [i, w] of listed.entries()) {
          const gone = unsendable(options?.check, w, i);
          if (gone === null) continue;
          toast(
            summarize(
              [gone],
              Math.max(listed.length, 1),
              options?.nameStopped === true ? listed : undefined,
              i
            )
          );
          return [gone];
        }
      } else {
        const hb = ready();
        if (hb === null)
          return unsent(localOutcome(clientOutcome('target-changed')), listed.length);
        binding = hb.binding;
      }

      let release = () => {};
      if (multi) {
        const previous = serial;
        serial = new Promise<void>((r) => {
          release = r;
        });
        await previous;
      }
      try {
        const { outcomes, n } = await send(
          listed,
          tail,
          binding,
          dialog,
          options?.stopUnlessConfirmed === true,
          options?.check
        );
        const summary = summarize(outcomes, n, options?.nameStopped === true ? listed : undefined);
        // One write of an item chosen by its index: the toast names the item.
        const chosen = n === 1 && listed.length === 1 ? listed[0].chosen : undefined;
        toast(
          summary !== null && chosen !== undefined
            ? { ...summary, text: `${summary.text}: ${chosen}` }
            : summary
        );
        return outcomes;
      } finally {
        release();
      }
    } finally {
      if (held) hold(-1);
    }
  }

  /** A plan request that queued nothing: its one toast and its result. */
  function unqueued(o: WriteOutcome): PlanResult {
    toast(summarize([o], 1));
    return 'refused';
  }

  async function queuePlan(
    submit: NonNullable<WriteBackend['queuePlan']>,
    request: PlanRequest,
    options?: Pick<WriteRunOptions, 'confirm' | 'dialog'>
  ): Promise<PlanResult> {
    if (!active) return 'declined';
    if (guard.isArmed()) {
      toast({ outcome: 'guarded', text: GUARD_NOTICE });
      return 'declined';
    }
    const { refusal } = statement();
    if (refusal !== null) return unqueued(refusal);
    const dialog = asks() || options?.confirm === true;
    hold(1);
    try {
      let binding: string | null;
      if (dialog) {
        const answer = await askFirst([], options?.dialog ?? null, request);
        if (answer.kind === 'declined' || answer.kind === 'dropped') return 'declined';
        if (answer.kind === 'inert') return unqueued(answer.outcome);
        if (answer.kind === 'target_changed') {
          return unqueued(localOutcome(clientOutcome('target-changed')));
        }
        // Closed with its socket: the toast is the deferred one, as for a run.
        if (answer.kind === 'closed') return 'refused';
        binding = answer.binding;
      } else {
        const hb = ready();
        if (hb === null) return unqueued(localOutcome(clientOutcome('target-changed')));
        binding = hb.binding;
      }
      const sent: PlanSubmitOptions = { origin: { ...origin }, binding };
      if (dialog) sent.confirmed = true;
      let answer: PlanAnswer;
      try {
        answer = await submit(request, sent);
      } catch {
        toast({
          outcome: 'unknown',
          text: `${request.plan}: the plan queue did not answer; it is not known whether it was queued`,
        });
        return 'refused';
      }
      toast(
        answer.queued
          ? { outcome: 'confirmed', text: `queued: ${request.plan}` }
          : { outcome: 'refused', text: `${request.plan}: not queued; ${answer.detail}` }
      );
      return answer.queued ? 'queued' : 'refused';
    } finally {
      hold(-1);
    }
  }

  const submitPlan = backend.queuePlan?.bind(backend);

  return {
    confirmWrites: asks,
    ...(submitPlan === undefined
      ? {}
      : {
          queuePlan: (
            request: PlanRequest,
            options?: Pick<WriteRunOptions, 'confirm' | 'dialog'>
          ) => queuePlan(submitPlan, request, options).catch((): PlanResult => 'refused'),
        }),
    run: (writes, options) =>
      run(writes, options).catch((): WriteRunResult => {
        // run() never rejects: a fault in the backend is nothing known written.
        return [localOutcome(clientOutcome('client-unknown'))];
      }),
    // A run refused before it reached the gate: its one toast. Sends nothing.
    refused(text) {
      if (active) toast({ outcome: 'refused', text });
    },
    // Something a press did that was not a write: shown as done. Sends nothing.
    said(text) {
      if (active) toast({ outcome: 'confirmed', text });
    },
    writes: () => statement().state,
    subscribeWrites(listener) {
      // A heartbeat (first one seen, socket close) moves the state as much as
      // a statement does.
      const offWrites = backend.onWrites?.(listener);
      const offHeartbeat = backend.onHeartbeat(() => listener());
      return () => {
        offWrites?.();
        offHeartbeat();
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => state,
    isBusy: () => busy,
    controlLimits(pv) {
      try {
        return backend.controlLimits?.(pv) ?? null;
      } catch {
        return null;
      }
    },
    confirm(id) {
      const d = open;
      if (d === null || d.id !== id) return;
      closeDialog(verdict(d) ?? { kind: 'confirmed', binding: d.binding });
    },
    decline(id) {
      if (open !== null && open.id === id) closeDialog({ kind: 'declined' });
    },
    dismissToast(id) {
      removeToast(id);
    },
    holdToast(id) {
      if (state.toasts.some((t) => t.id === id)) clearToastTimer(id);
    },
    releaseToast(id) {
      const held = state.toasts.find((t) => t.id === id);
      if (held !== undefined) scheduleToast(held);
    },
    setOrigin(next) {
      origin = next;
    },
    activate() {
      active = true;
    },
    dispose() {
      active = false;
      for (const q of queue.splice(0)) q.resolve({ kind: 'dropped' });
      closeDialog({ kind: 'dropped' });
      dropDeferral();
      for (const id of [...timers.keys()]) clearToastTimer(id);
      setState(EMPTY);
    },
  };
}
