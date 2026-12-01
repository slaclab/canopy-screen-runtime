// LoadingStatus: a status region whose label is always there for a screen
// reader and is drawn at once, after a delay, or never; the bar is decorative.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { LOADING_TEXT_DELAY_MS, LoadingBar, LoadingStatus } from './LoadingBar.js';

const QUIET = 'viewer-loading-status__label--quiet';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('LoadingBar', () => {
  it('is decorative', () => {
    render(<LoadingBar />);
    const bar = screen.getByTestId('loading-bar');
    expect(bar.getAttribute('aria-hidden')).toBe('true');
    expect(bar.getAttribute('role')).toBeNull();
  });
});

describe('LoadingStatus', () => {
  it('is a status region holding the bar and the drawn label', () => {
    render(<LoadingStatus label="Loading screens" className="somewhere" />);
    const region = screen.getByRole('status');
    expect(region.classList.contains('somewhere')).toBe(true);
    expect(region.contains(screen.getByTestId('loading-bar'))).toBe(true);
    const label = screen.getByText('Loading screens');
    expect(region.contains(label)).toBe(true);
    expect(label.classList.contains(QUIET)).toBe(false);
  });

  it('draws a delayed label only once the delay has passed', () => {
    render(<LoadingStatus label="Loading screen…" delayMs={LOADING_TEXT_DELAY_MS} />);
    const label = screen.getByText('Loading screen…');
    // In the region from the start, for a screen reader.
    expect(screen.getByRole('status').contains(label)).toBe(true);
    expect(label.classList.contains(QUIET)).toBe(true);

    act(() => void vi.advanceTimersByTime(LOADING_TEXT_DELAY_MS - 1));
    expect(label.classList.contains(QUIET)).toBe(true);
    act(() => void vi.advanceTimersByTime(1));
    expect(label.classList.contains(QUIET)).toBe(false);
  });

  it('never draws a quiet label', () => {
    render(<LoadingStatus label="Loading screen…" delayMs={LOADING_TEXT_DELAY_MS} quiet />);
    act(() => void vi.advanceTimersByTime(LOADING_TEXT_DELAY_MS * 10));
    expect(screen.getByText('Loading screen…').classList.contains(QUIET)).toBe(true);
    expect(screen.getByTestId('loading-bar')).toBeTruthy();
  });
});
