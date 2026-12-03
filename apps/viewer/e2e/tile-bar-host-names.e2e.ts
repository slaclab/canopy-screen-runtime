// The tile bar's lengths from the host contract: under a host stylesheet the
// tabs are tab-min-w to tab-max-w wide, the grip and × icons are bar-icon, and
// the focused bar's accent is tab-underline thick (the 1px bottom hairline and
// a band above it that takes no room). A standalone page keeps the bar's own
// lengths: tabs 96 to 220 px, 12 px icons, a 1px accent.
//
// Two tiles are seeded, as host-mechanics.e2e.ts seeds them for the dock
// rows; the host is the shell's synthetic fixture (host.json), so the values
// are ones no standalone length shares.

import { expect, test, type Locator, type Page } from '@playwright/test';
import { PREFIX, seedDock, settled, type Layout } from './dockHelpers';
import { installHost } from './hostFixture';
import { hostFixture } from './hostProbes';

test.describe.configure({ timeout: 30_000 });

const PROBE_KEY = 'drafts/host-probe';
const LAYOUT: Layout = {
  split: 'row',
  items: [
    {
      tile: 't1',
      tabs: ['drafts/e2e-panel', 'drafts/wide-panel'],
      showing: 'drafts/wide-panel',
      size: 0.5,
    },
    { tile: 't2', tabs: [PROBE_KEY], showing: PROBE_KEY, size: 0.5 },
  ],
};

/** The synthetic theme read here, and its tile-bar values. */
const THEME = 'probe-a-dark';
const HOST = (hostFixture.themes as Record<string, { values: Record<string, string> }>)[THEME]!
  .values;
const px = (value: string | undefined): number => {
  expect(value, 'a px length').toMatch(/^\d+(\.\d+)?px$/);
  return Number.parseFloat(value!);
};

interface BarLengths {
  /** Every tab's computed min-width and max-width, and its rendered width. */
  tabs: { minWidth: string; maxWidth: string; width: number }[];
  /** The rendered size of the grip and × icons. */
  icons: { width: number; height: number }[];
  /** The focused bar: its bottom border and the band above it. */
  hairline: number;
  band: { content: string; height: number; background: string; bottom: string };
  accent: string;
}

async function open(page: Page, hosted: boolean): Promise<Locator> {
  await page.setViewportSize({ width: 1400, height: 900 });
  if (hosted) await installHost(page, { sheets: 'synthetic' });
  await seedDock(
    page,
    { keys: ['drafts/e2e-panel', 'drafts/wide-panel', PROBE_KEY], active: PROBE_KEY },
    LAYOUT
  );
  const query = hosted ? `?embedded=true&theme=${THEME}` : '';
  await page.goto(`${PREFIX}/embed/${PROBE_KEY}${query}`);
  const bars = page.locator('[data-testid="tile-bar"]');
  await expect(bars).toHaveCount(2);
  // Focus the probe tile: its bar takes the accent.
  await page.locator(`.canopy-tile-bar__tab[data-tab-key="${PROBE_KEY}"]`).click();
  const focused = page.locator('.canopy-tile-bar--focused');
  await expect(focused).toHaveCount(1);
  await page.mouse.move(0, 0);
  return focused;
}

function lengths(focused: Locator): Promise<BarLengths> {
  return focused.evaluate((bar) => {
    const doc = bar.ownerDocument;
    const tabs = [...doc.querySelectorAll<HTMLElement>('.canopy-tile-bar__tab')].map((tab) => {
      const style = getComputedStyle(tab);
      return {
        minWidth: style.minWidth,
        maxWidth: style.maxWidth,
        width: tab.getBoundingClientRect().width,
      };
    });
    const icons = [
      ...doc.querySelectorAll<SVGElement>(
        '.canopy-tile-bar__grip svg, .canopy-tile-bar__close svg'
      ),
    ].map((svg) => {
      const r = svg.getBoundingClientRect();
      return { width: r.width, height: r.height };
    });
    const style = getComputedStyle(bar);
    const after = getComputedStyle(bar, '::after');
    return {
      tabs,
      icons,
      hairline: Number.parseFloat(style.borderBottomWidth),
      band: {
        content: after.content,
        height: Number.parseFloat(after.height) || 0,
        background: after.backgroundColor,
        bottom: after.bottom,
      },
      accent: style.borderBottomColor,
    };
  });
}

test.describe('tile bar lengths from the host contract', () => {
  test('standalone: tabs 96 to 220 px, 12 px icons, a 1px accent', async ({ page }) => {
    const focused = await open(page, false);
    // Read once the bar has stopped changing (fonts, the first measure).
    const bar = await settled(page, () => lengths(focused));

    expect(bar.tabs.length).toBeGreaterThanOrEqual(3);
    for (const tab of bar.tabs) {
      expect(tab.minWidth).toBe('96px');
      expect(tab.maxWidth).toBe('min(220px, 100%)');
      expect(tab.width).toBeGreaterThanOrEqual(96);
      expect(tab.width).toBeLessThanOrEqual(220);
    }
    expect(bar.icons.length).toBeGreaterThanOrEqual(4);
    for (const icon of bar.icons) expect(icon).toEqual({ width: 12, height: 12 });
    expect(bar.hairline).toBe(1);
    expect(bar.band.content).toBe('none');
  });

  test(`hosted (${THEME}): the tabs, icons and accent take the host's lengths`, async ({
    page,
  }) => {
    const minW = px(HOST['tab-min-w']);
    const maxW = px(HOST['tab-max-w']);
    const icon = px(HOST['bar-icon']);
    const underline = px(HOST['tab-underline']);
    // Values no standalone length shares, so a pass cannot be the standalone look.
    expect([minW, maxW, icon, underline]).not.toEqual([96, 220, 12, 1]);
    expect(underline).toBeGreaterThan(1);

    const focused = await open(page, true);
    // Read once the bar has stopped changing (fonts, the first measure).
    const bar = await settled(page, () => lengths(focused));

    expect(bar.tabs.length).toBeGreaterThanOrEqual(3);
    for (const tab of bar.tabs) {
      expect(tab.minWidth).toBe(`${minW}px`);
      expect(tab.maxWidth).toBe(`min(${maxW}px, 100%)`);
      expect(tab.width).toBeGreaterThanOrEqual(minW);
      expect(tab.width).toBeLessThanOrEqual(maxW);
    }
    expect(bar.icons.length).toBeGreaterThanOrEqual(4);
    for (const size of bar.icons) expect(size).toEqual({ width: icon, height: icon });

    // The hairline and the band above it make the accent tab-underline thick,
    // both in the accent colour.
    expect(bar.hairline).toBe(1);
    expect(bar.band.bottom).toBe('0px');
    expect(bar.hairline + bar.band.height).toBe(underline);
    expect(bar.band.background).toBe(bar.accent);
  });
});
