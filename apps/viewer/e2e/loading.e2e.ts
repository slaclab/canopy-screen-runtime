// The viewer's loading states in a browser: the bar of index.html before the
// app has started, the tree's bar and "Loading screens" until the listing
// arrives, a screen pane's bar until the screen has settled, and the
// page-ready report a host gets. Each load is held back by routing its
// request, and released by the test.

import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { seedTabs } from './dockHelpers';

const PREFIX = '/x/y/';
const MANIFEST = `**${PREFIX}drafts/manifest.json*`;
const PANEL_KEY = 'drafts/e2e-panel';
const HOST_PAGE = `${PREFIX}__loading-host.html`;

test.describe.configure({ timeout: 20_000 });
test.use({ viewport: { width: 1200, height: 800 } });

const tree = (page: Page) => page.getByRole('navigation', { name: 'Screens' });
const leaf = (page: Page, key: string) => tree(page).locator(`[data-screen-key="${key}"]`);
const bar = (scope: Page | Locator) => scope.getByTestId('loading-bar');

/** Holds every request matching `url` until `release()`; `seen` resolves on the first one. */
async function hold(
  page: Page,
  url: string,
  answer: (route: Route) => Promise<void> = (route) => route.continue()
): Promise<{ seen: Promise<void>; release: () => void }> {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let first!: () => void;
  const seen = new Promise<void>((resolve) => (first = resolve));
  await page.route(url, async (route) => {
    first();
    await released;
    await answer(route);
  });
  return { seen, release };
}

/** The sweep bar's box and whether its segment is moving. */
function barShape(target: Locator): Promise<{ height: number; top: number; animated: boolean }> {
  return target.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return {
      height: box.height,
      top: box.top,
      animated: getComputedStyle(el, '::after').animationName !== 'none',
    };
  });
}

test('the frame shows the bar before the app has started @embed', async ({ page }) => {
  const config = await hold(page, `**${PREFIX}config.json`);
  await page.goto(`${PREFIX}embed/`);
  await config.seen;
  const boot = page.locator('#root > [data-viewer-boot="loading"]');
  await expect(boot).toHaveAttribute('role', 'status');
  await expect(boot).toHaveText('Loading');
  const shape = await barShape(boot.locator('.viewer-boot__bar'));
  expect(shape).toEqual({ height: 2, top: 0, animated: true });
  await expect(page.getByTestId('workspace')).toHaveCount(0);

  config.release();
  await expect(page.getByTestId('workspace')).toBeVisible();
  await expect(page.locator('[data-viewer-boot]')).toHaveCount(0);
});

/**
 * The colour the document shows behind everything: the body's when it paints
 * one (it covers the frame), else the backdrop of `<html>`.
 */
const backdrop = (page: Page) =>
  page.evaluate(() => {
    const body = getComputedStyle(document.body).backgroundColor;
    const html = getComputedStyle(document.documentElement).backgroundColor;
    return body === 'rgba(0, 0, 0, 0)' ? html : body;
  });

const WHITE = 'rgb(255, 255, 255)';
const DARK = 'rgb(22, 22, 22)';

for (const [query, colour, mode] of [
  ['?embedded=true&theme=dark', DARK, 'dark'],
  ['?embedded=true&theme=light', WHITE, 'light'],
  // An id nobody has told the page about: dark, as the app reads it.
  ['?embedded=true&theme=midnight', DARK, 'dark'],
  // No id: the workspace's own default.
  ['', DARK, 'dark'],
] as const) {
  test(`the frame is ${mode} before the app has started for "${query}" @embed`, async ({
    page,
  }) => {
    // A light system setting must not win over the theme asked for.
    await page.emulateMedia({ colorScheme: 'light' });
    const config = await hold(page, `**${PREFIX}config.json`);
    await page.goto(`${PREFIX}embed/${query}`);
    await config.seen;
    await expect(page.locator('#root > [data-viewer-boot="loading"]')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', mode);
    expect(await backdrop(page)).toBe(colour);

    // And stays so once the app has taken over.
    config.release();
    await expect(page.getByTestId('workspace')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', mode);
    expect(await backdrop(page)).toBe(colour);
  });
}

test('a screen page without a theme starts light, also under a dark system setting', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  const config = await hold(page, `**${PREFIX}config.json`);
  await page.goto(`${PREFIX}s/${PANEL_KEY}`);
  await config.seen;
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(await backdrop(page)).toBe(WHITE);
  config.release();
});

test('the first paint takes its colours from a host\u2019s sheet @embed', async ({ page }) => {
  // A host supplies a sheet in <head> that styles the anchor per theme id.
  const sheet =
    '<style>[data-canopy-host-root][data-theme="sea-dark"]{' +
    '--canopy-host-bg-base:rgb(1, 20, 30);--canopy-host-border:rgb(2, 40, 60);' +
    '--canopy-host-accent:rgb(3, 160, 220)}</style>';
  await page.route(`**${PREFIX}embed/?*`, async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace('</head>', `${sheet}</head>`);
    await route.fulfill({ response, body });
  });
  const config = await hold(page, `**${PREFIX}config.json`);
  await page.goto(`${PREFIX}embed/?embedded=true&theme=sea-dark`);
  await config.seen;

  const boot = page.locator('#root > [data-viewer-boot="loading"]');
  await expect(boot).toHaveAttribute('data-theme', 'sea-dark');
  const colours = await boot.evaluate((el) => {
    const bar = el.querySelector('.viewer-boot__bar')!;
    const box = el.getBoundingClientRect();
    return {
      covers: box.width === window.innerWidth && box.height === window.innerHeight,
      backdrop: getComputedStyle(el).backgroundColor,
      track: getComputedStyle(bar).backgroundColor,
      segment: getComputedStyle(bar, '::after').backgroundColor,
    };
  });
  expect(colours).toEqual({
    covers: true,
    backdrop: 'rgb(1, 20, 30)',
    track: 'rgb(2, 40, 60)',
    segment: 'rgb(3, 160, 220)',
  });
  config.release();
  await expect(page.getByTestId('workspace')).toBeVisible();
});

test('the tree says it is loading, not empty, until the listing arrives @embed', async ({
  page,
}) => {
  const listing = await hold(page, MANIFEST);
  await seedTabs(page, { keys: [], active: null });
  await page.goto(`${PREFIX}embed/`);
  await listing.seen;

  const status = tree(page).getByRole('status');
  await expect(status).toHaveText('Loading screens');
  await expect(tree(page).getByText('Loading screens')).toBeVisible();
  await expect(tree(page).getByText('No screens to show.')).toHaveCount(0);
  const shape = await barShape(bar(tree(page)));
  expect(shape.height).toBe(2);
  expect(shape.animated).toBe(true);
  // On the top edge of the tree area.
  const bodyTop = await tree(page)
    .locator('.screen-tree__body')
    .evaluate((el) => el.getBoundingClientRect().top);
  expect(Math.abs(shape.top - bodyTop)).toBeLessThanOrEqual(1);

  listing.release();
  await expect(leaf(page, PANEL_KEY)).toBeVisible();
  await expect(bar(tree(page))).toHaveCount(0);
  await expect(tree(page).getByText('Loading screens')).toHaveCount(0);

  // A later revalidation draws no bar and leaves the rows alone.
  const again = page.waitForResponse((response) => response.url().includes('manifest.json'));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await again;
  await expect(bar(tree(page))).toHaveCount(0);
  await expect(leaf(page, PANEL_KEY)).toBeVisible();
});

test('the tree says so when the listing cannot load, and recovers @embed', async ({ page }) => {
  let broken = true;
  await page.route(MANIFEST, (route) =>
    broken ? route.fulfill({ status: 503, body: 'down' }) : route.continue()
  );
  await seedTabs(page, { keys: [], active: null });
  await page.goto(`${PREFIX}embed/`);
  await expect(tree(page).getByRole('alert')).toHaveText(
    'Could not load the screens. Trying again.'
  );
  await expect(bar(tree(page))).toHaveCount(0);
  await expect(tree(page).getByText('No screens to show.')).toHaveCount(0);

  broken = false;
  await expect(leaf(page, PANEL_KEY)).toBeVisible();
  await expect(tree(page).getByRole('alert')).toHaveCount(0);
});

test('an opening screen shows the bar on its pane until it has settled @embed', async ({
  page,
}) => {
  const document = await hold(page, `**${PREFIX}drafts/e2e-panel.screen.json*`);
  await seedTabs(page, { keys: [], active: null });
  await page.goto(`${PREFIX}embed/`);
  await leaf(page, PANEL_KEY).click();
  await document.seen;

  const pane = page.locator(`.workspace__screen[data-tab-key="${PANEL_KEY}"]`);
  await expect(bar(pane)).toBeVisible();
  const shape = await barShape(bar(pane));
  const paneTop = await pane.evaluate((el) => el.getBoundingClientRect().top);
  expect(shape.height).toBe(2);
  expect(Math.abs(shape.top - paneTop)).toBeLessThanOrEqual(1);
  // The text is there for a screen reader at once, and drawn once the load lasts.
  const label = pane.getByText('Loading screen…');
  await expect(pane.getByRole('status')).toHaveText('Loading screen…');
  await expect(label).toBeInViewport();
  await expect
    .poll(() => label.evaluate((el) => el.getBoundingClientRect().width))
    .toBeGreaterThan(40);

  document.release();
  await expect(pane.getByTestId('screen-root')).toBeVisible();
  await expect(bar(pane)).toHaveCount(0);
  await expect(label).toHaveCount(0);
});

/** A same-origin host page that frames the viewer and records what it is sent. */
function hostPage(src: string): string {
  return `<!doctype html>
<html><body style="margin:0">
<script>
window.__messages = [];
window.addEventListener('message', (event) => {
  if (event.origin === location.origin) window.__messages.push(event.data);
});
</script>
<iframe id="viewer" title="viewer" src=${JSON.stringify(src)} style="width:1100px;height:700px;border:0"></iframe>
</body></html>`;
}

function pageReadyMessages(page: Page): Promise<unknown[]> {
  return page.evaluate(() =>
    (window as unknown as { __messages: { type?: string }[] }).__messages.filter(
      (data) => data?.type === 'canopy-host-page-ready'
    )
  );
}

async function openHost(page: Page, src: string): Promise<void> {
  await page.route(`**${HOST_PAGE}`, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: hostPage(src) })
  );
  await page.goto(HOST_PAGE);
}

test('a host is told "ready" once, when the first listing is adopted @embed', async ({ page }) => {
  const listing = await hold(page, MANIFEST);
  await openHost(page, `${PREFIX}embed/?embedded=true`);
  await listing.seen;
  const viewer = page.frameLocator('#viewer');
  await expect(viewer.getByText('Loading screens')).toBeVisible();
  expect(await pageReadyMessages(page)).toEqual([]);

  listing.release();
  await expect(viewer.locator(`[data-screen-key="${PANEL_KEY}"]`)).toBeVisible();
  await expect
    .poll(() => pageReadyMessages(page))
    .toEqual([{ type: 'canopy-host-page-ready', state: 'ready' }]);

  // Later polls of the listing report nothing more.
  await page.frame({ url: /\/embed\// })!.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForTimeout(500);
  expect(await pageReadyMessages(page)).toHaveLength(1);
});

test('a host is told "failed" when the first listing cannot load @embed', async ({ page }) => {
  await page.route(MANIFEST, (route) => route.fulfill({ status: 503, body: 'down' }));
  await openHost(page, `${PREFIX}embed/?embedded=true`);
  await expect
    .poll(() => pageReadyMessages(page))
    .toEqual([{ type: 'canopy-host-page-ready', state: 'failed' }]);
  await page.waitForTimeout(500);
  expect(await pageReadyMessages(page)).toHaveLength(1);
});

test('a frame without the embedded flag reports nothing @embed', async ({ page }) => {
  await openHost(page, `${PREFIX}embed/`);
  const viewer = page.frameLocator('#viewer');
  await expect(viewer.locator(`[data-screen-key="${PANEL_KEY}"]`)).toBeVisible();
  await page.waitForTimeout(300);
  expect(await pageReadyMessages(page)).toEqual([]);
});
