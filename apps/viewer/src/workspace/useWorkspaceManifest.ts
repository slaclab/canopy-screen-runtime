// The workspace's manifest: fetched past the HTTP cache on mount, on window
// focus, when the page comes back on screen and every MANIFEST_POLL_MS while
// it is on screen, conditionally on the last ETag (useConditionalPoll), so an
// unchanged manifest is a bodiless 304 that touches nothing. The page runs
// one poll, not one per screen.
//
// Two things are read from it, and a server that serves the manifest's tree
// view (it announces `manifest-tree-view` on the workspace stream) lets them
// be fetched apart:
//
//   listing   which screens there are, with their titles, and the library's
//             navigation: the tree, quick open, tab titles, tab-missing, the
//             home screen, collections and the apply loop's precheck. Polled
//             from the tree view, a fraction of the manifest's size.
//   manifest  where each screen's document is and at which revision: opening
//             a screen and its draft live reload (SharedManifestContext).
//             Polled only while something needs it (`wholeWanted`: a screen
//             tab is open). The last one answered is kept, with its ETag, for
//             the page's life: a loop that starts again revalidates it with a
//             conditional request, whichever loop read it first, so the body
//             is downloaded again only when it changed.
//
// A server without the tree view is polled for the whole manifest, which is
// then both, exactly as before the view existed.
//
// Whether the server has the view is known from its hello, which arrives
// after this hook's first fetch has to start. So the answer is remembered in
// this browser per screens base (TREE_VIEW_STORAGE_NAME): a page load asks
// for the tree view at once when the server announced it last time, and the
// first load of a browser fetches the whole manifest once. A remembered
// answer that no longer holds corrects itself: a server that rejects or
// ignores the view is polled for the whole manifest from then on.
//
// Whether an answered value is the one already held is decided by its ETag,
// kept beside the parsed value: the same ETag keeps the held object, so
// nothing re-renders and nothing is serialised. Only a server that sends no
// ETag (every poll then answers 200) falls back to comparing the content.
//
// `status` says where the listing's first load stands: 'loading' until an
// answer is adopted, 'failed' once a poll has failed with none adopted yet
// (the loop keeps trying, and the first answer makes it 'ready'), 'ready'
// from then on. A later poll, failed or not, never leaves 'ready'.
//
// `channel`: the page's push channel. While the server's manifest events flow
// the intervals stand down and each loop asks when an event says the manifest
// changed. An event names the whole manifest's ETag: the manifest loop skips
// an event that names the ETag it holds, and the listing loop answers every
// newly named ETag with a conditional request for the tree view under the
// tree view's own ETag (a 304 when no title, id or navigation entry changed).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Manifest, ScreenListing } from '../api.js';
import { pollManifest, pollManifestTree } from '../api.js';
import { TREE_VIEW_CAPABILITY } from '../pushChannel.js';
import type { PushChannel } from '../pushChannel.js';
import { storageKey } from '../storageScope.js';
import { pollWholeManifest, useConditionalPoll } from '../useManifestPoll.js';
import type { Poller } from '../useManifestPoll.js';

/** The record that says a screens base served the tree view last time (a storageKey name). */
export const TREE_VIEW_STORAGE_NAME = 'canopy-viewer:manifest-tree-view';

/** The browser key of that record for a screens base. */
export function treeViewStorageKey(base: string): string {
  return `${storageKey(TREE_VIEW_STORAGE_NAME)}|${base}`;
}

function rememberedTreeView(base: string): boolean {
  try {
    return localStorage.getItem(treeViewStorageKey(base)) === '1';
  } catch {
    return false;
  }
}

function rememberTreeView(base: string, served: boolean): void {
  try {
    if (served) localStorage.setItem(treeViewStorageKey(base), '1');
    else localStorage.removeItem(treeViewStorageKey(base));
  } catch {
    // No storage: the next load asks for the whole manifest first.
  }
}

/** What one poll of the listing answers with; null from a server without the tree view. */
type Listed = { listing: ScreenListing; whole: Manifest | null } | null;

interface Held<T> {
  base: string;
  /** The ETag the value was answered with; null when the server sent none. */
  etag: string | null;
  value: T;
}

/** Whether `value`, answered with `etag`, is the one already held. */
function unchanged<T>(prev: Held<T>, base: string, value: T, etag: string | null): boolean {
  if (prev.base !== base) return false;
  if (etag !== null || prev.etag !== null) return etag === prev.etag;
  return JSON.stringify(prev.value) === JSON.stringify(value);
}

export interface WorkspaceManifestOptions {
  /** The page's push channel (pushChannel.ts). */
  channel?: PushChannel;
  /**
   * Whether anything needs the whole manifest now (default true). Only read
   * while the listing comes from the tree view; otherwise the whole manifest
   * is what is polled anyway.
   */
  wholeWanted?: boolean;
}

/** Where the listing's first load stands (see the header). */
export type ListingStatus = 'loading' | 'failed' | 'ready';

export interface WorkspaceManifest {
  /** The screens there are and the navigation; null before the first answer. */
  listing: ScreenListing | null;
  /** Where the listing's first load stands. */
  status: ListingStatus;
  /**
   * The whole manifest; null before its first answer and while nothing wants
   * it. When something wants it again the one last answered is handed out at
   * once and revalidated.
   */
  manifest: Manifest | null;
  /** True while the listing is polled from the tree view. */
  treeView: boolean;
  /**
   * The listing as the server has it now; null when it cannot be read. From a
   * server that turns out to have no tree view it is read from the whole
   * manifest.
   */
  refetch: () => Promise<ScreenListing | null>;
}

/**
 * The latest listing and manifest for `screensBaseUrl`. A failed fetch keeps
 * the last value; an unchanged one keeps its identity, so nothing re-renders.
 */
export function useWorkspaceManifest(
  screensBaseUrl: string,
  { channel, wholeWanted = true }: WorkspaceManifestOptions = {}
): WorkspaceManifest {
  const push = useMemo(() => channel?.source('manifest'), [channel]);

  // Whether to ask for the tree view: as remembered, until a hello says.
  const [served, setServed] = useState(() => ({
    base: screensBaseUrl,
    on: rememberedTreeView(screensBaseUrl),
  }));
  const treeView = served.base === screensBaseUrl ? served.on : rememberedTreeView(screensBaseUrl);
  const setTreeView = useCallback(
    (on: boolean) => {
      rememberTreeView(screensBaseUrl, on);
      setServed((prev) =>
        prev.base === screensBaseUrl && prev.on === on ? prev : { base: screensBaseUrl, on }
      );
    },
    [screensBaseUrl]
  );
  useEffect(
    () =>
      channel?.onOpened((capabilities) => setTreeView(capabilities.includes(TREE_VIEW_CAPABILITY))),
    [channel, setTreeView]
  );

  // The whole manifest last answered, by whichever loop read it, for the
  // page's life. `kept` is what the pollers revalidate; `whole` is the same
  // value as state, for rendering.
  const kept = useRef<Held<Manifest> | null>(null);
  const [whole, setWhole] = useState<Held<Manifest> | null>(null);
  const adoptWhole = useCallback(
    (value: Manifest, etag: string | null) => {
      setWhole((prev) =>
        prev && unchanged(prev, screensBaseUrl, value, etag)
          ? prev
          : { base: screensBaseUrl, etag, value }
      );
    },
    [screensBaseUrl]
  );

  // A loop that starts holds no ETag. When the page already holds the whole
  // manifest, the loop's first request is conditional on that one's ETag, and
  // a 304 hands the loop what is held.
  const pollWhole = useCallback<Poller<Manifest>>(async (baseUrl, etag) => {
    const held = kept.current !== null && kept.current.base === baseUrl ? kept.current : null;
    const known = etag ?? held?.etag ?? null;
    if (etag === null && held !== null && known !== null) {
      const result = await pollManifest(baseUrl, known);
      if (!result.changed) return { changed: true, value: held.value, etag: held.etag };
      kept.current = { base: baseUrl, etag: result.etag, value: result.manifest };
      return { changed: true, value: result.manifest, etag: result.etag };
    }
    const result = await pollWholeManifest(baseUrl, etag);
    if (result.changed) kept.current = { base: baseUrl, etag: result.etag, value: result.value };
    return result;
  }, []);
  const pollWholeListing = useCallback<Poller<Listed>>(
    async (baseUrl, etag) => {
      const result = await pollWhole(baseUrl, etag);
      return result.changed
        ? {
            changed: true,
            value: { listing: result.value, whole: result.value },
            etag: result.etag,
          }
        : { changed: false };
    },
    [pollWhole]
  );
  const pollTreeListing = useCallback<Poller<Listed>>(async (baseUrl, etag) => {
    const result = await pollManifestTree(baseUrl, etag);
    if (!result.changed) {
      return result.supported ? { changed: false } : { changed: true, value: null, etag: null };
    }
    // A server that ignores the query answered with the whole manifest: held like any other.
    if (result.full !== null) {
      kept.current = { base: baseUrl, etag: result.etag, value: result.full };
    }
    return {
      changed: true,
      value: { listing: result.listing, whole: result.full },
      etag: result.etag,
    };
  }, []);

  // The base whose listing poll last failed; only read while none is held.
  const [failedBase, setFailedBase] = useState<string | null>(null);
  const [listed, setListed] = useState<Held<NonNullable<Listed>> | null>(null);
  const adoptListed = useCallback(
    (value: Listed, etag: string | null) => {
      // No tree view after all, or the whole manifest in its place: the whole
      // manifest is polled from here on (a new poller starts the loop over).
      if (value === null || (treeView && value.whole !== null)) setTreeView(false);
      if (value === null) return;
      // Loaded: a later return to this base starts as loading, not as failed.
      setFailedBase((prev) => (prev === screensBaseUrl ? null : prev));
      if (value.whole !== null) adoptWhole(value.whole, etag);
      setListed((prev) =>
        prev && unchanged(prev, screensBaseUrl, value, etag)
          ? prev
          : { base: screensBaseUrl, etag, value }
      );
    },
    [screensBaseUrl, treeView, setTreeView, adoptWhole]
  );
  const pollListing = treeView ? pollTreeListing : pollWholeListing;
  const onListingError = useCallback(() => setFailedBase(screensBaseUrl), [screensBaseUrl]);
  useConditionalPoll(screensBaseUrl, pollListing, adoptListed, {
    eager: true,
    push,
    onError: onListingError,
  });

  // The whole manifest beside a tree-view listing, while something wants it.
  const apart = treeView && wholeWanted;
  useConditionalPoll(screensBaseUrl, pollWhole, adoptWhole, {
    enabled: apart,
    eager: true,
    push,
  });

  // One fetch past the HTTP cache, now (the apply loop's refetch before an
  // unknown target stands); null when it fails. A tree view the server turns
  // out not to have is no answer about the screens: the whole manifest is.
  const refetch = useCallback(async (): Promise<ScreenListing | null> => {
    try {
      let result = await pollListing(screensBaseUrl, null);
      if (result.changed && result.value === null) {
        adoptListed(null, null);
        result = await pollWholeListing(screensBaseUrl, null);
      }
      if (!result.changed || result.value === null) return null;
      adoptListed(result.value, result.etag);
      return result.value.listing;
    } catch {
      return null;
    }
  }, [screensBaseUrl, pollListing, pollWholeListing, adoptListed]);

  const held = listed && listed.base === screensBaseUrl ? listed.value : null;
  // While the whole manifest is the listing, or polled beside it: nothing
  // keeps it fresh otherwise, so nobody is handed it.
  const fresh = (!treeView || apart) && whole && whole.base === screensBaseUrl ? whole.value : null;
  return {
    listing: held?.listing ?? null,
    status: held ? 'ready' : failedBase === screensBaseUrl ? 'failed' : 'loading',
    manifest: fresh,
    treeView,
    refetch,
  };
}
