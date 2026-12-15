# Placeholders: open spots and people who haven't linked Discord

A plan. Taste calls are marked **for Faye**.

## The moment this is for

An officer is building a team in the team editor. Two kinds of gap don't fit on the roster today:

1. **Someone they're still recruiting.** The team wants a resto druid and an officer is talking to
   one, but nobody is in the hub yet. The roster reads 9 of 10 and nothing says the tenth seat is
   spoken for or wanted. The team's recruiting line (`Team.recruit`) says "Recruiting healer", but it
   is text, not a seat.
2. **Someone real who hasn't linked Discord.** A raider is on the team but has never signed in, or
   joined by name with no Discord. Officers can't see that on the roster. They can only see it as a
   comma list in the Discord settings (`DiscordPanel.tsx`, "Not linked yet").

Also, the only way to add a named person who hasn't answered is **add someone** on the organizer tab
(`Organizer.tsx`, `addPerson` in the Worker). From the team editor you can't. An officer has to
leave the editor, add them, and come back.

## 1. Open spots on a team

An **open spot** is a roster entry with no person: a seat the team is holding for someone it wants.

- **Data.** `Team.spots?: Spot[]` in `src/core/team.ts`: `{ id, role, cls, specs }`. `role` is one of
  the poll's roles (required). `cls` and `specs` (at most one spec, matching `Person`) are optional;
  a class must be one of the poll's classes and fit the role (reuse `validateClass` and `rolesFor`).
  Left out, there are none, so existing data needs no migration.
- **No note in this version.** `state()` is one object sent to every visitor and to the Discord
  builders (`seats = { ...t, members }` in `event.ts`, `teamSummary` in `worker/raider.ts`), so
  anything on `Team` is public. A private note would need its own key and an organizer-only route like
  `absences()`. Leave it out until it's asked for.
- **Validation.** In `validateTeam` (`src/core/team.ts`), which gains the poll's roles and classes as
  arguments and `spots` in its result. Ids are kept when they're valid, otherwise minted. Cap: at most
  `size` spots on one team (10 when it has no size). A save is refused only when it **adds** spots
  beyond `size − effective members − spots already saved`, so a rename never fails because people
  joined since; existing spots past the cap are kept. Sub-teams: each team holds its own spots;
  `teamSpots(team, teams)` beside `teamMembers` rolls a sub-group's spots up to its parent, the same
  way members roll up.
- **Team editor (`TeamForm` in `TeamsPanel.tsx`, `RosterEditor.tsx`).** Spots live in the editor's
  draft (`Draft`, `api.saveTeam`'s type) and are saved with the rest of the team. An **add a
  placeholder** quiet action (`.text-button`) opens a small inline form: role (pills), then optional
  class and spec (`ClassPicker` narrowed to the role). A spot shows in its role's column as a dashed
  row reading the class and spec, or just "open" when there's none. It has two actions: **fill**
  (pick a pool person, or add someone by name, section 3; either puts them in the draft's members and
  removes the spot from the draft) and **remove**. Dropping a pool person on a spot fills it too.
- **What it counts for.** The split lives in `regularComposition` (`teamview.ts`): it gains
  `open: Record<role, number>` from `teamSpots`; `counts` and `short` keep counting people only.
  - The roster and team card show "9 + 1 open" from `counts` plus `open`.
  - `wanted` (from `short`) is unchanged, so who-fits still asks for a healer. A spot's role is also
    wanted when the team has no size.
  - Raid nights: spots are never in `members`, so `raidsOf` never seats them; no sign-ups, standby,
    reminders or direct messages. Readiness still shows the night short.
- **Who sees what.** Everyone sees spots on the team card ("open: healer", "open: resto druid"). The
  recruiting line stays the officer's declaration and is never inferred from spots.
- **Discord.** No change. Builders get `spots` through the team spread but don't read it; the raider
  panel's "Regulars · N" reads `composition.members` and stays right.

## 2. "Not linked" on rosters, for organizers

- A person is **not linked** when `!person.discord`, and the hub uses Discord:
  `poll.discordOnly || people.some((p) => p.discord)` (a bot connection is only known inside
  `DiscordPanel`). Hubs without Discord show nothing, since there's nothing to link.
- Organizers see a small muted "not linked" tag after the name on team rosters in the editor and on
  the team card, and on raid-night rosters (gate on `auth.admin`, as `Signups.tsx` already does).
  Raiders never see it. It goes away when the person links.
- Use one helper in `src/core/` for "does this hub use Discord" and "is this person unlinked", and use
  it in `DiscordPanel.tsx` too so the two can't disagree.
- **for Faye:** the word. "not linked" is short; "no Discord yet" is plainer. Going with
  "not linked" unless she says otherwise.

## 3. Add someone from the team editor

- In the pool beside the roster, an **add someone** quiet action opens the same `PersonForm` the
  organizer tab uses. Saving calls the existing `addPerson` unchanged, takes the returned
  `person.id`, and puts it in the editor's draft members (removing the spot when it was opened from
  one). The team's normal save commits it. If the officer cancels the team edit, the person stays in
  the hub, which is harmless. This also works for a team that hasn't been saved yet.
- Filling a spot by name opens the same form with the spot's class and spec filled in.
- The new person is "not linked" until they claim the name (section 2).
- This replaces the never-merged `added-people-and-team-fit` branch, which predates the team editor
  rebuild (#74). Don't build on it.

## Out of scope

- Discord messages and the schedule board.
- Placeholders on one-off events or single raid nights (spots live on teams).
- Anything that infers recruiting status from a short roster.

## Tests

The suite is already slow. Budget: the e2e run grows by no more than about 20 seconds.

- One e2e case in `e2e/run.mjs`, extending the existing team-editor case where possible: an organizer
  adds an open healer spot and saves; the card reads "+ 1 open"; a visitor sees "open: healer". Then
  the organizer fills the spot with **add someone**, **saves the team**, and the new person is on it
  with "not linked" and the spot is gone (this catches the draft being overwritten).
- One table-driven `validateTeam` test: a role the poll lacks, a class that doesn't fit, and an
  over-cap save that adds spots (refused) against a rename that adds none (accepted).
- One `teamSummary` test with an open healer spot: `counts` unchanged, `wanted` still has healer, and
  `raidsOf` seats hold members only.
- Screenshots at phone and desktop of the editor with a spot, for the pull request.

## Files likely touched

`src/core/team.ts`, `src/core/teamview.ts`, a small helper for Discord-linked status,
`worker/poll-object.ts` (`saveTeam` passing the poll's roles and classes), `src/app/RosterEditor.tsx`,
`src/app/TeamsPanel.tsx`, `src/app/Signups.tsx` (roster tag), `src/app/DiscordPanel.tsx`,
`src/app/api.ts`, `src/app/teams.css`, `e2e/run.mjs`, `src/core/core.test.ts` or `team.test.ts`.
