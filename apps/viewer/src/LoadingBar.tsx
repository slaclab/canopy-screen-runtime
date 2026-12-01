// The viewer's one loading indicator: a 2 px bar on the top edge of the area
// that is loading, with a segment that sweeps across it for as long as the
// load takes (no percentage: none of the loads it stands for can say how far
// they are).
//
// The bar itself is decorative, everywhere. What a screen reader gets is a
// `role="status"` text that goes with it. LoadingStatus is the two together:
// a status region holding the bar and a label. The label is always in the
// region; whether it is also drawn is the caller's choice: at once, only
// after `delayMs` (a screen, whose load is usually over before anyone could
// read it), or never (`quiet`: something is already drawn under the bar). The
// tree draws the bare bar on its top edge and puts its status text among its
// rows, where its other notices are.
//
// The bar is positioned against the top edge of its nearest positioned
// ancestor, which LoadingStatus is. index.html draws the same bar before the
// bundle has loaded (its own inline copy of these rules).

import { useEffect, useState } from 'react';
import './LoadingBar.css';

/** How long a screen may load before its "Loading screen…" text is drawn. */
export const LOADING_TEXT_DELAY_MS = 400;

/** The sweep bar alone: decorative, on the top edge of its positioned ancestor. */
export function LoadingBar() {
  return <span className="viewer-loading-bar" data-testid="loading-bar" aria-hidden="true" />;
}

export function LoadingStatus({
  label,
  delayMs = 0,
  quiet = false,
  className,
}: {
  /** What is loading, for screen readers and, when drawn, for everyone. */
  label: string;
  /** Draw the label only once the region has been up this long (default: at once). */
  delayMs?: number;
  /** Never draw the label (it stays in the region for screen readers). */
  quiet?: boolean;
  className?: string;
}) {
  const [due, setDue] = useState(delayMs <= 0);
  useEffect(() => {
    if (delayMs <= 0) return;
    const timer = setTimeout(() => setDue(true), delayMs);
    return () => clearTimeout(timer);
  }, [delayMs]);
  const drawn = due && !quiet;
  return (
    <div
      role="status"
      className={className ? `viewer-loading-status ${className}` : 'viewer-loading-status'}
    >
      <LoadingBar />
      <span
        className={
          drawn
            ? 'viewer-loading-status__label'
            : 'viewer-loading-status__label viewer-loading-status__label--quiet'
        }
      >
        {label}
      </span>
    </div>
  );
}
