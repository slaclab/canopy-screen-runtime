// The Browse tree of a large library: only the rows in view are in the DOM,
// and the list still scrolls, and moves by keyboard, over all of them. The
// fixture library is served with a manifest of 3,000 screens.

import { expect, test, type Page } from '@playwright/test';
import { seedTabs } from './dockHelpers';

const PREFIX = '/x/y/';
const COUNT = 3000;
const name = (i: number) => `Device ${String(i).padStart(4, '0')}`;

test.describe.configure({ timeout: 15_000 });
test.use({ viewport: { width: 1200, height: 800 } });

const tree = (page: Page) => page.getByRole('navigation', { name: 'Screens' });
const items = (page: Page) => tree(page).locator('[role="tree"] > [role="treeitem"]');
const leaf = (page: Page, i: number) => tree(page).locator(`[data-screen-key="drafts/d${i}"]`);

test.beforeEach(async ({ page }) => {
  await page.route(`**${PREFIX}drafts/manifest.json`, async (route) => {
    const screens = Array.from({ length: COUNT }, (_, i) => ({
      id: `d${i}`,
      kind: 'ir',
      title: name(i),
      category: 'drafts',
      path: `screens/drafts/d${i}.screen.json`,
    }));
    await route.fulfill({ json: { screens } });
  });
  await seedTabs(page, { keys: [], active: null });
  await page.goto(`${PREFIX}embed/`);
  await expect(leaf(page, 0)).toBeVisible();
});

test('renders the rows in view, not the library @embed', async ({ page }) => {
  const rendered = await items(page).count();
  expect(rendered).toBeGreaterThan(10);
  expect(rendered).toBeLessThan(100);
  await expect(leaf(page, COUNT - 1)).toHaveCount(0);
  // The list keeps the height of all its rows, so the scrollbar spans the library.
  const body = tree(page).locator('.screen-tree__body');
  const heights = await body.evaluate((el) => ({
    scroll: el.scrollHeight,
    row: el.querySelector('.nav-tree__row')!.getBoundingClientRect().height,
  }));
  expect(heights.scroll).toBeGreaterThanOrEqual(COUNT * heights.row);
});

test('scrolling brings the rows there into the DOM, at their place @embed', async ({ page }) => {
  const body = tree(page).locator('.screen-tree__body');
  await body.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(leaf(page, COUNT - 1)).toBeVisible();
  await expect(leaf(page, COUNT - 1)).toHaveAttribute('aria-posinset', String(COUNT));
  await expect(leaf(page, COUNT - 1)).toHaveAttribute('aria-setsize', String(COUNT));
  await expect(leaf(page, 0)).toHaveCount(0);
  expect(await items(page).count()).toBeLessThan(100);

  await body.evaluate((el) => el.scrollTo(0, el.scrollHeight / 2));
  await expect(leaf(page, COUNT / 2)).toBeVisible();
  await expect(leaf(page, COUNT / 2)).toBeInViewport();
});

test('End and Home move the focus across rows that were not rendered @embed', async ({ page }) => {
  // The tree item is what holds the focus, not the row inside it.
  await leaf(page, 0).focus();
  await page.keyboard.press('End');
  await expect(leaf(page, COUNT - 1)).toBeFocused();
  await expect(leaf(page, COUNT - 1)).toBeInViewport();
  await page.keyboard.press('ArrowUp');
  await expect(leaf(page, COUNT - 2)).toBeFocused();
  await page.keyboard.press('Home');
  await expect(items(page).first()).toBeFocused();
  await expect(leaf(page, COUNT - 1)).toHaveCount(0);
});

test('a screen opened from the far end stays in the DOM, selected, when scrolled away @embed', async ({
  page,
}) => {
  const body = tree(page).locator('.screen-tree__body');
  await body.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await leaf(page, COUNT - 1)
    .locator('> .nav-tree__row')
    .click();
  await expect(leaf(page, COUNT - 1)).toHaveAttribute('aria-selected', 'true');
  await body.evaluate((el) => el.scrollTo(0, 0));
  await expect(leaf(page, 0)).toBeVisible();
  await expect(leaf(page, COUNT - 1)).toHaveAttribute('aria-selected', 'true');
});
