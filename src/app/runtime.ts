import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import type { ApiError } from './api';

// React cleanup interrupts only reads and timers. A submitted change belongs to the
// server even if its initiating component has since unmounted.
export function start(task: Effect.Effect<unknown>): () => void {
  const fiber = Effect.runFork(task);
  return () => { Effect.runFork(Fiber.interrupt(fiber)); };
}

export function read<A>(request: Effect.Effect<A, ApiError>, receive: (value: A) => void, reject: (error: ApiError) => void = () => {}) {
  return start(Effect.match(request, { onSuccess: receive, onFailure: reject }));
}

export function after(ms: number, action: () => void) {
  return start(Effect.andThen(Effect.sleep(ms), Effect.sync(action)));
}

// Wait for each read to finish before starting the next interval. A slow connection
// must still get its first roster. Returning to the tab, or to the network, supersedes
// any stale read: one that hung on a lost connection would otherwise end the loop.
export function watch(load: () => Effect.Effect<boolean | void>, polling?: { interval: number; idle: number }) {
  let active = Date.now();
  const touched = () => { active = Date.now(); };
  const loop = Effect.gen(function* () {
    // True from a first read that failed: someone is looking at an error, so it gets one early retry.
    if (yield* load()) {
      yield* Effect.sleep(2_000);
      yield* load();
    }
    if (!polling) return;
    for (let tick = 1; ; tick++) {
      yield* Effect.sleep(polling.interval);
      if (document.visibilityState !== 'visible') continue;
      if (Date.now() - active > polling.idle && tick % 4 !== 0) continue;
      yield* load();
    }
  });
  let stop = start(loop);
  const restart = () => {
    if (document.visibilityState !== 'visible') return;
    stop();
    stop = start(loop);
  };
  const visible = () => {
    if (document.visibilityState === 'visible') touched();
    restart();
  };
  document.addEventListener('visibilitychange', visible);
  window.addEventListener('online', restart);
  if (polling) {
    window.addEventListener('pointerdown', touched);
    window.addEventListener('keydown', touched);
  }
  return () => {
    stop();
    document.removeEventListener('visibilitychange', visible);
    window.removeEventListener('online', restart);
    window.removeEventListener('pointerdown', touched);
    window.removeEventListener('keydown', touched);
  };
}

export function every(ms: number, action: () => void) {
  return start(Effect.forever(Effect.andThen(Effect.sleep(ms), Effect.sync(action))));
}
