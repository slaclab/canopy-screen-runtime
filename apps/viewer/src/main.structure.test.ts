// Source-structure guard for the viewer entry. main.tsx cannot be imported in
// a test (top-level await, createRoot side effects), yet two things in it are
// order-sensitive and invisible to every behavioural test:
//
//   - the stylesheet cascade: Carbon (index.scss), then the shell's own sheet,
//     then the shell's host contract directly after it, then the widgets' sheet
//     and the viewer's own. The host contract has to follow the shell sheet it
//     re-points and precede every sheet that reads its tokens.
//   - the host-sheet fallback, which must have run before the first render so
//     the app never paints with a host marker whose tokens are undefined.
//
// index.html's first paint is guarded here too: the page shows a loading bar
// before any script or stylesheet has arrived, so that markup has to stand on
// its own (inline rules, nothing fetched) and draw the bar of LoadingBar.css.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import html from '../index.html?raw';
import source from './main.tsx?raw';

// Read from disk: vitest blanks `.css` imports, `?raw` included.
const barCss = readFileSync(createRequire(import.meta.url).resolve('./LoadingBar.css'), 'utf8');
const embedCss = readFileSync(
  createRequire(import.meta.url).resolve('./embed.css'),
  'utf8'
).replace(/\/\*[\s\S]*?\*\//g, '');

/** Source without comments, so prose mentioning a symbol never counts. */
const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/** Module specifier of every import statement, in source order. */
const imports = Array.from(
  code.matchAll(/^import\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"];?\s*$/gm),
  (m) => m[1]
);

/** Offsets of every match of `re` (global) in the comment-free source. */
function offsets(re: RegExp): number[] {
  return Array.from(code.matchAll(re), (m) => m.index);
}

describe('viewer main.tsx structure', () => {
  it('finds the import statements', () => {
    expect(imports).toContain('react-dom/client');
    expect(imports).toContain('./index.css');
  });

  it('imports each stylesheet exactly once', () => {
    for (const sheet of [
      './index.scss',
      '@slaclab/canopy-shell/styles.css',
      '@slaclab/canopy-shell/host-contract.css',
      '@slaclab/canopy-screen-widgets/styles.css',
      './index.css',
    ]) {
      expect(
        imports.filter((i) => i === sheet),
        sheet
      ).toHaveLength(1);
    }
  });

  it('imports the host contract directly after the shell sheet and directly before the widgets sheet', () => {
    const shell = imports.indexOf('@slaclab/canopy-shell/styles.css');
    expect(shell).toBeGreaterThanOrEqual(0);
    expect(imports.slice(shell, shell + 3)).toEqual([
      '@slaclab/canopy-shell/styles.css',
      '@slaclab/canopy-shell/host-contract.css',
      '@slaclab/canopy-screen-widgets/styles.css',
    ]);
  });

  it('keeps those three imports on consecutive lines', () => {
    expect(code).toMatch(
      /^import '@slaclab\/canopy-shell\/styles\.css';\nimport '@slaclab\/canopy-shell\/host-contract\.css';\nimport '@slaclab\/canopy-screen-widgets\/styles\.css';$/m
    );
  });

  it('loads Carbon before the shell sheets and the viewer sheet after the widgets sheet', () => {
    expect(imports.indexOf('./index.scss')).toBeLessThan(
      imports.indexOf('@slaclab/canopy-shell/styles.css')
    );
    expect(imports.indexOf('./index.css')).toBeGreaterThan(
      imports.indexOf('@slaclab/canopy-screen-widgets/styles.css')
    );
  });

  it('imports applyHostSheetFallback from the shell package', () => {
    expect(code).toMatch(
      /^import\s*\{[^}]*\bapplyHostSheetFallback\b[^}]*\}\s*from\s*'@slaclab\/canopy-shell';$/m
    );
  });

  it('calls applyHostSheetFallback() once, as a top-level statement, before createRoot', () => {
    const calls = offsets(/^applyHostSheetFallback\(\);$/gm);
    expect(calls).toHaveLength(1);
    // No other call form (indented, with arguments, inside a callback).
    expect(offsets(/\bapplyHostSheetFallback\s*\(/g)).toHaveLength(1);

    const roots = offsets(/\bcreateRoot\s*\(/g);
    expect(roots).toHaveLength(1);
    expect(calls[0]).toBeLessThan(roots[0]);
  });
});

/** The declarations of the rule `selector { ... }` in `css`, whitespace collapsed. */
function declarations(css: string, selector: string): string[] {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rule = new RegExp(`(?:^|[}{;/])\\s*${escaped}\\s*\\{([^{}]*)\\}`, 'm').exec(css);
  if (!rule) throw new Error(`no rule for ${selector}`);
  return rule[1]!
    .split(';')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line !== '');
}

describe('viewer index.html first paint', () => {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const style = doc.querySelector('head > style')?.textContent ?? '';
  const sheet = barCss.replace(/\/\*[\s\S]*?\*\//g, '');

  it('ships the loading bar inside #root, as a status region with a label', () => {
    const boot = doc.querySelector('#root > [data-viewer-boot]');
    expect(boot?.getAttribute('data-viewer-boot')).toBe('loading');
    expect(boot?.getAttribute('role')).toBe('status');
    expect(boot?.querySelector('.viewer-boot__bar')?.getAttribute('aria-hidden')).toBe('true');
    expect(boot?.querySelector('.viewer-boot__label')?.textContent).toBe('Loading');
    // React replaces #root's content: only the markup and its theme script live there.
    const root = doc.getElementById('root')!;
    expect(Array.from(root.children, (el) => el.tagName)).toEqual(['DIV', 'SCRIPT']);
  });

  it('fetches nothing for it', () => {
    expect(doc.querySelectorAll('link[rel~="stylesheet"]')).toHaveLength(0);
    expect(style).not.toMatch(/url\(|@import|https?:/);
    const scripts = Array.from(doc.querySelectorAll('script'), (el) => el.getAttribute('src'));
    // The theme script is inline; the bundle is the one thing asked for.
    expect(scripts).toEqual([null, '/src/main.tsx']);
  });

  it('sweeps the bar exactly as LoadingBar.css does', () => {
    const geometry = (lines: string[]) =>
      lines.filter(
        (line) => !/^(background|animation|z-index|pointer-events|position)\b/.test(line)
      );
    expect(geometry(declarations(style, '.viewer-boot__bar'))).toEqual(
      geometry(declarations(sheet, '.viewer-loading-bar'))
    );
    expect(geometry(declarations(style, '.viewer-boot__bar::after'))).toEqual(
      geometry(declarations(sheet, '.viewer-loading-bar::after'))
    );
    const sweep = (css: string, name: string) =>
      new RegExp(`animation: ${name} ([^;]+);`).exec(css)?.[1];
    expect(sweep(style, 'viewer-boot-sweep')).toBe('1.6s ease-in-out infinite');
    expect(sweep(style, 'viewer-boot-sweep')).toBe(sweep(sheet, 'viewer-loading-sweep'));
    for (const css of [style, sheet]) {
      expect(css.replace(/\s+/g, ' ')).toMatch(
        /from \{ transform: translateX\(-100%\); \} to \{ transform: translateX\(250%\); \}/
      );
      expect(css).toMatch(/prefers-reduced-motion: reduce/);
    }
  });

  it('reads the host sheet\u2019s colours with a neutral value behind each', () => {
    const colours = [...style.matchAll(/(?:background|color): ([^;]+);/g)].map((m) => m[1]!);
    const host = colours.filter((colour) => colour.startsWith('var('));
    expect(host.length).toBeGreaterThanOrEqual(4);
    for (const colour of host) {
      expect(colour).toMatch(
        /^var\(--canopy-host-[a-z-]+, (?:transparent|rgb\(128 128 128(?: \/ [\d.]+)?\))\)$/
      );
    }
  });

  it('gives the document a backdrop for light, for dark, and for no theme at all', () => {
    const flat = style.replace(/\s+/g, ' ');
    const dark = "html[data-theme='dark'], html[data-theme='dark'] body";
    // The body is named each time: a stylesheet's reset gives it a colour of its own.
    expect(flat).toMatch(/(?:^|\}) ?html, body \{ background: #ffffff; \}/);
    expect(flat).toContain(`${dark} { background: #161616; }`);
    expect(flat).toMatch(
      /@media \(prefers-color-scheme: dark\) \{ html:not\(\[data-theme\]\), html:not\(\[data-theme\]\) body \{ background: #161616; \} \}/
    );
    // The running app keeps the dark backdrop (embed.css): no flash at the hand-over.
    expect(embedCss.replace(/\s+/g, ' ')).toContain(`${dark} { background: #161616; }`);
  });
});
