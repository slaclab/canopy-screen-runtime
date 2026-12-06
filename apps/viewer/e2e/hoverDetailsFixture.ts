// The viewer's hover details setting in the browser tests: where it is
// stored, and a way to open a page with it already on. Specs about what a
// hover label shows switch it on first, since it is off until asked for.

import type { Page } from '@playwright/test';

/** The record's key under the tests' mount (`/x/y`), as storageScope.ts builds it. */
export const HOVER_DETAILS_KEY = 'canopy-viewer:hover-details:/x/y';

/** Every page this `page` opens from now on starts with hover details on. */
export async function showHoverDetails(page: Page): Promise<void> {
  await page.addInitScript((key) => {
    try {
      window.localStorage.setItem(key, '1');
    } catch {
      // No storage: the spec's own assertions will say so.
    }
  }, HOVER_DETAILS_KEY);
}
