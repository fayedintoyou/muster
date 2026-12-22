# The overhaul: raids, roster, logs, guild

Faye, 2026-12-22: muster shows too much at once, is hard to keep organized, and making events and managing
members is complicated. It should be an easy sell to someone running a guild. The shape was settled on a
clickable prototype, [prototype.html](prototype.html) (made-up people; open it in a browser). This says how it
gets built.

## What she asked for

- Raid rosters first: a 20 that splits into two 10s, seen side by side, often on a phone.
- Teams have regular times, and those make the events.
- Nothing the app does today goes missing.
- Every log can be browsed, newest first.
- Times show the reader's own time with server time beside it, as the Discord board does.
- The street of lit houses stays, as the way hours are shown. The old headline doesn't.
- Think as someone running Barrow Deeps, Hyjal and Onyxia now, with other raids later.

## Stage 1: the first preview

The new shell and roster around the panels that work today. Nothing stored changes shape.

**Tabs.** `raids`, `roster` (was teams), `logs` (the guild's page, when it has one), `guild` (was organizer).
Your own page is behind your name at the top right (`view=you`) and always opens on you: class and specs, alts, dates
away, note and sign-in as lines that say where they stand and open to change, and your hours as the street, from
mid-afternoon on with the rest a press away. Everyone's grid and best times stay beside it. Old addresses keep working: `?view=teams` opens roster,
`?view=organizer` guild, `?view=availability` you with its `chart=group|best`, and `?raid=…&night=…` the raid.
Someone signed out joins on `you`, and comes back there from Discord. The bot's replies that say "organizer tab"
say "guild tab".

**Roster.** One idea at every level: a roster that can hold smaller rosters. The guild holds its raid teams, a team
can hold groups, a group could hold more (Faye, 2026-12-22: a 20 that runs as two 10s is only how the game stands
today; another guild may have one 20, or just a 10). A size is a setting on a roster and appears in no label or layout.
- The page opens on your own team, the only team, or the guild, and the address says which (`team=`).
- A roster shows whole first, by role, with whoever isn't on it beside it for an officer. If it's divided, a
  switch shows its groups side by side; if it isn't, there's no switch. A group's name opens it the same way.
- The guild's page lists its teams and whoever is on none. A team has one set of groups at a time; a swap for one
  night is made on that raid.
- A tap on someone opens their sheet: their teams, the group in each, their role on every one, hours, dates away,
  and what the people list does today (edit, unlock, remove, officer).
- An empty seat is a button that lists who could take it: free that night first, then who could switch.
- Dragging works with a mouse. Every change saves at once and can be undone.
- "Everyone" is a searchable list with the filters the organizer's list has.
- A visitor or member sees the board without the controls, and still gets the role, hours and recruiting
  filters, which matter when choosing a team.

**Saving moves.** `PATCH /api/polls/:id/roster` takes `{ family, was, now, spots? }` (`src/core/roster.ts`):
- `family` is the top team. `was` and `now` map a person's id to their placement in it:
  `{ teams: string[], specs: Record<teamId, spec> }`, the family's teams they're directly on, and the spec that
  leads for them on any of the family's teams.
- In one write with no `await`: every person's stored placement must equal their `was`, else 409 with the
  current state and nothing saved. Then `now` is applied. Two officers moving different people never clash.
- Undo is the same request with `was` and `now` swapped, so it restores someone who was on both 10s, or on a
  10 and directly on the 20, with their specs.
- A person or team that's gone is a 409. A spec must be one the person has, on a team they'd be on. At most 80
  people a request. Order: someone new to a team goes at the end; anyone already there keeps their place.
- `spots`, `{ [teamId]: { was: Spot[], now: Spot[] } }`, takes the held seat someone fills, in the same write
  and under the same comparison.

**Other saves leave the roster alone.** `PATCH /teams/:id` (PUT until the last review: the Worker before this one takes a PUT as the whole team, so a
rollback under an open page would have emptied it) keeps the stored `members` and `spots` when they're left
out (today that empties them), so a rename can't put back an old roster. Making a team still takes both.

**Seating follows the team's roles.** `Team.specByMember` says who plays what on each team, but a night's seats
ignore it, and `seat()` tries tank, healer, dps in that order whatever someone's main is.
- `Seats` gains `specs`, filled by `raidsOf` from the team (for an event with several teams, the first that has
  the person). `playing()` takes an optional lead spec and returns that spec first and its role first in
  `roles`; the others follow as a flex.
- A team's member leads with `specs[id]`, or their main spec when the team has no other choice for them, so a
  night agrees with the roster board. An alt, or specs picked for that night, win over it. Guests are as today.
- Someone who signs up later can still push a flex player to their other role, which is how a raid fills.
- Every reader passes it: `roster()`, `curatedPicks` and names in `discordBoard.ts`, `card.ts`, `readiness.ts`,
  `raider.ts`, the two in `poll-object.ts`, `Signups.tsx`, `EventsPanel.tsx`.
- On Discord, the same people stay seated; which role column they're in, and "needs a healer", can change the
  next time a card is redrawn.

**Regular times.** A team's weekly times are its locked-in raid (`Team.raid`, in a weekly hub) and the weekly
events made for it, shown as one list. Adding one makes a weekly event for the team, named after the raid;
changing or stopping one writes to whichever it is. No migration. The picker shows the team's free hours as the
street, the best three times, and which roles each is short of.
- When a team's size, tanks or healers change, weekly events for that team alone that still had the old ones follow.
- Another weekday asks first, with how many sign-ups that leaves behind. The page says when a new time posts to
  Discord at once.
- Deleting a team asks, and offers to stop its own weekly raids; left, they become the guild's, as today.
- The hub's limit of 30 events and overlapping raids are said in the picker.
- Changing an event resends its name, note, called-off nights and who can sign up.

**Taking someone off a team** who has answered one of its team-only nights says so in the message with the undo.

**New sub-groups** start with the usual tanks and healers for their size. Today they start with none, so
everyone in them shows as over. A sub-group already saved that way gets an offer to use the usual ones; nothing
changes by itself.

**Raids.** The street of the coming lockout on top (how much of the guild is free, with each raid a tall moonlit window over its exact hours), then
nights grouped by lockout, Tuesday to Monday for a US realm, by
the raid's start instant against the reset (Tuesday 15:00 UTC), so one after midnight is in the right week. Each night opens the card there is today. New
raid keeps every field it has, filled in from the team picked.

## Stage 2

Each needs something new stored, so each is its own change with its own review:
- a list of raids (size, length, reset, attunement) and which raid an event is, then who has no group this
  lockout;
- one night's own time and note;
- roll call and attendance, for officers;
- someone from outside the guild in a seat;
- logs by night, boss and person;
- the join page.

## Rules it keeps

AGENTS.md holds as it is: core stays pure, the Worker enforces, no `await` between a read and its write,
Fraunces and the control families, nothing read under 14px. Reasons for being away, and who hasn't answered,
are for officers. No model.

## Tests

The full browser run is about 72 seconds on the Mac and must not grow by more than a minute. Existing teams and organizer
steps move to the new screens; `e2e/bot.mjs` too; one new step covers a move, an undo and a
refused save. Core gets cases for
the two rules above in the existing files.

## Reviews

- Plan, 2026-12-22, a fresh Claude Opus 5.5 by reading only: not ready, 3 blockers (seating order ignored the lead
  spec; the rebalance's version didn't exist; undo couldn't restore every placement) and 7 majors. All are answered
  above; the comparison of `was` and `now` replaced the version and the one-way moves.
- Output, 2026-12-22, a fresh Claude Opus 5.5 at 677be10: ready with deferrals. 200,000 random cases seat the same
  people as before, in roles the README describes. Fixed: a small-hours raid saved a day late, an old page putting back
  a team's settings, one group's removal taking someone off another, a called-off raid coming back on, lockout weeks
  read from the reader's zone, and raids stopped by default with their team. Deferred: undo puts someone at the end of
  their team's order; held seats can be added past a team's room.
- Against the live guild's own data, 2026-12-22, reading only and with every write blocked: 14 coming nights seat the
  same people as before, 3 of them in another role; every page opens without an error as an officer and as a member at
  1366 and 390.
- Last review before shipping (Claude Opus, 566ed4b): one thing to fix first, renaming a team from an open page after a
  rollback emptied it (now PATCH), and five small ones, all fixed: the hours grid opening empty overseas, a called-off
  night coming back when a raid moved past midnight, a line shutting while in use, a failed save shown off screen, and
  browser tests that reopened lines before every step.
