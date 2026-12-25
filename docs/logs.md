# Comparing raid logs in muster

Goal: a guild member opens one page, picks a raid night, a boss and a player, and sees how that player
compares with top-ranked players of the same class and spec on the same boss, with a short ranked list of
what to change. No CSV downloads, no hunting for someone to compare with. WoW Forever first.

Source: Faye, 2026-12-15. This reverses "logs" under "Not doing" in `ideas.md`. Reviewed once before
implementation by two fresh reviewers (Claude Opus 5.5, 2026-12-15); both rounds' findings are answered below.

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

## What people want from a comparison

How WoWAnalyzer (suggestions ranked from major to minor, a checklist, downtime), Warcraft Logs' own guides (compare one
category at a time and note one to three differences) and Wipefest (insights per mechanic, deaths, consumables for
the raid) present logs points the same way:

- A verdict first: one line and one picture of how the kill went, before any list.
- The few largest things first, largest first, with the small things out of the way.
- A fixed order people learn: before the pull, where the damage went, how often things were pressed.
- What depends on the group (a totem, someone else's buff) kept apart from what the player controls.
- Figures compared by eye, as paired bars with the numbers beside them, not read out as sentences.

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
- **The three base tables cost 3 points, asked for by actor id:** `table(fightIDs, dataType: Casts,
  sourceID: <actor>)`, the same for `DamageDone` (or `Healing`), and `table(fightIDs, dataType: Buffs,
  sourceID: <actor>)` (for Buffs, `sourceID` means the player wearing the buff). With `sourceID` the default
  view already lists every ability, so `viewBy` is not needed. Buff entries carry `bands` (start and end of
  each time the buff was up).
- Guild healer sheets read up to 5,000 damage events with resources, 10,000 healing events and a
  damage-by-ability table. In eight-second windows, tally positive heals on participating players after
  their first hit, separating the selected healer from other sources. Exclude absorbs. A target-owned
  health sample at or below half with no positive heal within three seconds prompts review only if
  both players survive that interval. Skip windows from the healer's first death onward. Never infer
  a missed save, range or assignments. Incomplete pages suppress the review. Show up to three windows
  with at least 16 seconds between starts, prioritizing low samples then damage. Name the leading
  damage ability and use encounter notes for its response. Keep only the summaries.
- Holy paladins see rank mixes for Holy Shock, Light's Vigil, Flash of Light and Holy Light when a
  higher rank was used by at least 70% of ranked players. Compare the median of each player's
  combined rate across ranks. Intentional lower ranks are valid.
- Guild damage and tank sheets also request up to 1,000 Windfury Totem events, 5,000 raid melee events
  (DamageDone, ability 1), and 100 Windfury casts in the five minutes before the pull.
  Count only participating players for the comparison, including players with melee events and no Windfury hits.
  The [Forever spell description](https://warcraftforever.wiki/wiki/Shaman) gives a five-minute lifetime
  and a 30-yard raid-wide radius. A cast does not establish continuous coverage. Ranked sheets stay unchanged. Only derived counts,
  cast offsets and the review are stored. Missing or paginated answers suppress the timeline.
  Each 30-second window with at least three melee events and zero personal Windfury hits is highlighted.
  The first such window with no raid hits and the busiest melee window with at least three hits from others prompt checks.
  These are investigation thresholds, never eligibility, party membership, range or uptime estimates.
  A buff percentage requires actual aura bands. The event filter uses the English ability name.
- **A name filter does not work for buffs.** `filterExpression: 'target.name = "…"'` on the Buffs table
  returned only the auras applied during the fight, so everything already up at the pull (elixirs, food,
  blessings, raid buffs) was missing; the first trial read as if none of the ranked players had any. With
  `sourceID` those buffs are there. No name is sent to Warcraft Logs at all.
- A ranked player's actor id comes from that report's `masterData { actors(type: "Player") { id name subType
  server } }`: the actor whose `name` equals the ranked name (or `name + ' ' + server` does) and whose
  `subType` is the class. Ten reports' actors can be asked for in one aliased request, about a point each.
- So a comparison group of ten costs about 41 points (rankings 1, ten reports' actors 10, ten sheets 30), in
  five requests, and the player's own fight 3.
- Data quirks found: one spell can appear as two entries with the same name and different ids (Seal of
  Command), which must be added together; rankings give a full two-part name ("Ana Brightwell"), which is what a report's player list carries (the name, or the name and server
  split across two fields); a buff can go by different names in different groups (Blessing of Kings and Greater
  Blessing of Kings); a top-ten comparison had kills a minute shorter than ours.
- Not measured: pets (a hunter's or warlock's fight), healers, CPU time on the deployed Worker, how
  Warcraft Logs answers when the budget is spent. Slice 1's trial and slice 2's preview check cover these.
- Not done: the API terms (keeping data, attribution) are unread. The site puts a human check in front of
  them, so Faye reads them. See "Production checklist".

## Evidence behind a comparison

- Every sheet retains reported direct hits, ticks, criticals, misses and overhealing. Merge same-name
  spell ranks before calculating rates. Each reference is the median of individually calculated values,
  or the selected kill. Hit statistics use only available rows, with sample size when smaller than the group.
  Total output per second still treats an absent source as zero. These medians need not multiply back to the total.
- The guild sheet also reads up to 1,500 player casts, 100 deaths and 250 selected totem casts. Raid melee
  and Windfury pages are for damage and tank sheets. Ranked sheets stay on the three base tables. Version
  guild evidence separately so a change to event analysis can reuse the ranked group.
- Keep derived values only. Timings are relative to the pull. Half-open 30-second windows include the final
  endpoint in the last window. Count positive damage for landed swings. Keep all attempts separately in
  Windfury's original per-raider table. Show intervals between casts or landed swings without assuming
  the ability was available. A missing or incomplete page suppresses that track. A missing aura is unknown.
- Movement sums straight segments between player cast positions within a window. Mana is the lowest
  sampled value. Position ownership follows resourceActor (1 source, 2 target). Compare matching maps
  only, dividing coordinate differences by 100. A proximity sample requires a player cast within 1.5s
  after a Windfury placement. Never infer continuous range or totem lifetime from a sample.
- The raid review looks between observed Windfury strikes on the same target instance, allowing one
  intervening strike. Require at least 30 seconds and 40 normal damaging melee hits by at least three
  players. Show the qualifying interval with the most melee hits, its target displacement and the
  same target outside the interval. This retrospective selection is exploratory. It is not a probability
  test, an estimate of eligible attacks, or a finding about a shaman’s performance.
- The timeline, ability details and chat export share the same observations. Comparison sheets discard raw events and coordinates after processing.

## Pull replays

Selecting a kill or wipe on the night opens replay. Old `?night=…&kill=…` links open the same view.
Use the fight links to move between replay, raid view and the kill roster (`?players=1`).
Tap a marker, or `follow` in the list below, to follow someone: the others dim, their last ten seconds are drawn and
a kill links to their comparison. The names in the list link there too, also while positions load or when a replay is
unavailable. Wipes have no comparisons.

`&t=<seconds>` starts the replay there and `&who=<actor>` follows that person; a value that doesn't fit the pull is ignored.
The moments above the field (`src/core/logs/replayMoments.ts`) are deaths within ten seconds of the first, and people seen at
15% health or under who lived: at most six, deaths first, in time order. The cast named with one is what came in the
five seconds before, not a cause. The caption below the field is the guide's line for a noted cast (`encounters.json`).
Names show for whoever is followed, dying or under 25%, six at most, and are left out where they would overlap.

The fight URL and API use
`?replay=1` behind the usual guild, report and encounter checks. Only this request queues a replay.
The alarm reads up to 20 pages of 1,500 friendly casts with resources, one page per run.
The first page adds up to 1,500 damage taken samples and separate deaths and resurrections.
The first cast request uses the fight ID alone. Later pages specify the cursor and fight end. A missing or stalled cursor,
an oversize result or an unfinished final page leaves the summary available without playback.
Derived tracks expire after ten minutes for recent reports and one day for settled ones.
Expired entries are removed on the next alarm. Raw events are never saved.

Coordinates belong to resourceActor and are stored in tenths of a yard relative to the game axes.
Pulls with positions on multiple maps are unavailable. A character appears at the first observation. Gaps above 3.5 seconds
fade the last observation, and deaths stop interpolation until a resurrection and a fresh sample.
The floor is schematic. Boss health uses the raid graph’s first boss series. Well of Sorrow shows
Power Overwhelming stacks only when the aura events fit in one page. Kills link to comparisons.
The browser tests in `e2e/logs.mjs` use fictional named characters and a paged Warcraft Logs stand-in.

## The budget

A group is the ten ranked players for one boss and one spec. It is shared by everyone of that spec, and
ranked kills never change, so a group is fetched once and kept for seven days.

| | points |
|---|---|
| A group (rankings 1 + ten reports' actors 10 + ten players × 3 tables 30) | 41 |
| One of our players on one fight | 3 base tables plus event fields, 12 reserved |
| A night's report (fights, players, specs) | 3 |
| Hyjal Summit, all 13 bosses × about 12 specs, groups | about 6,400 |
| Barrow Deeps, 8 bosses × about 8 specs, groups | about 2,600 |

Everything is fetched on demand, about 21 new groups an hour. Opening a comparison whose group is not
kept waits a few seconds; a whole spec's night is then kept for the week. Filling groups in ahead of time
is in "Later", to add if real use shows long waits.

### The runner

Only the object's alarm fetches from Warcraft Logs. Requests add jobs to a queue table and read what is
kept; they never fetch. So two people opening one link cause one fetch, and two comparisons cannot both
spend the last points. The shape follows crafting's alarm (`worker/crafting/object.ts`: `wake`,
`nextAlarm`, the meter).

| Job | Key (one job per key at a time) | Points | Requests |
|---|---|---|---|
| the guild's report list | `reports` | 24 reserved (list, 3 zones, up to 20 reports) | 1 plus one batch for uncached encounters |
| a report's fights (with the actor ids in each, `friendlyPlayers`), players, specs | `report/<code>` | 3 | 2 (the fights, then `playerDetails`, which needs the fight ids) |
| one of our players on a fight | `sheet/<code>/<fight>/<actor>` | 28 reserved | 1 plus a shared per-kill roster read on a cache miss |
| a group | `group3/<encounter>/<class>/<spec>/<role>` | 41 (11, then 3 a sheet) | about 7, one step a run: the rankings and the first ten ranked players' actors; then the sheets, 3 to a request; a replacement round is its actors, then its sheets |

- Jobs run in the order they were asked for. Adding a job whose key is already queued does nothing.
- A request that adds a job wakes the alarm (crafting's `wake` rule). At the end of each run the next
  alarm is worked out from what is stored: now if jobs remain and the budget allows, the reset time if
  the budget is why they wait, none if the queue is empty.
- One alarm run takes exactly one job: the free plan gives an invocation 10 ms of CPU, and a group's parsing and
  fact-building alone is most of that. When jobs remain and the budget allows, the next alarm is set for now.
  A job starts only if its fetches (with two spare for a token) stay under the free plan's limit (44, as
  `SUBREQUEST_CAP` in `src/core/outbox.ts`; a group's step needs at most 4), and the points spent this hour plus the
  job's cost stay at or under 900. A group is done in steps, one a run, and the rule is checked before each step with
  that step's cost (the first about 11, a batch 3 a sheet). Progress (the candidates left, the sheets read so far)
  is kept in its own table, written with each step's results and cleared when the group is kept or the job is
  dropped; the job stays at the head of the queue between steps, and a failed step is tried again, not the group.
  A group's 41 points are an estimate: replacements can raise it to about 81, which the rule tolerates because
  the reading is refreshed after every step. "Points spent" is `rateLimitData` from the last answer with the time it was read; a reading
  older than its own reset counts as unknown, and one job is allowed to find out.
- When Warcraft Logs fails:

| What happened | What the runner does |
|---|---|
| a 5xx, a timeout, a network error | keeps the job, tries again after 10 s, 30 s, 2 min, then 10 min each time, and drops it after 8 tries or 2 hours in the queue, remembered as failed for 5 minutes; the wait delays the whole queue, and a dropped job starts the waits again from 10 s; the page says Warcraft Logs isn't answering |
| refused for points (HTTP 429, or a GraphQL error that mentions "rate limit" or "too many requests") | keeps the job, sleeps until the reset: its `Retry-After`, else the reset last read, else 10 minutes. In a batch, a rate-limit error fails the batch as out of points rather than giving a short group |
| 401 | fetches a new token once and retries; a second 401, or a refused token request, holds the queue for 5 minutes and the page says logs aren't set up |
| a ranked player whose report can't be read (private, deleted, no rows) | takes the next ranked player (11th, 12th, up to the 20th); a group ends with ten, or with fewer; under 7 it is kept for one hour as "not enough ranked kills to compare", so a passing fault cannot lock a spec out for a week. In a batched call a per-report error means that report can't be read |
| an answer in the wrong shape (including any other GraphQL error on a call for one thing) | drops the job, logs it, the page says that comparison couldn't be read |

- The token is kept in the object's storage with its expiry and fetched again a day before it lapses.
- Everything on the page that isn't kept yet waits on the runner: the nights list ("reading the guild's
  reports"), a night ("reading that night"), a player's sheet and a group ("fetching ten ranked kills to
  compare with"). The page checks back every two seconds, and once it is shown a reset time, not again
  until then.

## The API's answers

Ready 200, waiting 202 (what is being fetched, and when the budget is why, `resetAt`), refused 404 or 422, not set
up 503, couldn't be read 422. `?pick=<n>` counts from 0. A night lists each kill's players (the actors in that fight,
the report's own order, no numbers); a comparison for someone who wasn't in the fight is refused, so no points are
spent on them. The comparison answer carries the ready-made words and the ranked players' names and report codes
for links. Each guild's object keeps its own budget reading, so the preview, production and any second guild judge
the shared hour separately. `WCL_WAIT_SPEED` (shorter retry and hold waits) exists only for the end-to-end run.

## Decisions

1. **Address:** `/logs/<guild id>/<key>` for the guild's nights, and
   `/logs/<guild id>/<key>/<report>/<fight>/<actor>` for one comparison (the player as their actor id in
   that report, which is stable and puts no name in the address). `<guild id>` is the Warcraft Logs guild
   id; `<key>` matches `/^[a-z0-9]{12}$/`, as crafting's does. `/logs/*` joins `run_worker_first`; the
   page is served `noindex`, with a preview title of "raid logs · <guild name>" and nothing else.
   `/api/logs/…` is wired in `worker/index.ts` before `api()`, as crafting's is. On the page, a night and its kill are
   `?night=<report>&kill=<fight>` on the guild's address, so back and forward move between them.
2. **Which guilds:** `LOGS_GUILDS`, a Worker **secret** of `id:key` pairs (`842090:<key>` to start), put
   with `wrangler secret put` on `muster` and on `muster-preview`. It is a secret because the repository
   is public and `wrangler.jsonc` is committed; the end-to-end run passes its own with `--var`. An id or
   key that doesn't match gets "this page doesn't exist", checked first, so a stranger learns nothing.
   Then, with `WCL_CLIENT_SECRET` unset, the page says logs aren't set up and nothing is fetched: that is
   how production stays dark until the credentials are installed.
   To show **raid logs** beside the share button, set the optional Worker secret `LOGS_HUBS`
   to comma-separated `hubId:guildId` pairs. Anyone with that hub URL can then open the guild’s logs.
   Only map a hub intended for the same audience. The Worker resolves the current key from
   `LOGS_GUILDS` when reading hub state. Removing the mapping hides the link on reload.
   Rotate the logs key separately to revoke previously shared URLs.
3. **Storage:** one new SQLite Durable Object class, `LogsObject` (binding `LOGS`, migration `v4`, also
   bound in `preview`), one instance per Warcraft Logs guild id. Permanent from the first merge.
4. **What is kept:** only what the fact sheet needs, never Warcraft Logs' raw answers.
   - the guild's report list (code, title, start, end, zone): the last 20 guild reports. Keep a report if its zone
     or a boss encounter belongs to a supported Forever raid. Match encounter IDs against each raid's
     Warcraft Logs catalog, including wipes. A mixed night shows both raid names and retains the original
     report code and fight IDs. Cache scans taken six hours after the end until the end time changes or
     the report leaves the list. The list is refreshed when older than 10 minutes, and only by
     the page for the nights list, never because an unknown report was asked for. A stale list is served marked
     as refreshing while the new one is read; a stale report or sheet waits. A request with no list kept yet
     queues it and waits. The guild's name for the preview comes from the same query;
   - a report's fights, players and specs: kept for good once the report ended over six hours ago,
     otherwise 10 minutes;
   - a player's fact sheet for a fight (a few KB), stored with `FACTS_VERSION`: the same rule, and
     fetched again if the version in `facts.ts` has moved on;
   - a group (its ten players' fact sheets, names and report links): seven days, then chosen again (one hour when it has fewer than 7);
   - kept sheets and reports are not yet pruned; a later `DELETE` by age needs no new class;
   - a comparison is not stored. It is computed on each request from the kept fact sheets, which is
     cheap, so changing a finding rule or `tags.json` needs no refetch. Only a change to the fact sheet's
     own shape does, by raising `FACTS_VERSION`.
5. **Input from the address** is checked before use: the report code against a pattern and against the
   guild's kept report list; the fight against that report's fights; the player index against that
   fight's players, by actor id. All values reach Warcraft Logs as GraphQL variables, never pasted into a
   query. Names never reach Warcraft Logs at all: a player is asked for by actor id, and a ranked player's id
   is found by matching the ranked name against that report's own player list.
6. **One module talks to Warcraft Logs** (`worker/logs/wcl.ts`), using `WCL_ORIGIN` (a var,
   `https://www.warcraftlogs.com`), `WCL_CLIENT_ID` (a var) and `WCL_CLIENT_SECRET` (a secret). The query
   texts live in `src/core/logs/queries.ts`, one named constant each, so the Worker, the trial script and
   the end-to-end stand-in all use the same ones. `worker/discord-calls.test.ts` fails on a raw
   `fetch(` anywhere under `worker/`: add `logs/wcl.ts` to its allowed files with the reason (it is the one
   door to Warcraft Logs, metered by points). The preview and production share Faye's one client and its
   hour.
7. **Who can be compared, in this version.** Kills only: rankings are of kills, so a wipe has nothing to
   stand beside. The report-wide spec is context only. On the first sheet for a kill, request
   `playerDetails` for just that fight. Use that role for the output table and keep the kill spec with
   the sheet. Rebuild older guild sheets without this field. The roster is shared for ten minutes on
   recent reports and a day on completed ones. For a Mage, Arcane Power plus Arcane Wrath identifies
   Arcane even if the label differs. Conflicting Combustion casts block that inference. With no
   confirmed spec, withhold comparisons and gear. Ignore rankings with absent or mismatched class
   or spec. Cross-check both sides against the pinned WoWSims Forever guides. Require at least two
   casts of one distinctive core ability and one distinctive cooldown from the same guide.
   Shared spells and optional extras cannot establish a match. A conflicting rotation blocks
   guidance or excludes that ranked candidate. A guide alone never assigns a spec. Never fill gaps from another spec. Damage dealers get every finding. Healers and tanks get buff and consumable findings
   only, and the page says so: their cast counts follow what the fight asked of them. A healer's sheet
   asks for the `Healing` table in place of `DamageDone` (the same 3 points).
8. **The comparison group, by rule.** From the first page of rankings for the boss, class and spec (by
   damage; by healing for healers): **the first ten ranked players**. The group is shared by everyone of
   that spec, so it cannot be picked to suit one player's fight length. The page states their kill
   lengths beside ours ("their kills ran 171 to 244 seconds;
   yours ran 269"). Every figure that depends on length is a rate (per minute, per second, share of the
   fight). The viewer can also pick any one of the ten to compare with alone, which is what Faye does by
   hand today. A nearer group (players a step ahead) is in "Later".
9. **The fact sheet** (`src/core/logs/facts.ts`, pure). For one player on one fight: fight length; total
   damage (or healing) per second; casts per minute overall and by ability; damage per second by source;
   uptime of each buff as a share of the fight. Entries with the same name are merged, keeping their
   spell ids: casts and damage added; a buff's time spans kept as a joined list (overlaps counted once).
   Different names are never merged here. Whatever the tables
   return for the player is used as is; a pet's rows keep the names Warcraft Logs gives them.
10. **Findings by rule** (`src/core/logs/findings.ts`, pure). Rows are matched between the player and the group by
    key: the id of the row's name group in `tags.json`, or its name when it is in no group. Buff spans are
    joined across a name group before the share is taken, and the row is shown under the group's first
    name. The median of a row is over everyone in the group, a player without the row counting as 0; for
    an even count it is the mean of the two middle values. "7 of the ten" means 70% of the group, rounded
    up, when a group has fewer than ten. A row becomes a finding when:
    - **buff:** uptime at least 20 points under the median, and at least 7 of the ten had it;
    - **cast less:** casts per minute at least 25% under the median and at least 0.5 a minute under it
      (`MIN_CAST_GAP_PER_MINUTE`, so a once-a-fight ability is not a finding), and at least 7 of the ten
      cast it;
    - **cast more** (worded as a question, since it may have been assigned): the median is above 0, and
      the player casts it at least twice as often and at least 1 a minute more.
    A row the player has and none of the ten has is never a finding; it goes under "not compared", so a
    naming mismatch cannot read as a fault. With one player picked from the ten, "7 of ten" becomes "that
    player had it" and the median is their figure.
    Each row has a kind from a hand-kept table (`src/core/logs/tags.json`, keyed by spell id, with names
    that mean the same buff grouped): `consumable`, `own` (the player's own abilities and buffs), `group`
    (someone else's buff or totem), `auto` (rows that are not chosen casts, such as Auto Shot: never a cast
    finding, still in the fact sheet). A row not in the table is `unknown`, except that an untagged cast is `own`, since casts are the player's own. The table is built from the ids
    and names actually seen in the trial fights, not from memory of the game.
    Order: consumables, then `own` buffs and casts, then questions; within each, by the gap relative to
    the median, largest first; ties by name. `group` and `unknown` rows that meet a rule go in a separate
    section, "not yours alone". Five findings show first, the rest behind "show all".
    The thresholds are named constants at the top of the file. They are a first guess from one fight; the
    trial in slice 1 is where they get set.
11. **Wording from templates** (`src/core/logs/words.ts`), one per finding type, filled with the numbers:
    "Supreme Power was up 39%; median 100% (all 10 had it)." The player is named at the top of the page, not in the lines.
    Nothing says "you should". The "copy for chat" bundle is the fact sheet and the group's medians as
    plain text, from the same module.

## Slices

Each is one pull request that passes CI on its own. The first three build the feature; Faye sees it at the
end of slice 3.

1. **The rules, and a trial on real fights.** `src/core/logs/` (types, queries, facts, findings, words,
   tags). `scripts/logs/try.mjs <report> <fight> <player name>` fetches with the real client (id and
   secret from the environment; it writes no token or answer into the repository) and prints the fact
   sheet, the findings and the bundle. Before this slice is done, the trial is run on five kills across
   at least a melee, a caster, a hunter or warlock and a healer; the findings go to Faye, and `tags.json`
   is built from them. The slice merges with the first-guess thresholds; Faye's replies to the trial set
   them in slice 3, so the slice does not wait on her. Nothing recorded from Warcraft Logs is committed.
   Tests: one core test file (reason for a core test: the rules are the product, are pure and run in
   Node). It uses small hand-made inputs in the tables' shape, with made-up names, for: the merged
   same-name entries and joined buff spans; each rule firing and not firing at its threshold; a row only
   the player has; a median of 0; fewer than 7 of ten; a name group across two names; the order; one-of-ten mode.
2. **The Worker.** `worker/logs/` (the Warcraft Logs module, `LogsObject` with its queue and alarm,
   routes), the vars, `wrangler.jsonc`, `npm run types`. `e2e/logs.mjs` (added to `together.mjs` and the
   `craft-logs` job) starts a small server that plays Warcraft Logs with **made-up** fights in the
   real answers' shape, matching on the query's name and variables and counting requests. It checks, over
   the API only: a guild or key not in `LOGS_GUILDS` is refused; a comparison is queued, then ready; a
   second request for it makes no upstream request; the stand-in fails one request and the job is tried
   again; with the stand-in
   reporting 950 points spent, kept comparisons are served and a new one waits with a reset time; a
   report code not in the guild's list is refused without a refresh; with no secret, "not set up".
   `env.preview` inherits no vars: `WCL_ORIGIN` and `WCL_CLIENT_ID` are added there too, and
   `WCL_CLIENT_SECRET` and `LOGS_GUILDS` are put on `muster-preview` when this merges. Before that, on a throwaway Worker with the real client, one real
   comparison is run and the alarm's CPU time read from the Worker's logs against the free plan's limit
   for one invocation (looked up in Cloudflare's current docs, not from memory); if it is over, the work
   is split across runs before merge. That check is done on a throwaway deployed Worker, not on `muster-preview`:
   deploying the new class there would block other branches' preview deploys until this merges. Measured there with
   the real API (one comparison): the report-list, report and sheet runs each used about 3 ms of CPU, and the run that
   fetched a whole group 15 ms, against 10 ms a run on the free plan. Hence a group is done in steps, one a run,
   with 3 sheets a batch. Measured again after that change, on two more real comparisons: ten alarm runs used 0 to
   3 ms each, the comparison itself up to 5 ms, and the Worker's own handler up to 6 ms.
3. **The page.** `/logs/<guild>/<key>`: the last 20 nights in the Forever raid zones, then kills (wipes listed, not selectable), then players,
   then a next-pull review. Overview shows output, kill time, up to three priorities, strengths and
   a shared-scale chart of up to five abilities. Select a priority or a chart row to see the details.
   The comparison control opens the ranked kills and lets the reader switch between the group and one player.
   Abilities searches personal breakdowns and the full cast and buff tables. A timeline link selects the
   window containing the midpoint of the ability’s longest gap. Consumables can filter to buffs and casts
   absent from the player’s log. Gear and Raid request extra data only when opened. Raid collects target
   damage, Windfury, deaths and raid effects when available. A single boss target needs only one sentence.
   Section and item links use URL fragments such as `#gear/pairs` and `#raid/windfury` so the browser’s
   Back button works without changing the comparison query. Search text and timeline filters are local.
   Every section includes the Warcraft Logs link and the option to copy the full comparison for chat.
   When the browser can't reach muster (or gets a 5xx or a non-JSON answer) the page asks again
   every 5 s; all asking, polling included, is paused while the tab is hidden. `e2e/logs.mjs` gains one browser journey against the same stand-in: open the
   guild, pick the night, kill and player, wait through "fetching", see the expected first finding, pick
   one of the ten, copy the bundle. Screenshots at phone and desktop through `type.mjs`. This slice comes
   to Faye as a preview link before it merges.

## What a review will check

- Nothing fetches from Warcraft Logs outside the alarm, and nothing outside `worker/logs/wcl.ts`.
- No `await` between the reads and writes of one change in `LogsObject`.
- A run stays under the fetch cap and the points rule, and the next alarm is worked out from stored state.
- Every row of the failure table has a behaviour, and none can leave a job retrying forever.
- Address values are checked as decision 5 says; nothing from the address reaches a query as text.
- Nothing recorded from Warcraft Logs, no token and no key is in the repository.
- `src/core/logs/` imports nothing from React, the DOM or the Worker.
- The same input gives the same findings, in the same order, with the same words.
- The players list has no numbers and no sorting; the link preview names no player.

## Reading a kill

[Warcraft Logs review](https://www.wowhead.com/de/guide/how-to-use-warcraft-logs-6341),
[WoWAnalyzer timing](https://www.wowhead.com/ptr/guide/how-to-use-wowanalyzer-6138) and
[Classic healing assignments](https://guildloot.de/en/log-analysis/improve-healing/) informed these checks.
The nearest duration button selects from the existing sample. Gear, assignments and phase timings can still differ.
The first roster death anchors the raid review. Count deaths in the following ten seconds and include the selected
player’s preceding ten seconds of casts only for a healer or the player who died first. No cause is inferred.

For damage dealers, use distinct timestamps of successful casts and landed normal swings before their first death.
With at least twelve timestamps, flag at most one internal gap of at least twelve seconds and three times the median.
These are conservative display thresholds, not class rules. Skip incomplete casts, melee or deaths, including
casts without a matching spell. The gap is a replay prompt. Neither idle time nor cooldown readiness is measured.

## Production checklist

- [Archon’s API documentation](https://www.archon.gg/wow/articles/help/api-documentation) recommends
  short caching for recent reports and permits indefinite caching of completed fight data. The page
  credits Warcraft Logs and links to the reports. The separate terms page still needs a manual check.
- `WCL_CLIENT_SECRET` and `LOGS_GUILDS` put on `muster` (`wrangler secret put`).


## Later

- Killing blows, verified cooldown opportunities, channel and cast-start coverage.
- A comparison with someone a step ahead, and with your own earlier kill.
- For the guild: a kill's raid-wide preparation, and a wipe beside a kill.
- The group view: a wipe beside a kill (its own plan).
- Filling groups in ahead of time after a raid.
- A nearer comparison group; tanks (damage taken, mitigation uptime) and healers (overhealing, mana);
  comparing with a guildmate or with your own earlier kill; share of the fight spent not casting.
- A link from a hub and from a raid night's Discord post; matching hub members to characters.
- A second API client for the preview; other games on the same API.

## What matched and what ranked players equipped

The comparison highlights up to three personal combat buffs at 95% uptime or better
when at least half the comparison had them, the median is at least 80%, and the player
matches or exceeds it. A damage dealer can also see a source ahead of the comparison
that accounts for at least a tenth of their output. The preparation disclosure includes
all tagged casts and buffs, even when the comparison found no gap. Counts are per kill.
A cast and a buff are different observations and their counts should never be added.

Opening ranked gear requests the same validated comparison address with `?gear=1`.
A fight summary supplies the guild player's equipment. Up to two pages of rankings with
combatant info supply the boss and spec sample. Each read runs in a separate metered
alarm. Cache the selected slots for 24 hours by fight or by encounter, class and spec.
The rankings expose gear but no consumable auras, so consumables still use the ordinary
comparison. Missing gear is excluded. Missing temporary effects on equipped weapons
remain in the denominator. Two identical trinkets count once. Effect labels come from
Forever summary tables, with numeric IDs for unknown effects. These are equipment
snapshots and cannot establish activation times, uptime or which choice is optimal.

## Trinket combinations and target damage

Ranked gear now retains both trinket slots. A pair counts once per kill in either order.
Only kills with two recorded slots enter the pair denominator. Two identical items form
a pair but count once in individual-item usage. A player's complete combination stays
visible even with zero matches. The gear cache keys changed because older rows collapsed duplicates.

The comparison's `?targets=1` request uses the same guild, kill and actor checks. Opening it
queues a metered read and caches derived target totals for a day. Warcraft Logs DamageDone
tables grouped by target give separate player and raid totals. Each percentage uses that
column's total within the selected window. The raid includes the selected player. Equal
target names are combined. These are damage shares, not measures of assignment quality.

Forever reports sampled in December 2026 returned no phase transitions. Use these cues:

- [Onyxia, Method](https://www.method.gg/wow-forever/raids/onyxias-lair/onyxia) and
  [Wowhead](https://www.wowhead.com/forever/guide/raids/onyxias-lair-overview)
  describe takeoff near 65% and landing near 40%. Estimate those crossings between
  consecutive boss health samples on casts, at most 45 seconds and 12 percentage points
  apart. Require a Fireball during the air window (allow three seconds at landing)
  and a Bellowing Roar after it. Never call these exact flight times.
- [Elder Tangleclaw, Method](https://www.method.gg/wow-forever/raids/the-barrow-deeps/elder-tangleclaw)
  describes the totem reset near 30%. Split at the boss's first recorded Totemic Resurgence cast.

Without reliable markers or complete phase tables, keep only the full fight. Before showing
any split, reconcile every named enemy's player and raid totals against the full fight.
Other encounters get whole-fight target comparisons until a guide and report support a rule.

## Forever spell catalog, rotation view and consumables

`src/core/logs/catalog.json` is generated by `scripts/logs/catalog.mjs` (`npm run logs:catalog`) from a
pinned commit of MIT-licensed [wowsims/forever](https://github.com/wowsims/forever) (see `NOTICE.md`).
It supplies Forever consumables (split into persistent pre-pull buffs vs. combat uses), item and enchant
procs, raid buffs, incoming healer HoTs/absorbs (`external`), and per-spec rotation references from
WoWSims Forever APLs.

- **Consumables** shows persistent buffs in three groups. A buff is *not seen* when the log
  has no coverage and at least 70% of the comparison kills recorded it. When comparing with
  one player, that player is the entire sample. If different items meet that threshold together,
  count unique kills with a flask, elixir or food buff and call out the category once. A different
  flask counts as an alternative. Less common options stay visible outside the checklist.
  *Partial* includes every observed interruption, even if rounding would show 100%. *Full fight*
  requires continuous coverage. The longest gap links to the timeline when the named aura matches
  the measured coverage. A nearby death provides context. The log cannot establish why a buff ended.
  Combat uses count casts once per kill. Proc damage alone says nothing conclusive about preparation.
- **Rotation** (`#abilities`) pairs the spec's WoWSims Forever rotation summary with the ranked sample,
  grouping entries into *Core rotation* (ordered by APL priority and output impact), *Off-rotation casts*
  (class spells the player spent fight time on that ranked kills rarely use), *Cooldowns & active buffs*,
  *Optional extras* (such as Manual Crowd Pummeler openers or melee weaving, clearly badged as optional),
  and *Gear & enchant procs* (kept out of rotation findings and linked to Gear). Healer HoTs and full raw
  cast/buff tables stay behind a collapsible *Full raw log* disclosure (auto-opened while searching).

### Class review

The Rotation tab compares core abilities and cooldowns for the same boss and spec. Overview links
open the matching explanation. The rates include zeroes. A pace check requires a rate at least
15% lower than the median, a difference of at least one cast at this kill length, and at least 70%
of the comparison kills casting faster. The projected count illustrates pace. It cannot establish
how many casts were possible. The longest break needs at least four casts and a matching event count.

Cooldown counts include fight lengths. Personal buff checks require a 15 percentage point difference.
Healer and tank reviews skip cast pace. Overhealing needs a ten percentage point difference. Hit
size needs at least a 10% difference and a source gap of at least 2% of median total output. Hit
statistics only include recorded samples. Each check reports one primary difference per ability.
The spec guide informs questions about priorities. Movement, assignments, talents and availability
still need player judgment.

### Resource timing and repeated patterns

Guild evidence v2 adds source-owned mana, rage and energy readings on recorded casts and
landed normal melee hits. Store time from pull and percentage only. A simultaneous cast and
swing contribute one reading, using the lower value. An incomplete event page supplies no
points. A resource graph shows discrete readings without interpolating them.

A cap review requires three full readings spanning at least three seconds, with no gap
above four seconds. A warrior must also have a landed normal swing in the interval, complete
Heroic Strike and Cleave timings, and neither cast within a second of the interval or inside
it. A death or incomplete death track suppresses the warning. This cannot measure lost rage,
queued attacks, active tank time or safe cleave targets. Check the tank assignment first.

For an Arcane Mage, compare Blast and Missiles counts between Wrath casts, including the
opener. The table marks Clearcasting overlaps, Arcane Power and mana samples at Wrath.
Missile Barrage intervals are joined aura bands. A window flagged for review has a Blast,
no recorded Missiles inside it, at least three seconds of coverage and no death. Skip
pull and kill boundaries. Counts cannot establish stacks, proc counts or completed channels.
Two mana samples at or below 10% within six seconds prompt a review only when the first
was more than fifteen seconds before the kill.

Overview → Across fights runs on demand, one eligible kill at a time. It uses the actor ID
within this report, excludes wipes and absences, and counts repeats only for the same spec
and role. The first pass (`?practice=1`) reads the player's sheet and any cached ranked group.
A separate click (`?practice=ranked`) requests missing comparisons via the same metered jobs.
Pausing stops the next request. A job already queued can finish.
