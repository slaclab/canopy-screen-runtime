// A hover label is painted above every part of the screen. The neighbours
// here are drawn after the hovered node and lie where its label goes; one of
// the hovered nodes is turned, which closes its own stacking to the rest.

import { expect, test, type Page } from '@playwright/test';
import { showHoverDetails } from './hoverDetailsFixture';

test.beforeEach(async ({ page }) => {
  await showHoverDetails(page);
});

const PREFIX = '/x/y/';
const SCREEN = 'drafts/hover-on-top';
const LABEL = '[data-canopy-hover-label]';

const node = (page: Page, id: string) => page.locator(`[data-node-id="${id}"]`);

async function open(page: Page) {
  await page.goto(`${PREFIX}s/${SCREEN}`);
  await expect(node(page, 'part')).toBeVisible();
  await page.mouse.move(2, 2);
}

/**
 * Whether the one label showing is the topmost thing drawn at each of its
 * corners and its centre. Labels and plain shapes are inert to the pointer,
 * so everything is made hittable for the reading alone.
 */
const labelIsOnTop = (page: Page) =>
  page.locator(LABEL).evaluate((chip) => {
    const hittable = document.createElement('style');
    hittable.textContent = '* { pointer-events: auto !important; }';
    document.head.append(hittable);
    const { left, top, right, bottom } = chip.getBoundingClientRect();
    const points = [
      [left + 2, top + 2],
      [right - 2, top + 2],
      [left + 2, bottom - 2],
      [right - 2, bottom - 2],
      [(left + right) / 2, (top + bottom) / 2],
    ];
    const onTop = points.every(([x, y]) => chip.contains(document.elementFromPoint(x!, y!)));
    hittable.remove();
    return onTop;
  });

/** Whether two boxes share any area. */
const overlap = (
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number }
) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test.describe('hover labels are on top', () => {
  test('a node drawn later, over the label’s place, does not cover the label', async ({ page }) => {
    await open(page);
    const part = (await node(page, 'part').boundingBox())!;
    // The top right of the part: clear of the neighbour.
    await page.mouse.move(part.x + part.width * 0.9, part.y + part.height * 0.15);
    await expect(page.locator(LABEL)).toHaveText('Part label');
    const label = (await page.locator(LABEL).boundingBox())!;
    expect(overlap(label, (await node(page, 'part-neighbour').boundingBox())!)).toBe(true);
    expect(await labelIsOnTop(page)).toBe(true);
  });

  test('the label of a turned node is on top too, and upright', async ({ page }) => {
    await open(page);
    const turned = (await node(page, 'turned').boundingBox())!;
    await page.mouse.move(turned.x + turned.width / 2, turned.y + turned.height / 2);
    await expect(page.locator(LABEL)).toHaveText('Turned label');
    const label = (await page.locator(LABEL).boundingBox())!;
    expect(overlap(label, (await node(page, 'turned-neighbour').boundingBox())!)).toBe(true);
    expect(await labelIsOnTop(page)).toBe(true);
    // Upright: as high as one line of text, not as a turned chip's box.
    expect(label.height).toBeLessThan(40 * (turned.width / 140));
  });

  test('a press still reaches what lies under the label', async ({ page }) => {
    await open(page);
    const part = (await node(page, 'part').boundingBox())!;
    await page.mouse.move(part.x + part.width * 0.9, part.y + part.height * 0.15);
    const label = (await page.locator(LABEL).boundingBox())!;
    const under = await page.evaluate(
      ([x, y]) => document.elementFromPoint(x!, y!)?.closest('[data-canopy-hover-label]') ?? null,
      [label.x + label.width / 2, label.y + label.height / 2]
    );
    expect(under).toBeNull();
  });
});
