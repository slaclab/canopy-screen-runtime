// useWorkspaceManifest against a server with the manifest's tree view: the
// listing comes from the view once the server announces it (and at once on a
// later load), the whole manifest is fetched only while something wants it,
// and a manifest event revalidates each under its own ETag.

import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../test/memoryStorage.js';
import type { Manifest } from '../api.js';
import { createPushChannel } from '../pushChannel.js';
import type { PushChannel } from '../pushChannel.js';
import { resetScreenDocuments } from '../screenDocuments.js';
import { useWorkspaceManifest } from './useWorkspaceManifest.js';

const BASE = 'http://h/drafts';
const WHOLE_URL = `${BASE}/manifest.json`;
const TREE_URL = `${BASE}/manifest.json?view=tree`;
const PUSHING = ['manifest-events', 'collections-events', 'manifest-tree-view'];

function whole(title: string, rev = 'r1'): Manifest {
  return {
    screens: [
      {
        id: 'a',
        kind: 'ir',
        title,
        category: 'library',
        path: 'library/screens/a.screen.json',
        rev,
      },
    ],
  };
}

const tree = (title: string) => ({ screens: [{ id: 'a', category: 'library', title }] });
const listed = (title: string) => ({
  screens: [{ id: 'a', category: 'library', title, kind: 'ir' }],
});

interface Served {
  whole: Manifest;
  wholeEtag: string;
  tree: unknown;
  treeEtag: string;
  /** How the server treats `?view=tree`. */
  view: 'served' | 'rejected' | 'ignored';
}

let served: Served;
/** Every request, as `whole` or `tree`, with the validator it carried. */
let requests: { what: 'whole' | 'tree'; ifNoneMatch: string | null }[];

const gets = (what: 'whole' | 'tree') => requests.filter((r) => r.what === what).length;

function conditional(init: RequestInit | undefined, etag: string, body: unknown): Response {
  if (new Headers(init?.headers).get('If-None-Match') === etag) {
    return new Response(null, { status: 304, headers: { ETag: etag } });
  }
  return new Response(JSON.stringify(body), { status: 200, headers: { ETag: etag } });
}

beforeEach(() => {
  resetScreenDocuments();
  localStorage.clear();
  served = {
    whole: whole('Alpha'),
    wholeEtag: '"m1"',
    tree: tree('Alpha'),
    treeEtag: '"t1"',
    view: 'served',
  };
  requests = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const ifNoneMatch = new Headers(init?.headers).get('If-None-Match');
      if (url === TREE_URL) {
        requests.push({ what: 'tree', ifNoneMatch });
        if (served.view === 'rejected') return new Response('{}', { status: 400 });
        if (served.view === 'ignored') return conditional(init, served.wholeEtag, served.whole);
        return conditional(init, served.treeEtag, served.tree);
      }
      if (url === WHOLE_URL) {
        requests.push({ what: 'whole', ifNoneMatch });
        return conditional(init, served.wholeEtag, served.whole);
      }
      return new Response('not found', { status: 404 });
    })
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) await act(async () => {});
}

async function mount(channel: PushChannel, wholeWanted = false) {
  const hook = renderHook(
    (props: { wholeWanted: boolean }) =>
      useWorkspaceManifest(BASE, { channel, wholeWanted: props.wholeWanted }),
    { initialProps: { wholeWanted } }
  );
  await settle();
  return hook;
}

/** A hook on a server that announced the tree view on an earlier load. */
async function mountRemembered(wholeWanted = false) {
  const first = createPushChannel();
  const earlier = await mount(first);
  await act(async () => first.opened(PUSHING));
  await settle();
  earlier.unmount();
  requests = [];
  const channel = createPushChannel();
  const hook = await mount(channel, wholeWanted);
  await act(async () => channel.opened(PUSHING));
  await settle();
  return { hook, channel };
}

describe('without the capability', () => {
  it('polls the whole manifest, which is the listing too, and never asks for the tree view', async () => {
    const channel = createPushChannel();
    const hook = await mount(channel);
    await act(async () => channel.opened(['manifest-events', 'collections-events']));
    await settle();
    expect(gets('tree')).toBe(0);
    expect(hook.result.current.treeView).toBe(false);
    expect(hook.result.current.manifest).toEqual(whole('Alpha'));
    expect(hook.result.current.listing).toBe(hook.result.current.manifest);
  });

  it('does not read `wholeWanted`: the whole manifest is what is polled', async () => {
    const hook = await mount(createPushChannel(), false);
    expect(hook.result.current.manifest).toEqual(whole('Alpha'));
    expect(gets('whole')).toBe(1);
  });

  it('revalidates the whole manifest on an event that names another ETag', async () => {
    const channel = createPushChannel();
    const hook = await mount(channel);
    await act(async () => channel.opened(['manifest-events']));
    await settle();
    const before = gets('whole');
    served.whole = whole('Beta', 'r2');
    served.wholeEtag = '"m2"';
    await act(async () => channel.event('manifest', { etag: '"m2"' }));
    await settle();
    expect(gets('whole')).toBe(before + 1);
    expect(gets('tree')).toBe(0);
    expect(hook.result.current.listing?.screens[0]!.title).toBe('Beta');
  });
});

describe('with the capability', () => {
  it('switches the listing to the tree view once the hello announces it', async () => {
    const channel = createPushChannel();
    const hook = await mount(channel);
    expect(hook.result.current.treeView).toBe(false);
    await act(async () => channel.opened(PUSHING));
    await settle();
    expect(hook.result.current.treeView).toBe(true);
    expect(gets('tree')).toBe(1);
    expect(hook.result.current.listing).toEqual(listed('Alpha'));
  });

  it('asks for the tree view at once on a later load, and not for the whole manifest', async () => {
    const { hook } = await mountRemembered();
    expect(requests[0]).toEqual({ what: 'tree', ifNoneMatch: null });
    expect(gets('whole')).toBe(0);
    expect(hook.result.current.listing).toEqual(listed('Alpha'));
    expect(hook.result.current.manifest).toBeNull();
  });

  it('fetches the whole manifest when something wants it, and hands it out only while something does', async () => {
    const { hook } = await mountRemembered();
    hook.rerender({ wholeWanted: true });
    await settle();
    expect(gets('whole')).toBe(1);
    expect(hook.result.current.manifest).toEqual(whole('Alpha'));
    expect(hook.result.current.listing).toEqual(listed('Alpha'));

    hook.rerender({ wholeWanted: false });
    await settle();
    expect(hook.result.current.manifest).toBeNull();

    // Wanted again: the one held is revalidated, not downloaded again.
    hook.rerender({ wholeWanted: true });
    expect(hook.result.current.manifest).toEqual(whole('Alpha'));
    await settle();
    expect(gets('whole')).toBe(2);
    expect(requests.at(-1)).toEqual({ what: 'whole', ifNoneMatch: '"m1"' });
    expect(hook.result.current.manifest).toEqual(whole('Alpha'));
  });

  it('adopts a whole manifest that changed while nothing wanted it', async () => {
    const { hook } = await mountRemembered(true);
    hook.rerender({ wholeWanted: false });
    await settle();
    served.whole = whole('Alpha', 'r2');
    served.wholeEtag = '"m2"';
    hook.rerender({ wholeWanted: true });
    await settle();
    expect(requests.at(-1)).toEqual({ what: 'whole', ifNoneMatch: '"m1"' });
    expect(hook.result.current.manifest).toEqual(whole('Alpha', 'r2'));
  });

  it('downloads the whole manifest once on the load that first hears of the tree view', async () => {
    const channel = createPushChannel();
    const hook = await mount(channel, true);
    expect(requests).toEqual([{ what: 'whole', ifNoneMatch: null }]);
    await act(async () => channel.opened(PUSHING));
    await settle();
    expect(hook.result.current.treeView).toBe(true);
    // Every later request for it carries the ETag of the one held: the
    // manifest's own loop starts with it, so the body comes once.
    const forWhole = requests.filter((r) => r.what === 'whole');
    expect(forWhole.length).toBeGreaterThan(1);
    expect(forWhole.filter((r) => r.ifNoneMatch === null)).toHaveLength(1);
    expect(forWhole.slice(1).every((r) => r.ifNoneMatch === '"m1"')).toBe(true);
    expect(hook.result.current.manifest).toEqual(whole('Alpha'));
  });

  it('answers a manifest event with a conditional request for the tree view under its own ETag', async () => {
    const { hook, channel } = await mountRemembered();
    const before = hook.result.current.listing;
    requests = [];
    // A document changed: a new manifest ETag, the same titles.
    served.whole = whole('Alpha', 'r2');
    served.wholeEtag = '"m2"';
    await act(async () => channel.event('manifest', { etag: '"m2"' }));
    await settle();
    expect(requests).toEqual([{ what: 'tree', ifNoneMatch: '"t1"' }]);
    expect(hook.result.current.listing).toBe(before);
  });

  it('adopts a tree view the event’s request answers anew', async () => {
    const { hook, channel } = await mountRemembered();
    served.tree = tree('Beta');
    served.treeEtag = '"t2"';
    served.wholeEtag = '"m2"';
    await act(async () => channel.event('manifest', { etag: '"m2"' }));
    await settle();
    expect(hook.result.current.listing).toEqual(listed('Beta'));
    expect(gets('whole')).toBe(0);
  });

  it('asks once for an ETag named twice', async () => {
    const { channel } = await mountRemembered();
    requests = [];
    await act(async () => channel.event('manifest', { etag: '"m2"' }));
    await settle();
    await act(async () => channel.event('manifest', { etag: '"m2"' }));
    await settle();
    expect(gets('tree')).toBe(1);
  });

  it('revalidates both on an event while the whole manifest is wanted, each under its own ETag', async () => {
    const { hook, channel } = await mountRemembered(true);
    expect(hook.result.current.manifest).toEqual(whole('Alpha'));
    requests = [];
    served.whole = whole('Alpha', 'r2');
    served.wholeEtag = '"m2"';
    await act(async () => channel.event('manifest', { etag: '"m2"' }));
    await settle();
    expect(requests).toContainEqual({ what: 'tree', ifNoneMatch: '"t1"' });
    expect(requests).toContainEqual({ what: 'whole', ifNoneMatch: '"m1"' });
    expect(requests).toHaveLength(2);
    expect(hook.result.current.manifest).toEqual(whole('Alpha', 'r2'));
  });

  it('skips the whole manifest for an event that names the ETag it holds', async () => {
    const { channel } = await mountRemembered(true);
    requests = [];
    await act(async () => channel.event('manifest', { etag: '"m1"' }));
    await settle();
    expect(gets('whole')).toBe(0);
  });

  it('refetches the listing from the tree view', async () => {
    const { hook } = await mountRemembered();
    served.tree = tree('Gamma');
    served.treeEtag = '"t3"';
    requests = [];
    let fresh: unknown = null;
    await act(async () => {
      fresh = await hook.result.current.refetch();
    });
    expect(requests).toEqual([{ what: 'tree', ifNoneMatch: null }]);
    expect(fresh).toEqual(listed('Gamma'));
    expect(hook.result.current.listing).toEqual(listed('Gamma'));
  });
});

describe('a remembered tree view that no longer holds', () => {
  /** A load on which the tree view is remembered, with nothing polled yet. */
  async function remember() {
    const first = createPushChannel();
    const earlier = await mount(first);
    await act(async () => first.opened(PUSHING));
    await settle();
    earlier.unmount();
    requests = [];
  }

  it('does not download the whole manifest again after a server that ignores the view answered with it', async () => {
    await remember();
    served.view = 'ignored';
    const hook = await mount(createPushChannel());
    expect(hook.result.current.treeView).toBe(false);
    // The answer to the tree view request is the whole manifest: the loop
    // that takes over revalidates it.
    expect(requests).toEqual([
      { what: 'tree', ifNoneMatch: null },
      { what: 'whole', ifNoneMatch: '"m1"' },
    ]);
    expect(hook.result.current.manifest).toEqual(whole('Alpha'));
  });

  it('refetches from the whole manifest when the server turns out to reject the view', async () => {
    await remember();
    // The first poll has not answered yet when the refetch is asked for.
    const hook = renderHook(() => useWorkspaceManifest(BASE, { channel: createPushChannel() }));
    served.view = 'rejected';
    let fresh: unknown = null;
    await act(async () => {
      fresh = await hook.result.current.refetch();
    });
    expect(fresh).toEqual(whole('Alpha'));
    await settle();
    expect(hook.result.current.treeView).toBe(false);
    expect(hook.result.current.listing).toEqual(whole('Alpha'));
  });

  it('falls back to the whole manifest when the server rejects the view', async () => {
    const first = createPushChannel();
    const earlier = await mount(first);
    await act(async () => first.opened(PUSHING));
    await settle();
    earlier.unmount();

    served.view = 'rejected';
    requests = [];
    const hook = await mount(createPushChannel());
    expect(requests[0]!.what).toBe('tree');
    expect(hook.result.current.treeView).toBe(false);
    expect(hook.result.current.listing).toEqual(whole('Alpha'));
    expect(hook.result.current.manifest).toEqual(whole('Alpha'));

    // Forgotten: the next load asks for the whole manifest first.
    hook.unmount();
    requests = [];
    await mount(createPushChannel());
    expect(requests.map((r) => r.what)).toEqual(['whole']);
  });

  it('falls back when the server ignores the view and answers with the whole manifest', async () => {
    const first = createPushChannel();
    const earlier = await mount(first);
    await act(async () => first.opened(PUSHING));
    await settle();
    earlier.unmount();

    served.view = 'ignored';
    const hook = await mount(createPushChannel());
    expect(hook.result.current.treeView).toBe(false);
    expect(hook.result.current.manifest).toEqual(whole('Alpha'));
  });

  it('goes back to the whole manifest when a hello no longer announces the view', async () => {
    const { hook, channel } = await mountRemembered();
    await act(async () => channel.opened(['manifest-events']));
    await settle();
    expect(hook.result.current.treeView).toBe(false);
    expect(hook.result.current.manifest).toEqual(whole('Alpha'));
  });
});
