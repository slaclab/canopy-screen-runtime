// The value-set store client: ids, the two requests, and what a read refuses.
import { describe, expect, it, vi } from 'vitest';
import { createValueSetStore, valueSetId, valueSetUrl } from './valueSets.js';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

describe('valueSetId', () => {
  it('is the name itself when the name is a slug', () => {
    expect(valueSetId('dev-4-user-gap')).toBe('dev-4-user-gap');
  });

  it('adds a hash of the exact name otherwise, so two names never share an id', () => {
    const ids = ['DEV:4 user gap', 'DEV-4 user gap', 'dev 4 user gap', 'DEV:4:user:gap'].map(
      valueSetId
    );
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^dev-4-user-gap-[a-z0-9]{7}$/);
  });

  it('stays within 64 characters of [a-z0-9-], whatever the name', () => {
    for (const name of ['x'.repeat(200), 'Ünïcödé', '***', 'a'.repeat(64), 'a'.repeat(65)]) {
      expect(valueSetId(name), name).toMatch(/^[a-z0-9-]{1,64}$/);
    }
    expect(valueSetId('a'.repeat(64))).toBe('a'.repeat(64));
  });
});

describe('createValueSetStore', () => {
  it('saves a set with one PUT of its name and values', async () => {
    const fetchImpl = vi.fn(async () => json(201, {}));
    const store = createValueSetStore('value-sets', 'http://h/app/', fetchImpl);
    await store.save('dev-4-user', { 'DEV:4:GAP': 25.5, 'DEV:4:MODE': 'user' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://h/app/value-sets/dev-4-user');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body as string)).toEqual({
      name: 'dev-4-user',
      values: { 'DEV:4:GAP': 25.5, 'DEV:4:MODE': 'user' },
    });
  });

  it('reads a set past the HTTP cache: a restore writes what is saved now', async () => {
    const fetchImpl = vi.fn(async () =>
      json(200, { id: 'dev-4-user', name: 'dev-4-user', values: { A: 1 }, updated: 'x' })
    );
    const store = createValueSetStore('value-sets/', 'http://h/app/', fetchImpl);
    expect(await store.load('dev-4-user')).toEqual({ A: 1 });
    expect(fetchImpl.mock.calls[0]).toEqual([
      'http://h/app/value-sets/dev-4-user',
      { cache: 'no-store' },
    ]);
  });

  it('reads null where nothing is saved under the name', async () => {
    const store = createValueSetStore('value-sets', 'http://h/', async () => json(404, {}));
    expect(await store.load('none')).toBeNull();
  });

  it('refuses a set stored under another name, a malformed one, and a failed request', async () => {
    const answer = (response: Response) =>
      createValueSetStore('value-sets', 'http://h/', async () => response).load('mine');
    await expect(answer(json(200, { name: 'other', values: { A: 1 } }))).rejects.toThrow(
      'the stored set has another name'
    );
    await expect(answer(json(200, { name: 'mine', values: [1] }))).rejects.toThrow(
      'malformed saved values'
    );
    await expect(answer(json(503, { detail: 'store is read-only' }))).rejects.toThrow(
      'store is read-only'
    );
    const save = createValueSetStore('value-sets', 'http://h/', async () => json(500, {})).save(
      'mine',
      { A: 1 }
    );
    await expect(save).rejects.toThrow('500');
  });

  it('names the same URL for a save and a read of one name', () => {
    expect(valueSetUrl('value-sets', 'http://h/x/y/', 'DEV:4 user')).toBe(
      `http://h/x/y/value-sets/${valueSetId('DEV:4 user')}`
    );
  });
});
