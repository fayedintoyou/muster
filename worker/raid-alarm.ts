import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import type { EmojiMap } from '../src/core/card';
import { DiscordError } from './discord-api';

interface RaidAlarm {
  connected(): boolean;
  retire(): Promise<void>;
  ready(): boolean;
  heldUntil(): number;
  schedule(at: number): Promise<void>;
  holdToken(error: unknown): number;
  emojis(): Promise<EmojiMap>;
  publish(emojis: EmojiMap): Promise<void>;
}

// One invocation owns one Wire. Never replay a publish after an ambiguous network failure.
export const raidAlarm = Effect.fnUntraced(function* (guild: RaidAlarm) {
  if (!guild.connected()) return yield* Effect.promise(guild.retire);
  if (!guild.ready()) return;
  const held = guild.heldUntil();
  if (held > (yield* Clock.currentTimeMillis)) return yield* Effect.promise(() => guild.schedule(held));

  const icons = yield* Effect.result(Effect.tryPromise({ try: guild.emojis, catch: error => error }));
  if (Result.isFailure(icons)) {
    return yield* Effect.promise(() => guild.connected() ? guild.schedule(guild.holdToken(icons.failure)) : Promise.resolve());
  }
  return yield* Effect.promise(() => guild.publish(icons.success));
});

export function nextRaidAlarm(now: number, problem: unknown, ...deadlines: number[]) {
  // Retry an ambiguous post while Discord still remembers its nonce.
  const retry = problem instanceof DiscordError && problem.status >= 500 ? 30_000 : 5 * 60_000;
  return Math.min(now + (problem ? retry : 6 * 3_600_000), ...deadlines);
}
