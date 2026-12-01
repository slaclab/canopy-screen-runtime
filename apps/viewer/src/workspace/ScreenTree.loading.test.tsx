// ScreenTree while the listing's first load is under way, after it failed and
// once it has answered: "no screens yet" is never shown as "no screens".

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '../test/memoryStorage.js';
import type { ManifestScreen } from '../api.js';
import { LISTING_FAILED_TEXT, LOADING_SCREENS_TEXT, ScreenTree } from './ScreenTree.js';
import type { ToolEntry } from './ScreenTree.js';

const EMPTY_TEXT = 'No screens to show.';
const SCREENS: ManifestScreen[] = [
  { id: 'vacuum', kind: 'ir', title: 'Vacuum System', category: 'examples', path: 'v.screen.json' },
];
const TOOLS: ToolEntry[] = [{ id: 'trace', label: 'Data Browser', treeLabel: 'Data Browser' }];

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const bar = () => screen.queryByTestId('loading-bar');

describe('ScreenTree listing states', () => {
  it('shows the bar and "Loading screens" while the listing loads', () => {
    render(<ScreenTree screens={[]} listing="loading" onOpen={() => {}} />);
    const status = screen.getByRole('status');
    expect(status.textContent).toBe(LOADING_SCREENS_TEXT);
    expect(screen.queryByText(EMPTY_TEXT)).toBeNull();
    const tree = screen.getByRole('navigation', { name: 'Screens' });
    const body = tree.querySelector('.screen-tree__body')!;
    // The text where the empty library's would be: in the body.
    expect(body.contains(status)).toBe(true);
    // The bar on the top edge of the tree area: outside the scrolling body, right before it.
    const edge = bar()!.parentElement!;
    expect(bar()!.getAttribute('aria-hidden')).toBe('true');
    expect(edge.parentElement).toBe(tree);
    expect(edge.nextElementSibling).toBe(body);
  });

  it('keeps the branches it already has while the listing loads', () => {
    render(<ScreenTree screens={[]} listing="loading" tools={TOOLS} onOpen={() => {}} />);
    expect(screen.getByText('Data Browser')).toBeTruthy();
    expect(screen.getByText(LOADING_SCREENS_TEXT)).toBeTruthy();
    expect(screen.queryByText(EMPTY_TEXT)).toBeNull();
  });

  it('says so when the first load failed, without the bar', () => {
    render(<ScreenTree screens={[]} listing="failed" onOpen={() => {}} />);
    expect(screen.getByRole('alert').textContent).toBe(LISTING_FAILED_TEXT);
    expect(bar()).toBeNull();
    expect(screen.queryByText(EMPTY_TEXT)).toBeNull();
    expect(screen.queryByText(LOADING_SCREENS_TEXT)).toBeNull();
  });

  it('says a loaded library is empty, without the bar', () => {
    render(<ScreenTree screens={[]} listing="ready" onOpen={() => {}} />);
    expect(screen.getByText(EMPTY_TEXT)).toBeTruthy();
    expect(bar()).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('draws a loaded library with neither bar nor text', () => {
    render(<ScreenTree screens={SCREENS} listing="ready" onOpen={() => {}} />);
    expect(screen.getByText('Vacuum System')).toBeTruthy();
    expect(bar()).toBeNull();
    expect(screen.queryByText(EMPTY_TEXT)).toBeNull();
  });

  it('counts as loaded when no status is given', () => {
    render(<ScreenTree screens={[]} onOpen={() => {}} />);
    expect(screen.getByText(EMPTY_TEXT)).toBeTruthy();
    expect(bar()).toBeNull();
  });
});
