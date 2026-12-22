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
Your own times, class, alts, absences and sign-in move behind your name at the top right (`view=you`), and
everyone's grid and best times stay with them. Old addresses keep working: `?view=teams` opens roster,
`?view=organizer` guild, `?view=availability` you, and `?raid=…` the raid.

**Roster.** One board for a team and its sub-groups: a column per 10 and one for people in neither, and a second
view of the whole 20 by role. It is one list of people seen two ways.
- A tap on someone opens their sheet: which 10, their role in the 10, their role in the 20, hours, dates away,
  and what the people list does today (edit, unlock, remove, officer).
- An empty seat is a button that lists who could take it: free that night first, then who could switch.
- Dragging works with a mouse. Every change saves at once and can be undone.
- "Everyone" is a searchable list with the filters the organizer's list has.
- A visitor or member sees the board without the controls, and still gets the role, hours and recruiting
  filters, which matter when choosing a team.

**Saving moves.** `PATCH /api/polls/:id/roster` takes `{ family, moves: [{ person, team, spec? }], teams? }`:
- `family` is the top team. `team` is that team or one inside it, or null to take the person off all of them.
- In one write, the person leaves the direct members of every team in the family and joins `team`. `spec`
  leads for them there; an ancestor's own choice of spec for them stays as it is.
- Moves are relative, so two officers moving different people don't undo each other. A rebalance moves many
  people from a picture of the teams, so it sends `teams`, the version it saw, and gets a 409 if it moved on.

**Seating follows the team's roles.** `Team.specByMember` already says who plays what on each team, but a
night's seats ignore it. `Seats` gains `specs`, filled by `raidsOf` from the team (for an event with several
teams, the first that has the person). In `roster()` a member with one leads with that spec, keeping the
others as a flex, unless they signed up on an alt or picked a spec for the night.

**Regular times.** A team's weekly times are its locked-in raid (`Team.raid`) and the weekly events made for
it, shown as one list. Adding one makes a weekly event for the team; changing or stopping one writes to
whichever it is. No migration. The picker shows the team's free hours as the street, the best three times,
and which roles each is short of.

**New sub-groups** start with the usual tanks and healers for their size. Today they start with none, so
everyone in them shows as over.

**Raids.** The street of the coming lockout on top (how much of the guild is free, with raids outlined), then
nights grouped by lockout, Tuesday to Monday for a US realm. Each night opens the card there is today. New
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

The full browser run is about 12 minutes and must not grow by more than one. Existing teams and organizer
steps move to the new screens; one new step covers a move, an undo and a refused rebalance. Core gets cases for
the two rules above in the existing files.
