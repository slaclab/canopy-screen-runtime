// The present value of one channel, for `save_values`.
//
// A press may save a channel the screen does not show, so the value is not
// taken from what is on screen: the channel is subscribed for as long as it
// takes to hear one connected value, at most READ_TIMEOUT_MS. A value a write
// could not send back (an array, a table) is no value.

import type { PVData, PVService } from '@slaclab/canopy-client';
import { asSavedValue } from './valueSets.js';
import type { SavedValue } from './valueSets.js';

/** How long a save waits for a channel that has no value yet. */
export const READ_TIMEOUT_MS = 3000;

function scalar(data: PVData): SavedValue | null {
  return typeof data.value === 'boolean' ? Number(data.value) : asSavedValue(data.value);
}

/**
 * The value `pv` holds now, or null when it is not connected within
 * `timeoutMs` or holds nothing a write could send.
 */
export function readPVValue(
  service: Pick<PVService, 'subscribe' | 'getSnapshot'>,
  pv: string,
  timeoutMs: number = READ_TIMEOUT_MS
): Promise<SavedValue | null> {
  const held = service.getSnapshot(pv);
  if (held?.connected) return Promise.resolve(scalar(held));
  return new Promise((resolve) => {
    let done = false;
    let unsubscribe: (() => void) | null = null;
    const finish = (value: SavedValue | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      unsubscribe?.();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    // A service may call the listener before subscribe() returns.
    const off = service.subscribe(pv, (data) => {
      if (data.connected) finish(scalar(data));
    });
    if (done) off();
    else unsubscribe = off;
  });
}
