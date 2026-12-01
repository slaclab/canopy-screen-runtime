// Saved value sets: the values a screen's `save_values` action read from a
// set of channels, kept under a name by the viewer's host so that a
// `restore_values` action can write them back later, from this console or
// another. config.json names the route (`valueSets.path`) only when the host
// keeps value sets; without it the two actions say that saved values are not
// available.
//
//   GET <path>/<id>   -> 200 {id, name, values, updated?}; 404 when there is none
//   PUT <path>/<id>   {name, values} -> the stored set (201 created, 200 replaced)
//
// `values` maps a channel name to the number or string saved for it. The host
// keeps one store per control target: values saved against one target are
// never served for another. A PUT replaces the whole set.
//
// The id is derived from the name (valueSetId): the name itself when it is
// already a slug, else its slug with a hash of the exact name, so two names
// never share an id. The stored name is checked on a read all the same.
//
// The store only holds values. Which channels a press writes is the action's
// own list (the runtime's valueSets.ts), so nothing kept here can make a
// screen write a channel it does not name.

import type { ValueSetStore } from '@slaclab/canopy-screen-runtime';

const ID_MAX = 64;
const HASH_LENGTH = 8;

function hash(text: string): string {
  let h = 0x811c9dc5;
  for (const ch of text) {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36).padStart(7, '0');
}

/** The id a set `name` is kept under: `[a-z0-9-]`, at most 64 characters. */
export function valueSetId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (slug === name && slug.length <= ID_MAX) return slug;
  const head = slug.slice(0, ID_MAX - HASH_LENGTH).replace(/-+$/g, '');
  return head === '' ? `set-${hash(name)}` : `${head}-${hash(name)}`;
}

/** The absolute URL of the set `name` under `base`. */
export function valueSetUrl(path: string, base: string, name: string): string {
  const collection = new URL(path.replace(/\/+$/, ''), base).href;
  return `${collection}/${valueSetId(name)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function failure(response: Response): Promise<Error> {
  let detail = `${response.status} ${response.statusText}`.trim();
  try {
    const body: unknown = await response.json();
    if (isRecord(body) && typeof body.detail === 'string') detail = body.detail;
  } catch {
    // No JSON body: the status line says enough.
  }
  return new Error(detail);
}

/** The store of value sets the host keeps at `path` (relative to `base`). */
export function createValueSetStore(
  path: string,
  base: string,
  fetchImpl: typeof fetch = (input, init) => fetch(input, init)
): ValueSetStore {
  return {
    async save(name, values) {
      const response = await fetchImpl(valueSetUrl(path, base, name), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, values }),
      });
      if (!response.ok) throw await failure(response);
    },
    async load(name) {
      const response = await fetchImpl(valueSetUrl(path, base, name), { cache: 'no-store' });
      if (response.status === 404) return null;
      if (!response.ok) throw await failure(response);
      const body: unknown = await response.json();
      if (!isRecord(body) || !isRecord(body.values)) throw new Error('malformed saved values');
      // The id is the name's; a set under it with another name is not this one.
      if (body.name !== name) throw new Error('the stored set has another name');
      return body.values;
    },
  };
}
