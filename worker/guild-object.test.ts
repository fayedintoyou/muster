import { afterEach, expect, it, vi } from 'vitest';
import { GuildObject } from './guild-object';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(readonly ctx: unknown, readonly env: unknown) {}
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function setup() {
  vi.useFakeTimers();
  const opened = Date.now();
  const rows = new Map<string, unknown>();
  const kv = {
    get: (key: string) => rows.get(key),
    put: (key: string, value: unknown) => rows.set(key, value),
    delete: (key: string) => rows.delete(key),
  };
  const setAlarm = vi.fn(async (_at: number) => {});
  const env = { DISCORD_ORIGIN: 'https://discord.invalid', DISCORD_CLIENT_ID: '123', DISCORD_BOT_TOKEN: 'unused', BOT_WAIT_SPEED: '1' };
  const object = new GuildObject({ storage: { kv, setAlarm } } as never, env as never);
  const request = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', request);
  const fire = (elapsed: number) => {
    vi.setSystemTime(opened + elapsed);
    return object.alarm();
  };
  return { opened, rows, setAlarm, object, request, fire };
}

it.each([204, 401, 404])('dismisses only the original private reply at ten minutes and forgets it on %i', async status => {
  const { opened, rows, setAlarm, object, request, fire } = setup();
  request.mockResolvedValue(new Response(null, { status }));
  await object.expireRoster('first', opened);
  await object.expireRoster('replay', opened + 1000);
  expect(setAlarm.mock.calls).toEqual([[opened + 600_000]]);
  await fire(599_999);
  expect(request).not.toHaveBeenCalled();
  await fire(600_000);
  await fire(610_000);
  expect(request).toHaveBeenCalledTimes(1);
  const [url, init] = request.mock.calls[0];
  expect(String(url)).toBe('https://discord.invalid/api/v10/webhooks/123/first/messages/@original');
  expect(init?.method).toBe('DELETE');
  expect(init?.redirect).toBe('manual');
  expect(new Headers(init?.headers).has('authorization')).toBe(false);
  expect(rows.size).toBe(0);
});

it('respects rate limits and bounds retries after network and server failures', async () => {
  const { opened, rows, setAlarm, object, request, fire } = setup();
  await object.expireRoster('temporary', opened);
  request.mockResolvedValueOnce(Response.json({ retry_after: 50 }, { status: 429, headers: { 'retry-after': '55' } }))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ retry_after: 200 }, { status: 429 }));
  for (const tick of [600, 655, 685, 715]) await fire(tick * 1000);
  expect(setAlarm.mock.calls.map(([at]) => at - opened)).toEqual([600_000, 655_000, 685_000, 715_000]);
  expect(rows.size).toBe(0);
});

it('drops expired and unscheduled tokens and leaves channel links alone', async () => {
  const { opened, rows, setAlarm, object, request, fire } = setup();
  setAlarm.mockRejectedValueOnce(new Error('unavailable'));
  await object.expireRoster('unscheduled', opened);
  expect(rows.size).toBe(0);
  await object.expireRoster('expired', opened);
  await fire(870_000);
  expect(rows.size).toBe(0);
  rows.set('ch:123', 'our-guild');
  await fire(900_000);
  expect(rows.get('ch:123')).toBe('our-guild');
  expect(request).not.toHaveBeenCalled();
});
