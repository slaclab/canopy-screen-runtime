// The plan queue client: the one request, and how its answers are read.
import { describe, expect, it, vi } from 'vitest';
import { createPlanQueue } from './planQueue.js';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const REQUEST = { plan: 'set_mode', args: { mode: 'user', steps: 12 } };
const ORIGIN = { screen: 'sr/overview', rev: 'r7' };

describe('createPlanQueue', () => {
  it('posts the plan, its arguments, the origin, the binding and the confirmation', async () => {
    const fetchImpl = vi.fn(async () => json(201, { detail: 'item 7' }));
    const queue = createPlanQueue('plans/queue', 'http://h/x/y/', fetchImpl);
    expect(await queue(REQUEST, { origin: ORIGIN, binding: 'va@1', confirmed: true })).toEqual({
      queued: true,
      detail: 'item 7',
    });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://h/x/y/plans/queue');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({
      plan: 'set_mode',
      args: { mode: 'user', steps: 12 },
      origin: ORIGIN,
      binding: 'va@1',
      confirmed: true,
    });
  });

  it('sends no `confirmed` for a press that opened no dialog', async () => {
    const fetchImpl = vi.fn(async () => json(200, {}));
    await createPlanQueue('q', 'http://h/', fetchImpl)(REQUEST, { origin: ORIGIN, binding: null });
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ ...REQUEST, origin: ORIGIN, binding: null });
  });

  it('reads any other status as not queued, with the reason the host gives', async () => {
    const ask = (response: Response) =>
      createPlanQueue(
        'q',
        'http://h/',
        async () => response
      )(REQUEST, {
        origin: ORIGIN,
        binding: 'va@1',
      });
    expect(await ask(json(400, { detail: 'unknown plan set_mode' }))).toEqual({
      queued: false,
      detail: 'unknown plan set_mode',
    });
    expect(
      await ask(json(409, { detail: { code: 'target_changed', detail: 'the target changed' } }))
    ).toEqual({ queued: false, detail: 'the target changed' });
    expect(await ask(new Response('nope', { status: 502, statusText: 'Bad Gateway' }))).toEqual({
      queued: false,
      detail: '502 Bad Gateway',
    });
  });

  it('rejects when the host does not answer: it is then not known what was queued', async () => {
    const queue = createPlanQueue('q', 'http://h/', async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(queue(REQUEST, { origin: ORIGIN, binding: null })).rejects.toThrow();
  });
});
