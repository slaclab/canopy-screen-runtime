// Reading a flat ARIA tree in tests. NavTree renders its visible rows as
// siblings under the tree, each saying its own aria-level, so "the rows under
// this branch" is the run of following rows that are deeper than it.

function level(item: Element): number {
  return Number(item.getAttribute('aria-level') ?? '0');
}

/** The tree's top-level rows, in order. */
export function topItems(root: ParentNode = document): HTMLElement[] {
  return Array.from(
    root.querySelectorAll<HTMLElement>('[role="tree"] > [role="treeitem"][aria-level="1"]')
  );
}

/** Every rendered row under `item`, in order. */
export function descendantItems(item: Element | null): HTMLElement[] {
  const out: HTMLElement[] = [];
  if (item === null) return out;
  const own = level(item);
  for (let next = item.nextElementSibling; next !== null; next = next.nextElementSibling) {
    if (next.getAttribute('role') !== 'treeitem') continue;
    if (level(next) <= own) break;
    out.push(next as HTMLElement);
  }
  return out;
}

/** The rendered rows directly under `item`, in order. */
export function childItems(item: Element | null): HTMLElement[] {
  if (item === null) return [];
  const own = level(item);
  return descendantItems(item).filter((row) => level(row) === own + 1);
}
