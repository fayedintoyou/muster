# Effect in Muster

## Where work runs

- Domain validation in `src/core` returns `Result.Result<A, string>`. Use `Result.gen` to compose rules that can fail. Keep the calculations for dates, raid seats, recipes and coverage pure. Unwrap results before writing data or returning JSON.
- `src/app/api.ts` describes a request as a lazy `Effect<A, ApiError>`. React starts reads through `src/app/runtime.ts`. The cleanup function interrupts their fibers and aborts fetch. Polling waits for a response before sleeping for the next interval. Returning to the tab replaces the pending read.
- The HTTP client makes one attempt per submission. Availability autosave owns the pending marks, schedules another flush on failure and uses keepalive on pagehide. React still owns rendering and component state.
- `worker/index.ts` runs the route at the fetch boundary. Invalid input can fail with a Response. Unexpected RPC failures reach the outer error handler. `worker/rpc.ts` preserves the object's wire format, including expected refusals.
- Durable Objects keep synchronous storage updates together. Do asynchronous preparation before reading the state to change. After Discord answers, check the connection and generation again before writing. Each invocation shares one Wire across the run.
- `worker/raid-alarm.ts` checks connection and token holds before starting delivery. `worker/crafting/alarm.ts` schedules deferred work and backoff. Use durable alarms for the next run. Only an explicit Discord 429 on a retryable request permits one immediate retry after a bounded wait. The meter counts both attempts.

## Verification

Run `npm run test:quick` for the short UI and scheduler tests. TestClock advances through holds and retries without real waits. Run `npm test`, `npm run typecheck` and `npm run test:e2e` for full coverage. The browser tests use temporary local Workers and a Discord stand-in. Keep production snapshots and credentials out of fixtures.

The initial local Vite build grew from 139.34 to 152.21 kB gzip for the main script. The lazy crafting chunk went from 77.75 to 77.65 kB. Wrangler reported 182.65 KiB gzip before Effect, 204.76 KiB after the crafting alarm and 208.49 KiB after the wider refactor. Measure again with `npm run build` and `npx wrangler deploy --dry-run`.

The refactor keeps the previous Durable Object classes, bindings, keys, SQL schema and IDs. A code rollback can use the previous build without restoring an older database. Restoring old guild data would discard intervening changes and could replay queued messages.
