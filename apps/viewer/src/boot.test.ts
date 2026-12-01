// boot: a start that fails stops the first-paint bar of index.html, says so in
// its place and tells the host; the error still surfaces.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import html from '../index.html?raw';
import { BOOT_ATTRIBUTE, BOOT_FAILED_TEXT, bootFailed, showBootFailure } from './boot.js';
import { reportPageReady } from './workspace/host/pageReady.js';

vi.mock('./workspace/host/pageReady.js', () => ({ reportPageReady: vi.fn() }));

/** #root as index.html ships it. */
function shippedRoot(): HTMLElement {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  const root = document.createElement('div');
  root.innerHTML = parsed.getElementById('root')!.innerHTML;
  document.body.append(root);
  return root;
}

beforeEach(() => {
  vi.mocked(reportPageReady).mockClear();
});

afterEach(() => {
  document.body.replaceChildren();
});

describe('showBootFailure', () => {
  it('marks the first-paint markup failed and replaces its text', () => {
    const root = shippedRoot();
    const boot = root.querySelector(`[${BOOT_ATTRIBUTE}]`)!;
    expect(boot.getAttribute(BOOT_ATTRIBUTE)).toBe('loading');

    showBootFailure();
    expect(boot.getAttribute(BOOT_ATTRIBUTE)).toBe('failed');
    expect(boot.textContent?.trim()).toBe(BOOT_FAILED_TEXT);
    expect(boot.getAttribute('role')).toBe('status');
  });

  it('tells the host the page failed', () => {
    shippedRoot();
    showBootFailure();
    expect(reportPageReady).toHaveBeenCalledTimes(1);
    expect(reportPageReady).toHaveBeenCalledWith('failed');
  });

  it('still tells the host when the markup is gone', () => {
    showBootFailure();
    expect(reportPageReady).toHaveBeenCalledWith('failed');
  });
});

describe('bootFailed', () => {
  it('shows the failure and rethrows the error', async () => {
    const root = shippedRoot();
    const error = new Error('fixture: HTTP 500');
    await expect(Promise.reject(error).catch(bootFailed)).rejects.toBe(error);
    expect(root.querySelector(`[${BOOT_ATTRIBUTE}="failed"]`)).not.toBeNull();
    expect(reportPageReady).toHaveBeenCalledWith('failed');
  });
});
