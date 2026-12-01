// The theme of the first paint, decided before the bundle has loaded.
//
// index.html carries this rule as a few lines of inline script, since nothing
// of the bundle exists yet when it has to run; bootTheme.test.ts holds that
// script to this function. The rule is the one the app applies once it
// renders, without config.themes (config.json has not arrived either):
//
//   * ?theme=<id> names the theme: 'light' and every '*-light' id are light,
//     any other id is dark (canopy-shell's modeFromThemeId);
//   * without an id the route's default holds: light for /s/, dark for
//     everything else (see useThemeInput.ts).
//
// The mode goes on <html data-theme>, the attribute the app writes later, so
// the document's backdrop does not change when the app takes over. The
// first-paint markup becomes a host stylesheet's anchor under the id itself
// when it is well-formed, else under the mode (canopy-shell's useHostTheme).

import { HOST_THEME_ID } from '@slaclab/canopy-shell';
import type { ThemeName } from './config.js';

export interface BootTheme {
  /** Light or dark: `data-theme` of `<html>`. */
  mode: ThemeName;
  /** `data-theme` of the first-paint markup, the anchor a host sheet styles. */
  anchor: string;
}

/**
 * The first paint's theme for a page at `route` (its path below the mount
 * point, no leading slash) loaded with the query `search`.
 */
export function bootTheme(search: string, route: string): BootTheme {
  const id = new URLSearchParams(search).get('theme') ?? '';
  const named: ThemeName = id === 'light' || id.endsWith('-light') ? 'light' : 'dark';
  const mode: ThemeName = id !== '' ? named : route.startsWith('s/') ? 'light' : 'dark';
  return { mode, anchor: HOST_THEME_ID.test(id) ? id : mode };
}
