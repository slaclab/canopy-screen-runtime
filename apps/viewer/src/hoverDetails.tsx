// The viewer's hover details setting: whether a hovered node of a screen
// shows its label chip (the runtime's HoverDetailsContext). On a dense screen
// the chips cover what lies under them, so they are off until asked for.
//
// ONE value for the viewer, in localStorage under
// storageKey('canopy-viewer:hover-details') (mount plus host scope,
// storageScope.ts): switching it on one screen switches it for every screen,
// every tile and every later visit. Off, the default, is no entry. Another
// browser tab's switch arrives through the `storage` event. A write the
// storage refuses (blocked, sandboxed, missing) is held in memory, so the
// switch still works for this page view.
//
// It is switched from the right-click menu of any screen (the runtime draws
// the entry in every menu it opens) and from the host header's ⋯ menu.

import { useMemo, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { HoverDetailsContext } from '@slaclab/canopy-screen-runtime';
import type { HoverDetails } from '@slaclab/canopy-screen-runtime';
import { browserStorage } from './screenList.js';
import { storageKey } from './storageScope.js';

/** The name of the hover details record (a storageKey name). */
export const HOVER_DETAILS_NAME = 'canopy-viewer:hover-details';

const listeners = new Set<() => void>();
/** Per key: the choice a refused write could not store. */
const unstored = new Map<string, boolean>();

function stored(key: string): boolean {
  try {
    return browserStorage()?.getItem(key) === '1';
  } catch {
    return false;
  }
}

/** Whether hover details show on this page: the stored choice, or one held after a refused write. */
export function getHoverDetails(): boolean {
  const key = storageKey(HOVER_DETAILS_NAME);
  return unstored.get(key) ?? stored(key);
}

/** Switches hover details, remembers the choice and tells every screen. */
export function setHoverDetails(shown: boolean): void {
  const key = storageKey(HOVER_DETAILS_NAME);
  try {
    const storage = browserStorage();
    if (shown) storage?.setItem(key, '1');
    else storage?.removeItem(key);
  } catch {
    // Not remembered; held below for this page view.
  }
  if (stored(key) === shown) unstored.delete(key);
  else unstored.set(key, shown);
  for (const listener of [...listeners]) listener();
}

function onStorage(event: StorageEvent): void {
  // A null key is a clear() of the whole storage area.
  if (event.key !== null && event.key !== storageKey(HOVER_DETAILS_NAME)) return;
  // What another tab stored is the choice now, over one held here.
  unstored.clear();
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0 && typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== 'undefined') {
      window.removeEventListener('storage', onStorage);
    }
  };
}

/** Whether hover details show, re-rendering on every change. */
export function useHoverDetailsShown(): boolean {
  return useSyncExternalStore(subscribe, getHoverDetails, () => false);
}

/** Hands the setting and its switch to every screen rendered below. */
export function HoverDetailsProvider({ children }: { children: ReactNode }) {
  const shown = useHoverDetailsShown();
  const value = useMemo<HoverDetails>(() => ({ shown, setShown: setHoverDetails }), [shown]);
  return <HoverDetailsContext.Provider value={value}>{children}</HoverDetailsContext.Provider>;
}

/** Test hook: forget every choice held after a refused write. */
export function resetHoverDetailsStore(): void {
  unstored.clear();
}
