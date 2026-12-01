// The viewer's page-ready report to the host shell (docs/host-embedding.md).
//
// A host that draws a loading indicator over the viewer's tile needs to know
// when the page has something to show. The viewer says so once per page load:
// {type: 'canopy-host-page-ready', state: 'ready'} when the first listing has
// been adopted (the tree can be drawn), or state 'failed' when that first
// load failed or the page could not start at all. The first report is the
// only one: a listing that arrives after a failed first load is not reported.
//
// Like the header contribution it is sent only when host-embedded
// (hostEmbed.ts), to window.parent at location.origin, so a cross-origin host
// gets nothing.

import { isHostEmbedded } from './hostEmbed.js';

export const PAGE_READY_TYPE = 'canopy-host-page-ready';

export type PageReadyState = 'ready' | 'failed';

let reported = false;

/** Report the page's first outcome to the host. Later calls do nothing. */
export function reportPageReady(state: PageReadyState): void {
  if (reported) return;
  reported = true;
  if (!isHostEmbedded()) return;
  try {
    window.parent.postMessage({ type: PAGE_READY_TYPE, state }, window.location.origin);
  } catch {
    /* cross-origin host: not ours, drop */
  }
}

/** Test-only: forget that the page reported, so the next call reports again. */
export function resetPageReadyForTests(): void {
  reported = false;
}
