// What the page does when it cannot start (main.tsx): config.json or a
// fixture snapshot failed to load, so nothing will ever render.
//
// index.html draws a loading bar inside #root until React's first render
// replaces it. Without that render the bar would sweep for ever, so a failed
// start stops it and puts a plain sentence in its place, and tells a host
// shell that the page failed (workspace/host/pageReady.ts), which ends the
// host's own indicator over the tile.

import { reportPageReady } from './workspace/host/pageReady.js';

/** The first-paint markup's state attribute (index.html). */
export const BOOT_ATTRIBUTE = 'data-viewer-boot';

/** What the page says when it could not start. */
export const BOOT_FAILED_TEXT = 'The viewer could not start.';

/** Turn the first-paint markup under `root` into the failure notice and tell the host. */
export function showBootFailure(root: ParentNode = document): void {
  const boot = root.querySelector(`[${BOOT_ATTRIBUTE}]`);
  if (boot !== null) {
    boot.setAttribute(BOOT_ATTRIBUTE, 'failed');
    const label = boot.querySelector('.viewer-boot__label');
    if (label !== null) label.textContent = BOOT_FAILED_TEXT;
  }
  reportPageReady('failed');
}

/** A rejection handler for a start-up step: shows the failure, then rethrows. */
export function bootFailed(error: unknown): never {
  showBootFailure();
  throw error;
}
