// The runtime's `queue_plan` action: a press asks the plan queue to take a
// plan with given arguments.
//
// A plan moves the machine, so the press goes the way of a write: through
// the write gate (`WriteGateService.queuePlan`), which refuses it while
// writes are not accepted, opens its confirmation dialog under the rule it
// has for writes, and shows the result where it shows the results of writes.
// The gate hands the request to the app's plan queue; the runtime never
// talks to a queue itself. Where there is no gate, or the gate has no plan
// queue, the press says that plans cannot be queued and does nothing.
//
// The press only queues. Whether and when the queue runs the plan is the
// queue's own business, as for a plan queued from anywhere else.

/** A plan argument: any JSON value. Macros are substituted in its strings. */
export type PlanArgument =
  | string
  | number
  | boolean
  | null
  | PlanArgument[]
  | { [name: string]: PlanArgument };

export interface QueuePlanAction {
  type: 'queue_plan';
  /** The plan's name in the queue's catalogue; macros are substituted. */
  plan: string;
  /** The plan's arguments by name; absent: none. */
  args?: { [name: string]: PlanArgument };
  description?: string;
}

function isPlanArgument(value: unknown, depth = 0): value is PlanArgument {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || depth > 8) return false;
  const items = Array.isArray(value) ? value : Object.values(value);
  return items.every((item) => isPlanArgument(item, depth + 1));
}

export function isQueuePlanAction(value: unknown): value is QueuePlanAction {
  if (typeof value !== 'object' || value === null) return false;
  const action = value as Record<string, unknown>;
  return (
    action.type === 'queue_plan' &&
    typeof action.plan === 'string' &&
    action.plan.trim() !== '' &&
    (action.args === undefined ||
      (typeof action.args === 'object' &&
        action.args !== null &&
        !Array.isArray(action.args) &&
        isPlanArgument(action.args))) &&
    (action.description === undefined || typeof action.description === 'string')
  );
}

/** `value` with `substitute` applied to every string in it, keys left as they are. */
export function mapPlanStrings(
  value: PlanArgument,
  substitute: (text: string) => string
): PlanArgument {
  if (typeof value === 'string') return substitute(value);
  if (Array.isArray(value)) return value.map((item) => mapPlanStrings(item, substitute));
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([name, item]) => [name, mapPlanStrings(item, substitute)])
    );
  }
  return value;
}
