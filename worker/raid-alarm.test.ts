import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as TestClock from 'effect/testing/TestClock';
import { expect, it, vi } from 'vitest';
import { DiscordError, rateLimited } from './discord-api';
import { nextRaidAlarm, raidAlarm } from './raid-alarm';

function guild() {
  return {
    connected: vi.fn(() => true),
    retire: vi.fn(async () => {}),
    ready: () => true,
    heldUntil: () => 5000,
    schedule: vi.fn(async (_at: number) => {}),
    holdToken: vi.fn(() => 9000),
    emojis: vi.fn(async () => ({})),
    publish: vi.fn(async () => {}),
  };
}

it('honors the persisted hold until the deadline, then publishes once', () =>
  Effect.runPromise(Effect.gen(function* () {
    const g = guild();
    const run = raidAlarm(g);
    yield* TestClock.setTime(4999);
    yield* run;
    expect(g.schedule).toHaveBeenCalledWith(5000);
    expect(g.emojis).not.toHaveBeenCalled();
    yield* TestClock.adjust(1);
    yield* run;
    expect(g.publish).toHaveBeenCalledExactlyOnceWith({});
  }).pipe(Effect.provide(TestClock.layer()))));

it('only retires after disconnect and ignores a late failure from the old connection', async () => {
  const g = guild();
  g.connected.mockReturnValue(false);
  await Effect.runPromise(raidAlarm(g));
  expect(g.retire).toHaveBeenCalledOnce();
  expect(g.emojis).not.toHaveBeenCalled();
  g.connected.mockReturnValueOnce(true);
  g.emojis.mockRejectedValue(new DiscordError(401, 'expired'));
  await Effect.runPromise(raidAlarm(g));
  expect(g.holdToken).not.toHaveBeenCalled();
  g.connected.mockReturnValue(true);
  await Effect.runPromise(raidAlarm(g));
  expect(g.schedule).toHaveBeenCalledExactlyOnceWith(9000);
  expect(g.publish).not.toHaveBeenCalled();
});

it('preserves earlier deadlines and shortens ambiguous retries', () => {
  expect(nextRaidAlarm(0, undefined, Infinity)).toBe(21_600_000);
  expect(nextRaidAlarm(0, new DiscordError(503, 'busy'))).toBe(30_000);
  expect(nextRaidAlarm(0, new Error())).toBe(300_000);
  expect(nextRaidAlarm(0, new Error(), 9500, 1500)).toBe(1500);
});

it('retries only a rate limit, once, with a capped delay', () =>
  Effect.runPromise(Effect.gen(function* () {
    for (const [status, delay] of [[429, 5000], [503, 0]]) {
      const error = new DiscordError(status, 'busy', undefined, 90_000);
      const attempt = vi.fn(() => Effect.fail(error));
      const fiber = yield* Effect.forkChild(Effect.result(rateLimited(Effect.suspend(attempt))));
      yield* TestClock.adjust(Math.max(0, delay - 1));
      expect(attempt).toHaveBeenCalledOnce();
      yield* TestClock.adjust(1);
      expect(yield* Fiber.join(fiber)).toMatchObject({ failure: error });
      expect(attempt).toHaveBeenCalledTimes(delay ? 2 : 1);
    }
  }).pipe(Effect.provide(TestClock.layer()))));
