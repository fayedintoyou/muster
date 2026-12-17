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
- Crafting (`/craft`, from anvil) lives in `src/core/crafting/` (same rule as `src/core/`), `worker/crafting/` and
  `scripts/crafting/`. `CraftingObject` is named by the Discord server's id and holds that server's characters,
  recipes and board; its tables and stored ids are anvil's, so add tables rather than altering them. Every Discord
  call it makes is a `Calls` from `Wire.under`, and its alarm takes only as many due items as its meter has room
  for, marking each done after Discord answers. A button or form id starts with `craft:` and carries no server id.
- A hub shows its server's crafting through `GET /api/polls/:id/crafting` (`docs/ux/crafting-in-hub.md`): `matchCrafters`
  (`src/core/crafting/hub.ts`) runs on the Worker, because its inputs carry Discord ids and its output must not. Its two
  object methods, `PollObject.craftingSource` and `CraftingObject.forHub`, are reads: no write, no key made, no alarm, no
  `recipes` table. `/api/craft/g/…` is sent without each character's `owner`.
- A recipe's id is the crafting spell's id, and logged recipes are stored by it. Don't renumber, and keep
  `scripts/crafting/recipes.mjs` producing spell ids. Profession ids (`firstaid`, …) are stored too.
- `src/core/crafting/recipes.json`, `crafting.json` and `wowhead.json` are generated: change
  `scripts/crafting/recipes.mjs` and run `npm run craft:recipes`, then `npm run craft:wowhead` (item names and
  cooldown lengths from Wowhead's Forever tooltips), never edit them by hand. Moving the pinned commits there is
  how the list gets updated for a new game patch. `npm run craft:audit` checks the list.
- Only `trainer` recipes are assumed known from a skill level. A specialty's recipes (Elemental Leatherworking,
  Gnomish Engineering…) are `specialty` even when a trainer teaches them, since muster doesn't know who took
  which; `SPECIALTY_TRAINERS` in `scripts/crafting/sources.mjs` names those trainers. When unsure how a recipe is
  learned, leave it not `trainer`: then it must be logged, which is better than claiming someone can make it.
- `/craft recipe edit` links (`/craft/edit/<server>/<token>`) act as the person who asked, for two hours. Treat the
  token like a password: no-store, noindex, no referrer, and every save goes through the same ownership checks.
- `worker/crafting/commands.ts` is loaded by plain Node (`scripts/discord-setup.mjs --craft <server id>`), so it
  imports only `src/core/crafting/types.ts` and `raids.ts`, with `.ts` extensions. Nothing registers `/craft` for
  every server: that flag adds it to one.
- Raid logs (`/logs`, see `docs/logs.md`) live in `src/core/logs/` (same rule as `src/core/`) and `worker/logs/`.
  `LogsObject` is named by the Warcraft Logs guild id. Only its alarm fetches from Warcraft Logs, and only through
  `worker/logs/wcl.ts`; a request reads what is kept and adds a job (one per key), and never waits on Warcraft Logs.
  Keep `LOGS_GUILDS` and `WCL_CLIENT_SECRET` out of every file: they are Worker secrets.
- `/api/craft/admin/…` (moving a server's crafting in from anvil, `docs/crafting-migration.md`) exists only while the
  Worker secret `CRAFT_MIGRATE_KEY` is set: without it, or with another bearer, every path there is a 404. The key is
  checked before any body is read or object touched, and is never logged. Its code (`worker/crafting/admin.ts`,
  `dump.ts`, `importFromAnvil`, `clear`, `status`) goes once the move is over.
- Dependencies earn their way in; add one only when a change needs it.
