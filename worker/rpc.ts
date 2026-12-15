import * as Effect from 'effect/Effect';

// Cloudflare's RPC types distribute over unions (a Promise of success OR a Promise
// of failure). Keep both alternatives intact. Expected refusals are data, while
// transport exceptions reach the Worker's error boundary. Never replay a mutation.
export function rpc<P extends PromiseLike<unknown>>(start: () => P): Effect.Effect<Awaited<P>> {
  return Effect.promise(() => Promise.resolve(start()));
}
