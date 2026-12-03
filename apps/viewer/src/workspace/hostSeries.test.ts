// hostSeries reads the host contract's series names where a frame sits. jsdom
// resolves no custom property and has no CSS.supports, so both are stubbed:
// the frame's parent declares the names, and a probe's computed colour is
// its inline colour.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SERIES_SLOTS, hostSeries, traceSeries } from './hostSeries.js';

const RED = 'rgb(160, 16, 32)';
const GREEN = 'rgb(16, 160, 32)';
const BLUE = 'rgba(16, 32, 160, 0.5)';

/** Stub the cascade: `names` on `at`, every other element's colour its inline one. */
function stubSeries(at: Element, names: Record<string, string>) {
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
    if (el === at) {
      return {
        getPropertyValue: (name: string) => names[name] ?? '',
      } as unknown as CSSStyleDeclaration;
    }
    if (el instanceof HTMLSpanElement) {
      return { color: el.style.color } as unknown as CSSStyleDeclaration;
    }
    return real(el, pseudo);
  });
  vi.stubGlobal('CSS', { supports: (_p: string, value: string) => value !== 'not-a-colour' });
}

let parent: HTMLDivElement;
let frame: HTMLIFrameElement;

beforeEach(() => {
  parent = document.createElement('div');
  frame = document.createElement('iframe');
  parent.appendChild(frame);
  document.body.appendChild(parent);
  document.documentElement.dataset.canopyHost = '';
});

afterEach(() => {
  parent.remove();
  delete document.documentElement.dataset.canopyHost;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('hostSeries', () => {
  it('reads six slots', () => {
    expect(SERIES_SLOTS).toBe(6);
  });

  it('returns the resolved colours in slot order while the document is hosted', () => {
    stubSeries(parent, {
      '--canopy-series-1': RED,
      '--canopy-series-2': GREEN,
      '--canopy-series-6': BLUE,
    });
    expect(hostSeries(frame)).toEqual([RED, GREEN, BLUE]);
  });

  it('skips a slot that is empty, not a colour, or not an rgb() colour once resolved', () => {
    stubSeries(parent, {
      '--canopy-series-1': '  ',
      '--canopy-series-2': 'not-a-colour',
      '--canopy-series-3': 'color(srgb 1 0 0)',
      '--canopy-series-4': GREEN,
    });
    expect(hostSeries(frame)).toEqual([GREEN]);
  });

  it('reads nothing on a standalone document', () => {
    delete document.documentElement.dataset.canopyHost;
    stubSeries(parent, { '--canopy-series-1': RED });
    expect(hostSeries(frame)).toEqual([]);
    expect(window.getComputedStyle).not.toHaveBeenCalled();
  });

  it('reads nothing for a frame with no parent, or no frame', () => {
    stubSeries(parent, { '--canopy-series-1': RED });
    expect(hostSeries(document.createElement('iframe'))).toEqual([]);
    expect(hostSeries(null)).toEqual([]);
  });

  it('leaves no probe behind', () => {
    stubSeries(parent, { '--canopy-series-1': RED });
    hostSeries(frame);
    expect([...parent.children]).toEqual([frame]);
  });
});

describe('traceSeries', () => {
  it('is undefined without colours', () => {
    expect(traceSeries([])).toBeUndefined();
  });

  it('gives both modes the same colours, as copies', () => {
    const colours = [RED, GREEN];
    const series = traceSeries(colours)!;
    expect(series).toEqual({ light: colours, dark: colours });
    expect(series.light).not.toBe(colours);
    expect(series.dark).not.toBe(series.light);
  });
});
