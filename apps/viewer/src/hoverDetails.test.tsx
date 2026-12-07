// The viewer's hover details setting: off until switched on, one stored value
// per mount and host scope, shared with other browser tabs, and handed to the
// runtime with its switch.

import { useContext } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { HoverDetailsContext } from '@slaclab/canopy-screen-runtime';
import {
  HOVER_DETAILS_NAME,
  HoverDetailsProvider,
  getHoverDetails,
  resetHoverDetailsStore,
  setHoverDetails,
} from './hoverDetails.js';
import { STORAGE_SCOPE_ATTRIBUTE, storageKey } from './storageScope.js';

/** A Storage stand-in (Node >= 25 shadows jsdom's localStorage with an unusable global). */
function memoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, String(value)),
    removeItem: (key: string) => void store.delete(key),
    clear: () => store.clear(),
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  };
}

let storage: Storage;
const KEY = () => storageKey(HOVER_DETAILS_NAME);

beforeEach(() => {
  storage = memoryStorage();
  vi.stubGlobal('localStorage', storage);
});

afterEach(() => {
  cleanup();
  resetHoverDetailsStore();
  document.documentElement.removeAttribute(STORAGE_SCOPE_ATTRIBUTE);
  vi.unstubAllGlobals();
});

/** What a screen below the provider is handed. */
function Probe() {
  const { shown, setShown } = useContext(HoverDetailsContext);
  return (
    <button type="button" onClick={() => setShown?.(!shown)}>
      {shown ? 'shown' : 'hidden'}
    </button>
  );
}

const renderProbe = () =>
  render(
    <HoverDetailsProvider>
      <Probe />
    </HoverDetailsProvider>
  );

describe('the stored setting', () => {
  it('is off until switched on, and off is no entry', () => {
    expect(getHoverDetails()).toBe(false);
    setHoverDetails(true);
    expect(getHoverDetails()).toBe(true);
    expect(storage.getItem(KEY())).toBe('1');
    setHoverDetails(false);
    expect(getHoverDetails()).toBe(false);
    expect(storage.getItem(KEY())).toBeNull();
  });

  it('reads anything but its own mark as off', () => {
    storage.setItem(KEY(), 'true');
    expect(getHoverDetails()).toBe(false);
  });

  it('is kept per host scope: one user’s choice is not the next one’s', () => {
    document.documentElement.setAttribute(STORAGE_SCOPE_ATTRIBUTE, 'alice');
    setHoverDetails(true);
    document.documentElement.setAttribute(STORAGE_SCOPE_ATTRIBUTE, 'bob');
    expect(getHoverDetails()).toBe(false);
    document.documentElement.setAttribute(STORAGE_SCOPE_ATTRIBUTE, 'alice');
    expect(getHoverDetails()).toBe(true);
  });

  it('still switches for this page view where storage refuses the write', () => {
    const blocked = () => {
      throw new Error('blocked');
    };
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked, removeItem: blocked });
    expect(getHoverDetails()).toBe(false);
    setHoverDetails(true);
    expect(getHoverDetails()).toBe(true);
    setHoverDetails(false);
    expect(getHoverDetails()).toBe(false);
  });

  it('falls back to off with no storage at all', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(getHoverDetails()).toBe(false);
  });
});

describe('HoverDetailsProvider', () => {
  it('hands screens the setting, off by default, with a switch that stores it', () => {
    renderProbe();
    const probe = screen.getByRole('button');
    expect(probe.textContent).toBe('hidden');
    act(() => probe.click());
    expect(probe.textContent).toBe('shown');
    expect(storage.getItem(KEY())).toBe('1');
    act(() => probe.click());
    expect(probe.textContent).toBe('hidden');
    expect(storage.getItem(KEY())).toBeNull();
  });

  it('starts from what an earlier visit stored', () => {
    storage.setItem(KEY(), '1');
    renderProbe();
    expect(screen.getByRole('button').textContent).toBe('shown');
  });

  it('follows a switch made in another browser tab', () => {
    renderProbe();
    storage.setItem(KEY(), '1');
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: KEY() }));
    });
    expect(screen.getByRole('button').textContent).toBe('shown');
    // A clear() of the whole area arrives with a null key.
    storage.clear();
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: null }));
    });
    expect(screen.getByRole('button').textContent).toBe('hidden');
  });

  it('ignores another record’s storage event', () => {
    renderProbe();
    storage.setItem(KEY(), '1');
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'canopy-viewer:zoom-mode:/' }));
    });
    expect(screen.getByRole('button').textContent).toBe('hidden');
  });
});
