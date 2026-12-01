// NavTree keeps only the rows in or near the viewport in the DOM. jsdom lays
// nothing out, so the scroller's height, the list's position in it and a
// row's height are stood in for here; the arithmetic itself is covered in
// treeWindow.test.ts.

import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { NavNode } from './NavTree.js';
import { NavTree } from './NavTree.js';
import { OVERSCAN_ROWS, WHOLE_UP_TO_ROWS } from './treeWindow.js';

const ROW_PX = 20;
const VIEWPORT_PX = 200;
const IN_VIEW = VIEWPORT_PX / ROW_PX;

/** The stood-in layout: how far the scroller is scrolled and how tall it is. */
const layout = { scrollTop: 0, viewportPx: VIEWPORT_PX };

function rect(top: number, height: number): DOMRect {
  return {
    top,
    height,
    bottom: top + height,
    left: 0,
    right: 0,
    width: 0,
    x: 0,
    y: top,
  } as DOMRect;
}

/** The height of a row classed `tall` (a heading a host styles taller). */
const tall = { px: ROW_PX };

beforeEach(() => {
  tall.px = ROW_PX;
  layout.scrollTop = 0;
  layout.viewportPx = VIEWPORT_PX;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.getAttribute('role') === 'tree') return rect(50 - layout.scrollTop, 0);
    if (this.classList.contains('tall')) return rect(0, tall.px);
    if (this.classList.contains('nav-tree__row')) return rect(0, ROW_PX);
    return rect(50, layout.viewportPx);
  });
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return this.dataset.scroller === 'yes' ? layout.viewportPx : 0;
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function leaves(count: number, over: (i: number) => Partial<NavNode> = () => ({})): NavNode[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `n${i}`,
    label: `Row ${i}`,
    onActivate: () => {},
    ...over(i),
  }));
}

function Harness({
  nodes,
  selectedId = null,
  expanded = [],
}: {
  nodes: NavNode[];
  selectedId?: string | null;
  expanded?: string[];
}) {
  const [open, setOpen] = useState(() => new Set(expanded));
  return (
    <div data-scroller="yes" data-testid="scroller" style={{ overflowY: 'auto' }}>
      <NavTree
        label="Screens"
        nodes={nodes}
        expanded={open}
        onExpandedChange={(id, on) =>
          setOpen((prev) => {
            const next = new Set(prev);
            if (on) next.add(id);
            else next.delete(id);
            return next;
          })
        }
        selectedId={selectedId}
        idPrefix="t-"
      />
    </div>
  );
}

const items = () => screen.getAllByRole('treeitem');
const labels = () => items().map((item) => item.textContent);
const gaps = () =>
  Array.from(document.querySelectorAll<HTMLElement>('.nav-tree__gap'), (gap) => gap.style.height);

function scrollTo(scrollTop: number) {
  layout.scrollTop = scrollTop;
  fireEvent.scroll(screen.getByTestId('scroller'));
}

describe('NavTree window', () => {
  it('renders the rows in view and the overscan, not the whole list', () => {
    render(<Harness nodes={leaves(7500)} />);
    expect(items()).toHaveLength(IN_VIEW + OVERSCAN_ROWS);
    expect(labels()[0]).toBe('Row 0');
    expect(labels().at(-1)).toBe(`Row ${IN_VIEW + OVERSCAN_ROWS - 1}`);
  });

  it('lays the list out by the height most rows have, not by a taller first row', () => {
    tall.px = 3 * ROW_PX;
    const nodes = leaves(7500, (i) => (i === 0 ? { rowClassName: 'tall' } : {}));
    render(<Harness nodes={nodes} />);
    // By the first row's height the window would hold a third of the rows the viewport shows.
    expect(items()).toHaveLength(IN_VIEW + OVERSCAN_ROWS);
    expect(gaps()).toEqual([`${(7500 - IN_VIEW - OVERSCAN_ROWS) * ROW_PX}px`]);
  });

  it('renders a short list whole: every row, no gap', () => {
    render(<Harness nodes={leaves(WHOLE_UP_TO_ROWS)} />);
    expect(items()).toHaveLength(WHOLE_UP_TO_ROWS);
    expect(gaps()).toEqual([]);
  });

  it('keeps the list’s height with a gap for the rows left out, at the measured row height', () => {
    render(<Harness nodes={leaves(7500)} />);
    expect(gaps()).toEqual([`${(7500 - IN_VIEW - OVERSCAN_ROWS) * ROW_PX}px`]);
  });

  it('moves the window with the scroll', () => {
    render(<Harness nodes={leaves(7500)} selectedId="n4000" />);
    scrollTo(4000 * ROW_PX);
    const shown = labels();
    expect(shown[0]).toBe(`Row ${4000 - OVERSCAN_ROWS}`);
    expect(shown.at(-1)).toBe(`Row ${4000 + IN_VIEW + OVERSCAN_ROWS - 1}`);
    expect(shown).toHaveLength(IN_VIEW + 2 * OVERSCAN_ROWS);
    expect(gaps()).toEqual([
      `${(4000 - OVERSCAN_ROWS) * ROW_PX}px`,
      `${(7500 - 4000 - IN_VIEW - OVERSCAN_ROWS) * ROW_PX}px`,
    ]);
  });

  it('renders a row the viewport’s edge cuts', () => {
    render(<Harness nodes={leaves(500)} />);
    scrollTo(ROW_PX / 2);
    expect(items()).toHaveLength(IN_VIEW + 1 + OVERSCAN_ROWS);
  });

  it('follows a resize of what scrolls it', () => {
    render(<Harness nodes={leaves(500)} />);
    layout.viewportPx = 2 * VIEWPORT_PX;
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(items()).toHaveLength(2 * IN_VIEW + OVERSCAN_ROWS);
  });

  it('assumes a viewport while none can be measured, never the whole list', () => {
    layout.viewportPx = 0;
    render(<Harness nodes={leaves(7500)} />);
    expect(items().length).toBeGreaterThan(IN_VIEW);
    expect(items().length).toBeLessThan(200);
  });

  it('says each row’s level and its place among its siblings', () => {
    const nodes: NavNode[] = [
      { id: 'a', label: 'A', children: leaves(3) },
      { id: 'b', label: 'B', children: [{ id: 'b1', label: 'B1' }] },
    ];
    render(<Harness nodes={nodes} expanded={['a']} />);
    const said = items().map(
      (item) =>
        `${item.textContent} ${item.getAttribute('aria-level')} ` +
        `${item.getAttribute('aria-posinset')}/${item.getAttribute('aria-setsize')}`
    );
    expect(said).toEqual(['A 1 1/2', 'Row 0 2 1/3', 'Row 1 2 2/3', 'Row 2 2 3/3', 'B 1 2/2']);
    expect(document.querySelector('[role="tree"] [role="group"]')).toBeNull();
    expect(document.querySelectorAll('[role="tree"] > [role="treeitem"]')).toHaveLength(5);
  });

  it('keeps the selected row in the DOM and in the tab order when it is out of view', () => {
    render(<Harness nodes={leaves(7500)} selectedId="n6000" />);
    const selected = screen.getByRole('treeitem', { name: 'Row 6000' });
    expect(selected.getAttribute('tabindex')).toBe('0');
    expect(selected.getAttribute('aria-selected')).toBe('true');
    expect(items()).toHaveLength(IN_VIEW + OVERSCAN_ROWS + 1);
    // Where it would be in the whole list: a gap before it as tall as the rows left out.
    expect(gaps()).toEqual([
      `${(6000 - IN_VIEW - OVERSCAN_ROWS) * ROW_PX}px`,
      `${(7500 - 6001) * ROW_PX}px`,
    ]);
  });

  it('keeps the focused row in the DOM, focused, when the list scrolls away from it', () => {
    render(<Harness nodes={leaves(7500)} />);
    const row = screen.getByRole('treeitem', { name: 'Row 3' });
    act(() => row.focus());
    scrollTo(5000 * ROW_PX);
    expect(screen.getByRole('treeitem', { name: 'Row 3' })).toBe(row);
    expect(document.activeElement).toBe(row);
    expect(labels()).toContain('Row 5000');
  });

  it('End focuses the last row and Home the first, though neither was rendered', () => {
    render(<Harness nodes={leaves(7500)} />);
    const first = screen.getByRole('treeitem', { name: 'Row 0' });
    act(() => first.focus());
    expect(screen.queryByRole('treeitem', { name: 'Row 7499' })).toBeNull();

    fireEvent.keyDown(first, { key: 'End' });
    const last = screen.getByRole('treeitem', { name: 'Row 7499' });
    expect(document.activeElement).toBe(last);
    expect(last.getAttribute('tabindex')).toBe('0');

    scrollTo(7490 * ROW_PX);
    expect(screen.queryByRole('treeitem', { name: 'Row 0' })).toBeNull();
    fireEvent.keyDown(last, { key: 'Home' });
    expect(document.activeElement).toBe(screen.getByRole('treeitem', { name: 'Row 0' }));
  });

  it('ArrowDown walks past the rows first rendered', () => {
    render(<Harness nodes={leaves(7500)} />);
    let row = screen.getByRole('treeitem', { name: 'Row 0' });
    act(() => row.focus());
    const steps = IN_VIEW + OVERSCAN_ROWS + 5;
    for (let i = 0; i < steps; i++) {
      fireEvent.keyDown(row, { key: 'ArrowDown' });
      row = document.activeElement as HTMLElement;
    }
    expect(row.textContent).toBe(`Row ${steps}`);
    fireEvent.keyDown(row, { key: 'ArrowUp' });
    expect(document.activeElement?.textContent).toBe(`Row ${steps - 1}`);
  });

  it('ArrowLeft goes to a parent that is out of view', () => {
    const nodes: NavNode[] = [{ id: 'folder', label: 'Folder', children: leaves(3000) }];
    render(<Harness nodes={nodes} expanded={['folder']} selectedId="n2000" />);
    scrollTo(2000 * ROW_PX);
    expect(screen.queryByRole('treeitem', { name: 'Folder' })).toBeNull();
    const row = screen.getByRole('treeitem', { name: 'Row 2000' });
    act(() => row.focus());
    fireEvent.keyDown(row, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(screen.getByRole('treeitem', { name: 'Folder' }));
  });

  it('collapsing a branch drops its rows and the gap for them', () => {
    const nodes: NavNode[] = [
      { id: 'folder', label: 'Folder', children: leaves(3000) },
      { id: 'after', label: 'After' },
    ];
    render(<Harness nodes={nodes} expanded={['folder']} />);
    expect(screen.queryByRole('treeitem', { name: 'After' })).toBeNull();
    fireEvent.click(screen.getByText('Folder'));
    expect(labels()).toEqual(['Folder', 'After']);
    expect(gaps()).toEqual([]);
    fireEvent.click(screen.getByText('Folder'));
    expect(items()).toHaveLength(IN_VIEW + OVERSCAN_ROWS);
  });

  it('keeps a row in the DOM while a button inside it holds the focus', () => {
    const nodes = leaves(2000, (i) =>
      i === 3 ? { removeAction: { label: 'Remove', icon: null, onClick: () => {} } } : {}
    );
    render(<Harness nodes={nodes} />);
    const button = screen.getByRole('button', { name: 'Remove' });
    act(() => button.focus());
    scrollTo(1000 * ROW_PX);
    expect(document.activeElement).toBe(button);
    expect(screen.getByRole('treeitem', { name: 'Row 3' })).toBeTruthy();
    // Focus leaves the row: it goes with the rest.
    act(() => button.blur());
    expect(screen.queryByRole('treeitem', { name: 'Row 3' })).toBeNull();
  });

  it('keeps that row while the window is out of focus, and lets it go when the focus then leaves it', () => {
    const nodes = leaves(2000, (i) =>
      i === 3 ? { removeAction: { label: 'Remove', icon: null, onClick: () => {} } } : {}
    );
    render(<Harness nodes={nodes} />);
    const button = screen.getByRole('button', { name: 'Remove' });
    act(() => button.focus());
    scrollTo(1000 * ROW_PX);
    // The window loses the focus: the button gets a blur with nothing
    // related and stays the document's active element.
    fireEvent.blur(button);
    expect(document.activeElement).toBe(button);
    scrollTo(1001 * ROW_PX);
    expect(button.isConnected).toBe(true);
    expect(screen.getByRole('treeitem', { name: 'Row 3' })).toBeTruthy();
    // The window has the focus again, and it moves off the row.
    fireEvent.focus(button);
    act(() => button.blur());
    expect(screen.queryByRole('treeitem', { name: 'Row 3' })).toBeNull();
  });

  it('keeps a row being edited in the DOM when it is out of view', () => {
    const nodes = leaves(2000, (i) => (i === 1500 ? { editor: <input aria-label="Name" /> } : {}));
    render(<Harness nodes={nodes} />);
    expect(screen.getByRole('textbox', { name: 'Name' })).toBeTruthy();
  });

  it('keeps a row being dragged in the DOM until its drag ends', () => {
    const onDragEnd = vi.fn();
    const nodes = leaves(2000, (i) => (i === 2 ? { onDragStart: () => {}, onDragEnd } : {}));
    render(<Harness nodes={nodes} />);
    const row = screen.getByText('Row 2').closest('.nav-tree__row') as HTMLElement;
    fireEvent.dragStart(row);
    scrollTo(1000 * ROW_PX);
    expect(row.isConnected).toBe(true);
    fireEvent.dragEnd(row);
    expect(onDragEnd).toHaveBeenCalledTimes(1);
    scrollTo(1001 * ROW_PX + ROW_PX * OVERSCAN_ROWS);
    expect(row.isConnected).toBe(false);
  });

  it('fires a row’s intent and activation from a row scrolled into view', () => {
    const onIntent = vi.fn();
    const onActivate = vi.fn();
    const nodes = leaves(7500, (i) => (i === 5000 ? { onIntent, onActivate } : {}));
    render(<Harness nodes={nodes} />);
    scrollTo(5000 * ROW_PX);
    const row = screen.getByText('Row 5000').closest('.nav-tree__row') as HTMLElement;
    fireEvent.mouseDown(row, { button: 0 });
    fireEvent.click(row);
    expect(onIntent).toHaveBeenCalledTimes(1);
    expect(onActivate).toHaveBeenCalledWith({ newTab: false });
  });
});
