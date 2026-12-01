// The row model and the window arithmetic of the sidebar tree (treeWindow.ts).

import { describe, expect, it } from 'vitest';
import {
  OVERSCAN_ROWS,
  WHOLE_UP_TO_ROWS,
  renderPlan,
  rowWindow,
  visibleRows,
} from './treeWindow.js';
import type { PlanStep, TreeNodeLike } from './treeWindow.js';

interface Node extends TreeNodeLike {
  id: string;
  children?: readonly Node[];
}

const TREE: Node[] = [
  {
    id: 'a',
    children: [{ id: 'a1' }, { id: 'a2', children: [{ id: 'a2x' }, { id: 'a2y' }] }, { id: 'a3' }],
  },
  { id: 'b', children: [] },
  { id: 'c', children: [{ id: 'c1' }] },
];

describe('visibleRows', () => {
  it('lists only the top level while nothing is expanded', () => {
    const rows = visibleRows(TREE, new Set());
    expect(rows.map((r) => r.node.id)).toEqual(['a', 'b', 'c']);
    expect(rows.map((r) => r.open)).toEqual([false, false, false]);
  });

  it('lists an expanded branch’s children after it, one level deeper', () => {
    const rows = visibleRows(TREE, new Set(['a', 'a2']));
    expect(rows.map((r) => `${r.node.id}@${r.depth}`)).toEqual([
      'a@0',
      'a1@1',
      'a2@1',
      'a2x@2',
      'a2y@2',
      'a3@1',
      'b@0',
      'c@0',
    ]);
    expect(rows.map((r) => r.parent)).toEqual([null, 'a', 'a', 'a2', 'a2', 'a', null, null]);
  });

  it('says where each row is among its siblings', () => {
    const rows = visibleRows(TREE, new Set(['a', 'a2']));
    const place = Object.fromEntries(rows.map((r) => [r.node.id, `${r.posInSet}/${r.setSize}`]));
    expect(place).toEqual({
      a: '1/3',
      a1: '1/3',
      a2: '2/3',
      a2x: '1/2',
      a2y: '2/2',
      a3: '3/3',
      b: '2/3',
      c: '3/3',
    });
  });

  it('treats a node without children as a leaf, expanded or not', () => {
    const rows = visibleRows(TREE, new Set(['b']));
    const b = rows.find((r) => r.node.id === 'b')!;
    expect(b.branch).toBe(false);
    expect(b.open).toBe(false);
  });

  it('skips the children of a branch that is expanded under a collapsed one', () => {
    expect(visibleRows(TREE, new Set(['a2'])).map((r) => r.node.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('rowWindow', () => {
  const base = { count: 1000, rowPx: 24, viewportPx: 240 };

  it('starts at the top with the viewport’s rows and the overscan after them', () => {
    expect(rowWindow({ ...base, offsetPx: 0 })).toEqual({ start: 0, end: 10 + OVERSCAN_ROWS });
  });

  it('follows the scroll offset, with the overscan on both sides', () => {
    expect(rowWindow({ ...base, offsetPx: 2400 })).toEqual({
      start: 100 - OVERSCAN_ROWS,
      end: 110 + OVERSCAN_ROWS,
    });
  });

  it('covers a row cut by either edge', () => {
    expect(rowWindow({ ...base, offsetPx: 2412, overscan: 0 })).toEqual({ start: 100, end: 111 });
  });

  it('stops at the end of the list', () => {
    expect(rowWindow({ ...base, offsetPx: 24 * 1000 - 240 })).toEqual({
      start: 990 - OVERSCAN_ROWS,
      end: 1000,
    });
  });

  it('is the whole list when it is shorter than the viewport', () => {
    expect(rowWindow({ ...base, count: 5, offsetPx: 0 })).toEqual({ start: 0, end: 5 });
  });

  it('is the whole list up to the length a window starts at, wherever it is scrolled', () => {
    const short = { ...base, count: WHOLE_UP_TO_ROWS, offsetPx: 1200 };
    expect(rowWindow(short)).toEqual({ start: 0, end: WHOLE_UP_TO_ROWS });
    expect(rowWindow({ ...short, count: WHOLE_UP_TO_ROWS + 1 })).toEqual({
      start: 50 - OVERSCAN_ROWS,
      end: 60 + OVERSCAN_ROWS,
    });
    expect(rowWindow({ ...short, wholeUpTo: 0 }).start).toBe(50 - OVERSCAN_ROWS);
  });

  it('starts at the top while the list begins below the viewport’s top', () => {
    expect(rowWindow({ ...base, offsetPx: -120, overscan: 0 })).toEqual({ start: 0, end: 5 });
  });

  it('is empty past the end, and for an empty list', () => {
    expect(rowWindow({ ...base, offsetPx: 1_000_000 })).toEqual({ start: 1000, end: 1000 });
    expect(rowWindow({ ...base, count: 0, offsetPx: 0 })).toEqual({ start: 0, end: 0 });
  });

  it('never renders more than the viewport and overscan hold, however long the list', () => {
    for (const offsetPx of [0, 999, 50_000, 179_000]) {
      const { start, end } = rowWindow({ ...base, count: 7500, offsetPx });
      expect(end - start).toBeLessThanOrEqual(11 + 2 * OVERSCAN_ROWS);
    }
  });
});

/** A plan as text: `3` a row, `(4)` a gap of four rows. */
function text(plan: PlanStep[]): string {
  return plan.map((s) => (s.kind === 'row' ? String(s.index) : `(${s.rows})`)).join(' ');
}

/** How many rows a plan accounts for, rendered or left out. */
function covered(plan: PlanStep[]): number {
  return plan.reduce((n, s) => n + (s.kind === 'row' ? 1 : s.rows), 0);
}

describe('renderPlan', () => {
  it('renders the window with a gap before and after', () => {
    expect(text(renderPlan(10, { start: 3, end: 6 }))).toBe('(3) 3 4 5 (4)');
  });

  it('has no gap at an edge the window reaches', () => {
    expect(text(renderPlan(4, { start: 0, end: 4 }))).toBe('0 1 2 3');
  });

  it('keeps a pinned row before the window, between two gaps', () => {
    expect(text(renderPlan(10, { start: 5, end: 7 }, [1]))).toBe('(1) 1 (3) 5 6 (3)');
  });

  it('keeps a pinned row after the window', () => {
    expect(text(renderPlan(10, { start: 0, end: 2 }, [9]))).toBe('0 1 (7) 9');
  });

  it('renders a pinned row inside the window once, and ignores one outside the list', () => {
    expect(text(renderPlan(6, { start: 1, end: 3 }, [2, 2, 99, -1]))).toBe('(1) 1 2 (3)');
  });

  it('joins a pinned row that touches the window without a gap', () => {
    expect(text(renderPlan(8, { start: 3, end: 5 }, [2, 5]))).toBe('(2) 2 3 4 5 (2)');
  });

  it('accounts for every row, so the list keeps its height', () => {
    const plan = renderPlan(7500, { start: 4000, end: 4030 }, [12, 7499, 4010]);
    expect(covered(plan)).toBe(7500);
    expect(plan.filter((s) => s.kind === 'row')).toHaveLength(32);
  });

  it('names each gap by the row after it, so a gap keeps its key while it grows', () => {
    const plan = renderPlan(10, { start: 3, end: 6 });
    expect(plan[0]).toEqual({ kind: 'gap', rows: 3, before: 3 });
    expect(plan.at(-1)).toEqual({ kind: 'gap', rows: 4, before: 10 });
  });

  it('is one gap for a list with nothing in view', () => {
    expect(text(renderPlan(5, { start: 0, end: 0 }))).toBe('(5)');
    expect(renderPlan(0, { start: 0, end: 0 })).toEqual([]);
  });
});
