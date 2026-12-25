# Raid logs, further: press order and the raid's view

Goal: two more ways to read a kill, each opened on purpose and fetched only then.

1. **Press order** (for one player): when each button was pressed, drawn as lanes over the fight beside a
   ranked player's lanes; how the pull opened; when cooldowns were first used; how often each core ability
   came round. "How am I pressing the buttons, and what do the best do differently?"
2. **The raid's view** (for whoever leads): one kill, or one wipe, read as a group. How it stands beside
   other guilds' kills, what the boss did and what it cost, who died to what, what the group brought, and
   what the guides say each mechanic asks for.

Source: Faye, 2026-12-16 ("go even further … charts over time showing which actions were used … how am I
pressing the buttons versus the best players … if I'm a raid leader … versus other raids, things I can
watch for and advocate for … context on how these fights actually work"). She was away while this was
planned and built, so every choice below that is hers to make is listed under "Assumptions for Faye".

Reviewed before building by Gemini 4 Neon (2026-12-16): not ready, 6 blockers and 11 majors, each checked
against the code and folded in below (the Member's missing actor id, the page's own router, naming the boss's
casts, what the Dispels table can support, existing timeline jumps, catalog prerequisites, step sizes, the
guide lists' racials and passives, names on the raid's view).

`docs/logs.md` stays the plan of record for everything already built; its rules all hold here (no model,
only the alarm fetches, one door to Warcraft Logs, values as variables, derived values only).

## What was measured (2026-12-16, the same API client; about 20 points spent)

On the guild's Ancient of Decay kill (20 players, 269 s) and the first-ranked kill of that boss:

| Read | Points | Size | Notes |
|---|---|---|---|
| One ranked player's cast events + the boss's casts + deaths events, one request | about 1–2 | 34 KB | 77 casts (72 `cast`, 5 `begincast`), 212 boss casts, 3 deaths; no second page |
| Raid tables `DamageDone`, `Healing`, `DamageTaken(viewBy: Ability)`, `Deaths`, one request | 2 | 165 KB | `DamageTaken` rows carry `actorName`, `actorType`, `total`, `hitCount`, `missCount`, `uses` and `targets[]` (name, total); `Deaths` rows carry the events before each death |
| `Interrupts`, `Dispels`, `Debuffs(hostilityType: Enemies)`, `Buffs`, one request | 4 | 69 KB | `Dispels` rows carry `spellsBegun`, `spellsCompleted`, and who dispelled; `Debuffs` on enemies carry `bands` and `totalUptime` |
| `graph(DamageDone)` + `rankings(fightIDs)` | 4 | 19 KB | `rankings` gives the kill's `speed` and `execution` (`rankPercent`, `totalParses`), `deaths`, `damageTakenExcludingTanks`, and the roster by role |
| `events(dataType: CombatantInfo)` + `graph(dataType: Resources, hostilityType: Enemies, abilityID: 1000)` | 1 | 71 KB | boss health as `[timestamp, percent]` pairs (whole percents); `CombatantInfo.auras` listed 0 to 7 auras a player, so it is not a reliable list of what was up at the pull |
| `worldData.encounter(id).fightRankings(metric: speed)` (also `execution`) | 2 for both | 33 KB | 50 kills a page, each with report code and fight, `duration`, `deaths`, `damageTaken`, `tanks`, `healers`, `melee`, `ranged`, guild name |

So neither feature is limited by points. They are limited by the free plan's 10 ms of CPU a run (hence
steps, as a group has) and by what is honest to conclude.

Not measured: CPU of the new runs on a deployed Worker (the orchestrator does this on the preview before
merge); wipes (the tables answer for any fight id, `rankings` presumably not); 40-player Onyxia sizes.

## Press order

### What is fetched

- The guild player's casts are already in their sheet's evidence (`evidence.actions`: name and times).
  Nothing new is fetched for them.
- For the ranked group: a new job, `presses/<encounter>/<class>/<spec>/<role>`, only when someone opens the
  view (`?presses=1` on the comparison address, with `&pick=n` when one member is picked; the Worker works
  the reading out, as it does the comparison). Its first step snapshots the kept group's members and its
  `fetched` time into the job's progress, so a group chosen again mid-job cannot be mixed in. A group read
  before this work kept no actor ids: for those members one step asks the reports' player lists again
  (`wcl.actors`, about a point a report) and matches by name and class; a member matched by none or by more
  than one is left out. New groups keep `actor` on each member. Then each member's cast events
  (`events(fightIDs, dataType: Casts, sourceID, limit: 1500)`) with that fight's own `startTime`
  (`fights(fightIDs) { startTime endTime }`), aliased two members to a request, one request a run.
  `costOf` gives each step's points (the actors step, then 2 a batch); `COST.presses = 15` is the whole.
  A member whose page is incomplete (`nextPageTimestamp` not null) or unreadable (asked with `partial`, so
  one private report does not fail the batch) is left out and the count shown says so. Kept in the `kept`
  table for seven days under the group's key and its `fetched` time, so a group chosen again asks again.
- Stored per member: the fight's seconds and an ordered list of presses `[ms from pull, name index]`, with
  one names table. Names come from the member's kept sheet (`casts[].ids`), the way `buildEvidence` maps
  them; an event whose id is in no cast row is dropped. Only `type: "cast"` events count. That is when a
  cast **finished**, not when the button went down: a spell with a cast time shows where it landed, and
  anything pressed before the pull is not there at all. The page calls these casts, says this once, and
  never says "pressed". Nothing else from the events is kept.

### What is worked out (`src/core/logs/presses.ts`, pure)

All from presses and the kept sheets. Rows that `tags.json`/the catalog mark `auto`, `gear`, `consumable`
or `external` are never presses; "Melee" is not a press.

Findings (the marked lines) are for damage dealers only, as cast findings are in `docs/logs.md`; healers
and tanks get the chart and the tables with no findings, and the page says so.

- **Lanes.** For the player and for each member: per ability, the cast times; and the spans of the buffs
  the spec guide lists as `ownBuffs` or `cooldowns` (both sides have spans in their kept sheets). Only
  abilities one side or the other cast (or buffs one side had) get a lane. Order: the guide's `core` order,
  then `cooldowns`, then anything else either side cast at least twice, by count. At most 12 lanes; the
  rest are counted in one line ("and 4 others").
- **The opener.** The first 8 casts in the first 20 s of each kill, leaving out racial abilities
  (`RACIALS`, a named list in the file) so one orc does not shift everyone's positions. The group's usual
  opener is, at each position, the ability most members cast there, with how many did ("Judgement · 8 of
  10"). A position is agreed only when more than half of the members with a cast there chose the same
  ability; ties and anything less are shown as mixed, never as a rule. The player's opener is laid beside
  it; the first position where the player differs from an agreed position is marked. No "should".
- **Cooldown timing.** For each ability in the guide's `cooldowns` that at least 7 of ten members have cast
  events for (which leaves out passive procs and buffs put up before the pull), and that is not a racial or
  one of `NOT_OFFENSIVE` (defensives and mana returns such as Divine Shield, Vanish, Evocation: a named list):
  the player's first cast and number of uses; the median first cast among the members who used it, and
  their median uses (whole uses, as `docs/logs.md` shows cooldowns, not a rate). A finding when the player
  never cast it, or first cast it more than 20 s after that median *and* later than 15% of their own fight.
- **Cadence.** For each `core` ability at least 7 of ten cast five times or more, and the player cast five
  times or more: the median gap between consecutive casts, for the player and as the median of members'
  medians. A finding when the player's median gap is at least 25% longer and at least 1.5 s longer. Worded as an observation ("Judgement came
  round every 10.4 s; ranked kills, every 8.1 s"). This is not cooldown readiness: a longer gap can be
  movement, a mechanic or resources, and the line says so once for the section.
- No "uses of the possible N" in this pass. The simulator's spell table gives base cooldowns only, and
  talents shorten many of them, so the line would sometimes show more uses than "possible". It is in Later.
- Thresholds are named constants at the top of the file, first guesses to be set on real kills.

One picked member (`?pick=n`) narrows every "members' median" to that member, as the comparison does.

### The page

Inside the comparison, the **Timeline** tab gains a choice (a `.segmented` control): `windows` (what is
there today, still what bare `#timeline` and every existing "see … on the timeline" jump open) and `casts`
(new; `#timeline/casts`). Nothing is fetched until `casts` is chosen; then the page asks for `?presses=1`
and shows the usual waiting line.

- **The lanes chart**: an inline SVG, time left to right from the pull, one row an ability, a short tick a
  press, a thin bar a buff span. The player's rows on top in `--lamp`, one member's rows under them in
  `--moon` on the same time scale (the member's kill usually ends sooner; its end is marked). The member is
  the picked one, else the first; a control steps through the ten by name. The player's own deaths and the
  raid's first death (already in evidence) are vertical rules. Seconds per pixel is fixed (at least 6 px a
  second), so on a phone the chart scrolls sideways inside its own box while the ability names stay put;
  the page itself never scrolls sideways. A text table of the same data sits in a disclosure under it for
  screen readers and for anyone who would rather read times.
- **Opener**, **Cooldown timing**, **Cadence**: under the chart, in that order, each a small table with
  the finding lines first. Ability names link to that ability on the Rotation tab.
- Overview's "For the next pull" does not change in this slice. Whether press-order findings should rank
  among its three is a call for Faye once she has seen them on real kills.
- "copy for chat" gains the opener, cooldown and cadence tables when they have been fetched.

## The raid's view

### Address

`/logs/<guild>/<key>/<report>/<fight>` (a comparison address without the player) and
`/api/logs/<guild>/<key>/<report>/<fight>`. Today that shape is refused. The night's list gives every kill a
"raid view" link, and a run of wipes (one row, as now) links to the last of them; the raid view's own pulls
strip reaches each pull. The comparison's header links to its fight's (added at the merge, so slice 2 leaves
`Comparison.tsx` alone). The page's own router (`src/app/App.tsx`) learns the shorter address. The page
links the fight and each reference kill on Warcraft Logs, as the comparison does. The link preview is
unchanged (it names no boss and no player).

### What is fetched

Job `raid/<code>/<fight>`, in steps, one request a run (`COST.raid = 16`), kept as the report's sheets are
(for good once the report is six hours old):

1. `DamageTaken(viewBy: Ability)` and `Deaths` tables.
2. `Dispels` and `Interrupts` tables, `rankings(fightIDs)`, `Debuffs(hostilityType: Enemies)`.
3. The boss-health graph, the enemies' cast events (`hostilityType: Enemies, dataType: Casts, limit: 1000`),
   and `table(dataType: Casts, hostilityType: Enemies)`, which names each enemy and each ability, so a cast
   event's ids can be named and the boss told from its adds. An incomplete events page drops the boss's
   lanes and says so.
4. Each player's `Buffs` table by actor id, aliased, three players to a request, a request a run, for
   consumables only (seven runs for 20 players, fourteen for Onyxia's 40).

Each step's result is reduced to its derived values before it is written to progress, so no step carries
raw tables forward. `costOf` gives each step's points; `COST.raid = 16` is a 20-player whole.

Job `raidref/<encounter>`, kept seven days:

1. `fightRankings(metric: speed)`, first page: for each of the 50 kills its length, deaths, damage taken and
   its tanks/healers/melee/ranged counts.
2. For the first three of those whose reports can be read (trying down to the tenth, each asked with
   `partial` so a private report moves the cursor on instead of failing the job): steps 1 to 3 of a raid
   job, a step a run, without the per-player buffs. These are "reference kills". About 6 points each.
   With fewer than three readable the reference is kept for an hour, not a week (`SHORT_GROUP_TTL_MS`'s
   reason), and the page says how many it has; with none, mechanics show no reference.

A wipe gets the `raid` job (no `rankings` rows come back; that is expected, and a kill whose rankings are
not in yet is treated the same) and the same reference. A fight with `encounterID <= 0` is refused.
Raid sheets and references carry `RAID_VERSION`, so their shape can change without touching `FACTS_VERSION`;
a sheet from a report still under six hours old is kept ten minutes, as a player's is.

Stored: derived values only (`RaidSheet` below). Deaths keep who, when, the killing ability and the three
largest hits in the five seconds before; nothing else of the events.

### What is worked out (`src/core/logs/raid.ts`, pure)

`RaidSheet` for one fight: seconds, kill or wipe and boss percent; raid damage and healing per second;
players by role (the fight's own lineup where it is kept, else the report's); each death; each ability an
enemy damaged the raid with (total, hits, how many players it hit; rows whose source is a player, such as a
rune or a sapper charge, are left out); dispels and interrupts as counts by ability; each debuff on the
boss (uptime); the boss's casts by ability (count, times); boss health samples thinned to one a percent;
per player, whether a flask, an elixir and food were up at the pull (a band that covers the first second of
the fight), from the catalog's consumable table (weapon oils and stones are not auras and are left to the
Gear tab); and from `rankings`, the speed and execution percentiles and their sample size.

Read beside the reference:

- **Standing** (kills only; a wipe shows its length and where the boss's health stopped, beside nothing).
  Kill time against the 50 fastest (their fastest, median, slowest), and Warcraft Logs' own speed percentile
  over every logged kill ("faster than 27% of 3,788 logged kills"). Deaths against the 50's median. Tanks
  and healers against the 50's medians, as counts and never as a finding. Damage taken is not said on its own:
  the two rankings do not say they count it the same way, so there is nothing to put beside it.
- **Mechanics.** Each damaging boss ability, largest first: the raid's damage per minute from it, players
  hit (Warcraft Logs lists at most five targets, so five or more is said as "or more"), and the reference
  kills' median per minute. Each row carries its kind and the expected response from
  the encounter notes when the notes have that ability, and "not in the notes" when they don't.
  A finding, on kills only, when the notes call it avoidable, at least two of the reference kills took any,
  and the raid took at least twice their median per minute (and at least 1% of all damage taken).
  Dispels and interrupts are shown as counts beside the reference kills' counts a minute, with no finding:
  the tables say what was dispelled or interrupted, not what was left.
- **Deaths.** In order: when, who, what killed them, the mechanic's kind from the notes. The first death
  leads. No cause beyond the log's own killing blow.
- **The boss over time.** One chart: boss health as a line, the boss's notable casts as marks on lanes (the
  five most-cast abilities and anything the notes name), deaths as rules, phase lines only where
  `docs/logs.md`'s rules or the notes give a marker the log confirms.
- **What the group brought.** Flask, elixir, food: how many of the raid had each at the pull, and, in a
  disclosure, who did not, in the report's own order (on the page only: the copy bundle carries the counts). Debuffs on the boss the WoWSims raid list names (from
  the catalog, as `raidDebuffs`): uptime here and in the reference kills. One never up here is no finding.
- **Names.** Some logs carry a spell's rank and some don't, so everything is matched without "(Rank N)"
  (`plainName`), when a kept sheet is read. Only the healer's rank check reads ranks.
- A fight with several bosses draws the first one's health, and none when that is under three samples.
- **Across the night's pulls** (no fetch: the night already lists them): every pull of this boss in the
  report, in order, with its length and the boss's health at the end, as a small chart. Each links to its
  own raid view.

Wording comes from templates in `src/core/logs/words.ts`, as now. A "copy for chat" bundle for the raid
view carries the same tables as text.

### Encounter notes (`src/core/logs/encounters.json`, hand-kept)

Keyed by Warcraft Logs encounter id: the boss's name, the sources read, and mechanics as rows: the ability
name exactly as the log spells it, ids when known, a kind (`avoidable`, `unavoidable`, `tank`, `interrupt`,
`dispel`, `adds`, `position`, `swap`, `enrage`) and one line of the guide's expected response.
Only facts a named guide states, and only for ability names that also appear in a real log of that boss:
a guide's name that matches nothing in a log is left out until it does. An encounter with no notes still
gets the whole raid view; its mechanics simply carry no kind. The file starts with whatever the research
confirms and grows by hand. Sources are linked on the page beside the notes.

### The page

Order: standing (one line and the three numbers), the pulls strip, the boss-over-time chart, mechanics,
deaths, what the group brought. Sections are anchors (`#mechanics`, `#deaths`, `#prep`, `#pulls`). Every
player name on it links to that player's comparison on this kill (kills only).

## People

`docs/logs.md` says: no leaderboards, no "worst of the night", the players list has no numbers and no
sorting. The raid's view keeps that:

- No per-player damage or healing figures anywhere on it, and no list of players ordered by a figure.
- Names appear only as facts tied to an event or to preparation: who died to what, and who had no flask.
  A mechanic shows how many players it hit, never who, and never the most one player took: a tank eating a
  breath and someone clipped while moving out would sit in one list.
- The raid view's "copy for chat" carries counts and deaths, not the lists of who lacked a consumable.
- Nothing is posted to Discord.

## Slices

Two builders at once, each in its own worktree off a contract commit that adds the shared view types, the
job kinds with their costs and words, the `kept` table and step-progress helpers, the dispatch and route
stubs, the page route, `actor` on new group members, a chart-axis class the type check allows, and two more
barrier nights for the end-to-end run. Each slice keeps its words, page types, copy and styles in its own
files (`presses.ts`/`Presses.tsx`/`presses.css`; `raid.ts`/`RaidView.tsx`/`raid.css`), not in `words.ts`,
`copy.ts` or `logs.css`. Slice 1 owns `Comparison.tsx` and `FightTimeline.tsx`; slice 2 owns `Logs.tsx`,
`App.tsx` and the catalog's new `raidDebuffs`. Both add to `worker/logs/object.ts` (inside their marked
regions), `wcl.ts`, `queries.ts` and `e2e/logs.mjs` (at the end of each), which the orchestrator merges.

1. **Press order**: `presses.ts` and its words, the `presses` job, `?presses=1`, the Timeline tab's new
   view, the stand-in's cast events.
2. **The raid's view**: `raid.ts` and its words, `encounters.json` (a first entry or two from confirmed
   research), the `raid` and `raidref` jobs, the two addresses, the page, the night list's links.
3. **After both** (orchestrator): merge, measure CPU on the preview with real kills, catalog `timing` and
   `raidDebuffs` from the WoWSims survey, a copy pass, the reviews.

Tests, kept few on purpose (Faye, 2026-12-13: the volume was too much). Each slice: one core test file for
its pure rules (hand-made inputs, made-up names; each rule at its threshold, an incomplete page, a member
left out, an encounter with no notes); the stand-in in `e2e/logs.mjs` learns the new queries; one API check
(queued, then ready, then no second fetch) and one browser journey with screenshots at phone and desktop.
No new end-to-end file. Budget: the logs suite grows by under 30 s.

## What a review will check

- Everything in `docs/logs.md`'s list still holds: only the alarm fetches; only `worker/logs/wcl.ts` talks
  to Warcraft Logs; no `await` between the reads and writes of one change; address values checked and sent
  as variables; nothing recorded from Warcraft Logs in the repository; core imports no React, DOM or Worker.
- Each new job is done in steps that fit one run's fetch cap and points rule, keeps its progress, and
  cannot retry forever; an incomplete or unreadable page leaves a part out and says so, never a zero.
- A fight id is checked against the kept report before a `raid` job is queued; an encounter id reaches
  `raidref` only from a kept fight.
- The same input gives the same lanes, findings and words, in the same order.
- No per-player output figure and no performance-ordered list of players on the raid's view.
- A press-order finding never claims an ability was available; a mechanic's kind and response appear only
  with a source; an ability the notes don't have is not given a kind.
- The chart's box scrolls, the page does not, at 320, 360, 390, 768 and 1366; nothing read is under 14 px
  (axis labels may be 12); ticks and bars meet contrast on the rendered ground; the text table carries
  everything the chart does.
- Old kept sheets and groups keep working without a refetch (`FACTS_VERSION` does not move).

## Assumptions for Faye

Made so the work could go on while she was away; each is easy to turn round.

1. The comparison for press order is still the ten top-ranked players, one at a time on the chart.
2. The raid is compared with the 50 fastest kills (standing) and three of the fastest in detail
   (mechanics). That is a high bar for a guild learning a boss; "raids a step ahead of ours" is in Later.
3. Names on the raid's view: deaths and missing consumables name people; output never does.
4. Wipes get the raid's view (deaths, mechanics, the boss's health), since most of a progression night is
   wipes. A wipe beside the kill, pull against pull, stays in Later.
5. Encounter notes are only as good as the guides read; they start small and say where they came from.

## Later

- Press order: "uses of the possible N" from a cooldown model that knows talents; what follows what (the press most often made after each ability); the execute phase by the
  boss's health; a real cooldown-readiness model from the simulator; your own earlier kill as the comparison.
- Raid: a wipe beside the kill; raids a step ahead as the reference; damage taken per player role; healer
  and tank lenses; trends across weeks; assignments.
- Press-order findings among Overview's three, once they have earned it on real kills.
