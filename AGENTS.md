# Working on muster

- `src/core/` stays free of React, the DOM and Worker APIs: the page and the Worker both import it,
  and `npm test` runs it in Node. Time-zone work uses Intl only.
- A slot's key (`w2/1260`, `2026-12-01/1470`) is stored in everyone's answers. Don't change its format,
  or what a weekly key's number means: saved answers would point at the wrong times.
- The Worker's rules are the real ones (`src/core/validate.ts`, enforced in `worker/poll-object.ts`);
  the page only explains them early. In the Durable Object, keep reads and writes of one change free of
  any `await` between them, as now, so two people saving at once can't lose answers. The alarm talks
  to Discord only through `Calls` (`worker/discord-api.ts`): each call is counted on the run's meter and
  takes the guard (`live`, `here`) to check once Discord has answered, so nothing after it can write
  past a connection that changed. A message must carry `allowed_mentions`, and `discord-calls.test.ts`
  fails on a raw call.
- Renaming or replacing the Durable Object class needs a new entry in `migrations` in `wrangler.jsonc`.
  After changing bindings, run `npm run types`.
- Before pushing: `npm test`, `npm run typecheck`, and `npm run test:e2e`. For any change to how a page
  looks, look at the screenshots in `e2e/shots/` at phone and desktop sizes, and put taste calls in the
  pull request for Faye rather than settling them.
- The look follows the room (fayelore.com): `--night`, `--lamp`, `--moon`, lowercase controls. Fraunces
  for everything read or tapped; IBM Plex Mono only for the day and time labels of the grids and the share
  link. Nothing read is under 14px (those axis labels may be 12px), and the sizes are the `--text-*` and
  `--head*` properties at the top of `styles.css`. `e2e/type.mjs` checks this on every screen the e2e
  runs screenshot. The glow ramp lives in `src/app/glow.ts`; `scripts/art.mjs` copies it for the link
  preview image.
- Controls come in three families, so an action never looks like a choice: buttons are filled blocks with
  corners (`.button`; `primary` is lamp-filled); choices are pills (`.chip`, `.toggle`) or pills in a
  recessed track (`.segmented`); links and quiet actions (`a`, `.text-button`) are underlined words with
  no frame. A choice repeated on every row of a list is `.toggle.quiet`: muted words whose frame shows on
  hover, focus and when on. No cards inside cards: nest with a rule or an open column.
- Dependencies earn their way in; add one only when a change needs it.
