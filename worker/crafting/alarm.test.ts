import * as Effect from 'effect/Effect';
import * as TestClock from 'effect/testing/TestClock';
import { afterEach, expect, it, vi } from 'vitest';
import { DiscordError, Unlinked } from '../discord-api';
import { BOARD_DELAY_MS, craftingAlarm, type Leftover, type Wake } from './alarm';

afterEach(() => vi.restoreAllMocks());

function guild(deliver: (now: number, left: Leftover) => Promise<void>, boardDelay = BOARD_DELAY_MS) {
  let streak = 0;
  const alarms: { now: number; tries: number; wake: Wake }[] = [];
  const run = craftingAlarm({
    boardDelay,
    failedRuns: () => streak,
    deliver,
    reschedule: async (now, tries, wake) => {
      streak = tries;
      alarms.push({ now, tries, wake });
    },
  });
  return { run, alarms };
}

it('backs off across durable runs, caps at ten minutes and resets on a partial answer', async () => {
  let result: Leftover = { failed: true, deferred: true };
  const starts: number[] = [];
  const { run, alarms } = guild(async (now, left) => {
    starts.push(now);
    Object.assign(left, result);
  });
  await Effect.runPromise(Effect.gen(function* () {
    let now = 1_000;
    yield* TestClock.setTime(now);
    for (const seconds of [30, 60, 120, 240, 480, 600, 600]) {
      yield* run;
      const at = now + seconds * 1000;
      expect(alarms.at(-1)).toEqual({ now, tries: starts.length, wake: { kind: 'retry', at } });
      yield* TestClock.setTime(at);
      now = at;
    }
    result = { failed: true, answered: true };
    yield* run;
    expect(alarms.at(-1)).toEqual({ now, tries: 1, wake: { kind: 'retry', at: now + 30_000 } });
    yield* TestClock.adjust(30_000);
    result = {};
    yield* run;
    expect(alarms.at(-1)).toEqual({ now: now + 30_000, tries: 0, wake: { kind: 'normal', deferred: false } });
  }).pipe(Effect.provide(TestClock.layer())));
  expect(starts).toHaveLength(9);
  expect(alarms).toHaveLength(9);
});

it('defers a changed board without reporting an outage or replaying delivery', async () => {
  const deliver = vi.fn(async () => { throw new Unlinked(); });
  const { run, alarms } = guild(deliver);
  await Effect.runPromise(run);
  expect(deliver).toHaveBeenCalledTimes(1);
  expect(alarms.map(a => a.wake)).toEqual([{ kind: 'normal', deferred: true }]);
});

it('holds the whole guild for a refused token but retries a transient failure', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  for (const [status, kind, delay] of [[401, 'hold', 300_000], [503, 'retry', 30_000]] as const) {
    const error = new DiscordError(status, 'unavailable');
    const { run, alarms } = guild(async () => { throw error; });
    await Effect.runPromise(run);
    expect(log).toHaveBeenLastCalledWith(error);
    expect(alarms).toHaveLength(1);
    expect(alarms[0].wake).toEqual({ kind, at: alarms[0].now + delay });
  }
});

it('rounds scaled waits up and honors a token refusal already handled by the DM loop', async () => {
  const { run, alarms } = guild(async (_, left) => {
    left.failed = left.halt = true;
  }, 1.25);
  await Effect.runPromise(run);
  expect(alarms[0].wake).toEqual({ kind: 'hold', at: alarms[0].now + 13 });
});

it('does not swallow a storage failure or send a second time', async () => {
  const deliver = vi.fn(async () => {});
  const run = craftingAlarm({
    boardDelay: BOARD_DELAY_MS,
    failedRuns: () => 0,
    deliver,
    reschedule: async () => { throw new Error('alarm storage unavailable'); },
  });
  await expect(Effect.runPromise(run)).rejects.toThrow('alarm storage unavailable');
  expect(deliver).toHaveBeenCalledTimes(1);
});

it('survives a week offline without spinning on the backlog, then clears the streak on recovery', async () => {
  const week = 7 * 24 * 60 * 60 * 1000;
  const { run, alarms } = guild(async (now, left) => {
    left.deferred = true;
    left.failed = now < week;
  });
  await Effect.runPromise(Effect.gen(function* () {
    let now = 0;
    // Bound the loop so a zero-delay regression fails instead of hanging the suite.
    for (let i = 0; i < 1_013; i++) {
      yield* TestClock.setTime(now);
      yield* run;
      const { wake } = alarms[i];
      if (wake.kind === 'normal') break;
      now = wake.at;
    }
  }).pipe(Effect.provide(TestClock.layer())));
  // Five increasing delays total 930 seconds, then 1,007 ten-minute waits.
  expect(alarms).toHaveLength(1_013);
  expect(alarms.at(-1)).toEqual({
    now: 605_130_000,
    tries: 0,
    wake: { kind: 'normal', deferred: true },
  });
});
