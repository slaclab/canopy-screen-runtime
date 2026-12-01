// The plan queue as the viewer reaches it: one request that asks the host to
// queue a plan with given arguments, for a screen's `queue_plan` action. The
// write gate calls it (gate.ts `queuePlan`) after its own checks and its
// dialog; nothing else does. config.json names the route (`plans.path`) only
// when the host has a plan queue a screen may use; without it the action
// says that plans cannot be queued.
//
//   POST <path>   {plan, args, origin: {screen, rev}, binding, confirmed?}
//     2xx          the plan is in the queue; `{detail?: string}` may say what
//                  was queued (shown nowhere today)
//     any other    nothing was queued; `{detail}` says why, as one sentence
//                  or as `{code, detail}`, and is shown to the operator
//
// `binding` is the control target the operator saw when the press was
// accepted (the PV connection's heartbeat binding), `origin` the screen the
// press came from, `confirmed: true` is present after a confirmed dialog.
// The host is the one that enforces: it refuses the request when `binding`
// is not its current control target, and when its write state does not
// accept a write from this page (as it refuses a PV write), whatever this
// client checked first. It validates the plan's name and arguments itself.
// A request that gets no answer leaves it unknown whether the plan was
// queued; the caller says so.

import type { PlanAnswer, PlanSubmitOptions } from './writeGate/gate.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The reason in an answer's body, or null when it carries none. */
function detailOf(body: unknown): string | null {
  if (!isRecord(body)) return null;
  const detail = isRecord(body.detail) ? body.detail.detail : body.detail;
  return typeof detail === 'string' && detail.trim() !== '' ? detail : null;
}

/** The plan queue the host serves at `path` (relative to `base`). Rejects when it does not answer. */
export function createPlanQueue(
  path: string,
  base: string,
  fetchImpl: typeof fetch = (input, init) => fetch(input, init)
): (
  request: { plan: string; args: Readonly<Record<string, unknown>> },
  options: PlanSubmitOptions
) => Promise<PlanAnswer> {
  const url = new URL(path, base).href;
  return async (request, options) => {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plan: request.plan, args: request.args, ...options }),
    });
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      // No JSON body: the status says enough.
    }
    const detail = detailOf(body);
    if (response.ok) return { queued: true, detail: detail ?? '' };
    return {
      queued: false,
      detail: detail ?? `${response.status} ${response.statusText}`.trim(),
    };
  };
}
