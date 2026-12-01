// save_values and restore_values through the renderer: the click reads the
// instance's channels, keeps the set with the host's store, and writes it back.

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { PVData, PVListener, PVService } from '@slaclab/canopy-client';
import { DISCONNECTED_PV } from '@slaclab/canopy-client';
import { PVServiceProvider } from '@slaclab/canopy-react';
import { registerBuiltinWidgets } from '@slaclab/canopy-screen-widgets';
import type { PropertyValue, ScreenJSON, WidgetNode } from '@slaclab/canopy-screen-ir';
import { ActionHostContext } from '../actions/ActionHostContext.js';
import type { ActionHost } from '../actions/ActionHostContext.js';
import { ScreenRenderer } from './ScreenRenderer.js';

beforeAll(() => registerBuiltinWidgets());
afterEach(() => cleanup());

/** A PVService holding fixed values; puts are recorded and become the value. */
class FixedService implements PVService {
  readonly isConnected = true;
  readonly puts: string[] = [];
  private values: Record<string, number | string>;
  constructor(values: Record<string, number | string>) {
    this.values = values;
  }
  private data(pv: string): PVData | undefined {
    return pv in this.values
      ? { ...DISCONNECTED_PV, connected: true, value: this.values[pv]! }
      : undefined;
  }
  subscribe(pv: string, listener: PVListener): () => void {
    const data = this.data(pv);
    if (data) listener(data);
    return () => {};
  }
  put(pv: string, value: number | string | boolean): void {
    this.puts.push(`${pv}=${String(value)}`);
    this.values[pv] = typeof value === 'boolean' ? Number(value) : value;
  }
  getSnapshot(pv: string): PVData | undefined {
    return this.data(pv);
  }
  connect(): void {}
  disconnect(): void {}
}

function button(id: string, y: number, actions: unknown[]): WidgetNode {
  return {
    id,
    type: 'rectangle',
    props: { actions } as Record<string, PropertyValue>,
    geometry: { x: 10, y, width: 100, height: 30 },
  };
}

const PVS = ['${DEV}:GAP', '${DEV}:MODE'];

function screen(): ScreenJSON {
  return {
    schemaVersion: '1.0',
    kind: 'screen',
    id: 'sets',
    metadata: { title: 't', source: { type: 'hand-authored' }, size: { width: 300, height: 200 } },
    macros: [{ name: 'DEV', default: 'DEV:4' }],
    root: {
      id: 'root',
      type: 'absolute-canvas',
      props: {},
      geometry: { x: 0, y: 0, width: 300, height: 200 },
      children: [
        button('save', 10, [{ type: 'save_values', set: '${DEV}-user', pvs: PVS }]),
        button('restore', 60, [{ type: 'restore_values', set: '${DEV}-user', pvs: PVS }]),
      ],
    },
  } as ScreenJSON;
}

describe('value sets through the renderer', () => {
  it('a save keeps the present values with the host; a restore writes them back', async () => {
    const service = new FixedService({ 'DEV:4:GAP': 25.5, 'DEV:4:MODE': 'user' });
    const saved = new Map<string, Record<string, unknown>>();
    const showError = vi.fn<ActionHost['showError']>();
    const host: ActionHost = {
      resolveManifest: () => null,
      navigate: () => {},
      openWindow: () => {},
      close: () => {},
      showError,
      valueSets: {
        save: async (name, values) => void saved.set(name, { ...values }),
        load: async (name) => saved.get(name) ?? null,
      },
    };
    const { container } = render(
      <PVServiceProvider service={service}>
        <ActionHostContext.Provider value={host}>
          <ScreenRenderer screen={screen()} />
        </ActionHostContext.Provider>
      </PVServiceProvider>
    );
    const node = (id: string) => container.querySelector<HTMLElement>(`[data-node-id="${id}"]`)!;

    fireEvent.click(node('save'));
    await waitFor(() =>
      expect([...saved]).toEqual([['DEV:4-user', { 'DEV:4:GAP': 25.5, 'DEV:4:MODE': 'user' }]])
    );
    expect(service.puts).toEqual([]);

    // The machine moves on; the restore brings back what was saved.
    service.put('DEV:4:GAP', 40);
    service.puts.length = 0;
    fireEvent.click(node('restore'));
    await waitFor(() => expect(service.puts).toEqual(['DEV:4:GAP=25.5', 'DEV:4:MODE=user']));
    expect(showError).not.toHaveBeenCalled();
  });

  it('with a host that keeps no sets, a press says so and writes nothing', async () => {
    const service = new FixedService({ 'DEV:4:GAP': 25.5, 'DEV:4:MODE': 'user' });
    const showError = vi.fn<ActionHost['showError']>();
    const host: ActionHost = {
      resolveManifest: () => null,
      navigate: () => {},
      openWindow: () => {},
      close: () => {},
      showError,
    };
    const { container } = render(
      <PVServiceProvider service={service}>
        <ActionHostContext.Provider value={host}>
          <ScreenRenderer screen={screen()} />
        </ActionHostContext.Provider>
      </PVServiceProvider>
    );
    fireEvent.click(container.querySelector<HTMLElement>('[data-node-id="restore"]')!);
    await waitFor(() =>
      expect(showError).toHaveBeenCalledWith('Saved values are not available here')
    );
    expect(service.puts).toEqual([]);
  });
});
