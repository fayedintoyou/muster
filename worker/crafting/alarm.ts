import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import { AUTH_HOLD_MS } from '../../src/core/outbox';
import { DiscordError, Unlinked } from '../discord-api';

export const BOARD_DELAY_MS = 30_000;
/** A run's work that passed a limit or that Discord said no to for now. */
export interface Leftover {
  /** Due items the run had no room for: the next run is at once. */
  deferred?: boolean;
  /** A failure that may pass: the next run waits, longer each time in a row it happens. */
  failed?: boolean;
  /** Discord refused the bot's token: every call would fail the same way, so the next run waits out the hold. */
  halt?: boolean;
  /** Discord answered at least one call this run (took it, or refused it for good): it isn't down, so a failure
   *  beside it (a rate limit, one item it won't take) doesn't lengthen the wait. */
  answered?: boolean;
}
/** The longest wait between tries while Discord keeps failing, in board delays: ten minutes at the usual 30 seconds. */
const MAX_RETRY_DELAYS = 20;

export type Wake =
  | { kind: 'normal'; deferred: boolean }
  | { kind: 'retry'; at: number }
  | { kind: 'hold'; at: number };

interface Alarm {
  boardDelay: number;
  deliver(now: number, left: Leftover): Promise<void>;
  failedRuns(): number;
  reschedule(now: number, tries: number, wake: Wake): Promise<void>;
}

function failure(cause: unknown) {
  if (cause instanceof Unlinked) return { _tag: 'ChangedBoard' } as const;
  if (cause instanceof DiscordError && cause.status === 401) return { _tag: 'TokenRefused', cause } as const;
  return { _tag: 'Unavailable', cause } as const;
}

// A retry is another durable alarm, never a sleeping fiber or a replay of successful sends.
// Read the failure streak at completion, in the same synchronous turn as its update.
export function craftingAlarm(alarm: Alarm) {
  return Effect.gen(function* () {
    const left: Leftover = {};
    const started = yield* Clock.currentTimeMillis;
    const finish = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      yield* Effect.promise(() => {
        if (!left.failed) return alarm.reschedule(now, 0, { kind: 'normal', deferred: !!left.deferred });
        const tries = left.answered ? 1 : alarm.failedRuns() + 1;
        const delay = left.halt
          ? AUTH_HOLD_MS / BOARD_DELAY_MS
          : Math.min(2 ** Math.max(0, tries - 1), MAX_RETRY_DELAYS);
        return alarm.reschedule(now, tries, {
          kind: left.halt ? 'hold' : 'retry',
          at: Math.ceil(now + alarm.boardDelay * delay),
        });
      });
    });
    yield* Effect.tryPromise({ try: () => alarm.deliver(started, left), catch: failure }).pipe(
      Effect.catchTag('ChangedBoard', () => Effect.sync(() => { left.deferred = true; })),
      Effect.catch((error) => Effect.sync(() => {
        console.error(error.cause);
        left.failed = true;
        if (error._tag === 'TokenRefused') left.halt = true;
      })),
      Effect.ensuring(finish),
    );
  });
}
