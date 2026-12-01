// Live reload for drafts: while a document whose manifest entry carries a
// `rev` is open (canopy_mcp serves one per draft), watch the manifest and the
// revs of the open document and of every entry in its directory (the screens
// it can embed). A change bumps a generation counter that ScreenPage folds
// into its document key and resolver memos, so the top document is refetched
// and embeds remount. A static canopy-screens site has no revs and is never
// watched; a failed poll keeps the last generation and tries again.
//
// One poll per page: inside the workspace, which already polls the manifest
// for its tree, every open screen reads that manifest through
// SharedManifestContext instead of fetching its own. Only a page without the
// context (the /s/ deep link) polls for itself: every MANIFEST_POLL_MS while
// the page is on screen (panelVisibility.ts: a frame its host hides does not
// poll) and at once when it comes back, conditionally on the manifest's ETag,
// so an unchanged manifest costs a bodiless 304.

import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Manifest, ManifestScreen } from './api.js';
import { directoryOf, pollManifest } from './api.js';
import { readManifestShared } from './screenDocuments.js';
import { watchPanel } from './panelVisibility.js';
import { PUSH_SAFETY_POLL_MS, sameEtag } from './pushChannel.js';
import type { PushSource } from './pushChannel.js';

/** Manifest refresh period, for this hook and the workspace's poll, while the page is on screen. */
export const MANIFEST_POLL_MS = 3000;

/** A manifest someone else keeps fresh, for the screens base it came from. */
export interface SharedManifest {
  /** The absolute screens base URL the manifest was fetched from. */
  base: string;
  /** The latest manifest, or null before the first successful fetch. */
  manifest: Manifest | null;
}

/** Provided by the workspace, whose own poll feeds every open screen. */
export const SharedManifestContext = createContext<SharedManifest | null>(null);

/** The revs the open document depends on, as one comparable string. */
function revTuple(screens: ManifestScreen[], openPath: string): string {
  const directory = directoryOf(openPath);
  return screens
    .filter((s) => s.path === openPath || s.path.startsWith(directory))
    .map((s) => `${s.path}@${s.rev ?? ''}`)
    .sort()
    .join('\n');
}

/**
 * Watch the manifest while `openPath` is open with a known `openRev`; returns
 * a generation number that changes only when the open document's rev, or the
 * rev of an entry in its directory, changes.
 */
export function useManifestPoll(
  screensBaseUrl: string,
  openPath: string | undefined,
  openRev: string | undefined
): number {
  const [generation, setGeneration] = useState(0);
  // Read at observe time so a reload that feeds the new rev back in does not
  // restart the watch.
  const openRevRef = useRef(openRev);
  useEffect(() => {
    openRevRef.current = openRev;
  }, [openRev]);
  const enabled = openPath !== undefined && openRev !== undefined;

  const shared = useContext(SharedManifestContext);
  const useShared = shared !== null && shared.base === screensBaseUrl;
  const sharedManifest = useShared ? shared.manifest : null;

  // The rev tuple last observed for the open document; none until the first
  // observation, which only bumps if the document changed since it loaded.
  const last = useRef<{ path: string; tuple: string } | null>(null);
  const observe = useRef<(manifest: Manifest) => void>(() => {});
  useEffect(() => {
    observe.current = (manifest: Manifest) => {
      if (openPath === undefined) return;
      const open = manifest.screens.find((s) => s.path === openPath);
      if (!open) return; // Keep the last render until the entry reappears.
      const tuple = revTuple(manifest.screens, openPath);
      const prev = last.current?.path === openPath ? last.current.tuple : null;
      const changed = prev === null ? open.rev !== openRevRef.current : tuple !== prev;
      last.current = { path: openPath, tuple };
      if (changed) setGeneration((g) => g + 1);
    };
  });

  // Shared: observe every manifest the workspace's poll delivers.
  useEffect(() => {
    if (!enabled || sharedManifest === null) return;
    observe.current(sharedManifest);
  }, [enabled, sharedManifest]);

  // Standalone: poll for ourselves, every MANIFEST_POLL_MS while the page is
  // on screen and at once when it comes back. A new document
  // restarts the loop, whose first fetch is then unconditional, so the
  // first-observation rule above sees a full manifest.
  useConditionalManifestPoll(screensBaseUrl, (manifest) => observe.current(manifest), {
    enabled: enabled && !useShared,
    scope: openPath,
  });

  return generation;
}

/** One conditional poll's answer: the value with its validator, or unchanged. */
export type Polled<T> = { changed: true; value: T; etag: string | null } | { changed: false };

/** What a poll loop polls with: `etag` is the validator of the value last seen, null for none. */
export type Poller<T> = (baseUrl: string, etag: string | null) => Promise<Polled<T>>;

/**
 * The manifest's poller. An unconditional poll shares the request of anyone
 * else reading the manifest in that moment (screenDocuments.ts), so a loop
 * that starts while a screen is opening does not fetch it a second time.
 */
export const pollWholeManifest: Poller<Manifest> = async (baseUrl, etag) => {
  if (etag === null) {
    const read = await readManifestShared(baseUrl, { fresh: true, join: true });
    return { changed: true, value: read.manifest, etag: read.etag };
  }
  const result = await pollManifest(baseUrl, etag);
  return result.changed
    ? { changed: true, value: result.manifest, etag: result.etag }
    : { changed: false };
};

export interface ConditionalManifestPollOptions {
  /** False stops the loop (default true). */
  enabled?: boolean;
  /** Also fetch at once and whenever the window gains focus (default false). */
  eager?: boolean;
  /** A change restarts the loop, forgetting the validator (default: none). */
  scope?: unknown;
  /** The server's manifest events (pushChannel.ts); while active they replace the interval. */
  push?: PushSource;
  /** Called when a poll fails (the loop keeps its last value and tries again). */
  onError?: () => void;
}

/**
 * The one manifest poll loop: `poll` every MANIFEST_POLL_MS while the
 * page is on screen (panelVisibility.ts) and at once when it comes back, conditionally on
 * the ETag it last saw, so an unchanged manifest is a bodiless 304 and
 * `onManifest` runs only for a changed one. A failed poll keeps the last
 * manifest and tries again on the next tick (`onError` hears of it); one poll
 * runs at a time. The
 * validator lives in the loop: a new base, `scope` or `enabled` starts over
 * with an unconditional fetch. `onManifest` gets the manifest with its ETag
 * (null from a server that sends none) and is read when a poll lands, so a
 * new callback never restarts the loop. `poll` says what is polled (the whole
 * manifest, or its tree view); a new one starts the loop over.
 *
 * While `push` is active the server says when the manifest changed, so the
 * interval and the focus fetch stand down: the loop polls when an event names
 * an ETag other than the one held (and the one the last event named), once
 * when a pushing stream opens, and every PUSH_SAFETY_POLL_MS as a safety net.
 * An event names the whole manifest's ETag. A loop that polls something else
 * never holds that ETag, so for it every newly named ETag means "ask again":
 * its own conditional request then says whether its value changed.
 * An event that arrives during a poll is followed by one more poll; one that
 * arrives off screen waits for the page's return, which polls anyway. When
 * pushing ends (the stream closed) the interval resumes on its next tick.
 */
export function useConditionalPoll<T>(
  screensBaseUrl: string,
  poll: Poller<T>,
  onValue: (value: T, etag: string | null) => void,
  { enabled = true, eager = false, scope, push, onError }: ConditionalManifestPollOptions = {}
): void {
  const deliver = useRef(onValue);
  const failed = useRef(onError);
  useLayoutEffect(() => {
    deliver.current = onValue;
    failed.current = onError;
  });
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let inFlight = false;
    /** A pushed change arrived during a poll: poll once more when it lands. */
    let again = false;
    let etag: string | null = null;
    /** The ETag the last handled event named. */
    let announced: string | null = null;
    let polledAt = -Infinity;
    const run = async (): Promise<void> => {
      if (inFlight) return;
      inFlight = true;
      polledAt = Date.now();
      try {
        const result = await poll(screensBaseUrl, etag);
        if (cancelled || !result.changed) return;
        etag = result.etag;
        deliver.current(result.value, result.etag);
      } catch {
        // Missing manifest or network error: keep the last one, retry later.
        if (!cancelled) failed.current?.();
      } finally {
        inFlight = false;
        if (again && !cancelled) {
          again = false;
          void run();
        }
      }
    };
    const pushed = () => push?.active() ?? false;
    const safetyDue = () => Date.now() - polledAt >= PUSH_SAFETY_POLL_MS;
    const onFocus = () => {
      if (!pushed() || safetyDue()) void run();
    };
    if (eager) {
      void run();
      window.addEventListener('focus', onFocus);
    }
    // Back on screen (the tab, or the frame the host had hidden): poll at once.
    const panel = watchPanel(() => void run());
    const timer = setInterval(() => {
      if (panel.check() && (!pushed() || safetyDue())) void run();
    }, MANIFEST_POLL_MS);
    const offPush = push?.subscribe((next) => {
      if (next !== null) {
        if (sameEtag(next, etag) || next === announced) return;
        announced = next;
      }
      if (!panel.check()) return;
      if (inFlight) again = true;
      else void run();
    });
    return () => {
      cancelled = true;
      if (eager) window.removeEventListener('focus', onFocus);
      panel.stop();
      offPush?.();
      clearInterval(timer);
    };
  }, [screensBaseUrl, poll, enabled, eager, scope, push]);
}

/** `useConditionalPoll` of the whole manifest. */
export function useConditionalManifestPoll(
  screensBaseUrl: string,
  onManifest: (manifest: Manifest, etag: string | null) => void,
  options: ConditionalManifestPollOptions = {}
): void {
  useConditionalPoll(screensBaseUrl, pollWholeManifest, onManifest, options);
}
