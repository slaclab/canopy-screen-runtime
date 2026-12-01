// Actions of a press in the built viewer, over the mocked PV socket and
// a stubbed host:
//
// - `wait`: two writes with a stated pause are one dialog, which marks the
//   write that waits; the later request leaves the page no sooner than the
//   pause after the earlier one was answered.
// - `save_values` / `restore_values`: a save puts the present values in the
//   host's store and writes nothing to the machine; after the machine has
//   moved, a restore shows the present value beside the saved one and, once
//   confirmed, writes the saved values in the order of its own list.
//
// The host's value-set route (config.json `valueSets.path`) is answered
// here as docs/confirmed-and-staged-writes.md states it. The
// screen replaces the write-probe draft in transit: no fixture file.

import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { installHareMock } from './hostFixture';
import type { MockChannel } from './hostFixture';

test.describe.configure({ timeout: 30_000 });

const PREFIX = '/x/y';
const SCREEN = 'drafts/write-probe';

const GRANT = 'DEMO:DRIVE:GRANT';
const SET = 'DEMO:DRIVE:SET';
const GAP = 'DEV:4:GAP:SET';
const MODE = 'DEV:4:MODE:SET';
const WAIT_SECONDS = 0.5;
const VALUE_SET = 'e2e-user';

const CHANNELS: Record<string, MockChannel> = {
  [GRANT]: { value: 1, precision: 0 },
  [SET]: { value: 10, precision: 0 },
  [GAP]: { value: 12.5, precision: 1 },
  [MODE]: { value: 3, precision: 0 },
};

function button(id: string, props: Record<string, unknown>, y: number) {
  return { id, type: 'regular-button', props, geometry: { x: 10, y, width: 160, height: 30 } };
}

const PRESS_SCREEN = {
  schemaVersion: '1.0',
  kind: 'screen',
  id: 'write-probe',
  metadata: {
    title: 'Press actions',
    source: { type: 'hand-authored' },
    size: { width: 420, height: 200 },
  },
  macros: [{ name: 'DEV', default: 'DEV:4' }],
  root: {
    id: 'pa-root',
    type: 'absolute-canvas',
    props: { width: 420, height: 200 },
    geometry: { x: 0, y: 0, width: 420, height: 200 },
    children: [
      button(
        'pa-drive',
        {
          label: 'Drive',
          actions: [
            { type: 'write_pv', pvName: GRANT, value: 0 },
            { type: 'wait', seconds: WAIT_SECONDS },
            { type: 'write_pv', pvName: SET, value: 25 },
          ],
        },
        20
      ),
      button(
        'pa-save',
        {
          label: 'Save',
          actions: [{ type: 'save_values', set: VALUE_SET, pvs: ['${DEV}:GAP:SET', MODE] }],
        },
        60
      ),
      button(
        'pa-restore',
        {
          label: 'Restore',
          actions: [{ type: 'restore_values', set: VALUE_SET, pvs: ['${DEV}:GAP:SET', MODE] }],
        },
        100
      ),
    ],
  },
};

/** One PV write as the stubbed route saw it. */
interface SeenWrite {
  pv: string;
  body: unknown;
  /** When the request reached the route (ms). */
  at: number;
  /** When the route began to answer it (ms): before the page can have the answer. */
  answered: number;
}

/** One request to the stubbed value-set route. */
interface SeenSetRequest {
  method: string;
  id: string;
  body: unknown;
  status: number;
}

interface Host {
  /** What each channel holds; the socket answers a subscribe from here. */
  channels: Record<string, MockChannel>;
  /** PV writes (PUT), in order. */
  writes: SeenWrite[];
  /** Requests to the value-set route, in order. */
  sets: SeenSetRequest[];
}

/**
 * Hare mode (the deployment asks before every write), a config.json that
 * names the value-set route, the press screen, and the host: timed PV writes
 * and a value-set store that holds what it is given.
 */
async function open(page: Page): Promise<Host> {
  const channels = { ...CHANNELS };
  await installHareMock(page, { channels });
  const host: Host = { channels, writes: [], sets: [] };
  // Registered after the mock's: this one answers config.json.
  await page.route('**/config.json', async (route) => {
    const response = await route.fetch();
    const config = (await response.json()) as Record<string, unknown>;
    await route.fulfill({
      response,
      json: {
        ...config,
        pvMode: 'hare',
        confirmWrites: true,
        valueSets: { path: 'value-sets' },
      },
    });
  });
  await page.route(`**/${SCREEN}.screen.json`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: PRESS_SCREEN });
  });

  await page.route(/\/hare\/v1\/pvs\/[^?#]+/, async (route) => {
    const request = route.request();
    if (request.method() !== 'PUT') return route.fallback();
    const at = Date.now();
    const path = new URL(request.url()).pathname;
    const pv = decodeURIComponent(path.slice(path.lastIndexOf('/pvs/') + '/pvs/'.length));
    host.writes.push({ pv, body: request.postDataJSON() as unknown, at, answered: Date.now() });
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ pv }),
    });
  });

  const stored = new Map<string, { id: string; name: string; values: unknown }>();
  await page.route(new RegExp(`${PREFIX}/value-sets/[^/?#]+$`), async (route) => {
    const request = route.request();
    const id = new URL(request.url()).pathname.split('/').pop()!;
    const answer = async (status: number, json: unknown, body: unknown = null) => {
      host.sets.push({ method: request.method(), id, body, status });
      await route.fulfill({ status, json });
    };
    if (request.method() === 'GET') {
      const set = stored.get(id);
      return set ? answer(200, set) : answer(404, { detail: 'No set is saved under this id.' });
    }
    if (request.method() === 'PUT') {
      const body = request.postDataJSON() as { name: string; values: unknown };
      const created = !stored.has(id);
      const set = { id, name: body.name, values: body.values };
      stored.set(id, set);
      return answer(created ? 201 : 200, set, body);
    }
    return route.fallback();
  });

  await page.goto(`${PREFIX}/embed/${SCREEN}`);
  return host;
}

const dialog = (page: Page): Locator => page.getByTestId('canopy-write-dialog');
const confirm = (page: Page): Locator => page.getByTestId('canopy-write-confirm');
const toast = (page: Page): Locator => page.getByTestId('canopy-write-toast');
const press = (page: Page, id: string): Locator => page.locator(`[data-node-id="${id}"] button`);

/** The rows of a dialog that lists several writes, as [channel, now, writes]. */
async function writeRows(page: Page): Promise<string[][]> {
  return dialog(page)
    .locator('.canopy-write-dialog__writes tbody tr')
    .evaluateAll((trs) =>
      trs.map((tr) => [...tr.querySelectorAll('td')].map((td) => (td.textContent ?? '').trim()))
    );
}

test('wait: one dialog marks the write that waits; it is sent the pause after the first was answered', async ({
  page,
}) => {
  const host = await open(page);
  await press(page, 'pa-drive').click();
  await expect(dialog(page)).toBeVisible();

  const rows = await writeRows(page);
  expect(rows.map((r) => r[0])).toEqual([GRANT, SET]);
  expect(rows.map((r) => r[2])).toEqual(['0', `25 (after ${WAIT_SECONDS} s)`]);
  expect(host.writes, 'nothing is written before the confirm').toEqual([]);

  await confirm(page).click();
  await expect(toast(page)).toHaveText('written');
  expect(host.writes.map((w) => [w.pv, w.body])).toEqual([
    [GRANT, expect.objectContaining({ value: 0 })],
    [SET, expect.objectContaining({ value: 25 })],
  ]);
  // The page had the first answer no earlier than `answered`, and a timer
  // never fires early: the second request cannot be here sooner than this.
  const [first, second] = host.writes;
  expect(second!.at - first!.answered).toBeGreaterThanOrEqual(WAIT_SECONDS * 1000);
  await expect(toast(page), 'one summary for the run').toHaveCount(1);
});

test('save then restore: the host keeps the values; the restore asks, then writes them back in order', async ({
  page,
}) => {
  const host = await open(page);

  await press(page, 'pa-save').click();
  await expect(toast(page)).toHaveText(`${VALUE_SET}: 2 values saved`);
  expect(host.sets).toEqual([
    {
      method: 'PUT',
      id: VALUE_SET,
      body: { name: VALUE_SET, values: { [GAP]: 12.5, [MODE]: 3 } },
      status: 201,
    },
  ]);
  await expect(dialog(page), 'a save asks nothing').toHaveCount(0);
  expect(host.writes, 'a save writes nothing to the machine').toEqual([]);

  // The machine moves after the save. Nothing on the screen shows the
  // channel, so the dialog's own subscription is what reads it.
  host.channels[GAP] = { value: 20, precision: 1 };

  await press(page, 'pa-restore').click();
  await expect(dialog(page)).toBeVisible();
  // The present value beside the saved one, in the order of the action's list.
  await expect
    .poll(() => writeRows(page))
    .toEqual([
      [GAP, '20.0', '12.5'],
      [MODE, '3', '3'],
    ]);
  expect(host.sets.at(-1)).toMatchObject({ method: 'GET', id: VALUE_SET, status: 200 });
  expect(host.writes, 'nothing is written before the confirm').toEqual([]);

  await confirm(page).click();
  await expect.poll(() => host.writes.length).toBe(2);
  expect(host.writes.map((w) => [w.pv, w.body])).toEqual([
    [GAP, expect.objectContaining({ value: 12.5 })],
    [MODE, expect.objectContaining({ value: 3 })],
  ]);
  await expect(toast(page).last()).toHaveText('written');
});
