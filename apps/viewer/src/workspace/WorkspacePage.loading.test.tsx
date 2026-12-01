// The workspace page while its listing loads: the tree shows the loading bar
// and "Loading screens" until the first listing is adopted, an error when
// that first load fails, and neither during any later revalidation. A host
// that embeds the page is told its first outcome, once. ScreenPage is a
// stand-in.

import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Manifest } from '../api.js';
import { EmbedThemeContext } from '../pages/EmbedPage.js';
import { resetScreenDocuments } from '../screenDocuments.js';
import { ZoomProvider } from '../ZoomContext.js';
import { resetHostBridgeForTests } from './host/hostBridge.js';
import { resetHostEmbeddedForTests } from './host/hostEmbed.js';
import { PAGE_READY_TYPE, resetPageReadyForTests } from './host/pageReady.js';
import { LISTING_FAILED_TEXT, LOADING_SCREENS_TEXT } from './ScreenTree.js';
import { WorkspacePage } from './WorkspacePage.js';

vi.hoisted(() => {
  // Node 26's unusable global localStorage/sessionStorage shadow jsdom's.
  const memory = (): Storage => {
    const data = new Map<string, string>();
    return {
      get length() {
        return data.size;
      },
      clear: () => data.clear(),
      getItem: (key) => data.get(key) ?? null,
      key: (index) => [...data.keys()][index] ?? null,
      removeItem: (key) => void data.delete(key),
      setItem: (key, value) => void data.set(key, String(value)),
    };
  };
  const g = globalThis as { localStorage?: Storage; sessionStorage?: Storage };
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    if (typeof g[name]?.getItem === 'function') continue;
    Object.defineProperty(globalThis, name, { configurable: true, value: memory() });
  }
});

vi.mock('../pages/ScreenPage.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../pages/ScreenPage.js')>();
  return { ...actual, ScreenPage: () => createElement('div', { 'data-testid': 'screen-probe' }) };
});

const BASE = 'https://host/screens';
const EMPTY_TEXT = 'No screens to show.';

const MANIFEST: Manifest = {
  screens: [
    {
      id: 'knob',
      kind: 'ir',
      title: 'Knob',
      category: 'bts',
      path: 'library/screens/knob.screen.json',
    },
  ],
};

/** How each manifest request is answered, in order; the last one repeats. */
let answers: (() => Promise<Response>)[];
let manifestRequests: number;

const ok = (body: unknown, etag = '"m1"') =>
  Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { ETag: etag } }));
const down = () => Promise.reject(new TypeError('Failed to fetch'));
/** An answer held back until `release` is called. */
function held(): { answer: () => Promise<Response>; release: (response: Response) => void } {
  let release!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => (release = resolve));
  return { answer: () => pending, release };
}

const parentPost = vi.fn();
const FAKE_PARENT = { postMessage: parentPost } as unknown as Window;

/** Make the page host-embedded: a parent window and `?embedded=true`. */
function hostEmbed(): void {
  vi.spyOn(window, 'parent', 'get').mockReturnValue(FAKE_PARENT);
  window.history.replaceState(null, '', '/?embedded=true');
}

function resetPage(): void {
  resetHostEmbeddedForTests();
  resetHostBridgeForTests();
  resetPageReadyForTests();
  for (const store of [globalThis.sessionStorage, globalThis.localStorage]) store.clear();
}

beforeEach(() => {
  resetPage();
  resetScreenDocuments();
  parentPost.mockReset();
  answers = [() => ok(MANIFEST)];
  manifestRequests = 0;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      if (!String(input).startsWith(`${BASE}/manifest.json`)) {
        return Promise.resolve(new Response('{}', { status: 404, statusText: 'Not Found' }));
      }
      const answer = answers[Math.min(manifestRequests, answers.length - 1)]!;
      manifestRequests += 1;
      return answer();
    })
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
  resetPage();
});

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

/** The eager manifest loop polls again when the window gains focus. */
async function revalidate(): Promise<void> {
  const before = manifestRequests;
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
  expect(manifestRequests).toBe(before + 1);
}

async function renderWorkspace() {
  render(
    <MemoryRouter initialEntries={['/embed']}>
      <ZoomProvider>
        <EmbedThemeContext.Provider
          value={{ mode: 'dark', id: 'dark', anchorRef: { current: null } }}
        >
          <WorkspacePage screensBaseUrl={BASE} config={{}} />
        </EmbedThemeContext.Provider>
      </ZoomProvider>
    </MemoryRouter>
  );
  await settle();
}

const tree = () => screen.getByRole('navigation', { name: 'Screens' });
const treeBar = () => tree().querySelector('[data-testid="loading-bar"]');
const treeText = (text: string) =>
  Array.from(tree().querySelectorAll('p, span')).some((el) => el.textContent === text);
const pageReady = () =>
  parentPost.mock.calls
    .map(([data]) => data as { type?: string; state?: string })
    .filter((data) => data.type === PAGE_READY_TYPE);

describe('WorkspacePage while the listing loads', () => {
  it('shows the bar and "Loading screens", not an empty library, until the listing arrives', async () => {
    const first = held();
    answers = [first.answer];
    await renderWorkspace();
    expect(treeBar()).not.toBeNull();
    expect(treeText(LOADING_SCREENS_TEXT)).toBe(true);
    expect(treeText(EMPTY_TEXT)).toBe(false);

    await act(async () => first.release(await ok(MANIFEST)));
    await settle();
    expect(treeBar()).toBeNull();
    expect(treeText(LOADING_SCREENS_TEXT)).toBe(false);
    expect(tree().textContent).toContain('Knob');
  });

  it('says a loaded library without screens is empty', async () => {
    answers = [() => ok({ screens: [] })];
    await renderWorkspace();
    expect(treeText(EMPTY_TEXT)).toBe(true);
    expect(treeBar()).toBeNull();
    expect(treeText(LOADING_SCREENS_TEXT)).toBe(false);
  });

  it('says the first load failed, keeps trying, and draws the tree when it answers', async () => {
    answers = [down, () => ok(MANIFEST)];
    await renderWorkspace();
    expect(treeText(LISTING_FAILED_TEXT)).toBe(true);
    expect(treeBar()).toBeNull();
    expect(treeText(EMPTY_TEXT)).toBe(false);

    await revalidate();
    await settle();
    expect(treeText(LISTING_FAILED_TEXT)).toBe(false);
    expect(tree().textContent).toContain('Knob');
  });

  it('shows no bar and keeps the tree while a revalidation is in flight, or fails', async () => {
    const second = held();
    answers = [() => ok(MANIFEST), second.answer, down];
    await renderWorkspace();
    const row = tree().querySelector('.nav-tree__row');
    expect(row).not.toBeNull();

    // In flight.
    await revalidate();
    expect(treeBar()).toBeNull();
    expect(treeText(LOADING_SCREENS_TEXT)).toBe(false);
    expect(tree().querySelector('.nav-tree__row')).toBe(row);

    // Answered with a changed listing: adopted without a loading state.
    const more = {
      screens: [...MANIFEST.screens, { ...MANIFEST.screens[0]!, id: 'magnet', title: 'Magnet' }],
    };
    await act(async () => second.release(await ok(more, '"m2"')));
    await settle();
    expect(tree().textContent).toContain('Magnet');
    expect(treeBar()).toBeNull();

    // A failed one changes nothing.
    await revalidate();
    await settle();
    expect(treeBar()).toBeNull();
    expect(treeText(LISTING_FAILED_TEXT)).toBe(false);
    expect(tree().textContent).toContain('Magnet');
  });
});

describe('WorkspacePage page-ready report', () => {
  it('tells the host "ready" once the first listing is adopted, and only once', async () => {
    hostEmbed();
    const first = held();
    answers = [first.answer, () => ok({ screens: [] }, '"m2"'), down];
    await renderWorkspace();
    expect(pageReady()).toEqual([]);

    await act(async () => first.release(await ok(MANIFEST)));
    await settle();
    expect(pageReady()).toEqual([{ type: PAGE_READY_TYPE, state: 'ready' }]);
    const call = parentPost.mock.calls.find(([data]) => data.type === PAGE_READY_TYPE)!;
    expect(call[1]).toBe(window.location.origin);

    // A changed listing and a failed poll report nothing more.
    await revalidate();
    await settle();
    await revalidate();
    await settle();
    expect(pageReady()).toHaveLength(1);
  });

  it('tells the host "ready" for a library without screens', async () => {
    hostEmbed();
    answers = [() => ok({ screens: [] })];
    await renderWorkspace();
    expect(pageReady()).toEqual([{ type: PAGE_READY_TYPE, state: 'ready' }]);
  });

  it('tells the host "failed" when the first load fails, and nothing when it later answers', async () => {
    hostEmbed();
    answers = [down, () => ok(MANIFEST)];
    await renderWorkspace();
    expect(pageReady()).toEqual([{ type: PAGE_READY_TYPE, state: 'failed' }]);

    await revalidate();
    await settle();
    expect(tree().textContent).toContain('Knob');
    expect(pageReady()).toHaveLength(1);
  });

  it('posts nothing when the page is not embedded', async () => {
    // A parent but no flag: framed by something else.
    vi.spyOn(window, 'parent', 'get').mockReturnValue(FAKE_PARENT);
    await renderWorkspace();
    expect(tree().textContent).toContain('Knob');
    expect(pageReady()).toEqual([]);
  });

  it('posts nothing standalone', async () => {
    const own = vi.spyOn(window, 'postMessage');
    await renderWorkspace();
    expect(tree().textContent).toContain('Knob');
    expect(own.mock.calls.filter(([data]) => data?.type === PAGE_READY_TYPE)).toEqual([]);
    expect(pageReady()).toEqual([]);
  });
});
