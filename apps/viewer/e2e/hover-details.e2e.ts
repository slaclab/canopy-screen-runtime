// The hover details switch. The label chip of a hovered node is off until
// asked for; the highlight is not. The switch is one entry in the right-click
// menu of any part of a screen, is remembered across reloads, and reaches a
// screen shown without the viewer's chrome. A node marked `hoverLabelAlways`
// shows its label either way.

import { expect, test, type Page } from '@playwright/test';
import { HOVER_DETAILS_KEY } from './hoverDetailsFixture';

const PREFIX = '/x/y/';
const SCREEN = 'drafts/hover-details';
const HOVER = '[data-canopy-hover]';
const LABEL = '[data-canopy-hover-label]';
const SWITCH = 'Show hover details';

const node = (page: Page, id: string) => page.locator(`[data-node-id="${id}"]`);
const entry = (page: Page) => page.getByRole('menuitemcheckbox', { name: SWITCH });
const stored = (page: Page) =>
  page.evaluate((key) => window.localStorage.getItem(key), HOVER_DETAILS_KEY);

async function open(page: Page, route = 's') {
  const query = route === 's' ? '' : '?_canopyChrome=0';
  await page.goto(`${PREFIX}${route}/${SCREEN}${query}`);
  await expect(node(page, 'plain')).toBeVisible();
  await page.mouse.move(2, 2);
}

/** Right-click a part of the screen where no node lies. */
async function rightClickEmpty(page: Page) {
  const box = (await page.getByTestId('screen-root').boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.75, box.y + box.height * 0.8, { button: 'right' });
}

/** Hover `id`: its highlight is there, and its label is or is not. */
async function expectHover(page: Page, id: string, label: string | null) {
  await node(page, id).hover();
  await expect(node(page, id).locator(HOVER)).toBeVisible();
  if (label === null) await expect(page.locator(LABEL)).toHaveCount(0);
  else await expect(page.locator(LABEL)).toHaveText(label);
  await page.mouse.move(2, 2);
  await expect(page.locator(HOVER)).toHaveCount(0);
}

test.describe('hover details', () => {
  test('are off until asked for: the highlight shows, the label does not', async ({ page }) => {
    await open(page);
    expect(await stored(page)).toBeNull();
    await expectHover(page, 'plain', null);
  });

  test('a node marked hoverLabelAlways shows its label with details off', async ({ page }) => {
    await open(page);
    await expectHover(page, 'always', 'Always label');
    await expectHover(page, 'plain', null);
  });

  test('the right-click menu switches them on, and a reload keeps them on', async ({ page }) => {
    await open(page);
    await rightClickEmpty(page);
    await expect(entry(page)).toHaveAttribute('aria-checked', 'false');
    await entry(page).click();
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expectHover(page, 'plain', 'Plain label');
    expect(await stored(page)).toBe('1');

    await page.reload();
    await expect(node(page, 'plain')).toBeVisible();
    await page.mouse.move(2, 2);
    await expectHover(page, 'plain', 'Plain label');

    // Off again, from the menu of a node that has no channel.
    await node(page, 'plain').click({ button: 'right' });
    await expect(entry(page)).toHaveAttribute('aria-checked', 'true');
    await entry(page).click();
    await expectHover(page, 'plain', null);
    expect(await stored(page)).toBeNull();

    await page.reload();
    await expect(node(page, 'plain')).toBeVisible();
    await page.mouse.move(2, 2);
    await expectHover(page, 'plain', null);
  });

  test('a channel’s menu ends with the same switch', async ({ page }) => {
    await open(page);
    await node(page, 'readback').click({ button: 'right' });
    const menu = page.getByTestId('canopy-pv-menu');
    await expect(menu).toBeVisible();
    await expect(page.getByRole('menu')).toHaveCount(1);
    await menu.getByRole('menuitemcheckbox', { name: SWITCH }).click();
    await expectHover(page, 'plain', 'Plain label');
  });

  test('Escape closes the menu and switches nothing', async ({ page }) => {
    await open(page);
    await rightClickEmpty(page);
    await expect(entry(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expectHover(page, 'plain', null);
  });

  test('the switch reaches a screen shown without chrome, and holds for the next one @embed', async ({
    page,
  }) => {
    await open(page, 'embed');
    await expect(page.getByTestId('screen-header')).toHaveCount(0);
    await expectHover(page, 'plain', null);
    await rightClickEmpty(page);
    await entry(page).click();
    await expectHover(page, 'plain', 'Plain label');

    // One value for the viewer: another screen opened later shows its labels too.
    await page.goto(`${PREFIX}embed/drafts/hover-panel?_canopyChrome=0`);
    await node(page, 'section-area').hover();
    await expect(page.locator(LABEL)).toHaveText('Open E2E Panel →');
  });
});
