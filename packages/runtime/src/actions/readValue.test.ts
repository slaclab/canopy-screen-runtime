// readPVValue: one connected value of a channel, subscribed only as long as it takes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DISCONNECTED_PV } from '@slaclab/canopy-client';
import type { PVData, PVListener } from '@slaclab/canopy-client';
import { READ_TIMEOUT_MS, readPVValue } from './readValue.js';

const data = (value: PVData['value'], connected = true): PVData => ({
  ...DISCONNECTED_PV,
  connected,
  value,
});

function fakeService(held: Record<string, PVData> = {}, atOnce: Record<string, PVData> = {}) {
  const listeners = new Map<string, PVListener>();
  let unsubscribed = 0;
  return {
    service: {
      getSnapshot: (pv: string) => held[pv],
      subscribe(pv: string, listener: PVListener) {
        listeners.set(pv, listener);
        if (atOnce[pv]) listener(atOnce[pv]);
        return () => {
          unsubscribed += 1;
          listeners.delete(pv);
        };
      },
    },
    push: (pv: string, d: PVData) => listeners.get(pv)?.(d),
    subscribed: () => [...listeners.keys()],
    unsubscribed: () => unsubscribed,
  };
}

describe('readPVValue', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('takes the value the service already holds, without subscribing', async () => {
    const f = fakeService({ A: data(2.5), S: data('user'), B: data(true) });
    expect(await readPVValue(f.service, 'A')).toBe(2.5);
    expect(await readPVValue(f.service, 'S')).toBe('user');
    expect(await readPVValue(f.service, 'B')).toBe(1);
    expect(f.subscribed()).toEqual([]);
  });

  it('waits for the first connected value of a channel not yet held, then lets go', async () => {
    // A disconnected channel keeps a value (0) that is not its value.
    const f = fakeService({ A: data(0, false) });
    const read = readPVValue(f.service, 'A');
    expect(f.subscribed()).toEqual(['A']);
    f.push('A', data(0, false));
    f.push('A', data(7));
    expect(await read).toBe(7);
    expect(f.subscribed()).toEqual([]);
    expect(f.unsubscribed()).toBe(1);
  });

  it('lets go of a service that answers before subscribe returns', async () => {
    const f = fakeService({}, { A: data(3) });
    expect(await readPVValue(f.service, 'A')).toBe(3);
    expect(f.unsubscribed()).toBe(1);
  });

  it('is null for a channel that does not connect in time', async () => {
    const f = fakeService();
    const read = readPVValue(f.service, 'A');
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS - 1);
    expect(f.subscribed()).toEqual(['A']);
    await vi.advanceTimersByTimeAsync(1);
    expect(await read).toBeNull();
    expect(f.subscribed()).toEqual([]);
  });

  it('is null for a value a write could not send back', async () => {
    const f = fakeService({ W: data([1, 2, 3]), N: data(Number.NaN) });
    expect(await readPVValue(f.service, 'W')).toBeNull();
    expect(await readPVValue(f.service, 'N')).toBeNull();
  });
});
