// The workspace page against a server with the manifest's tree view: the
// Browse tree is drawn from the view alone, and the whole manifest is asked
// for only once a screen is about to open. ScreenPage is a stand-in.

import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '../test/memoryStorage.js';
import type { Manifest } from '../api.js';
import { EmbedThemeContext } from '../pages/EmbedPage.js';
import { resetScreenDocuments } from '../screenDocuments.js';
import { ZoomProvider } from '../ZoomContext.js';
import { treeViewStorageKey } from './useWorkspaceManifest.js';
import { WorkspacePage } from './WorkspacePage.js';

vi.mock('../pages/ScreenPage.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../pages/ScreenPage.js')>();
  return { ...actual, ScreenPage: () => createElement('div', { 'data-testid': 'screen-probe' }) };
});

const BASE = 'https://host/screens';
const WHOLE_URL = `${BASE}/manifest.json`;
const TREE_URL = `${BASE}/manifest.json?view=tree`;

const MANIFEST: Manifest = {
  screens: ['knob', 'magnet'].map((id) => ({
    id,
    kind: 'ir',
    title: id === 'knob' ? 'Knob' : 'Magnet',
    category: 'library',
    path: `library/screens/${id}.screen.json`,
    rev: `${id}-1`,
  })),
};
const TREE = {
  screens: MANIFEST.screens.map(({ id, category, title }) => ({ id, category, title })),
};

let requests: string[];
/** The requests that carried a validator. */
let validated: string[];
const conditionalGets = (url: string) => validated.filter((r) => r === url).length;
const gets = (url: string) => requests.filter((r) => r === url).length;
const documents = () => requests.filter((url) => url.endsWith('.screen.json'));

beforeEach(() => {
  resetScreenDocuments();
  requests = [];
  validated = [];
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requests.push(url);
      const body = url === TREE_URL ? TREE : url === WHOLE_URL ? MANIFEST : {};
      const etag = url === TREE_URL ? '"t1"' : '"m1"';
      if (new Headers(init?.headers).get('If-None-Match') === etag) {
        validated.push(url);
        return new Response(null, { status: 304, headers: { ETag: etag } });
      }
      return new Response(JSON.stringify(body), { status: 200, headers: { ETag: etag } });
    })
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const store of [globalThis.sessionStorage, globalThis.localStorage]) {
    try {
      store?.clear();
    } catch {
      // Storage unavailable.
    }
  }
});

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function row(title: string): HTMLElement {
  const label = screen
    .getAllByText(title)
    .find((el) => el.closest('.screen-tree') !== null && el.closest('.nav-tree__row') !== null);
  if (!label) throw new Error(`no tree row for ${title}`);
  return label.closest('.nav-tree__row') as HTMLElement;
}

async function renderWorkspace(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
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

describe('WorkspacePage on a server that served the tree view last time', () => {
  beforeEach(() => {
    localStorage.setItem(treeViewStorageKey(BASE), '1');
  });

  it('draws the tree from the tree view without fetching the whole manifest', async () => {
    await renderWorkspace('/embed');
    expect(row('Knob')).toBeTruthy();
    expect(row('Magnet')).toBeTruthy();
    expect(gets(TREE_URL)).toBe(1);
    expect(gets(WHOLE_URL)).toBe(0);
  });

  it('names an open tab from the tree view, and fetches the whole manifest once for it', async () => {
    await renderWorkspace('/embed/library/knob');
    expect(screen.getByRole('tab', { name: /Knob/ })).toBeTruthy();
    expect(screen.queryByText(/is not in the manifest/)).toBeNull();
    expect(gets(TREE_URL)).toBe(1);
    expect(gets(WHOLE_URL)).toBe(1);
  });

  it('asks for the pressed screen’s document at once, and for the whole manifest beside it', async () => {
    await renderWorkspace('/embed');
    expect(gets(WHOLE_URL)).toBe(0);

    // The press: both requests are out before either has answered.
    fireEvent.mouseDown(row('Magnet'), { button: 0 });
    await act(async () => {});
    expect(documents()).toEqual([`${BASE}/library/screens/magnet.screen.json`]);
    expect(gets(WHOLE_URL)).toBe(1);

    // The click opens the tab: nothing is asked for a second time.
    fireEvent.click(row('Magnet'));
    await settle();
    expect(gets(WHOLE_URL)).toBe(1);
    expect(documents()).toHaveLength(1);
  });

  it('asks for the document on a press and click that land before any answer', async () => {
    await renderWorkspace('/embed');
    fireEvent.mouseDown(row('Magnet'), { button: 0 });
    fireEvent.click(row('Magnet'));
    await settle();
    expect(documents()).toEqual([`${BASE}/library/screens/magnet.screen.json`]);
    expect(gets(WHOLE_URL)).toBe(1);
  });

  it('revalidates the whole manifest it holds when a screen opens after the last one closed', async () => {
    await renderWorkspace('/embed/library/knob');
    expect(gets(WHOLE_URL)).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: /^Close/ }));
    await settle();
    fireEvent.click(row('Magnet'));
    await settle();
    expect(conditionalGets(WHOLE_URL)).toBe(gets(WHOLE_URL) - 1);
  });
});

describe('WorkspacePage on a server never seen to serve the tree view', () => {
  it('fetches the whole manifest and never the tree view', async () => {
    await renderWorkspace('/embed');
    expect(row('Knob')).toBeTruthy();
    expect(gets(WHOLE_URL)).toBe(1);
    expect(gets(TREE_URL)).toBe(0);
  });
});
