import * as Effect from 'effect/Effect';
import { afterEach, expect, it, vi } from 'vitest';
import { api, call } from './api';
import { read, watch } from './runtime';

afterEach(() => vi.unstubAllGlobals());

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
