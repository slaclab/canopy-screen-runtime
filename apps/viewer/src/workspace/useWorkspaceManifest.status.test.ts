// useWorkspaceManifest's `status`: where the listing's first load stands.
// 'loading' until an answer is adopted, 'failed' once a poll has failed with
// none adopted, and 'ready' for good from the first adopted answer on.

import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../test/memoryStorage.js';
import type { Manifest } from '../api.js';
import { createPushChannel } from '../pushChannel.js';
import { resetScreenDocuments } from '../screenDocuments.js';
import { treeViewStorageKey, useWorkspaceManifest } from './useWorkspaceManifest.js';

const BASE = 'http://h/drafts';
const MANIFEST: Manifest = {
  screens: [{ id: 'a', kind: 'ir', title: 'A', category: 'drafts', path: 'screens/a' }],
};

/** What the next requests are answered with. */
let answer: () => Promise<Response>;
let fetchMock: ReturnType<typeof vi.fn>;

const ok = (body: unknown = MANIFEST) =>
  Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { ETag: '"m1"' } }));
const down = () => Promise.reject(new TypeError('Failed to fetch'));

beforeEach(() => {
  resetScreenDocuments();
  answer = ok;
  fetchMock = vi.fn(() => answer());
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const flush = () => act(async () => {});
/** The eager loop polls again when the window gains focus. */
async function pollAgain(): Promise<void> {
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
  await flush();
}

describe('useWorkspaceManifest status', () => {
  it('is loading until the first answer, then ready', async () => {
    let release!: (response: Response) => void;
    answer = () => new Promise<Response>((resolve) => (release = resolve));
    const hook = renderHook(() => useWorkspaceManifest(BASE));
    await flush();
    expect(hook.result.current.status).toBe('loading');
    expect(hook.result.current.listing).toBeNull();

    await act(async () => release(await ok()));
    expect(hook.result.current.status).toBe('ready');
    expect(hook.result.current.listing).toEqual(MANIFEST);
  });

  it('is ready for a library without screens', async () => {
    answer = () => ok({ screens: [] });
    const hook = renderHook(() => useWorkspaceManifest(BASE));
    await flush();
    expect(hook.result.current.status).toBe('ready');
    expect(hook.result.current.listing?.screens).toEqual([]);
  });

  it('is failed when the first load fails, and ready once a later poll answers', async () => {
    answer = down;
    const hook = renderHook(() => useWorkspaceManifest(BASE));
    await flush();
    expect(hook.result.current.status).toBe('failed');
    expect(hook.result.current.listing).toBeNull();

    // Still failing: the loop keeps trying and the status stays.
    await pollAgain();
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(hook.result.current.status).toBe('failed');

    answer = ok;
    await pollAgain();
    expect(hook.result.current.status).toBe('ready');
    expect(hook.result.current.listing).toEqual(MANIFEST);
  });

  it('is failed for a server error and for a manifest without screens[]', async () => {
    answer = () => Promise.resolve(new Response('{}', { status: 500, statusText: 'Down' }));
    const broken = renderHook(() => useWorkspaceManifest(BASE));
    await flush();
    expect(broken.result.current.status).toBe('failed');
    broken.unmount();

    resetScreenDocuments();
    answer = () => ok({});
    const malformed = renderHook(() => useWorkspaceManifest(BASE));
    await flush();
    expect(malformed.result.current.status).toBe('failed');
  });

  it('stays ready, with the same listing, when a later poll fails', async () => {
    const hook = renderHook(() => useWorkspaceManifest(BASE));
    await flush();
    const first = hook.result.current.listing;
    expect(hook.result.current.status).toBe('ready');

    answer = down;
    await pollAgain();
    expect(hook.result.current.status).toBe('ready');
    expect(hook.result.current.listing).toBe(first);
  });

  it('keeps loading, not failed, while a remembered tree view turns out not to be served', async () => {
    localStorage.setItem(treeViewStorageKey(BASE), '1');
    let release!: (response: Response) => void;
    fetchMock.mockImplementation((url: string) =>
      String(url).includes('view=tree')
        ? Promise.resolve(new Response('', { status: 404, statusText: 'Not Found' }))
        : new Promise<Response>((resolve) => (release = resolve))
    );
    const hook = renderHook(() => useWorkspaceManifest(BASE));
    await flush();
    await flush();
    expect(hook.result.current.status).toBe('loading');

    await act(async () => release(await ok()));
    expect(hook.result.current.status).toBe('ready');
  });

  it('starts a base that once failed and then loaded as loading again, not as failed', async () => {
    const OTHER = 'http://h/other';
    answer = down;
    const seen: string[] = [];
    const hook = renderHook(
      ({ base }: { base: string }) => {
        const manifest = useWorkspaceManifest(base);
        seen.push(`${base === BASE ? 'first' : 'other'}:${manifest.status}`);
        return manifest;
      },
      { initialProps: { base: BASE } }
    );
    await flush();
    expect(hook.result.current.status).toBe('failed');
    answer = ok;
    await pollAgain();
    expect(hook.result.current.status).toBe('ready');

    hook.rerender({ base: OTHER });
    await flush();
    expect(hook.result.current.status).toBe('ready');

    // Back at the first base: its listing is no longer held and is asked for anew.
    let release!: (response: Response) => void;
    answer = () => new Promise<Response>((resolve) => (release = resolve));
    const from = seen.length;
    hook.rerender({ base: BASE });
    await flush();
    expect(hook.result.current.status).toBe('loading');
    expect(seen.slice(from)).not.toContain('first:failed');

    await act(async () => release(await ok()));
    expect(hook.result.current.status).toBe('ready');
  });

  it('stays ready in every render while the listing moves to another poller and back', async () => {
    const TREE = { screens: [{ id: 'a', category: 'drafts', title: 'A' }] };
    let treeDown = false;
    fetchMock.mockImplementation((url: string) => {
      if (!String(url).includes('view=tree')) return ok();
      if (treeDown) return down();
      return Promise.resolve(
        new Response(JSON.stringify(TREE), { status: 200, headers: { ETag: '"t1"' } })
      );
    });
    const channel = createPushChannel();
    const seen: string[] = [];
    const hook = renderHook(() => {
      const manifest = useWorkspaceManifest(BASE, { channel });
      seen.push(manifest.status);
      return manifest;
    });
    await flush();
    expect(hook.result.current.status).toBe('ready');
    const from = seen.length;

    // The server announces the tree view: the listing's loop starts over on it.
    await act(async () => channel.opened(['manifest-events', 'manifest-tree-view']));
    await flush();
    await flush();
    expect(hook.result.current.treeView).toBe(true);

    // And takes it back: the loop starts over on the whole manifest, held already.
    await act(async () => channel.opened(['manifest-events']));
    await flush();
    await flush();
    expect(hook.result.current.treeView).toBe(false);

    // Once more, to a tree view that cannot be read.
    treeDown = true;
    await act(async () => channel.opened(['manifest-events', 'manifest-tree-view']));
    await flush();
    await flush();
    expect(hook.result.current.treeView).toBe(true);

    expect(seen.length).toBeGreaterThan(from);
    expect(new Set(seen.slice(from))).toEqual(new Set(['ready']));
    expect(hook.result.current.listing).not.toBeNull();
  });
});
