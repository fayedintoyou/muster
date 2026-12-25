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
// must still get its first roster. Returning to the tab supersedes any stale read.
// `load` gives true for a read that failed and may work if asked again.
export function watch(load: () => Effect.Effect<boolean | void>, polling?: { interval: number; idle: number }) {
  let active = Date.now();
  const touched = () => { active = Date.now(); };
  let owed = false; // the latest read failed, or has yet to be answered
  const read = Effect.gen(function* () {
    owed = true;
    owed = Boolean(yield* load());
  });
  let early = true;
  const loop = Effect.gen(function* () {
    yield* read;
    // One early retry in a page's life: someone may be looking at an error.
    if (owed && early) {
      early = false;
      yield* Effect.sleep(2_000);
      if (document.visibilityState === 'visible') yield* read;
    }
    if (!polling) return;
    for (let tick = 1; ; tick++) {
      yield* Effect.sleep(polling.interval);
      if (document.visibilityState !== 'visible') continue;
      if (Date.now() - active > polling.idle && tick % 4 !== 0) continue;
      yield* read;
    }
  });
  let stop = start(loop);
  const restart = () => {
    stop();
    stop = start(loop);
  };
  const visible = () => {
    if (document.visibilityState === 'visible') {
      touched();
      restart();
    }
  };
  // Back on the network, a read that failed or hung (a hung one would end the loop) starts over. A page whose last
  // read was answered waits for its next one. A connection that comes and goes gets one start in ten seconds, sooner
  // than the loop's own next read, so it takes that read's place.
  let back = -Infinity;
  let waiting: ReturnType<typeof setTimeout> | undefined;
  const online = () => {
    if (waiting !== undefined || document.visibilityState !== 'visible' || !owed) return;
    const wait = back + 10_000 - Date.now();
    if (wait > 0) {
      // Too soon after the last: looked at again then, since the read may hang and nothing else would.
      waiting = setTimeout(() => { waiting = undefined; online(); }, wait);
      return;
    }
    back = Date.now();
    restart();
  };
  document.addEventListener('visibilitychange', visible);
  window.addEventListener('online', online);
  if (polling) {
    window.addEventListener('pointerdown', touched);
    window.addEventListener('keydown', touched);
  }
  return () => {
    stop();
    clearTimeout(waiting);
    document.removeEventListener('visibilitychange', visible);
    window.removeEventListener('online', online);
    window.removeEventListener('pointerdown', touched);
    window.removeEventListener('keydown', touched);
  };
}

export function every(ms: number, action: () => void) {
  return start(Effect.forever(Effect.andThen(Effect.sleep(ms), Effect.sync(action))));
}
