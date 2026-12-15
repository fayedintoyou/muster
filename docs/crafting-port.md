# Bringing anvil's crafting into muster

Goal: everything anvil does (who can craft what, for a Discord server) works inside muster, from muster's
own Worker, bot and site. anvil itself keeps running untouched until a later migration. Source: anvil at
commit `d916665` (`~/anvil`), whose README is the feature list to match.

## What is in and out

In, at full parity with anvil:

- Logging: professions and skill, logged recipes one at a time, by pasted list, and by the private
  two-hour checklist link; give, drop and forget a character; the "last character used" default.
- Asking: who can make something, requests with claim / done / cancel buttons and a crafter's note,
  Wowhead and in-game links, quantities and material totals.
- The guild's collection: the self-editing board, first-in-guild cheers, bounties, the Sunday digest,
  coverage per profession, what to level, which professions the guild is short of.
- Cooldowns and their ready messages; the monthly stale reminder and its off switch.
- Raid prep for a headcount, with ask buttons.
- The guild crafting page and the checklist page, with link previews.
- The recipe data, its generator scripts and its audit, with `NOTICE.md` for the two MIT sources.

Out, each a later piece of work:

- Registering the command for every server. Nothing in this work makes the command appear in any
  Discord server; see "Not launched" below.
- A crafting tab or links inside a hub page, and tying crafting characters to a hub's people and alts.
- Moving anvil's data, redirecting anvil.fayelore.com, retiring the anvil bot.

## Decisions

1. **One command.** anvil's fourteen commands become one, `/craft`, with anvil's commands as its
   subcommands and groups: `/craft whocan`, `/craft want`, `/craft prof set`, `/craft recipe add`,
   `/craft bounty list`, `/craft cooldown used`, and so on, with the same options. `/craft board` can no
   longer be hidden from non-officers by Discord (that setting is per command), so the Worker's own
   Manage Server check is what protects it, as it already did. Discord caps one command's combined
   names, descriptions and choice values at 8,000 characters (its application-commands page); anvil's
   fourteen add up to about 4,070 as one. A unit test adds up `/craft` and fails over the cap (reason
   for a unit test: only real Discord would otherwise show it). Nesting is command, group, subcommand
   and no deeper, which anvil's tree fits.
   One adapter turns a `/craft` interaction back into the shape anvil's handlers read (the old command
   name, its subcommand, its options) before any handler runs, for commands and for autocomplete.
   anvil's handlers branch on the command's name (`whocan`, `want` and `bounty` search every recipe;
   the rest search one character's), so without the adapter those branches go quietly wrong.
2. **Data stays per Discord server, in its own object.** A new SQLite Durable Object class,
   `CraftingObject` (binding `CRAFTING`, migration `v3`, also bound in the `preview` environment),
   named by the Discord server's id, with anvil's existing tables and stored ids unchanged; new tables
   may be added. Crafting works in any server the bot is in, whether or not a hub is connected, and the
   later data move is a copy of rows. It is not folded into `PollObject` or the existing `GuildObject`.
   The class name and the migration are permanent from the first merge, since `main` deploys.
3. **One door for Discord.** Interactions keep arriving at `/discord/interactions` and pass muster's
   signature and replay check once. `worker/bot.ts` hands over to the crafting handlers for the `craft`
   command, its autocomplete (interaction type 4, which muster does not handle today), and any button
   or form whose id starts with `craft:` (`craft:req:…`, `craft:reqnote:…`, `craft:prep:…`,
   `craft:bulk:…`). muster already parses `m:`, `b:`, `bs:`, `c:`, `j:`, `s:`, `r:`, `aw:`, `raider`
   and `raider-help`; `craft:` is checked before them and matches none. No id carries a server's id:
   the object is always chosen by the signed interaction's `guild_id`. The request-done ping is sent
   after the reply, so `ctx` (for `waitUntil`) is passed down from the Worker's `fetch`.
4. **Calls to Discord follow muster's rule.** anvil calls Discord with a bare `fetch`. In muster every
   bot call goes through `worker/discord-api.ts`, is counted on a meter (50 fetches per invocation on
   the free plan) and carries `allowed_mentions`. `Wire` and `Calls` take an `Env`, a meter and two
   guard closures, so `CraftingObject` uses them as they are. anvil's alarm can pass 50 fetches today
   (a direct message is two fetches, and the stale check messages every stale owner in one run), and it
   marks each item done before sending it, so anything that fails is lost. In muster:
   - a run takes only as many due items as its meter has room for; the rest wait for the next run;
   - an item is marked done after Discord answers, whether it accepted or refused for good (closed
     DMs); a failure that may pass leaves it due;
   - channel posts carry a nonce, so a post whose answer was lost isn't doubled;
   - the DM channel opened for a person is kept (a new table), as `Calls.dm` expects;
   - guards: a board edit holds only while that is still the board's channel and message; posts in
     the board's channel hold while the channel is unchanged; direct messages are `regardless`.
   `discord-calls.test.ts` reads only `worker/*.ts` today and names its exceptions by bare file name;
   it is widened to subfolders, with exceptions by relative path, so `worker/crafting/` is held to it.
   The follow-up through an interaction's own token is added to discord-api.ts rather than excused.
5. **Raid prep reads the hub in-process.** `/craft raid` keeps its options (`muster:` becomes `hub:`,
   since a hub is what muster calls it); a hub link is read through the `POLLS` binding, not a service
   binding or fetch. With neither `hub:` nor `raiders:`, it uses the hub connected to the channel if
   there is one. Three things anvil gets wrong against today's muster are fixed on the way: it reads
   `poll.name` (the field is `title`); it rejects the links muster's own cards carry
   (`/e/<id>?raid=<owner>&night=<night>`); and it counts everyone in the hub, which is the whole guild,
   not one raid. A link that names a night counts that night's people who are in; otherwise the count
   is the hub's people, never more than the raid holds.
6. **Addresses.** `/e/…` is already a hub's address in muster, so:
   - `/craft/<server>/<key>`: the guild crafting page; `/api/craft/g/<server>/<key>` its data.
   - `/craft/edit/<server>/<token>`: the private checklist; `/api/craft/e/<server>/<token>` its data.
   - `/craft/*` joins `run_worker_first`. Same headers as anvil: no-store and noindex on both, and
     no-referrer on the checklist. `/api/craft/…` is matched before muster's `api()`, which answers
     404 to anything but polls and auth.
   - The link preview sets every tag muster's page has (`og:image` and the `twitter:` ones too), so a
     crafting link doesn't unfurl with a hub's title or picture.
   - Links the bot gives out, and the board's stored address, come from muster's `origin()`
     (`SITE_ORIGIN`), not the request's.
7. **Where the code goes.** `src/core/crafting/` (anvil's `src/core`, still free of React, DOM and
   Worker APIs), `worker/crafting/` (object, handlers, formatting, board, raid prep, command list),
   `src/app/crafting/` (the two pages), `scripts/crafting/` (recipes, wowhead, audit, sources). The two
   pages load as their own chunk, so a hub page does not download 2,228 recipes.
8. **Words.** Text that says "anvil" says "muster", command names in help text gain the `/craft`
   prefix, and nothing else is reworded.
9. **Look.** The two pages use muster's tokens, type sizes and three control families, and pass
   `e2e/type.mjs`. They are reachable only by a link the bot gives out.

## Not launched

`scripts/discord-setup.mjs` keeps registering exactly what it registers now. It gains one flag,
`--craft <server id>`, which adds `/craft` to that one server (a POST to that server's commands, then
exit, as `--raider-only` does: it must not re-send the global list or replace the server's own). The
command list lives in `worker/crafting/commands.ts`, loadable by plain Node as anvil's is: it and its
two imports use `.ts` extensions, so both tsconfigs gain `allowImportingTsExtensions` and `engines`
rises to Node 22.18, where Node strips types unasked. Until someone runs that flag, no server shows
`/craft`; the Worker would answer it, but nobody can type it. A server given the flag talks to the
live Worker, since the app's interactions address is production's.

## Tests

The full suite takes about 12 minutes and that is already too long, so this work ports anvil's tests
and adds almost none:

- `e2e/craft.mjs`: anvil's `e2e/run.mjs` against muster's Worker, signing as Discord does, standing in
  for Discord's API, and checking both pages in Chrome at phone and desktop sizes with shots in
  `e2e/shots/`. anvil's run starts two Workers one after the other; here both start at once, and the
  file runs beside `bot.mjs` rather than after it, so the suite's wall time grows by little. The pull
  request states the suite's seconds before and after, measured, with the commands used.
  The stand-in's paths gain muster's `/api/v10` prefix (`DISCORD_API` held it; `DISCORD_ORIGIN` does
  not), `MUSTER_API` goes, and anvil's `TIME_SCALE` and `BOARD_DELAY_MS` move to `worker/env.d.ts`
  as end-to-end-only, renamed `CRAFT_TIME_SCALE` and `CRAFT_BOARD_DELAY_MS`, with a note that the
  scale multiplies durations where muster's `BOT_*_SPEED` divide them.
- anvil's `core.test.ts`, moved with the core.
- New: the command-size check above, the widened `discord-calls.test.ts`, and one end-to-end case for
  an alarm with more due than one run can send: all of it arrives over the following runs, once each.

## Slices

1. **Worker and Discord** (one pull request): core, data and scripts; `CraftingObject` and its
   migration; the `/craft` command, routing and the setup flag; the four `/craft` and `/api/craft`
   routes with link previews; the Discord half of `e2e/craft.mjs`; `AGENTS.md` gains anvil's rules that
   still hold (recipe and profession ids are stored, the JSON files are generated, only `trainer`
   recipes are assumed, checklist tokens are passwords, the command list loads under plain Node);
   `NOTICE.md`. Until the second slice, a `/craft/…` page shows muster's "Nothing here" screen, which
   is acceptable while nothing gives out the link.
2. **The two pages** (second pull request, after the first): `src/app/crafting/`, the lazy chunk, and
   the page half of `e2e/craft.mjs` with its shots.

## What a review will check

- Each line of anvil's README feature list, tried through the real interface.
- No bare call to Discord under `worker/crafting/`; every message carries `allowed_mentions`; an alarm
  with more due than fits one run finishes on the next without losing or doubling a message.
- Reads and writes of one change in `CraftingObject` have no `await` between them.
- An existing muster button, form or command still reaches its old handler, and a `c:` id from one
  server can't act on another server's data.
- Ownership: only a character's owner or someone with Manage Server changes it, on Discord and through
  a checklist link; an expired or wrong token gets nothing.
- anvil's tables and stored ids are unchanged.
- The hub page's first load did not grow by the recipe data.

## Trying Effect in the crafting alarm

`worker/crafting/alarm.ts` runs one alarm and decides how to resume it. A board change defers
unfinished work. A refused token holds the entire guild. Other failures back off from 30 seconds
to ten minutes, with a partial answer resetting the wait to 30 seconds.

`CraftingObject` still owns SQLite, the Discord meter and guards, and the actual Cloudflare alarm.
It can bring an ordinary retry forward for a newly due cooldown or digest. Keep delivery sequential.
Replaying a whole batch could send messages twice, and an in-memory timer would disappear if
the object were evicted. A storage error must reach the Worker runtime.

Run `npx vitest run worker/crafting/alarm.test.ts` for the scheduling policy. The simulated week
advances Effect's clock directly to each requested wake time. It supplies delivery outcomes, so
it does not test SQL or Discord. Run `npm run build && node e2e/craft.mjs` for the Worker,
browser and local Discord stand-in, including the 60-message backlog and outages.

The first local Wrangler dry run against `a998132` went from 182.65 to 204.76 KiB compressed.
Check that cost again with `npx wrangler deploy --dry-run` before extending the experiment.
