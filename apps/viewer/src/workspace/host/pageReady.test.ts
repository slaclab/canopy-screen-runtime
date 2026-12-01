// pageReady: the page's first outcome goes to the host once, and only to a
// host that embeds the viewer (?embedded=true plus a parent, hostEmbed.ts).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Node 26 shadows jsdom's storages with undefined globals; hostEmbed reads
// sessionStorage. Install in-memory stores.
vi.hoisted(() => {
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

import { resetHostEmbeddedForTests } from './hostEmbed.js';
import { PAGE_READY_TYPE, reportPageReady, resetPageReadyForTests } from './pageReady.js';

const postMessage = vi.fn();
const FAKE_PARENT = { postMessage } as unknown as Window;

function reset(): void {
  resetHostEmbeddedForTests();
  resetPageReadyForTests();
  window.sessionStorage.clear();
}

beforeEach(() => {
  reset();
  postMessage.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
  reset();
});

function hostEmbed(): void {
  vi.spyOn(window, 'parent', 'get').mockReturnValue(FAKE_PARENT);
  window.history.replaceState(null, '', '/?embedded=true');
}

describe('reportPageReady', () => {
  it('posts the state to window.parent at location.origin', () => {
    hostEmbed();
    reportPageReady('ready');
    expect(PAGE_READY_TYPE).toBe('canopy-host-page-ready');
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith(
      { type: 'canopy-host-page-ready', state: 'ready' },
      window.location.origin
    );
  });

  it('posts a failure the same way', () => {
    hostEmbed();
    reportPageReady('failed');
    expect(postMessage).toHaveBeenCalledWith(
      { type: 'canopy-host-page-ready', state: 'failed' },
      window.location.origin
    );
  });

  it('reports the first outcome only', () => {
    hostEmbed();
    reportPageReady('failed');
    reportPageReady('ready');
    reportPageReady('failed');
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage.mock.calls[0]![0]).toEqual({ type: PAGE_READY_TYPE, state: 'failed' });
  });

  it('posts nothing with a parent but no embedded flag', () => {
    vi.spyOn(window, 'parent', 'get').mockReturnValue(FAKE_PARENT);
    reportPageReady('ready');
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('posts nothing standalone, even with the flag', () => {
    const own = vi.spyOn(window, 'postMessage');
    window.history.replaceState(null, '', '/?embedded=true');
    reportPageReady('ready');
    expect(postMessage).not.toHaveBeenCalled();
    expect(own).not.toHaveBeenCalled();
  });

  it('survives a parent that refuses the message', () => {
    hostEmbed();
    postMessage.mockImplementation(() => {
      throw new DOMException('refused', 'SecurityError');
    });
    expect(() => reportPageReady('ready')).not.toThrow();
  });
});
