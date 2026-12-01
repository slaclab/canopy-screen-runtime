// ScreenPage's loading bar: on the pane from the moment a screen is asked for
// until the screen-ready signal (document rendered, embeds resolved), with
// "Loading screen…" always there for a screen reader and drawn only when the
// load lasts. A load error ends the bar; a draft's live reload draws none.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { LocalPVService, MockPVService } from '@slaclab/canopy-client';
import { registerBuiltinWidgets } from '@slaclab/canopy-screen-widgets';
import '../test/memoryStorage.js';
import type { Manifest } from '../api.js';
import { LOADING_TEXT_DELAY_MS } from '../LoadingBar.js';
import type { ScreenTarget } from '../screenActions/types.js';
import { resetScreenDocuments } from '../screenDocuments.js';
import { ServicesContext } from '../services.js';
import type { ViewerServices } from '../services.js';
import { SharedManifestContext } from '../useManifestPoll.js';
import { EMBED_QUIET_MS, ScreenPage } from './ScreenPage.js';

const BASE = 'http://host/drafts';
const PATH = 'screens/panel.screen.json';
const QUIET = 'viewer-loading-status__label--quiet';

function manifest(rev: string): Manifest {
  return {
    screens: [{ id: 'panel', kind: 'ir', title: 'Panel', category: 'drafts', path: PATH, rev }],
  };
}

const LABEL = (text: string) => ({
  id: 'label',
  type: 'text-label',
  props: { text },
  geometry: { x: 0, y: 0, width: 200, height: 20 },
});
const EMBED = {
  id: 'embed',
  type: 'embedded-display',
  props: { file: 'child.screen.json' },
  geometry: { x: 0, y: 0, width: 200, height: 50 },
};

function doc(id: string, root: Record<string, unknown>) {
  return {
    schemaVersion: '1.1',
    kind: 'screen',
    id,
    metadata: { title: id, source: { type: 'hand-authored' }, size: { width: 200, height: 50 } },
    macros: [],
    root,
  };
}

/** A request held back until it is released. */
interface Held {
  release: (response: Response) => void;
}
/** The held requests for the panel's document and for its embed, in order. */
let panels: Held[];
let children: Held[];

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const missing = () => new Response('{}', { status: 404, statusText: 'Not Found' });

let services: ViewerServices;

beforeAll(() => registerBuiltinWidgets());

beforeEach(() => {
  resetScreenDocuments();
  panels = [];
  children = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input).split('?')[0]!;
      const queue = url.endsWith(`/${PATH}`)
        ? panels
        : url.endsWith('/child.screen.json')
          ? children
          : null;
      if (queue === null) return Promise.resolve(missing());
      return new Promise<Response>((release) => queue.push({ release }));
    })
  );
  const pv = new MockPVService();
  pv.connect();
  const locals = new LocalPVService();
  locals.connect();
  services = { pv, formulas: null, locals, screenScope: () => ({ pv, formulas: null, locals }) };
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  services.pv.disconnect();
  vi.unstubAllGlobals();
});

interface Probe {
  onReady: Mock<() => void>;
  /** The open screen, as last reported. */
  target: { current: ScreenTarget | null };
  onScreen: (target: ScreenTarget | null) => void;
}

function probe(): Probe {
  const target: Probe['target'] = { current: null };
  return { onReady: vi.fn<() => void>(), target, onScreen: (next) => void (target.current = next) };
}

function page(rev: string, { onReady, onScreen }: Probe) {
  return (
    <ServicesContext.Provider value={services}>
      <SharedManifestContext.Provider value={{ base: BASE, manifest: manifest(rev) }}>
        <MemoryRouter>
          <ScreenPage
            screensBaseUrl={BASE}
            chrome={false}
            category="drafts"
            id="panel"
            onReady={onReady}
            onScreen={onScreen}
          />
        </MemoryRouter>
      </SharedManifestContext.Provider>
    </ServicesContext.Provider>
  );
}

const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
const bar = () => screen.queryByTestId('loading-bar');
const label = () => screen.queryByText('Loading screen…');
const drawn = () => label() !== null && !label()!.classList.contains(QUIET);

async function answerPanel(index: number, response: Response): Promise<void> {
  await vi.waitFor(() => expect(panels.length).toBeGreaterThan(index));
  await act(async () => panels[index]!.release(response));
}

describe('ScreenPage loading bar', () => {
  it('runs on the pane, above the content, until the screen has settled', async () => {
    // The screen settles on a timer (EMBED_QUIET_MS after it has rendered).
    // The timers are held, so "rendered, not yet settled" is a state this
    // test stops in, not an interval it has to be quick enough to catch.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const p = probe();
    const view = render(page('r1', p));
    const region = screen.getByRole('status');
    expect(region.contains(bar())).toBe(true);
    expect(region.contains(label())).toBe(true);
    // On the pane's top edge: a child of the page column, before <main>.
    const column = view.container.querySelector('.viewer-page')!;
    expect(region.parentElement).toBe(column);
    expect(region.nextElementSibling).toBe(column.querySelector('main'));

    await answerPanel(0, json(doc('panel', LABEL('first'))));
    // Each check moves the held clock on by its interval: less than the quiet
    // time, so the screen cannot settle while this waits for it to render.
    await vi.waitFor(() => expect(screen.getByText('first')).toBeTruthy(), {
      interval: EMBED_QUIET_MS / 5,
    });
    // Rendered, not yet settled: the bar is still up.
    expect(p.onReady).not.toHaveBeenCalled();
    expect(bar()).not.toBeNull();

    // The quiet time passes.
    await act(async () => void vi.advanceTimersByTime(EMBED_QUIET_MS));
    expect(p.onReady).toHaveBeenCalledTimes(1);
    expect(bar()).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText('first')).toBeTruthy();
  });

  it('stays up while an embed is still loading and ends with the ready signal', async () => {
    const p = probe();
    render(page('r1', p));
    await answerPanel(0, json(doc('panel', EMBED)));
    await vi.waitFor(() => expect(children).toHaveLength(1));
    await wait(EMBED_QUIET_MS * 4);
    expect(p.onReady).not.toHaveBeenCalled();
    expect(bar()).not.toBeNull();
    // The screen is drawn under it: the text stays for screen readers only.
    expect(drawn()).toBe(false);

    await act(async () => children[0]!.release(json(doc('child', LABEL('inner')))));
    await vi.waitFor(() => expect(p.onReady).toHaveBeenCalledTimes(1));
    expect(bar()).toBeNull();
  });

  it('draws "Loading screen…" only when the load lasts longer than the delay', async () => {
    const p = probe();
    render(page('r1', p));
    expect(label()).not.toBeNull();
    expect(drawn()).toBe(false);
    await wait(LOADING_TEXT_DELAY_MS / 2);
    expect(drawn()).toBe(false);
    await wait(LOADING_TEXT_DELAY_MS / 2 + 50);
    expect(drawn()).toBe(true);
    expect(bar()).not.toBeNull();

    await answerPanel(0, json(doc('panel', LABEL('first'))));
    await vi.waitFor(() => expect(p.onReady).toHaveBeenCalledTimes(1));
    expect(label()).toBeNull();
  });

  it('never draws the text for a load that is over before the delay', async () => {
    const p = probe();
    render(page('r1', p));
    await answerPanel(0, json(doc('panel', LABEL('first'))));
    await vi.waitFor(() => expect(p.onReady).toHaveBeenCalledTimes(1));
    await wait(LOADING_TEXT_DELAY_MS + 50);
    expect(label()).toBeNull();
    expect(bar()).toBeNull();
  });

  it('ends at once on a load error and shows the error', async () => {
    const p = probe();
    render(page('r1', p));
    expect(bar()).not.toBeNull();
    await answerPanel(0, missing());
    expect(await screen.findByText('Could not load the screen')).toBeTruthy();
    expect(bar()).toBeNull();
    expect(label()).toBeNull();
  });

  it('runs again over the drawn screen during a reload, without the text', async () => {
    const p = probe();
    render(page('r1', p));
    await answerPanel(0, json(doc('panel', LABEL('first'))));
    await vi.waitFor(() => expect(p.onReady).toHaveBeenCalledTimes(1));
    expect(bar()).toBeNull();

    act(() => p.target.current!.reload!());
    expect(bar()).not.toBeNull();
    expect(screen.getByText('first')).toBeTruthy();
    await wait(LOADING_TEXT_DELAY_MS + 50);
    expect(drawn()).toBe(false);

    await answerPanel(1, json(doc('panel', LABEL('second'))));
    expect(await screen.findByText('second')).toBeTruthy();
    await vi.waitFor(() => expect(p.onReady).toHaveBeenCalledTimes(2));
    expect(bar()).toBeNull();
  });

  it('draws no bar for a live reload of a draft', async () => {
    const p = probe();
    const view = render(page('r1', p));
    await answerPanel(0, json(doc('panel', LABEL('first'))));
    await vi.waitFor(() => expect(p.onReady).toHaveBeenCalledTimes(1));

    view.rerender(page('r2', p));
    await vi.waitFor(() => expect(panels).toHaveLength(2));
    expect(bar()).toBeNull();
    await act(async () => panels[1]!.release(json(doc('panel', LABEL('second')))));
    expect(await screen.findByText('second')).toBeTruthy();
    expect(bar()).toBeNull();
    await vi.waitFor(() => expect(p.onReady).toHaveBeenCalledTimes(2));
    expect(bar()).toBeNull();
  });
});
