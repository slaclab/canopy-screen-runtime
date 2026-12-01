// The first paint's theme: the rule (bootTheme), that it is the app's own
// rule, and that index.html's inline script applies exactly it.

import { describe, expect, it } from 'vitest';
import html from '../index.html?raw';
import { bootTheme } from './bootTheme.js';
import { resolveMode } from './useThemeInput.js';

const doc = new DOMParser().parseFromString(html, 'text/html');
const script = doc.querySelector('#root > script')?.textContent ?? '';

/** Runs index.html's script for a page at `prefix + route + search`. */
function run(search: string, route: string, prefix = '/x/y/') {
  const page = new DOMParser().parseFromString(html, 'text/html');
  const location = { search, pathname: prefix + route };
  const fake = {
    baseURI: `http://h${prefix}`,
    documentElement: page.documentElement,
    querySelector: (selector: string) => page.querySelector(selector),
  };
  new Function('location', 'document', script)(location, fake);
  const boot = page.querySelector('[data-viewer-boot]')!;
  return {
    mode: page.documentElement.getAttribute('data-theme'),
    anchor: boot.getAttribute('data-theme'),
    anchored: boot.hasAttribute('data-canopy-host-root'),
  };
}

const CASES: [search: string, route: string][] = [
  ['?embedded=true&theme=dark', 'embed/'],
  ['?embedded=true&theme=light', 'embed/'],
  ['?theme=sea-light', 'embed/drafts/a'],
  ['?theme=sea-dark', 's/drafts/a'],
  ['?theme=midnight', 's/drafts/a'],
  ['?theme=Not%20An%20Id', 'embed/'],
  ['?theme=%22%3E%3Cb%3E-light', 'embed/'],
  ['?theme=', 'embed/'],
  ['?theme=', 's/drafts/a'],
  ['', ''],
  ['', 'embed/'],
  ['?embedded=true', 's/drafts/a'],
  ['', 'trace/s/x'],
];

describe('bootTheme', () => {
  it('takes the mode from the theme id by its name', () => {
    expect(bootTheme('?theme=dark', 'embed/')).toEqual({ mode: 'dark', anchor: 'dark' });
    expect(bootTheme('?theme=light', 'embed/')).toEqual({ mode: 'light', anchor: 'light' });
    expect(bootTheme('?theme=sea-light', 'embed/')).toEqual({ mode: 'light', anchor: 'sea-light' });
    expect(bootTheme('?theme=sea-dark', 's/a/b')).toEqual({ mode: 'dark', anchor: 'sea-dark' });
  });

  it('reads an id it does not know as dark, and keeps it for the host sheet', () => {
    expect(bootTheme('?theme=midnight', 's/a/b')).toEqual({ mode: 'dark', anchor: 'midnight' });
  });

  it('never hands a malformed id to the markup', () => {
    expect(bootTheme('?theme=Not%20An%20Id', 'embed/')).toEqual({ mode: 'dark', anchor: 'dark' });
    expect(bootTheme('?theme=%22%3E%3Cb%3E-light', 'embed/')).toEqual({
      mode: 'light',
      anchor: 'light',
    });
  });

  it('falls back to the route without an id: light for /s/, dark elsewhere', () => {
    expect(bootTheme('', 's/drafts/a').mode).toBe('light');
    expect(bootTheme('?theme=', 's/drafts/a').mode).toBe('light');
    expect(bootTheme('', 'embed/').mode).toBe('dark');
    expect(bootTheme('', '').mode).toBe('dark');
    expect(bootTheme('', 'trace/s/x').mode).toBe('dark');
  });

  it.each(CASES)('decides %j at %j as the app does once it renders', (search, route) => {
    const id = new URLSearchParams(search).get('theme');
    const fallback = route.startsWith('s/') ? 'light' : 'dark';
    expect(bootTheme(search, route).mode).toBe(resolveMode(id, {}, fallback));
  });
});

describe('index.html theme script', () => {
  it('is there, after the first-paint markup', () => {
    expect(script).not.toBe('');
    const root = doc.getElementById('root')!;
    expect(Array.from(root.children, (el) => el.tagName)).toEqual(['DIV', 'SCRIPT']);
  });

  it.each(CASES)('applies bootTheme for %j at %j', (search, route) => {
    const want = bootTheme(search, route);
    expect(run(search, route)).toEqual({ ...want, anchored: true });
    expect(run(search, route, '/')).toEqual({ ...want, anchored: true });
  });

  it('leaves the page alone when it cannot run', () => {
    const page = new DOMParser().parseFromString(html, 'text/html');
    const broken = {
      get baseURI(): string {
        throw new Error('no base');
      },
      documentElement: page.documentElement,
    };
    expect(() =>
      new Function('location', 'document', script)({ search: '' }, broken)
    ).not.toThrow();
    expect(page.documentElement.hasAttribute('data-theme')).toBe(false);
  });
});
