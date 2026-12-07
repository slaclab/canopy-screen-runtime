// Hover details: whether a hovered node shows its label chip (`hoverLabel`,
// `hoverLabelLines`). On a dense screen the chips cover what lies under them,
// so a host may let its user switch them off.
//
// - The setting is the host's: it provides `HoverDetailsContext` around the
//   renderer. Without a provider labels show, and no menu offers a switch.
// - Only the label chip is switched. The highlight of a hovered node and of
//   its hover groups, the dimming and the outline are the same in both states.
// - A node carrying `props.hoverLabelAlways: true` shows its label whatever
//   the setting says: a label that is the only place its text or value
//   appears.
// - Where the host passes `setShown`, every right-click menu of a screen ends
//   with one entry that switches the setting, and a right click on a part of
//   the screen with no menu of its own opens a menu with that entry alone.
//   With Shift, or in a text field, the browser's own menu opens.

import { createContext, useContext, useMemo, useSyncExternalStore } from 'react';
import { PopupMenu } from './popupMenu.js';
import type { MenuAnchor, MenuItem } from './popupMenu.js';

/** The host's hover details setting. */
export interface HoverDetails {
  /** Whether a hovered node shows its label. */
  readonly shown: boolean;
  /** Switches the setting. Absent: the screen's menus offer no switch. */
  readonly setShown?: (shown: boolean) => void;
}

const LABELS_SHOW: HoverDetails = { shown: true };

export const HoverDetailsContext = createContext<HoverDetails>(LABELS_SHOW);

/** The label of the entry that switches the setting. */
export const HOVER_DETAILS_LABEL = 'Show hover details';

/** Whether `props` asks for its hover label whatever the setting says. */
export function hoverLabelAlways(props: Readonly<Record<string, unknown>>): boolean {
  return props.hoverLabelAlways === true;
}

/** Whether a hovered node with `props` shows its label under `details`. */
export function hoverLabelShows(
  details: HoverDetails,
  props: Readonly<Record<string, unknown>>
): boolean {
  return details.shown || hoverLabelAlways(props);
}

/** The menu entry that switches the setting; null where the host offers no switch. */
export function useHoverDetailsEntry(): (MenuItem & { readonly checked: boolean }) | null {
  const { shown, setShown } = useContext(HoverDetailsContext);
  return useMemo(
    () =>
      setShown === undefined
        ? null
        : { label: HOVER_DETAILS_LABEL, checked: shown, run: () => setShown(!shown) },
    [shown, setShown]
  );
}

/** Where a screen's own right-click menu is open, if it is. One per rendered top screen. */
export class ScreenMenuStore {
  private at: MenuAnchor | null = null;
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get = (): MenuAnchor | null => this.at;

  open(at: MenuAnchor): void {
    this.at = at;
    for (const listener of this.listeners) listener();
  }

  close = (): void => {
    if (this.at === null) return;
    this.at = null;
    for (const listener of this.listeners) listener();
  };
}

/** A field the browser's own menu belongs to (paste, spelling). */
export function isEditable(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.closest('input, textarea, select') !== null)
  );
}

/** The screen's own right-click menu: the hover details switch. */
export function ScreenMenu({ store }: { store: ScreenMenuStore }) {
  const at = useSyncExternalStore(store.subscribe, store.get, () => null);
  const entry = useHoverDetailsEntry();
  if (at === null || entry === null) return null;
  return <PopupMenu anchor={at} close={store.close} label="Screen" items={[entry]} />;
}
