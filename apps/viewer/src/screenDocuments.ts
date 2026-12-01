// Shared fetches for opening a screen.
//
//   manifest   screens that open in the same moment without a manifest someone
//              else keeps (several restored tabs, before the workspace's first
//              manifest) await one request and one parse instead of one each.
//              Nothing is kept once it lands.
//   early      `prefetchScreenDocument` starts a screen's fetch before the page
//              that shows it exists (the press on a tree row); the page's
//              `loadScreenDocument` for the same base, path and rev then takes
//              that request instead of sending its own. A started fetch is
//              taken once, kept at most PREFETCH_TTL_MS, and only the last
//              PREFETCH_MAX are kept, so nothing is fetched on speculation
//              beyond the row the operator pressed. A reload past the HTTP
//              cache (`fresh`) never takes it, and a failed one is forgotten:
//              the page fetches for itself. A fetch started without a rev was
//              sent before anyone read the rev the page will hold, so its
//              body may be older than that rev: the page is told, and checks
//              the body against the server once (ScreenPage).

import type { ScreenJSON } from '@slaclab/canopy-screen-ir';
import type { Manifest, ManifestRead } from './api.js';
import { fetchScreenDocument, readManifest } from './api.js';

/** How long a started fetch waits for the page that takes it. */
export const PREFETCH_TTL_MS = 10_000;
/** How many started fetches are kept. */
export const PREFETCH_MAX = 4;

const manifests = new Map<string, Promise<ManifestRead>>();

/**
 * `readManifest`, shared by every caller while one request for the same
 * manifest is in flight. A caller that asks for a fetch past the HTTP cache
 * (`fresh`) does not take a request that may be answered from it, unless it
 * says any request under way will do (`join`: the workspace's poll loop
 * starting while a screen that just mounted is already reading the manifest).
 */
export function readManifestShared(
  baseUrl: string,
  options?: { fresh?: boolean; join?: boolean }
): Promise<ManifestRead> {
  const key = (fresh: boolean) => `${baseUrl}|${fresh ? 'fresh' : ''}`;
  const fresh = options?.fresh === true;
  const pending =
    manifests.get(key(fresh)) ??
    // A request past the cache serves any caller; one that may come from the
    // cache serves only a caller that did not ask for more, or that joins.
    (!fresh || options?.join ? manifests.get(key(!fresh)) : undefined);
  if (pending) return pending;
  const started = readManifest(baseUrl, { fresh });
  manifests.set(key(fresh), started);
  const forget = () => {
    if (manifests.get(key(fresh)) === started) manifests.delete(key(fresh));
  };
  started.then(forget, forget);
  return started;
}

/** The manifest, through `readManifestShared`. */
export function fetchManifestShared(
  baseUrl: string,
  options?: { fresh?: boolean }
): Promise<Manifest> {
  return readManifestShared(baseUrl, options).then((read) => read.manifest);
}

interface Started {
  document: Promise<ScreenJSON>;
  at: number;
}

const started = new Map<string, Started>();

function documentKey(baseUrl: string, path: string, rev: string | undefined): string {
  return `${baseUrl}|${path}|${rev ?? ''}`;
}

/**
 * Starts fetching the screen document at `path` (its manifest entry's `rev`),
 * unless already started. Without a `rev` the fetch is for whatever the
 * document is now, and every call starts a new one in place of the last: an
 * earlier press may have fetched a document that has been written since.
 */
export function prefetchScreenDocument(baseUrl: string, path: string, rev?: string): void {
  const key = documentKey(baseUrl, path, rev);
  const now = Date.now();
  for (const [other, entry] of started) {
    if (now - entry.at > PREFETCH_TTL_MS) started.delete(other);
  }
  if (rev === undefined) started.delete(key);
  else if (started.has(key)) return;
  const document = fetchScreenDocument(baseUrl, path);
  // The page that takes it handles the failure; an untaken one is dropped.
  document.catch(() => {
    if (started.get(key)?.document === document) started.delete(key);
  });
  started.set(key, { document, at: now });
  while (started.size > PREFETCH_MAX) started.delete(started.keys().next().value!);
}

/**
 * The screen document at `path`: the fetch `prefetchScreenDocument` started
 * for the same base, path and rev when there is one, else a fetch of its own.
 * A fetch started without a rev (by a caller that held no manifest entry yet)
 * is taken for any rev, and `unverified` is called: that request was sent
 * before the caller's manifest was read, so the document may have been
 * written between the two and the body be older than `rev`. No later
 * manifest shows that, since the rev it names is the one the caller already
 * holds; the caller has to ask for the document again to know. `fresh`
 * fetches past the HTTP cache and never takes a started fetch.
 */
export function loadScreenDocument(
  baseUrl: string,
  path: string,
  rev: string | undefined,
  options?: { fresh?: boolean; unverified?: () => void }
): Promise<ScreenJSON> {
  const exact = documentKey(baseUrl, path, rev);
  const key = started.has(exact) ? exact : documentKey(baseUrl, path, undefined);
  const early = started.get(key);
  started.delete(key);
  if (!options?.fresh && early && Date.now() - early.at <= PREFETCH_TTL_MS) {
    // A started fetch that fails is replaced by one sent now, which is verified.
    let replaced = false;
    return early.document
      .catch(() => {
        replaced = true;
        return fetchScreenDocument(baseUrl, path);
      })
      .then((document) => {
        if (key !== exact && !replaced) options?.unverified?.();
        return document;
      });
  }
  return fetchScreenDocument(baseUrl, path, options?.fresh ? { fresh: true } : undefined);
}

/** Forgets every shared fetch (tests). */
export function resetScreenDocuments(): void {
  manifests.clear();
  started.clear();
}
