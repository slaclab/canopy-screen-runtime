// The host theme's series colours, as the viewer hands them to a Trace frame.
//
// The host contract's series names (--canopy-series-1 … --canopy-series-6, which
// canopy-shell's host-contract.css maps from what a host sets) are the colours a chart
// gives its curves, in order. While the document is hosted (data-canopy-host on
// <html>), hostSeries reads each one where the frame sits and resolves it to a
// computed rgb()/rgba() colour; a slot that is empty, not a colour, or does not
// resolve to rgb()/rgba() is skipped. Standalone it reads nothing, so Trace keeps
// its own palette.
//
// Trace's `series` takes one list per mode. The contract resolves the names under
// the current theme only, so both lists are that theme's colours; every theme
// change sends them again.

/** How many series names the host contract has. */
export const SERIES_SLOTS = 6;

/** The `series` of canopy:trace-theme: one colour per curve slot, for light and for dark. */
export interface TraceSeries {
  light: string[];
  dark: string[];
}

const RGB = /^rgba?\([\d\s.,%]+\)$/;

function hosted(doc: Document): boolean {
  return doc.documentElement.dataset.canopyHost !== undefined;
}

/**
 * The resolved colours of the series names in effect at `el`, in slot order, unset
 * or unusable slots left out; empty when the document is not hosted.
 */
export function hostSeries(el: Element | null): string[] {
  const at = el?.parentElement;
  const view = at?.ownerDocument.defaultView;
  if (!at || !view || !hosted(at.ownerDocument)) return [];
  const style = view.getComputedStyle(at);
  const probe = at.ownerDocument.createElement('span');
  probe.hidden = true;
  at.appendChild(probe);
  try {
    const colours: string[] = [];
    for (let n = 1; n <= SERIES_SLOTS; n++) {
      const raw = style.getPropertyValue(`--canopy-series-${n}`).trim();
      if (raw === '' || !view.CSS?.supports?.('color', raw)) continue;
      probe.style.color = raw;
      const colour = view.getComputedStyle(probe).color;
      if (RGB.test(colour)) colours.push(colour);
    }
    return colours;
  } finally {
    probe.remove();
  }
}

/** The `series` to send for `colours`, or undefined when there is none. */
export function traceSeries(colours: readonly string[]): TraceSeries | undefined {
  return colours.length > 0 ? { light: [...colours], dark: [...colours] } : undefined;
}
