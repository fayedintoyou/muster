import * as Effect from 'effect/Effect';
import { afterEach, expect, it, vi } from 'vitest';
import { api, call } from './api';
import { read, watch } from './runtime';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('interrupts an obsolete read without showing an error or publishing stale state', async () => {
  const receive = vi.fn();
  const reject = vi.fn();
  const response = Promise.withResolvers<Response>();
  const started = Promise.withResolvers<AbortSignal>();
  const request = vi.fn((_path, { signal }) => {
    started.resolve(signal);
    return response.promise;
  });
  vi.stubGlobal('fetch', request);
  const task = api.read('example');
  expect(request).not.toHaveBeenCalled();
  const stop = read(task, receive, reject);
  const signal = await started.promise;
  stop();
  await vi.waitFor(() => expect(signal.aborted).toBe(true));
  response.resolve(Response.json({ version: 1 }));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(receive).not.toHaveBeenCalled();
  expect(reject).not.toHaveBeenCalled();
});

it('keeps rejection details and never retries a submitted edit', async () => {
  const request = vi.fn().mockResolvedValue(Response.json({ error: 'closed', closed: true }, { status: 409 }));
  vi.stubGlobal('fetch', request);
  const edit = call('/edit', { method: 'PUT', keepalive: true, body: '{}' });
  await expect(Effect.runPromise(edit)).rejects.toMatchObject({ message: 'closed', status: 409, extra: { closed: true } });
  expect(request).toHaveBeenCalledExactlyOnceWith('/edit', expect.objectContaining({ keepalive: true }));
});

it('distinguishes unchanged, malformed and offline reads', async () => {
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response('broken'))
    .mockRejectedValueOnce(new TypeError('offline')));
  const run = () => Effect.runPromise(api.read('example', 2));
  await expect(run()).resolves.toBeUndefined();
  await expect(run()).rejects.toMatchObject({ status: 200 });
  await expect(run()).rejects.toMatchObject({ status: 0 });
});

it('supersedes a stale roster on visibility change and removes listeners on unmount', async () => {
  const doc = Object.assign(new EventTarget(), { visibilityState: 'hidden' });
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', new EventTarget());
  const old = Promise.withResolvers<Response>();
  const request = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValue(Response.json({ version: 2 }));
  vi.stubGlobal('fetch', request);
  const receive = vi.fn();
  const stop = watch(() => Effect.match(api.read('example'), { onSuccess: receive, onFailure: vi.fn() }));
  try {
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(request).toHaveBeenCalledOnce();
    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(() => expect(receive).toHaveBeenCalledExactlyOnceWith({ version: 2 }));
    expect(request.mock.calls[0][1].signal.aborted).toBe(true);
  } finally {
    stop();
    old.resolve(Response.json({ version: 1 }));
  }
  doc.dispatchEvent(new Event('visibilitychange'));
  expect(request).toHaveBeenCalledTimes(2);
});

/** A visible page, its window, and a clock that stands still except where a test moves it. */
function page() {
  vi.useFakeTimers();
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const win = new EventTarget();
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', win);
  const to = (state: 'visible' | 'hidden') => {
    doc.visibilityState = state;
    doc.dispatchEvent(new Event('visibilitychange'));
  };
  return { to, online: () => win.dispatchEvent(new Event('online')), pass: (ms: number) => vi.advanceTimersByTimeAsync(ms) };
}

const polling = { interval: 15_000, idle: 300_000 };

it('asks once more, soon, after a first read that failed', async () => {
  const { pass } = page();
  const request = vi.fn(async () => Response.json({}, { status: 500 }));
  vi.stubGlobal('fetch', request);
  // As the hub page does: true while there is nothing to show but the error.
  const stop = watch(() => Effect.match(api.read('example', 1), { onSuccess() {}, onFailure: () => true }), polling);
  await pass(1_999);
  expect(request).toHaveBeenCalledTimes(1);
  await pass(1);
  expect(request).toHaveBeenCalledTimes(2);
  await pass(14_999); // failed again: only the usual interval from here
  expect(request).toHaveBeenCalledTimes(2);
  await pass(1);
  expect(request).toHaveBeenCalledTimes(3);
  stop();
});

it('fails a read whose body drops halfway, and reads again', async () => {
  const { pass } = page();
  const half = () => new ReadableStream({
    start(body) { body.enqueue(new TextEncoder().encode('{"vers')); },
    pull(body) { body.error(new TypeError('connection lost')); },
  });
  const request = vi.fn()
    .mockImplementationOnce(async () => new Response(half()))
    .mockImplementation(async () => Response.json({ version: 2 }));
  vi.stubGlobal('fetch', request);
  const receive = vi.fn();
  const reject = vi.fn(() => true);
  const stop = watch(() => Effect.match(api.read('example', 1), { onSuccess: receive, onFailure: reject }), polling);
  await pass(2_000);
  expect(reject).toHaveBeenCalledOnce();
  expect(receive).toHaveBeenCalledExactlyOnceWith({ version: 2 });
  expect(request).toHaveBeenCalledTimes(2);
  stop();
});

it('starts a hung read over when the network returns, once, and only for a page on screen', async () => {
  const { to, online, pass } = page();
  const hang = Promise.withResolvers<Response>();
  const request = vi.fn((_path, _init) => hang.promise);
  vi.stubGlobal('fetch', request);
  const receive = vi.fn();
  const reject = vi.fn();
  const stop = watch(() => Effect.match(api.read('example', 1), { onSuccess: receive, onFailure: reject }), polling);
  await pass(60_000);
  expect(request).toHaveBeenCalledTimes(1); // hung: the loop is stuck behind it
  to('hidden');
  online();
  await pass(1_000);
  expect(request).toHaveBeenCalledTimes(1);
  to('visible');
  await pass(1_000);
  expect(request).toHaveBeenCalledTimes(2);
  request.mockImplementation(async () => Response.json({ version: 2 }));
  online(); // while a read is under way
  await pass(1_000);
  expect(request).toHaveBeenCalledTimes(3);
  expect(request.mock.calls.slice(0, 2).map(([, init]) => init.signal.aborted)).toEqual([true, true]);
  expect(receive).toHaveBeenCalledExactlyOnceWith({ version: 2 });
  expect(reject).not.toHaveBeenCalled();
  await pass(15_000); // one loop, not two
  expect(request).toHaveBeenCalledTimes(4);
  stop();
  online();
  await pass(60_000);
  expect(request).toHaveBeenCalledTimes(4);
});

it('asks nothing more of a page whose reads are answered when the network returns', async () => {
  const { online, pass } = page();
  const request = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', request);
  const stop = watch(() => Effect.match(api.read('example', 1), { onSuccess() {}, onFailure: () => true }), polling);
  await pass(5_000);
  for (let i = 0; i < 3; i++) online();
  await pass(9_999);
  expect(request).toHaveBeenCalledTimes(1);
  await pass(1);
  expect(request).toHaveBeenCalledTimes(2);
  stop();
});

it('starts over a read that hung on a connection lost again at once', async () => {
  const { online, pass } = page();
  const request = vi.fn((_path, _init) => new Promise<Response>(() => {}));
  vi.stubGlobal('fetch', request);
  const receive = vi.fn();
  const stop = watch(() => Effect.match(api.read('example', 1), { onSuccess: receive, onFailure: () => true }), polling);
  await pass(20_000);
  online();
  await pass(3_000);
  request.mockImplementation(async () => Response.json({ version: 2 }));
  online(); // too soon to start over now, and the read under way will never be answered
  await pass(0);
  expect(request).toHaveBeenCalledTimes(2);
  await pass(7_000);
  expect(receive).toHaveBeenCalledExactlyOnceWith({ version: 2 });
  stop();
});

it('asks little of a connection that comes and goes', async () => {
  const { to, online, pass } = page();
  const request = vi.fn(async () => { throw new TypeError('offline'); });
  vi.stubGlobal('fetch', request);
  const stop = watch(() => Effect.match(api.read('example', 1), { onSuccess() {}, onFailure: () => true }), { interval: 15_000, idle: Infinity });
  await pass(0);
  for (let i = 0; i < 1_200; i++) {
    online();
    online();
    await pass(3_000);
  }
  // An hour of it: not far from what the loop asks by itself (240), not a read and a retry for each return (2,400).
  expect(request.mock.calls.length).toBeLessThanOrEqual(370);
  stop();
  request.mockClear();
  const hidden = watch(() => Effect.match(api.read('example', 1), { onSuccess() {}, onFailure: () => true }), polling);
  await pass(1_000);
  to('hidden');
  await pass(60_000);
  expect(request).toHaveBeenCalledTimes(1); // the early retry is for someone looking
  hidden();
});
