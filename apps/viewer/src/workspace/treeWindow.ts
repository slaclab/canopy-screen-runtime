// The arithmetic behind NavTree's windowing: which of a tree's visible rows
// are in the DOM. A tree of several thousand open rows is one flat list; only
// the rows in or near the scroller's viewport are rendered, and the rows left
// out are stood in for by gaps of their combined height, so the list keeps
// its full height and every rendered row sits where it would in the whole
// list.
//
//   rows     visibleRows(): the tree flattened in display order, each row
//            with what a flat list must say about itself (depth, its place
//            among its siblings), since no nested group says it any more.
//   window   rowWindow(): the rows the viewport shows, widened by OVERSCAN_ROWS
//            on both sides so a scroll shows rows before the next render.
//   plan     renderPlan(): the window plus the rows that must stay in the DOM
//            wherever they are (the row in the tab order, a row being dragged
//            or edited), with a gap for every run left out.
//
// Rows are taken to be one height (the host's row recipe). A row that is a
// pixel taller (a branch set off by a rule) shifts what follows by that pixel:
// the window is a little off, the overscan covers it, nothing is mispositioned.

/** A tree node as the row model reads it. */
export interface TreeNodeLike {
  id: string;
  children?: readonly TreeNodeLike[];
}

/** One visible row of a tree, in display order. */
export interface TreeRow<N extends TreeNodeLike> {
  node: N;
  /** 0 for a top-level row. */
  depth: number;
  /** The parent's id; null for a top-level row. */
  parent: string | null;
  /** True when the node has children. */
  branch: boolean;
  /** True for an expanded branch. */
  open: boolean;
  /** How many siblings the row has, itself included (aria-setsize). */
  setSize: number;
  /** Its 1-based place among them (aria-posinset). */
  posInSet: number;
}

/** The rows of `nodes` that are visible with these branches expanded. */
export function visibleRows<N extends TreeNodeLike>(
  nodes: readonly N[],
  expanded: ReadonlySet<string>,
  depth = 0,
  parent: string | null = null,
  out: TreeRow<N>[] = []
): TreeRow<N>[] {
  const setSize = nodes.length;
  for (let i = 0; i < setSize; i++) {
    const node = nodes[i]!;
    const branch = (node.children?.length ?? 0) > 0;
    const open = branch && expanded.has(node.id);
    out.push({ node, depth, parent, branch, open, setSize, posInSet: i + 1 });
    if (open) visibleRows(node.children as readonly N[], expanded, depth + 1, node.id, out);
  }
  return out;
}

/** Rows rendered beyond each edge of the viewport. */
export const OVERSCAN_ROWS = 8;

/**
 * The longest list rendered whole. A window buys nothing for a short list and
 * costs what only rows in the DOM can do (the browser's find, a reader's
 * count of the list), so it starts where the row count does.
 */
export const WHOLE_UP_TO_ROWS = 100;

/** A run of rows: `start` inclusive, `end` exclusive. */
export interface RowWindow {
  start: number;
  end: number;
}

export interface RowWindowInput {
  /** How many rows the list has. */
  count: number;
  /** One row's height, px. */
  rowPx: number;
  /** How far the list's top is scrolled above the viewport's top, px (negative: below it). */
  offsetPx: number;
  /** The viewport's height, px. */
  viewportPx: number;
  overscan?: number;
  /** A list of at most this many rows is its own window. */
  wholeUpTo?: number;
}

/**
 * The rows the viewport shows, widened by the overscan and clamped to the
 * list; every row of a list short enough to render whole.
 */
export function rowWindow({
  count,
  rowPx,
  offsetPx,
  viewportPx,
  overscan = OVERSCAN_ROWS,
  wholeUpTo = WHOLE_UP_TO_ROWS,
}: RowWindowInput): RowWindow {
  if (count <= 0 || rowPx <= 0) return { start: 0, end: 0 };
  if (count <= wholeUpTo) return { start: 0, end: count };
  const first = Math.floor(offsetPx / rowPx);
  const last = Math.ceil((offsetPx + Math.max(viewportPx, 0)) / rowPx);
  const start = Math.min(Math.max(first - overscan, 0), count);
  const end = Math.max(Math.min(last + overscan, count), start);
  return { start, end };
}

/** One step of a render plan: a row, or a gap as tall as `rows` rows left out before `before`. */
export type PlanStep =
  | { kind: 'row'; index: number }
  | { kind: 'gap'; rows: number; before: number };

/**
 * What to render for `count` rows: the rows of `window` and the `pinned`
 * ones, in order, with a gap for every run in between that is left out (and
 * one for the rows after the last rendered one). Pinned indices outside the
 * list are ignored.
 */
export function renderPlan(
  count: number,
  window: RowWindow,
  pinned: readonly number[] = []
): PlanStep[] {
  const outside = [...new Set(pinned)]
    .filter((i) => i >= 0 && i < count && (i < window.start || i >= window.end))
    .sort((a, b) => a - b);
  const steps: PlanStep[] = [];
  let next = 0;
  const upTo = (index: number) => {
    if (index > next) steps.push({ kind: 'gap', rows: index - next, before: index });
  };
  const row = (index: number) => {
    upTo(index);
    steps.push({ kind: 'row', index });
    next = index + 1;
  };
  for (const index of outside) if (index < window.start) row(index);
  for (let index = window.start; index < window.end; index++) row(index);
  for (const index of outside) if (index >= window.end) row(index);
  upTo(count);
  return steps;
}
