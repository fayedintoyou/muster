# Comparing raid logs in muster

Goal: a guild member opens one page, picks a raid night, a boss and a player, and sees how that player
compares with top-ranked players of the same class and spec on the same boss, with a short ranked list of
what to change. No CSV downloads, no hunting for someone to compare with. WoW Forever first.

Source: Faye, 2026-12-15. This reverses "logs" under "Not doing" in `ideas.md`. Reviewed once before
implementation (Claude Opus 5.5, 2026-12-15: not ready; three blockers, seven majors, all answered below).

Comparing a group's wipe with a kill is the next piece of work and gets its own plan after slice 3. It is
not in this one: it needs its own measurements (deaths and damage-taken tables, a boss-health graph) and a
definition of which wipe to show.

## Rules this work follows

- **No model in muster.** Numbers, findings, their order and their wording all come from code, so the same
  log always gives the same page. A "copy for chat" button hands over a compact text bundle for anyone who
  wants to ask a chat model open questions.
- **For the guild, no shaming machinery.** The page's address carries a key, like the crafting page, so it
  is for people the guild gives the link to, and it is never indexed. It is not behind a sign-in: anyone
  holding the link can read it. Muster adds no leaderboards and no "worst of the night": the list of
  players on a fight shows names, classes and specs in the report's own order, with no numbers and no
  sorting. Nothing about a person is posted to Discord, and a shared link's preview names no player and
  no finding.
- **Separate what a player controls from what they don't.** Rotation and consumables are theirs. Another
  player's buff, group make-up and fight length are the group's.

## What was measured (2026-12-15, Faye's API client, guild 842090)

- Forever data is served by `https://www.warcraftlogs.com/api/v2/client` (GraphQL), with a token from
  `/oauth/token` by client credentials. The token lasts 360 days. Zones: Onyxia 3001, Hyjal Summit 3002,
  Barrow Deeps 3003. The guild resolves by `guildData.guild(id: 842090)`; server `normal`, region `US`.
- The budget is 1,000 points an hour for this client (`rateLimitData`, itself 1 point as a query of its
  own and free inside another). Each `table` field costs about 1 point; aliasing several reports into one
  request saves requests, not points; asking again costs again.
- A report's fights, players and `playerDetails` (specs) cost about 1 point each.
- `worldData.encounter(id).characterRankings(className, specName, metric)`: 1 point for 100 players, each
  with the report code and fight id of their ranked kill.
- **One player on one fight is 3 points, with no lookup of ids first:** `table(dataType: Casts, viewBy:
  Ability, filterExpression: 'source.name = "<full name>"')`, the same for `DamageDone`, and
  `table(dataType: Buffs, filterExpression: 'target.name = "<full name>"')`. Buff entries carry `bands`
  (start and end of each time the buff was up). Without `viewBy: Ability` a table lists only each
  player's top five abilities.
- So a comparison group of ten costs about 31 points, and the player's own fight 3.
- Data quirks found: one spell can appear as two entries with the same name and different ids (Seal of
  Command), which must be added together; rankings give a full two-part name ("End Fury"), which matches
  `source.name`; a buff can go by different names in different groups (Blessing of Kings and Greater
  Blessing of Kings); a top-ten comparison had kills a minute shorter than ours.
- Not measured: pets (a hunter's or warlock's fight), healers, CPU time on the deployed Worker, how
  Warcraft Logs answers when the budget is spent. Slice 1's trial and slice 2's preview check cover these.
- Not done: the API terms (keeping data, attribution) are unread. The site puts a human check in front of
  them, so Faye reads them. See "Before production".

## The budget

A group is the ten ranked players for one boss and one spec. It is shared by everyone of that spec, and
ranked kills never change, so a group is fetched once and kept for seven days.

| | points |
|---|---|
| A group (rankings + ten players × 3 tables) | 31 |
| One of our players on one fight | 3 |
| A night's report (fights, players, specs) | 3 |
| Hyjal Summit, all 13 bosses × about 12 specs, groups | about 4,800 |
| Barrow Deeps, 8 bosses × about 8 specs, groups | about 2,000 |

The hour after a raid cannot fetch every group on demand, so:

- **On demand first.** Opening a comparison whose group is not kept puts it at the front of the object's
  queue. The page shows "fetching ten ranked kills to compare with" with a count, and checks back every
  two seconds. A group takes four requests.
- **Filled in ahead.** When a new report appears for the guild, the object queues the groups for the
  bosses killed in it and the specs that were there, and works through them from its alarm, spending at
  most 500 points an hour on this. A full Hyjal night is ready in about ten hours; whatever someone opens
  first jumps the queue.
- **One runner.** Only the alarm fetches from Warcraft Logs. Requests add to the queue and read what is
  kept; they never fetch. So two people opening one link cause one fetch, and two different comparisons
  cannot both spend the last points. The runner takes a job only if the points spent this hour (from the
  last answer's `rateLimitData`) plus the job's cost stay under 900, and under 500 for filling ahead.
  Otherwise it sleeps until the reset, and the page says when that is.

## Decisions

1. **Address:** `/logs/<guild id>/<key>` for the guild's nights, and
   `/logs/<guild id>/<key>/<report>/<fight>/<player>` for one comparison (the player as the index of
   their row in that fight's list, so no name is in the address). `<guild id>` is the Warcraft Logs guild
   id; `<key>` is 12 characters, made when the guild is set up. `/logs/*` joins `run_worker_first`; the
   page is served `noindex`, with a preview title of "raid logs · <guild name>" and nothing else.
   `/api/logs/…` is wired in `worker/index.ts` before `api()`, as crafting's is.
2. **Which guilds:** `LOGS_GUILDS`, a Worker var of `id:key` pairs (`842090:<key>` to start; the key is
   not a secret of any weight, it only keeps the address unlisted). Any other id or key gets the same
   "this page doesn't exist". With `WCL_CLIENT_SECRET` unset the page says logs aren't set up, and nothing
   is fetched: that is how production stays dark until "Before production" is done.
3. **Storage:** one new SQLite Durable Object class, `LogsObject` (binding `LOGS`, migration `v4`, also
   bound in `preview`), one instance per Warcraft Logs guild id. Permanent from the first merge.
4. **What is kept:** only what the fact sheet needs, never Warcraft Logs' raw answers.
   - the guild's report list (code, title, start, end, zone): refreshed when older than 10 minutes, and
     only by the page for the nights list, never because an unknown report was asked for;
   - a report's fights, players and specs: kept for good once the report ended over six hours ago,
     otherwise 10 minutes;
   - a player's fact sheet for a fight (a few KB): the same rule;
   - a group (its ten players' fact sheets, names and report links): seven days, then chosen again;
   - a comparison is not stored. It is computed on each request from the kept fact sheets, which is
     cheap, so changing a rule needs no refetch and no version numbers.
5. **Input from the address** is checked before use: the report code against a pattern and against the
   guild's kept report list; the fight against that report's fights; the player index against that
   fight's players. All values reach Warcraft Logs as GraphQL variables, never pasted into a query.
6. **One module talks to Warcraft Logs** (`worker/logs/wcl.ts`), using `WCL_ORIGIN` (a var,
   `https://www.warcraftlogs.com`), `WCL_CLIENT_ID` (a var) and `WCL_CLIENT_SECRET` (a secret). The query
   texts live in `src/core/logs/queries.ts`, one named constant each, so the Worker, the trial script and
   the end-to-end stand-in all use the same ones. `LOGS_FILL` (a var, `1`; `0` in `preview`) turns filling
   ahead off, so the preview does not spend production's hour: both use Faye's one client.
7. **Who can be compared, in this version.** Kills only: rankings are of kills, so a wipe has nothing to
   stand beside. A player needs a spec in `playerDetails`; without one the page says Warcraft Logs
   recorded no spec. Damage dealers get every finding. Healers and tanks get buff and consumable findings
   only, and the page says so: their cast counts follow what the fight asked of them.
8. **The comparison group, by rule.** From the first page of rankings for the boss, class and spec (by
   damage; by healing for healers): **the first ten ranked players**. The group is shared by everyone of
   that spec, so it cannot be picked to suit one player's fight length. The page states their kill
   lengths beside ours ("their kills ran 171 to 244 seconds;
   yours ran 269"). Every figure that depends on length is a rate (per minute, per second, share of the
   fight). The viewer can also pick any one of the ten to compare with alone, which is what Faye does by
   hand today. A nearer group (players a step ahead) is in "Later".
9. **The fact sheet** (`src/core/logs/facts.ts`, pure). For one player on one fight: fight length; total
   damage (or healing) per second; casts per minute overall and by ability; damage per second by source;
   uptime of each buff as a share of the fight. Entries with the same name are merged: casts and damage
   added; buff time spans joined (overlaps counted once) before the share is taken. Whatever the tables
   return for the player is used as is; a pet's rows keep the names Warcraft Logs gives them.
10. **Findings by rule** (`src/core/logs/findings.ts`, pure). The median of a row is over all ten in the
    group, a player without the row counting as 0. A row becomes a finding when:
    - **buff:** uptime at least 20 points under the median, and at least 7 of the ten had it;
    - **cast less:** casts per minute at least 25% under the median, and at least 7 of the ten cast it;
    - **cast more** (worded as a question, since it may have been assigned): the median is above 0, and
      the player casts it at least twice as often and at least 1 a minute more.
    A row the player has and none of the ten has is never a finding; it goes under "not compared", so a
    naming mismatch cannot read as a fault. With one player picked from the ten, "7 of ten" becomes "that
    player had it" and the median is their figure.
    Each row has a kind from a hand-kept table (`src/core/logs/tags.json`, keyed by spell id, with names
    that mean the same buff grouped): `consumable`, `own` (the player's own abilities and buffs), `group`
    (someone else's buff or totem). A row not in the table is `unknown`. The table is built from the ids
    and names actually seen in the trial fights, not from memory of the game.
    Order: consumables, then `own` buffs and casts, then questions; within each, by the gap relative to
    the median, largest first; ties by name. `group` and `unknown` rows that meet a rule go in a separate
    section, "not yours alone". Five findings show first, the rest behind "show all".
    The thresholds are named constants at the top of the file. They are a first guess from one fight; the
    trial in slice 1 is where they get set.
11. **Wording from templates** (`src/core/logs/words.ts`), one per finding type, filled with the numbers:
    "Supreme Power was up 39% of your fight. All 10 of the comparison players had it up, for 100%."
    Nothing says "you should". The "copy for chat" bundle is the fact sheet and the group's medians as
    plain text, from the same module.

## Slices

Each is one pull request that passes CI on its own. The first three build the feature; Faye sees it at the
end of slice 3.

1. **The rules, and a trial on real fights.** `src/core/logs/` (types, queries, facts, findings, words,
   tags). `scripts/logs/try.mjs <report> <fight> <player name>` fetches with the real client (id and
   secret from the environment; it writes no token or answer into the repository) and prints the fact
   sheet, the findings and the bundle. Before this slice is done, the trial is run on five kills across
   at least a melee, a caster, a hunter or warlock and a healer; the findings go to Faye, and the
   thresholds and `tags.json` are set from them. Nothing recorded from Warcraft Logs is committed.
   Tests: one core test file (reason for a core test: the rules are the product, are pure and run in
   Node). It uses small hand-made inputs in the tables' shape, with made-up names, for: the merged
   same-name entries and joined buff spans; each rule firing and not firing at its threshold; a row only
   the player has; a median of 0; fewer than 7 of ten; the order; one-of-ten mode.
2. **The Worker.** `worker/logs/` (the Warcraft Logs module, `LogsObject` with its queue and alarm,
   routes), the vars, `wrangler.jsonc`, `npm run types`. `e2e/logs.mjs` (added to `together.mjs` and the
   `integrations` job) starts a small server that plays Warcraft Logs with **made-up** fights in the
   real answers' shape, matching on the query's name and variables and counting requests. It checks, over
   the API only: a guild or key not in `LOGS_GUILDS` is refused; a comparison is queued, then ready; a
   second request for it makes no upstream request; two requests at once make one fetch; with the stand-in
   reporting 950 points spent, kept comparisons are served and a new one waits with a reset time; a
   report code not in the guild's list is refused without a refresh; with no secret, "not set up".
   On `muster-preview`, with the real client, one real comparison is run and its CPU time read from the
   Worker's logs; if a request goes over the free plan's limit, the batch sizes come down before merge.
3. **The page.** `/logs/<guild>/<key>`: nights, then kills (wipes listed, not selectable), then players,
   then the comparison: findings, "not yours alone", "not compared", the full fact sheet behind a
   disclosure, the group with links to each report on Warcraft Logs, pick-one-of-ten, "copy for chat",
   and the waiting state. `e2e/logs.mjs` gains one browser journey against the same stand-in: open the
   guild, pick the night, kill and player, wait through "fetching", see the expected first finding, pick
   one of the ten, copy the bundle. Screenshots at phone and desktop through `type.mjs`. This slice comes
   to Faye as a preview link before it merges.

## Before production

- Faye reads the Warcraft Logs API terms. If they limit keeping data, decision 4's durations change; if
  they ask for attribution, the page carries it.
- `WCL_CLIENT_ID` and `LOGS_GUILDS` set, and `WCL_CLIENT_SECRET` put on `muster` (`wrangler secret put`).
- `ideas.md` updated: logs move out of "Not doing".

## Later

- The group view: a wipe beside a kill (its own plan).
- A nearer comparison group; tanks (damage taken, mitigation uptime) and healers (overhealing, mana);
  comparing with a guildmate or with your own earlier kill; share of the fight spent not casting.
- A link from a hub and from a raid night's Discord post; matching hub members to characters.
- A second API client for the preview; other games on the same API.
