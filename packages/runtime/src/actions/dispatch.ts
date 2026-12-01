// Widget action dispatch for the Canopy screen runtime.
//
// A pure function over injected callbacks: the viewer supplies PV writes,
// manifest lookup, navigation and error display, so every Action variant can
// be exercised without a browser or a running viewer.
//
// Machine writes of one click go through the provided write gate as one run
// (at most one confirmation dialog, one summary toast; a node that sets
// `confirmWrites` asks for the dialog whatever the gate's own rule, and what
// the node says in the dialog, `ctx.dialog`, travels with each run); a decline
// or a run that stopped skips the rest of the action list. Every write that
// does not go through the gate (a local channel, or any write with no gate)
// goes through one call, `dispatchLocalWrite`: it is the only put in this
// module.
//
// `apply_staged` writes the values staged in its scope, in the node's screen
// instance and the instances embedded below it, as one gate run of its own, in
// the order they were staged. The run stops at the first write that is not
// confirmed, a readback mismatch and an unconfirmed write included: what was
// sent stays sent, the values after it are not sent, and the summary names the
// channel it stopped at and says whether its value was sent. Before each
// write, and when the dialog is confirmed, the run checks that the value is
// still staged, unchanged, for an entry on screen; one that is not stops the
// run ("no longer on screen"). A channel staged more than once under one
// Apply is written once when the values agree; when they differ nothing is
// written, the entries are marked and the refusal names channel and values. A value leaves the staging store only when its write was
// confirmed. `clear_staged` drops a scope unwritten. While a run writes a
// scope, a second `apply_staged` or `clear_staged` on it does nothing and
// skips the rest of its list.
//
// `wait` pauses the list for its seconds. Between two machine writes of one
// gate run the pause is the run's: the later write carries it (`waitBefore`)
// and the gate waits, after the earlier write resolved, under the run's one
// dialog and one summary. Any other wait (with no gate, before a run's first
// write or after its last) is waited here, in place.
//
// `save_values` reads the present value of each channel it lists and keeps
// them under its set's name in the host's store (`ctx.valueSets`); it writes
// nothing to the machine, and saves nothing when one channel has no value.
// `restore_values` writes the values kept under the name to the channels it
// lists, in its order, as one gate run of its own that always asks and stops
// at the first write that is not confirmed. The store only holds values: a
// set that lacks a listed channel restores nothing, and a channel the action
// does not list is never written. Either one that cannot do its work says why
// and skips the rest of its list.
//
// `queue_plan` asks the gate's plan queue to take a plan with the action's
// arguments (macros substituted in the name and in every string argument).
// The gate treats it as it treats a run of writes; a plan that was not
// queued skips the rest of the list. With no gate, or a gate with no plan
// queue, the press says so.
//
// Order: a list runs in the order it is written. An `apply_staged`, a
// `restore_values` or a `queue_plan` splits the list's `write_pv` actions: those before it are
// one run, sent before its run, and those after it are another, sent after
// it and held back when it stops. A list with neither is one run, as it
// always was.
//
// `open_webpage` and `open_display` only open http(s) or relative URLs; any
// other scheme (`javascript:`, `data:`, ...) and protocol-relative `//host`
// URLs are refused with an error, since a URL may carry macro values taken
// from the viewer's query string.

import type { Action, MacroValues } from '@slaclab/canopy-screen-ir';
import type {
  StagedValue,
  StagingStore,
  WriteDialogText,
  WriteGateService,
  WriteOutcome,
  WriteRequest,
  WriteRunOptions,
  WriteRunResult,
} from '@slaclab/canopy-screen-widgets';
import { exactNumberText } from '@slaclab/canopy-screen-widgets';
import { isGateBypass } from '../channels.js';
import { substituteMacros } from '../macros.js';
import type { RuntimeAction } from './staged.js';
import { asSavedValue } from './valueSets.js';
import type { SavedValue, ValueSetAction, ValueSetStore } from './valueSets.js';
import { mapPlanStrings } from './plan.js';
import type { QueuePlanAction } from './plan.js';
import { wait } from './wait.js';

type MaybePromise<T> = T | Promise<T>;

/** The correlation plot as a screen reaches it. */
export interface CorrelationHost {
  /** The PV picked as X, or null. */
  x(): string | null;
  pickX(pv: string): void;
  /** Plot `pv` against the picked X; nothing happens without one. */
  plotY(pv: string): void;
}

/** What a PV's source states about it beside the value. */
export interface PVInfo {
  readonly description?: string;
  readonly alarmLow?: number;
  readonly alarmHigh?: number;
}

export interface ActionContext {
  /** Effective macros of the screen hosting the widget. */
  readonly macros: MacroValues;
  readonly pvService: {
    put(pvName: string, value: string | number): MaybePromise<unknown>;
  };
  /**
   * Map a display file to a viewer URL, or `null`/`undefined` when no screen
   * exists for it. The caller resolves relative paths against the declaring
   * document; the file handed in has only had macros substituted.
   */
  resolveManifest(file: string): MaybePromise<string | null | undefined>;
  /** Replace the current screen. */
  navigate(url: string): void;
  /** Open a URL in a new tab/window. */
  openWindow(url: string): void;
  /**
   * Plot `pvs` in the viewer's data browser (Trace), as its "Plot in Data
   * Browser" does: the first ones up to its cap, in the most recently used
   * instance's time range. Absent where there is no workspace.
   */
  plotPVs?(pvs: readonly string[]): void;
  /**
   * Add one PV to what the data browser already plots. Absent where
   * `plotPVs` is.
   */
  addToPlot?(pv: string): void;
  /**
   * The correlation plot: the X picked so far (kept until another is picked)
   * and plotting a Y against it. Absent where there is no correlation tool.
   */
  readonly correlation?: CorrelationHost;
  /** Open the facility's page about one PV. Absent where none is configured. */
  pvDetails?(pv: string): void;
  /** What the source states about a PV beside its value, or null when unknown. */
  pvInfo?(pv: string): PVInfo | null;
  /** Close the screen hosting the widget. */
  close(): void;
  /** Surface a user-visible error. */
  showError(message: string): void;
  /**
   * The write gate for machine writes, or null/absent: then every write goes
   * straight through `pvService` (mock and fixture mode, the builder).
   */
  readonly gate?: WriteGateService | null;
  /**
   * The node asks for the confirmation dialog before its click's machine
   * writes (its `confirmWrites` prop). Read only with a gate; it adds a
   * dialog and never removes the gate's own.
   */
  readonly confirm?: boolean;
  /**
   * What the node says in the confirmation dialog of its click's machine
   * writes (its `confirmTitle`, `confirmText`, `confirmVerb`, `confirmKind`,
   * and its label). Read only by a gate that opens the dialog; it opens none.
   */
  readonly dialog?: WriteDialogText;
  /**
   * The screen's staged values, read by `apply_staged` and `clear_staged`;
   * with none, both do nothing.
   */
  readonly staging?: StagingStore | null;
  /**
   * Where `save_values` and `restore_values` keep their sets; with none, both
   * say that saved values are not available and do nothing.
   */
  readonly valueSets?: ValueSetStore | null;
  /**
   * The present value of a channel for `save_values`, or null when it has
   * none that a write could send (not connected in time, an array).
   */
  readValue?(pv: string): Promise<SavedValue | null>;
}

// Action kinds the runtime refuses to run; each is warned about once.
const warned = new Set<string>();

/** Reset the once-per-kind warning memory (tests). */
export function resetActionWarnings(): void {
  warned.clear();
}

function warnOnce(kind: string): void {
  if (warned.has(kind)) return;
  warned.add(kind);
  console.warn(`[canopy-screen-runtime] '${kind}' actions are not supported and were ignored`);
}

function withQuery(url: string, macros: Readonly<Record<string, string>>): string {
  const query = new URLSearchParams(Object.entries(macros)).toString();
  if (query === '') return url;
  return `${url}${url.includes('?') ? '&' : '?'}${query}`;
}

const URL_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const ALLOWED_SCHEMES: ReadonlySet<string> = new Set(['http:', 'https:']);

/**
 * Whether `url` is safe to navigate to or open: an http(s) URL or a relative
 * one. Tabs and newlines are removed and C0 controls and spaces trimmed first,
 * as the browser's URL parser does, so `java\tscript:` is still refused.
 */
export function isOpenableUrl(url: string): boolean {
  // eslint-disable-next-line no-control-regex
  const s = url.replace(/[\t\n\r]/g, '').replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, '');
  if (/^[\\/][\\/]/.test(s)) return false;
  const scheme = URL_SCHEME.exec(s);
  return scheme === null || ALLOWED_SCHEMES.has(scheme[0].toLowerCase());
}

/** Show an error and return false when `url` is not openable. */
function checkUrl(url: string, ctx: ActionContext): boolean {
  if (isOpenableUrl(url)) return true;
  ctx.showError(`Refused to open ${url}: only http, https and relative URLs are allowed`);
  return false;
}

async function openDisplay(
  action: Extract<Action, { type: 'open_display' }>,
  ctx: ActionContext
): Promise<void> {
  const file = substituteMacros(action.file, ctx.macros);
  const base = await ctx.resolveManifest(file);
  if (base === null || base === undefined) {
    ctx.showError(`No screen for ${file}`);
    return;
  }
  const macros: Record<string, string> = {};
  for (const [name, value] of Object.entries(action.macros ?? {})) {
    macros[name] = substituteMacros(value, ctx.macros);
  }
  const url = withQuery(base, macros);
  if (!checkUrl(url, ctx)) return;
  // Only tab/window open elsewhere; replace, a missing target, or an unknown
  // one all replace the current screen.
  const target: unknown = action.target;
  if (target === 'tab' || target === 'window') ctx.openWindow(url);
  else ctx.navigate(url);
}

/** Shown for an `execute` action: the viewer runs no host commands. */
const EXECUTE_NOT_AVAILABLE = "'execute' actions are not available here";

/**
 * A write that does not go through the gate: a local channel (loc://,
 * formula://) on the instance router, or any write when no gate is provided.
 */
async function dispatchLocalWrite(
  ctx: ActionContext,
  pvName: string,
  value: string | number
): Promise<void> {
  await ctx.pvService.put(pvName, value);
}

const CONTINUES = new Set(['confirmed', 'mismatch', 'unconfirmed']);

/** True when `result` sent all `n` writes and each may be followed (no stop). */
function completed(result: WriteRunResult, n: number): boolean {
  return (
    result !== 'declined' &&
    result.length === n &&
    result.every((o: WriteOutcome) => !o.coalesced && CONTINUES.has(o.outcome))
  );
}

/** The options of a click's `write_pv` run, or undefined when it asks and says nothing. */
function clickOptions(ctx: ActionContext): WriteRunOptions | undefined {
  if (ctx.dialog === undefined) return ctx.confirm === true ? { confirm: true } : undefined;
  return ctx.confirm === true ? { confirm: true, dialog: ctx.dialog } : { dialog: ctx.dialog };
}

/**
 * The gate run of an `apply_staged`: strict, and naming where it stopped. Its
 * dialog is worded as an Apply whatever the node is.
 */
function applyOptions(ctx: ActionContext): WriteRunOptions {
  const options: WriteRunOptions = { nameStopped: true, stopUnlessConfirmed: true };
  if (ctx.confirm === true) options.confirm = true;
  if (ctx.dialog !== undefined) options.dialog = { ...ctx.dialog, action: 'apply' };
  return options;
}

/** A staged value as a message shows it: a number exactly, text in quotes. */
function exactValueText(value: StagedValue['value']): string {
  return typeof value === 'number' ? exactNumberText(value) : JSON.stringify(value);
}

/** Why a staged value is not sent any more. */
const NO_LONGER_ON_SCREEN = 'no longer on screen';

/**
 * Write the values staged in `scope`. False when the rest of the action list
 * must not run: the scope is being written already, a channel is staged with
 * two values, the dialog was declined, or the run stopped before every value
 * was confirmed.
 */
async function applyStaged(scope: string, ctx: ActionContext): Promise<boolean> {
  const staging = ctx.staging ?? null;
  if (staging === null) return true;
  if (staging.busy(scope)) return false;
  const staged = staging.list(scope);
  if (staged.length === 0) return true;
  // One write per channel: instances below may stage the same channel.
  const groups = new Map<string, StagedValue[]>();
  for (const s of staged) {
    const group = groups.get(s.pv);
    if (group === undefined) groups.set(s.pv, [s]);
    else group.push(s);
  }
  // A channel staged with two values is not written, and nothing else is:
  // the entries are marked where they sit, and the refusal is shown where
  // write results are (the gate), else by the host.
  const conflicts = [...groups.values()].filter((g) => g.some((s) => s.value !== g[0]!.value));
  if (conflicts.length > 0) {
    for (const group of conflicts) staging.conflict(scope, group[0]!.pv);
    const first = conflicts[0]!;
    const values = [...new Set(first.map((s) => exactValueText(s.value)))].join(' and ');
    const text = `${first[0]!.pv}: staged with different values (${values}); nothing written`;
    if (ctx.gate?.refused !== undefined) ctx.gate.refused(text);
    else ctx.showError(text);
    return false;
  }
  const writes = [...groups.values()];
  const held = (group: readonly StagedValue[]) => group.every((s) => staging.holds(scope, s));
  const gate = ctx.gate ?? null;
  const end = staging.begin(scope);
  try {
    if (gate === null) {
      for (const group of writes) {
        if (!held(group)) return false;
        const s = group[0]!;
        await dispatchLocalWrite(
          ctx,
          s.pv,
          typeof s.value === 'boolean' ? Number(s.value) : s.value
        );
        for (const each of group) staging.clear(scope, each.pv, each);
      }
      return true;
    }
    const result = await gate
      .run(
        writes.map(([s]) =>
          s!.entered === undefined
            ? { pv: s!.pv, value: s!.value }
            : { pv: s!.pv, value: s!.value, entered: s!.entered }
        ),
        {
          ...applyOptions(ctx),
          check: (_write, index) => (held(writes[index] ?? []) ? null : NO_LONGER_ON_SCREEN),
        }
      )
      .catch((): WriteRunResult => []);
    if (result === 'declined') return false;
    const confirmed = (o: WriteOutcome | undefined) =>
      o !== undefined && !o.coalesced && o.outcome === 'confirmed';
    writes.forEach((group, i) => {
      if (confirmed(result[i])) for (const s of group) staging.clear(scope, s.pv, s);
    });
    return result.length === writes.length && result.every(confirmed);
  } finally {
    end();
  }
}

/** Shown where a value-set action runs with no store, or a save with no reader. */
const VALUE_SETS_NOT_AVAILABLE = 'Saved values are not available here';

/** Say why a value-set action did nothing: where write results show, else by the host. */
function refuse(ctx: ActionContext, text: string): false {
  if (ctx.gate?.refused !== undefined) ctx.gate.refused(text);
  else ctx.showError(text);
  return false;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The set name and the channels of a value-set action: macros substituted, each channel once. */
function valueSetOf(action: ValueSetAction, ctx: ActionContext): { name: string; pvs: string[] } {
  return {
    name: substituteMacros(action.set, ctx.macros),
    pvs: [...new Set(action.pvs.map((pv) => substituteMacros(pv, ctx.macros)))],
  };
}

/** Keep the present values of the action's channels. False when nothing was saved. */
async function saveValues(action: ValueSetAction, ctx: ActionContext): Promise<boolean> {
  const store = ctx.valueSets ?? null;
  const read = ctx.readValue?.bind(ctx);
  if (store === null || read === undefined) {
    ctx.showError(VALUE_SETS_NOT_AVAILABLE);
    return false;
  }
  const { name, pvs } = valueSetOf(action, ctx);
  const present = await Promise.all(pvs.map((pv) => read(pv).catch(() => null)));
  const values: Record<string, SavedValue> = {};
  for (const [i, pv] of pvs.entries()) {
    const value = present[i] ?? null;
    if (value === null) return refuse(ctx, `${pv}: no value to save; nothing saved`);
    values[pv] = value;
  }
  try {
    await store.save(name, values);
  } catch (error) {
    return refuse(ctx, `${name}: not saved (${messageOf(error)})`);
  }
  ctx.gate?.said?.(`${name}: ${pvs.length} ${pvs.length === 1 ? 'value' : 'values'} saved`);
  return true;
}

/**
 * Write the values kept under the action's set to its channels. False when
 * the rest of the list must not run: nothing usable is saved, the dialog was
 * declined, or the run stopped before every value was confirmed.
 */
async function restoreValues(action: ValueSetAction, ctx: ActionContext): Promise<boolean> {
  const store = ctx.valueSets ?? null;
  if (store === null) {
    ctx.showError(VALUE_SETS_NOT_AVAILABLE);
    return false;
  }
  const { name, pvs } = valueSetOf(action, ctx);
  let saved: Readonly<Record<string, unknown>> | null;
  try {
    saved = await store.load(name);
  } catch (error) {
    return refuse(ctx, `${name}: could not be read (${messageOf(error)}); nothing written`);
  }
  if (saved === null) {
    return refuse(ctx, `${name}: nothing saved under this name; nothing written`);
  }
  const writes: { pv: string; value: SavedValue }[] = [];
  for (const pv of pvs) {
    const value = Object.hasOwn(saved, pv) ? asSavedValue(saved[pv]) : null;
    if (value === null) return refuse(ctx, `${name}: no saved value for ${pv}; nothing written`);
    writes.push({ pv, value });
  }
  const gate = ctx.gate ?? null;
  const machine = gate === null ? [] : writes.filter((w) => !isGateBypass(w.pv));
  if (gate !== null && machine.length > 0) {
    const options: WriteRunOptions = {
      confirm: true,
      nameStopped: true,
      stopUnlessConfirmed: true,
    };
    if (ctx.dialog !== undefined) options.dialog = ctx.dialog;
    const result = await gate.run(machine, options).catch((): WriteRunResult => []);
    const confirmed = (o: WriteOutcome) => !o.coalesced && o.outcome === 'confirmed';
    if (result === 'declined' || result.length !== machine.length || !result.every(confirmed)) {
      return false;
    }
  }
  for (const w of writes) {
    if (!machine.includes(w)) await dispatchLocalWrite(ctx, w.pv, w.value);
  }
  return true;
}

/** Shown for a `queue_plan` where there is no gate, or the gate has no plan queue. */
const PLANS_NOT_AVAILABLE = 'Plans cannot be queued from here';

/** Ask the plan queue to take the action's plan. False unless it was queued. */
async function queuePlan(action: QueuePlanAction, ctx: ActionContext): Promise<boolean> {
  const gate = ctx.gate ?? null;
  if (gate?.queuePlan === undefined) {
    ctx.showError(PLANS_NOT_AVAILABLE);
    return false;
  }
  const substitute = (text: string) => substituteMacros(text, ctx.macros);
  const request = {
    plan: substitute(action.plan),
    args: mapPlanStrings(action.args ?? {}, substitute) as Record<string, unknown>,
  };
  const options = clickOptions(ctx);
  const result = await (
    options === undefined ? gate.queuePlan(request) : gate.queuePlan(request, options)
  ).catch(() => 'refused' as const);
  return result === 'queued';
}

/** True for an action that is a gate run of its own, between the `write_pv` runs around it. */
function splitsRuns(action: RuntimeAction): boolean {
  return (
    action.type === 'apply_staged' ||
    action.type === 'restore_values' ||
    action.type === 'queue_plan'
  );
}

/** The seconds of a `wait` action; 0 for any other. */
function secondsOf(action: RuntimeAction): number {
  return action.type === 'wait' ? action.seconds : 0;
}

/**
 * Execute `actions` in declaration order, awaiting each before the next.
 *
 * With a gate, the machine `write_pv` actions of a stretch of the list (the
 * whole list, or the part between two actions that are runs of their own:
 * `apply_staged`, `restore_values`, `queue_plan`) run as ONE gate run, at
 * the position of the first of them; after a decline, or a run that stopped
 * before writing them all, the rest of the list is skipped.
 */
export async function dispatchActions(
  actions: readonly RuntimeAction[],
  ctx: ActionContext
): Promise<void> {
  const gate = ctx.gate ?? null;
  // The stretch each action belongs to: a new one starts after an apply_staged.
  let stretch = 0;
  const stretchOf = actions.map((a) => (splitsRuns(a) ? stretch++ : stretch));
  // The machine writes of the stretch of `index`, as one gate run, and the
  // waits that lie between two of them: each is the run's, carried by the
  // write after it (waits add up, to the millisecond).
  const runOf = (index: number) => {
    const writes: WriteRequest[] = [];
    const inRun = new Set<number>();
    let pending: number[] = [];
    for (const [i, a] of actions.entries()) {
      if (stretchOf[i] !== stretchOf[index]) continue;
      if (a.type === 'wait') {
        if (writes.length > 0) pending.push(i);
        continue;
      }
      if (a.type !== 'write_pv') continue;
      const pv = substituteMacros(a.pvName, ctx.macros);
      if (isGateBypass(pv)) continue;
      const ms = pending.reduce((sum, w) => sum + Math.round(secondsOf(actions[w]!) * 1000), 0);
      for (const w of pending) inRun.add(w);
      pending = [];
      writes.push(ms > 0 ? { pv, value: a.value, waitBefore: ms / 1000 } : { pv, value: a.value });
    }
    return { writes, inRun };
  };
  const ran = new Set<number>();
  // The waits a gate run has taken on: not waited again at their place.
  const waited = new Set<number>();
  for (const [index, action] of actions.entries()) {
    switch (action.type) {
      case 'write_pv': {
        const pv = substituteMacros(action.pvName, ctx.macros);
        if (gate === null || isGateBypass(pv)) {
          await dispatchLocalWrite(ctx, pv, action.value);
          break;
        }
        if (ran.has(stretchOf[index]!)) break; // already sent with its stretch's run
        ran.add(stretchOf[index]!);
        const { writes: machine, inRun } = runOf(index);
        for (const i of inRun) waited.add(i);
        const options = clickOptions(ctx);
        const result = await (
          options === undefined ? gate.run(machine) : gate.run(machine, options)
        ).catch((): WriteRunResult => []);
        if (!completed(result, machine.length)) return;
        break;
      }
      case 'wait':
        if (!waited.has(index)) await wait(action.seconds);
        break;
      case 'apply_staged': {
        if (!(await applyStaged(substituteMacros(action.scope, ctx.macros), ctx))) return;
        break;
      }
      case 'queue_plan':
        if (!(await queuePlan(action, ctx))) return;
        break;
      case 'save_values':
        if (!(await saveValues(action, ctx))) return;
        break;
      case 'restore_values':
        if (!(await restoreValues(action, ctx))) return;
        break;
      case 'clear_staged': {
        const scope = substituteMacros(action.scope, ctx.macros);
        if (ctx.staging?.busy(scope)) return;
        ctx.staging?.clearScope(scope);
        break;
      }
      case 'open_display':
        await openDisplay(action, ctx);
        break;
      case 'close_display':
        ctx.close();
        break;
      case 'open_webpage': {
        const url = substituteMacros(action.url, ctx.macros);
        if (checkUrl(url, ctx)) ctx.openWindow(url);
        break;
      }
      case 'execute':
        ctx.showError(EXECUTE_NOT_AVAILABLE);
        break;
      case 'open_file':
        warnOnce(action.type);
        break;
    }
  }
}
