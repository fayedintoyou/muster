# Raid logs across a night

Goal: every logs view reads one fight. This adds the readings people ask for after a raid: what happened tonight, what
ended each pull, what keeps happening, what changed since last time, and one raider's own night. Source: Faye,
2026-12-24 ("insight both as individual or raid leader or raid group trying to get tips, we should go much harder").
Four read-only idea passes over one real night's answers came first; this keeps what they agreed on.

The rules of `logs.md` and `logs-deeper.md` hold: no model; only the alarm fetches; derived values only; an absent part is
said, never a zero; no list ordered by a person's performance; a name appears only beside an event or preparation.

## 1. What the pages say now must be true

- A debuff, cast or totem is matched without its spell rank ("Sunder Armor (Rank 5)" is "Sunder Armor"). Logs differ in
  whether names carry ranks, and exact matching said seven debuffs that were up "were not on the boss". Joined on reading,
  so kept sheets need no refetch.
- Warcraft Logs' target list stops at five, so five targets reads "5 or more players".
- A fight with several bosses says that its health line is one of them; findings never use it.
- Deaths a guide calls avoidable name the ability. Findings that repeat a roster fact on every kill (one more healer than the
  fastest kills) or help nobody ("every death came after the fastest kills had ended") stop being findings.
- A wipe's findings start with what ended it (section 2).

## 2. What ended a pull (`src/core/logs/ending.ts`, pure)

From a raid sheet's deaths (echoes left out), boss casts, health and lineup size.

- **The moment:** the ten seconds holding the most deaths; earliest wins a tie. It is shown when it holds at least three deaths
  and a quarter of the lineup. "15 of 27 died within 1 second from 6:23, 15 of them to Flame Breath." The ability is named only when it
  dealt at least half the killing blows there.
- Otherwise the first death, and nothing about what decided the pull.
- **The next pull:** when the pull straight after it was read whole, met the same ability and nobody died to it at any point: "Next pull it
  came at 7:00 and nobody died to it."
- **The wall:** at least three wipes on one boss ending within five points of each other. Only once a pull of that boss
  has been read, and not on one with several health bars, nor any wipe recorded at 1% or less.
- Said as "died to", "within", "from". Never "because".

## 3. The night (`src/core/logs/night.ts`, pure)

`/api/logs/<guild>/<key>/<report>?review=1` answers `ready` as soon as the report is kept, with whatever raid sheets are kept, and
`refreshing: true` with `read: {done, of}` until the rest are in.

- **Bosses**, in pull order, one row a boss: name, kill time and pull count, and one line: the ending moment of its wipes, else
  the wall, else deaths on the kill and the ability that caused most (two or more), else "No deaths."
- **Since last time:** the latest earlier night in the guild's list with a kill of that boss: kill time and pulls, both nights.
  Raid size is printed when it differs. From kept reports only, so no points.
- **For next time:** at most three, in this order: a boss still unkilled with its wall or moment; a boss debuff at least 20
  points under the reference on three or more kills (the reference being 90% or more on each), which names the job and never a person, and
  skips fights with several bosses, where one target's debuff can't cover them all; an ability a guide calls avoidable
  that killed on two or more bosses or three or more people; flask-or-elixir or food missing for over a third of the raid on
  at least half the kills read, with two or more read. Debuffs never seen on any fight that night are left out: they may not be available to the raid.
- **Words for Discord:** four short lines, no names of people, copied by a button.

## 4. One raider's night

`?night=<report>&raider=<actor>`, `/api/logs/<guild>/<key>/<report>?raider=<actor>`. Reached from the night's list of
raiders, which is the report's own order with class only. The last raider chosen in this browser is offered first.

- Kills they were in, each linking to its comparison; their death there, if any (when, to what, what the guide asks); no
  consumables where missing.
- **One thing**, the first that holds: the same named ability (never Melee) killed them on two or more kills; they died on two or more kills;
  neither flask nor elixir, or no food, recorded on at least three kills and 60% of those read. Else "No deaths on 9 kills." when that is so, else nothing.
  A death with no recorded cause, one inside any ten seconds that qualify as a moment (section 2), or one in a kill's last five
  seconds is listed and never counted as a habit.
- **Their own last kill** of the boss: earlier night's kill time beside this one, from kept reports, matched by
  name and class among those in the fight, and only when that is one person. On request, "what changed"
  (`?since=<that night's report>` on this kill's comparison address) reads both kills' sheets (56 points at most) and shows what moved: lasting
  consumables, then the spec's own casts (damage dealers only) and buffs. No ranked group, and nothing when the spec or role differs.

## 5. The replay teaches (page work, slice C)

Moments to jump to (deaths within ten seconds merged; survivors seen at 15% health or under); a caption with the
guide's line for the cast that is landing; follow one person; names only for whoever is followed, dying or low; `&t=<seconds>`
starts it there.

## Fetching

- Opening a night queues a `raid` job for each boss fight not kept and a `raidref` for each boss killed. They carry `later: true` in the job's args.
- **Later jobs give way.** The queue's head is the oldest job that is not `later`, else the oldest that is; the
  run, the next alarm and the waiting answer all use that one choice. Jobs keep
  their progress per key, so one can be passed over between steps. Asking for that fight itself clears `later` in place,
  and a run reads the flag again after each fetch. A later job waits up to a day, and going out of date is not a failure.
- Later jobs run only while the hour's points are under 600 of the 900 rule, so opening a night can't lock a raider out.
- **Wipes are read short:** a later job for a wipe stops before the per-player buffs (11 points, not 31). What it has is kept as
  the job's own progress under `raidbrief/…`, which the raid's view never reads as a sheet. Opening that wipe's raid view
  starts its job from there.
- A job that failed lately is skipped and counted as unread; the night is still `ready`.
- A night of 9 kills and 2 wipes is about 300 points once, and up to 17 a boss a week for the references (460 on a first opening).
- A sheet from a report under six hours old is kept a day for the night's reading, while the raid's view still wants one under ten
  minutes old, so leaving the page open during a raid reads each fight once.
- Earlier nights never opened are read too (3 points each, the eight latest), so "last time" has something to say.
- The answer is worked out on each request and never cached: eleven sheets and nine references are about 220 KB to parse.

Reviewed before building by GPT-6.3 Astra (2026-12-24): not ready, 4 high and 3 medium findings, folded in above (promotion and
expiry of later jobs, resuming a short read, a stale cached answer, Melee and causeless deaths read as habits, walls and pulls not
yet read, matching a raider between reports, the points of a first opening).

## Slices

A. Section 1. B. Sections 2 to 4 and fetching. C. Section 5. D. Encounter notes for the bosses that have none, from named guides only.
`?since=` is its own pull request. Few tests: one core file for the rules at their thresholds, one API check (a
later job gives way; a brief wipe is completed on asking; the second read fetches nothing), one browser journey.
