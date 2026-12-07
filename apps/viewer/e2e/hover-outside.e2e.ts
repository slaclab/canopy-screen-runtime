// Hover labels outside a node's box (`hoverLabelPlacement`: above, below,
// left-of, right-of). Each control here is a button that writes a channel and
// hovers as a group of one; its label says what it writes and must not cover
// it. A label with no room on its side takes the opposite one, in the screen
// and in an embedded screen, which clips what it holds.

import { expect, test, type Page } from '@playwright/test';
import { showHoverDetails } from './hoverDetailsFixture';

// These specs are about what a hover label shows: details are on throughout.
test.beforeEach(async ({ page }) => {
  await showHoverDetails(page);
});

const PREFIX = '/x/y/';
const SCREEN = 'drafts/hover-outside';
const KEY = 'outside';
const LABEL = '[data-canopy-hover-label]';
/** The authored gap between a box and its outside label. */
const GAP = 6;

const node = (id: string) => `[data-node-id="${id}"]`;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const right = (b: Box) => b.x + b.width;
const bottom = (b: Box) => b.y + b.height;
const midX = (b: Box) => b.x + b.width / 2;
const midY = (b: Box) => b.y + b.height / 2;

/** Open the screen in fixture mode; no channel is recorded, none is needed. */
async function open(page: Page) {
  await page.route(`**${PREFIX}__fixture/${KEY}.json`, (route) =>
    route.fulfill({ json: { timestamp: 1700000000, pvs: {} } })
  );
  await page.goto(`${PREFIX}s/${SCREEN}?_canopyPv=fixture&_canopyFixture=${KEY}`);
  await expect(page.locator(node('b-above'))).toBeVisible();
  await page.mouse.move(2, 2);
}

/** Hover node `id`; its box, its label's box, and the display px of one authored px. */
async function hover(page: Page, id: string, text: string) {
  const target = page.locator(node(id));
  const box = (await target.boundingBox())!;
  await page.mouse.move(midX(box), midY(box));
  const label = page.locator(LABEL);
  await expect(label).toHaveCount(1);
  await expect(label).toHaveText(text);
  const authored = await target.evaluate((el) => (el as HTMLElement).offsetWidth);
  return { box, label: (await label.boundingBox())!, scale: box.width / authored };
}

function expectInside(inner: Box, outer: Box) {
  expect(inner.x).toBeGreaterThanOrEqual(outer.x);
  expect(inner.y).toBeGreaterThanOrEqual(outer.y);
  expect(right(inner)).toBeLessThanOrEqual(right(outer));
  expect(bottom(inner)).toBeLessThanOrEqual(bottom(outer));
}

test.describe('hover labels outside the box', () => {
  test('above and below: clear of the box by the gap, centred on it', async ({ page }) => {
    await open(page);
    const above = await hover(page, 'b-above', 'writes A = 0');
    expect(above.box.y - bottom(above.label)).toBeCloseTo(GAP * above.scale, 0);
    expect(midX(above.label)).toBeCloseTo(midX(above.box), 0);

    const below = await hover(page, 'b-below', 'writes B = 0');
    expect(below.label.y - bottom(below.box)).toBeCloseTo(GAP * below.scale, 0);
    expect(midX(below.label)).toBeCloseTo(midX(below.box), 0);
  });

  test('left-of and right-of: clear of the box by the gap, centred on it', async ({ page }) => {
    await open(page);
    const left = await hover(page, 'b-left', 'writes C = 0');
    expect(left.box.x - right(left.label)).toBeCloseTo(GAP * left.scale, 0);
    expect(midY(left.label)).toBeCloseTo(midY(left.box), 0);

    const rightOf = await hover(page, 'b-right', 'writes D = 0');
    expect(rightOf.label.x - right(rightOf.box)).toBeCloseTo(GAP * rightOf.scale, 0);
    expect(midY(rightOf.label)).toBeCloseTo(midY(rightOf.box), 0);
  });

  test('the label leaves the control in view and a press still reaches it', async ({ page }) => {
    await open(page);
    const { box } = await hover(page, 'b-above', 'writes A = 0');
    const top = await page.evaluate(
      ([x, y]) => document.elementFromPoint(x!, y!)?.closest('button') !== null,
      [midX(box), midY(box)]
    );
    expect(top).toBe(true);
    await page.mouse.move(2, 2);
    await expect(page.locator(LABEL)).toHaveCount(0);
  });

  test('no room above at the top edge: the label goes below, inside the screen', async ({
    page,
  }) => {
    await open(page);
    const { box, label, scale } = await hover(page, 'b-edge', 'writes EDGE = 0');
    expect(label.y - bottom(box)).toBeCloseTo(GAP * scale, 0);
    expectInside(label, (await page.locator('[data-testid="screen-root"]').boundingBox())!);
  });

  test('no room to the right at the corner: the label goes left, inside the screen', async ({
    page,
  }) => {
    await open(page);
    const { box, label, scale } = await hover(
      page,
      'b-corner',
      'writes CORNER = 0, after you confirm'
    );
    expect(box.x - right(label)).toBeCloseTo(GAP * scale, 0);
    expectInside(label, (await page.locator('[data-testid="screen-root"]').boundingBox())!);
  });

  test('in an embedded screen the label stays inside what the embed shows', async ({ page }) => {
    await open(page);
    const { box, label, scale } = await hover(page, 'b-sub', 'sub = 0');
    // Right of the button it would cross the embed's edge and be clipped.
    expect(box.x - right(label)).toBeCloseTo(GAP * scale, 0);
    expectInside(label, (await page.locator(node('embed')).boundingBox())!);
  });
});
