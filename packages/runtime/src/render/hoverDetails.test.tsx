// @vitest-environment jsdom
// The hover details setting: a host switches the label chip of hovered nodes
// off and on, a node's `hoverLabelAlways` keeps its own, and the screen's
// right-click menus carry the switch.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DISCONNECTED_PV } from '@slaclab/canopy-client';
import type { PVData, PVListener, PVService } from '@slaclab/canopy-client';
import { PVServiceProvider } from '@slaclab/canopy-react';
import { registerBuiltinWidgets } from '@slaclab/canopy-screen-widgets';
import type { PropertyValue, ScreenJSON, WidgetNode } from '@slaclab/canopy-screen-ir';
import { ActionHostContext } from '../actions/ActionHostContext.js';
import type { ActionHost } from '../actions/ActionHostContext.js';
import { HOVER_DETAILS_LABEL, HoverDetailsContext, hoverLabelShows } from './hoverDetails.js';
import type { HoverDetails } from './hoverDetails.js';
import { ScreenRenderer } from './ScreenRenderer.js';

/** A PVService that records who is subscribed. */
class StubService implements PVService {
  readonly isConnected = true;
  private readonly listeners = new Map<string, Set<PVListener>>();

  subscribed(): string[] {
    return [...this.listeners].filter(([, set]) => set.size > 0).map(([name]) => name);
  }

  subscribe(name: string, listener: PVListener): () => void {
    let set = this.listeners.get(name);
    if (!set) this.listeners.set(name, (set = new Set()));
    set.add(listener);
    listener({ ...DISCONNECTED_PV, connected: true, value: 1, displayValue: '1' } as PVData);
    return () => set.delete(listener);
  }
  put(): void {}
  getSnapshot(): PVData | undefined {
    return undefined;
  }
  connect(): void {}
  disconnect(): void {}
}

let service: StubService;

beforeAll(() => {
  registerBuiltinWidgets();
});

beforeEach(() => {
  service = new StubService();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const HOST: ActionHost = {
  resolveManifest: () => null,
  navigate: () => {},
  openWindow: () => {},
  close: () => {},
  showError: () => {},
};

let nextY = 0;
function node(id: string, type: string, props: Record<string, unknown>): WidgetNode {
  nextY += 50;
  return {
    id,
    type,
    props: props as Record<string, PropertyValue>,
    geometry: { x: 10, y: nextY, width: 60, height: 40 },
  };
}

function doc(children: WidgetNode[]): ScreenJSON {
  return {
    schemaVersion: '1.0',
    kind: 'screen',
    id: 'details',
    metadata: {
      title: 'details',
      source: { type: 'hand-authored' },
      size: { width: 400, height: 600 },
    },
    macros: [],
    root: {
      id: 'root',
      type: 'absolute-canvas',
      props: {},
      geometry: { x: 0, y: 0, width: 400, height: 600 },
      children,
    },
  };
}

/** Renders `children` under `details`; with none, under no provider at all. */
function renderDoc(children: WidgetNode[], details?: HoverDetails, host: ActionHost = HOST) {
  nextY = 0;
  const renderer = <ScreenRenderer screen={doc(children)} />;
  render(
    <PVServiceProvider service={service}>
      <ActionHostContext.Provider value={host}>
        {details === undefined ? (
          renderer
        ) : (
          <HoverDetailsContext.Provider value={details}>{renderer}</HoverDetailsContext.Provider>
        )}
      </ActionHostContext.Provider>
    </PVServiceProvider>
  );
}

const wrapper = (id: string) => document.querySelector<HTMLElement>(`[data-node-id="${id}"]`)!;
const root = () => screen.getByTestId('screen-root');
const layer = (id: string) => wrapper(id).querySelector<HTMLElement>('[data-canopy-hover]');
/** The label of a node: drawn in the screen's label layer for the node that holds its mark. */
const chip = (id: string) =>
  wrapper(id).querySelector('[data-canopy-hover-label-at]') === null
    ? null
    : document.querySelector<HTMLElement>('[data-canopy-hover-labels] [data-canopy-hover-label]');
const dimmed = (id: string) => wrapper(id).hasAttribute('data-canopy-hover-dimmed');
const switchEntry = () => screen.queryByRole('menuitemcheckbox', { name: HOVER_DETAILS_LABEL });

const OPEN = [{ type: 'open_display', file: 'next.screen.json', target: 'replace' }];
const OFF: HoverDetails = { shown: false };
const ON: HoverDetails = { shown: true };

/** A coil as a box and a list row, a second coil of the same circuit, and a yoke that dims. */
function coil(boxProps: Record<string, unknown> = {}): WidgetNode[] {
  return [
    node('box', 'rectangle', {
      hoverGroups: ['coil-1', 'circuit'],
      hoverDimGroup: 'magnet',
      hoverLabel: 'Coil 1',
      hoverLabelLines: [{ label: 'Current', pv: 'DEV:1:Current' }],
      ...boxProps,
    }),
    node('row', 'text-label', { text: 'Coil 1', hoverGroups: ['coil-1', 'circuit'] }),
    node('other', 'rectangle', { hoverGroups: ['coil-2', 'circuit'], hoverDimGroup: 'magnet' }),
    node('yoke', 'rectangle', { hoverDimGroup: 'magnet' }),
  ];
}

describe('hoverLabelShows', () => {
  it('follows the setting, and the mark over it', () => {
    expect(hoverLabelShows(ON, {})).toBe(true);
    expect(hoverLabelShows(OFF, {})).toBe(false);
    expect(hoverLabelShows(OFF, { hoverLabelAlways: true })).toBe(true);
    // Only the boolean is the mark.
    expect(hoverLabelShows(OFF, { hoverLabelAlways: 'true' })).toBe(false);
    expect(hoverLabelShows(OFF, { hoverLabelAlways: false })).toBe(false);
  });
});

describe('a host that says nothing', () => {
  it('shows labels', () => {
    renderDoc([node('area', 'rectangle', { actions: OPEN, hoverLabel: 'Open next' })]);
    fireEvent.mouseEnter(wrapper('area'));
    expect(chip('area')!.textContent).toBe('Open next');
  });

  it('offers no switch: a right click on the screen is the browser’s', () => {
    renderDoc([node('area', 'rectangle', { actions: OPEN })]);
    expect(fireEvent.contextMenu(root())).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('hover details off', () => {
  it('keeps the highlight of a clickable area and drops its label', () => {
    renderDoc([node('area', 'rectangle', { actions: OPEN, hoverLabel: 'Open next' })], OFF);
    fireEvent.mouseEnter(wrapper('area'));
    const shown = layer('area')!;
    expect(shown.getAttribute('data-canopy-hover-level')).toBe('strong');
    expect(shown.style.outline).not.toBe('');
    expect(shown.querySelector('[data-canopy-hover-fill]')).not.toBeNull();
    expect(chip('area')).toBeNull();
    expect(wrapper('area').style.cursor).toBe('pointer');
  });

  it('keeps the highlight and the dimming of hover groups exactly as with details on', () => {
    const picture = () => ({
      box: layer('box')?.getAttribute('data-canopy-hover-level'),
      row: layer('row')?.getAttribute('data-canopy-hover-level'),
      other: layer('other')?.getAttribute('data-canopy-hover-level'),
      yoke: dimmed('yoke'),
      opacity: wrapper('yoke').style.opacity,
    });
    renderDoc(coil(), ON);
    fireEvent.mouseEnter(wrapper('box'));
    const on = picture();
    expect(chip('box')).not.toBeNull();
    cleanup();

    renderDoc(coil(), OFF);
    fireEvent.mouseEnter(wrapper('box'));
    expect(picture()).toEqual(on);
    expect(on).toMatchObject({ box: 'strong', row: 'strong', other: 'related', yoke: true });
    expect(chip('box')).toBeNull();
  });

  it('subscribes no channel of a label that does not show', () => {
    renderDoc(coil(), OFF);
    fireEvent.mouseEnter(wrapper('box'));
    expect(service.subscribed()).toEqual([]);
  });

  it('drops the label of a polygon met on its shape, not its highlight', () => {
    renderDoc(
      [
        node('band', 'polygon', {
          hitArea: 'shape',
          points: [
            { x: 0, y: 0 },
            { x: 60, y: 0 },
            { x: 60, y: 40 },
          ],
          actions: OPEN,
          hoverLabel: 'Band',
        }),
      ],
      OFF
    );
    fireEvent.mouseEnter(wrapper('band'));
    expect(layer('band')!.getAttribute('data-canopy-hover')).toBe('shape');
    expect(chip('band')).toBeNull();
  });
});

describe('hoverLabelAlways', () => {
  it('shows the node’s label and lines with details off, and subscribes their channels', () => {
    renderDoc(coil({ hoverLabelAlways: true }), OFF);
    expect(service.subscribed()).toEqual([]);
    fireEvent.mouseEnter(wrapper('box'));
    expect(chip('box')!.textContent).toBe('Coil 1Current: 1');
    expect(service.subscribed()).toEqual(['DEV:1:Current']);
    fireEvent.mouseLeave(wrapper('box'));
    expect(service.subscribed()).toEqual([]);
  });

  it('marks one node: its neighbour without the mark stays without a label', () => {
    renderDoc(
      [
        node('marked', 'rectangle', { actions: OPEN, hoverLabel: 'A', hoverLabelAlways: true }),
        node('plain', 'rectangle', { actions: OPEN, hoverLabel: 'B' }),
      ],
      OFF
    );
    fireEvent.mouseEnter(wrapper('marked'));
    fireEvent.mouseEnter(wrapper('plain'));
    expect(chip('marked')!.textContent).toBe('A');
    expect(chip('plain')).toBeNull();
    expect(layer('plain')).not.toBeNull();
  });

  it('changes nothing with details on', () => {
    renderDoc([node('area', 'rectangle', { actions: OPEN, hoverLabel: 'A' })], ON);
    fireEvent.mouseEnter(wrapper('area'));
    expect(chip('area')!.textContent).toBe('A');
  });
});

describe('the switch in the right-click menus', () => {
  /** A host setting the test can read back, re-rendering the screen as a host would. */
  function switched(children: WidgetNode[], host: ActionHost = HOST) {
    const state = { shown: false };
    const setShown = vi.fn((shown: boolean) => {
      state.shown = shown;
    });
    renderDoc(children, { shown: false, setShown }, host);
    return { state, setShown };
  }

  it('opens on a right click anywhere on the screen, also where no node is', () => {
    const { setShown } = switched([node('plain', 'rectangle', {})]);
    expect(fireEvent.contextMenu(root(), { clientX: 30, clientY: 40 })).toBe(false);
    const entry = switchEntry()!;
    expect(entry.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(entry);
    expect(setShown).toHaveBeenCalledExactlyOnceWith(true);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('opens on a node that has no channel', () => {
    switched([node('area', 'rectangle', { actions: OPEN, hoverLabel: 'A' })]);
    fireEvent.contextMenu(wrapper('area'));
    expect(switchEntry()).not.toBeNull();
  });

  it('shows the check while details are on, and switches them off', () => {
    const setShown = vi.fn();
    renderDoc([node('plain', 'rectangle', {})], { shown: true, setShown });
    fireEvent.contextMenu(root());
    const entry = switchEntry()!;
    expect(entry.getAttribute('aria-checked')).toBe('true');
    expect(entry.textContent).toContain('✓');
    fireEvent.click(entry);
    expect(setShown).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('leaves the browser’s menu with Shift, and in a field', () => {
    switched([node('plain', 'rectangle', {})]);
    expect(fireEvent.contextMenu(root(), { shiftKey: true })).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();
    const field = document.createElement('input');
    root().append(field);
    expect(fireEvent.contextMenu(field)).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('closes on Escape and on a press outside', () => {
    switched([node('plain', 'rectangle', {})]);
    fireEvent.contextMenu(root());
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.contextMenu(root());
    expect(screen.queryByRole('menu')).not.toBeNull();
    act(() => {
      fireEvent.pointerDown(document.body);
    });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('is the last entry of a channel’s menu, which stays that channel’s', () => {
    const { setShown } = switched([node('readback', 'pv-label', { pv: 'DEV:1:Current' })]);
    fireEvent.contextMenu(wrapper('readback'));
    expect(screen.getAllByRole('menu')).toHaveLength(1);
    expect(screen.getByTestId('canopy-pv-menu')).not.toBeNull();
    const items = screen.getByTestId('canopy-pv-menu').querySelectorAll('[role^="menuitem"]');
    expect(items[items.length - 1]).toBe(switchEntry());
    fireEvent.click(switchEntry()!);
    expect(setShown).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('leaves an open channel menu alone on a right click inside it', () => {
    switched([node('readback', 'pv-label', { pv: 'DEV:1:Current' })]);
    fireEvent.contextMenu(wrapper('readback'));
    const menu = screen.getByTestId('canopy-pv-menu');
    fireEvent.contextMenu(menu);
    expect(screen.getAllByRole('menu')).toEqual([menu]);
  });

  it('is in a device’s menu beside its plot', () => {
    const plotPVs = vi.fn();
    switched(
      [
        node('magnet', 'rectangle', { device: 'QF1' }),
        node('readback', 'pv-label', { pv: 'DEV:1:Current', device: 'QF1' }),
      ],
      { ...HOST, plotPVs }
    );
    fireEvent.mouseEnter(wrapper('magnet'));
    fireEvent.contextMenu(wrapper('magnet'));
    expect(screen.getAllByRole('menu')).toHaveLength(1);
    expect(screen.getByRole('menuitem', { name: 'Plot history' })).not.toBeNull();
    expect(switchEntry()).not.toBeNull();
  });
});
