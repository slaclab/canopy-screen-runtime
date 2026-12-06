// An array plot with a stated x range draws its plot area at fixed left and
// right margins inside the widget's box, and the range spans exactly from one
// edge to the other. A screen can then compute the pixel of any x value:
//
//   box.x + LEFT + (x - lowest) / (highest - lowest) * (box.width - LEFT - RIGHT)
//
// The fixture (array-plot-x-range) has two plots over the range 0..100, fed by
// loc:// locals. The line plot has everything that moved the plot area before
// a range could be stated: y tick labels wider than the left margin, an x axis
// name wider than the right margin, a y axis name, a title and a legend. The
// bar plot has none of them. Each sample must stand at the pixel the formula
// gives, in both.

import { expect, test, type Locator, type Page } from '@playwright/test';

const SCREEN = '/x/y/embed/drafts/array-plot-x-range';
// PLOT_AREA_LEFT and PLOT_AREA_RIGHT of PVArrayPlot.
const LEFT = 48;
const RIGHT = 16;
const RANGE = [0, 100] as const;

const plots = (page: Page) => page.locator('[data-testid="screen-root"] [data-plot-x-range]');

/**
 * The x of a value by the formula a screen author uses, in page pixels. The
 * formula is in screen units; the viewer may draw the screen scaled to fit.
 */
async function expectedX(plot: Locator, x: number): Promise<number> {
  const box = (await plot.boundingBox())!;
  const zoom = await zoomOf(plot);
  const fraction = (x - RANGE[0]) / (RANGE[1] - RANGE[0]);
  return box.x + zoom * (LEFT + fraction * (box.width / zoom - LEFT - RIGHT));
}

/** Screen units to page pixels: the viewer may draw the screen scaled to fit. */
async function zoomOf(plot: Locator): Promise<number> {
  const box = (await plot.boundingBox())!;
  return box.width / (await plot.evaluate((el) => (el as HTMLElement).offsetWidth));
}

/**
 * Centre x, in page pixels and left to right, of every path drawn in `colour`
 * by `attribute` that is at most `maxWidth` screen units wide.
 */
async function centres(
  plot: Locator,
  attribute: 'stroke' | 'fill',
  colour: string,
  maxWidth: number
): Promise<number[]> {
  const limit = maxWidth * (await zoomOf(plot));
  return plot.locator(`svg path[${attribute}="${colour}"]`).evaluateAll(
    (paths, widest) =>
      paths
        .map((p) => p.getBoundingClientRect())
        .filter((r) => r.width > 0 && r.width <= widest)
        .map((r) => r.x + r.width / 2)
        .sort((a, b) => a - b),
    limit
  );
}

test.describe('array plot x range', () => {
  test('line samples stand at the pixel of their x, whatever the labels and names', async ({
    page,
  }) => {
    await page.goto(SCREEN);
    const plot = plots(page).nth(0);
    await expect(plot).toHaveAttribute('data-plot-x-range', '[0,100]');
    const places = JSON.parse((await plot.getAttribute('data-plot-x'))!) as number[];
    expect(places).toEqual([0, 25, 100]);

    // The symbols of curve A: 4 units wide, where the legend's icon and the
    // polyline are wider.
    await expect.poll(() => centres(plot, 'stroke', '#ff0000', 6)).toHaveLength(3);
    const drawn = await centres(plot, 'stroke', '#ff0000', 6);
    for (const [i, x] of places.entries()) {
      expect(Math.abs(drawn[i]! - (await expectedX(plot, x))), `sample at x=${x}`).toBeLessThan(1);
    }
    // Both axis names are drawn whole, inside the widget's box.
    const box = (await plot.boundingBox())!;
    for (const text of ['a long name for the x axis', 'a long name for the y axis']) {
      const name = plot.locator('svg text', { hasText: text });
      await expect(name).toHaveCount(1);
      const nameBox = (await name.boundingBox())!;
      expect(nameBox.x, text).toBeGreaterThanOrEqual(box.x - 0.5);
      expect(nameBox.x + nameBox.width, text).toBeLessThanOrEqual(box.x + box.width + 0.5);
      expect(nameBox.y, text).toBeGreaterThanOrEqual(box.y - 0.5);
      expect(nameBox.y + nameBox.height, text).toBeLessThanOrEqual(box.y + box.height + 0.5);
    }
  });

  test('bars stand centred on the pixel of their x', async ({ page }) => {
    await page.goto(SCREEN);
    const plot = plots(page).nth(1);
    await expect(plot).toHaveAttribute('data-plot-x-range', '[0,100]');
    const places = JSON.parse((await plot.getAttribute('data-plot-x'))!) as number[];
    expect(places).toEqual([20, 50, 80]);

    await expect.poll(() => centres(plot, 'fill', '#0000ff', 200)).toHaveLength(3);
    const drawn = await centres(plot, 'fill', '#0000ff', 200);
    for (const [i, x] of places.entries()) {
      expect(Math.abs(drawn[i]! - (await expectedX(plot, x))), `bar at x=${x}`).toBeLessThan(1);
    }
  });
});
