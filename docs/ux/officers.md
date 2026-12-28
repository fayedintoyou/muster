# Officers: is the raid ready, and who fills the gap

A proposal, not a decision. Taste calls are marked **for Faye**.

## The moment this is for

It's Thursday afternoon. Lantern Company's **Ember Hall** raids Thursdays 8–11pm Eastern
(7–10pm Central server time), a 10 with the usual make-up: 2 tanks, 3 healers, 5 dps. Tonight 8 of 10
are seated: both tanks, 2 healers, 4 dps. One healer and one dps are missing.

The officer opens muster on their phone between other things and needs to answer three questions in
under a minute:

1. **Is tonight ready?** No: short one healer, one dps.
2. **Who could fill it?** Which people could take those two seats, best bet first.
3. **What do I do about it?** Seat someone, ask someone, or nudge the people who haven't answered,
   without embarrassing anyone in public.

Today muster answers the first well and leaves the other two to the officer's memory. The proposal is
to put all three on the night the officer is already looking at, not in a new screen.

## What muster already does

All of this ships today, and the proposal builds on it rather than replacing it.

| Capability | Where |
|---|---|
| Honest seating: one seat per person, in a role they play; a matching, so a flex player moves to free a seat | `src/core/seating.ts` `seat()` |
| A night's roster: seated by role, standby, tentative (maybe), out, away (dated absence), in another raid then, not answered | `src/core/signup.ts` `roster()`, `src/core/clash.ts` `rosterFor()` |
| "needs 1 healer, 1 dps" while seats are short | `src/app/Signups.tsx` `needs()` |
| Not-answered people grouped by what the poll says: usually free, if needed, not usually free | `usuallyFree()`, `EventPanel` |
| Per-night notes ("can flex heal", "hard stop at 11") shown beside the name | `Signup.note` |
| Playing an alt or another spec for one night, seated as that | `playing()`, `Signup.as` / `specs` |
| Officer **edit seats and specs** lets you seat or bench players, or tap a name or drag it to a role to change their spec for one night | `EventPanel`, `NightRoster`, `moveSignup()`, `setSignupSpec()` |
| A private Discord message to the person seated or benched | `tellMoved()` in `worker/poll-object.ts` |
| Officers are Discord-linked people the hub's maker picks; their organizer token stops working when they're stood down | `adminOk()`, `setOfficer()` |
| Dated absences visible only to organizers (and the person) | `absences()` |
| Groups of five for a 40 | `src/core/groups.ts`, `Groups.tsx` |

What's missing is the step between "needs 1 healer" and the officer acting: the page doesn't say *who*
could heal tonight, and the only action is seating someone who already signed up.

## What's new

Four pieces, in the order they'd land. Each is useful alone.

### 1. Readiness line on every night (small)

The night chips (`.event-nights`) already list the coming nights. For officers, each chip carries its
readiness, so a glance across the next four Thursdays shows which one needs work:

```
thu dec 17 · 8/10     thu dec 24 · 10/10     thu dec 31 · 6/10
```

Full is plain; short is `--lamp`. Not shown to non-officers (it would read as pressure). Computed from
`roster()` per night, which the page already does for the night that's open.

### 2. "Could fill" under the needs line (the heart of it)

Under `needs 1 healer, 1 dps`, an officer sees, per missing role, the people who could take it, best
bet first. Candidates come from data muster already holds, ranked:

1. **Standby** who play the role (signed up, just didn't fit or were benched).
2. **Seated flex players** who could move to that role and let a standby take theirs. The matching
   already does this automatically, so this only appears when a *bench* or a hand-seat blocks it.
3. **Maybe** (tentative) who play the role.
4. **Not answered, usually free** who play the role.
5. **Not answered, free if needed** who play the role.

Never listed: people who answered out, people away on a dated absence, people in or late on another raid
night over the same time (they show as "in another raid then", and the card, the page and the nudges don't count
them as yet to answer; an answer for the night itself wins), and people on a team-only raid who aren't on the team. Not usually free people are left out by default and shown behind "more".

Each candidate shows what they'd be playing (class, spec, alt), their note if any, and why they're
listed ("standby", "maybe", "usually free, hasn't answered").

### 3. Act on a candidate (medium)

Each candidate row has one action, which depends on where they stand:

| Candidate is | Action | What happens |
|---|---|---|
| Standby | **seat** | Existing `moveSignup('seat')`; they get the existing private message |
| Maybe | **ask** | Private message: "Ember Hall needs a healer tonight, 8pm Eastern. Can you come?" with in / no buttons |
| Not answered | **ask** | Same message; answering in counts as signing up |

An *ask* is an **offer**: it's recorded on the night (who, which role, when, by whom), shown to officers
as "asked 4:12pm", and resolved by the person's answer. A yes signs them in for that role; the roster
then seats them by the usual rules (the officer can still bench). A no, or silence until the offer
lapses, clears it. This is "the healer who drops out 20 minutes before" from `docs/ideas.md`, done for
the general case.

**For Faye:** whether *ask* should auto-seat on yes (fast, but skips the officer) or put them on standby
for the officer to confirm. The proposal is auto-seat when they fill a seat that's still empty, standby
otherwise.

### 4. Nudge the quiet ones (small, later)

Below the not-answered list: **remind the 3 usually free** sends each a private reminder. One per
person per night. This is the "reminders" item from the matching-Raid-Helper list, scoped to the people
who matter for tonight.

## Mobile example (390px)

The night panel as an officer sees it. Everything below the roster is new except the needs line.

```
┌──────────────────────────────────────┐
│ ember hall                           │
│ thu dec 17 · 8/10 │ dec 24 · 10/10 │…│  ← chips, readiness for officers
│                                      │
│ 8 of 10 · needs 1 healer, 1 dps      │
│                                      │
│ could heal                           │
│  Brannoc   priest · standby   [seat] │
│  Ilsabet   druid · maybe             │
│            "can flex heal"     ask   │
│  Moira     paladin · usually free,   │
│            hasn't answered     ask   │
│  more (2)                            │
│                                      │
│ could dps                            │
│  Tamsin    mage · usually free,      │
│            hasn't answered     ask   │
│  Orrin     rogue · asked 4:12pm      │
│                                      │
│ tank   Hrolf, Senna                  │
│ healer Wren, Aldric                  │
│ dps    Kestrel, Pip, Yara, Doran     │
│ ───────────────────────────────────  │
│ maybe  Ilsabet                       │
│ out    Fen                           │
│ away   Corwin (holiday)              │
│ not answered (5 · 3 usually free)    │
│  remind the 3 usually free           │
│                          edit seats  │
└──────────────────────────────────────┘
```

- **seat** is a `.button.small` (it changes the roster now); **ask** and **remind** are `.text-button`
  (they send a message, nothing moves yet). That keeps the AGENTS rule that an action never looks like a
  choice, and puts weight on the thing that's immediate.
- Rows are one name per line once any candidate has a note, as the roster already does (`data-list`).
- Tap targets at least 44px tall; no horizontal scroll; nothing read under 14px.

## Desktop example (1280px)

Same content, two columns: the roster on the left where it is now, "could fill" beside it so the
officer can read both without scrolling.

```
┌───────────────────────────────────────────────────────────────────────────┐
│ ember hall    thu dec 17 · 8/10   thu dec 24 · 10/10   thu dec 31 · 6/10  │
│                                                                           │
│ 8 of 10 · needs 1 healer, 1 dps                                           │
│                                                                           │
│ tank   Hrolf, Senna                  │ could heal                         │
│ healer Wren, Aldric                  │  Brannoc  priest · standby  [seat] │
│ dps    Kestrel, Pip, Yara, Doran     │  Ilsabet  druid · maybe            │
│ ──────────────────────────────────── │           "can flex heal"     ask  │
│ maybe  Ilsabet                       │  Moira    paladin · usually free   │
│ out    Fen                           │           hasn't answered     ask  │
│ away   Corwin (holiday)              │                                    │
│ not answered (5 · 3 usually free)    │ could dps                          │
│   remind the 3 usually free          │  Tamsin   mage · usually free ask  │
│                          edit seats  │  Orrin    rogue · asked 4:12pm     │
└───────────────────────────────────────────────────────────────────────────┘
```

The column is separated by a rule, not a card (no cards inside cards). When the night is full the
"could fill" column disappears and the roster takes the width.

## What the officer does tonight, step by step

1. Opens Ember Hall from the Discord post or the hub. Sees `8 of 10 · needs 1 healer, 1 dps`.
2. Taps **seat** beside Brannoc (priest, standby). Roster becomes 9/10, healer line full. Brannoc gets
   the existing "you're seated" message. "could heal" disappears.
3. Taps **ask** beside Tamsin (mage, usually free). Row shows "asked 4:20pm".
4. At 6:30pm Tamsin taps **in** in Discord. Roster becomes 10/10, the chip goes plain, and the officer
   gets nothing further: full is the quiet state.

## Safety

These protect people as much as the roster.

- **Officer-only.** Readiness on chips, "could fill", offers, and reminders are only rendered for
  `auth.admin`, and the Worker refuses offers and reminders without `adminOk()`. Candidate lists are
  never in the state everyone with the link reads; they come from the same officer-gated path as
  absences.
- **Nobody is named as the problem.** No public "missing" list, no "Fen dropped" in the channel. The
  Discord card keeps showing only the roster.
- **Absence notes stay private.** "away (holiday)" shows only to officers and the person, as now.
- **No automatic benching, ever.** A yes to an offer can fill an empty seat; it never pushes someone
  seated off.
- **One open offer per seat.** Asking a second healer while one is pending shows "Moira was asked at
  4:12pm, ask Ilsabet too?" so two people don't both turn up for one seat. If both say yes, the second is
  seated on standby, told so honestly, and the officer is told.
- **Offers lapse.** At the raid's start, or when the night is moved or called off; the person is told
  the seat was filled or the raid changed. Each offer carries the event's version, so an answer to a
  stale offer is refused rather than seating someone into a moved raid.
- **Rate limits.** One ask per person per night; one reminder per person per night. A person who says
  no isn't listed as "could fill" again for that night.
- **Undo.** Every seat has the existing "usual order" undo; an offer can be withdrawn until answered.
- **Concurrency.** Offer, answer and move are each one read-then-write in the Durable Object with no
  `await` between, per AGENTS.md, so two officers acting at once can't seat two people in one seat.
- **Stale message in code.** `moveSignup()` refuses non-officers with "Only whoever made the poll can
  move people." Officers can move people too; the wording should say officers.

## Where the code goes

- `src/core/readiness.ts` (new, no DOM): `candidates(roster, people, signups, offers, role)` returning
  ranked candidates with a reason; `readiness(roster)` returning `{ seated, size, short }`. Node-tested.
- `src/core/signup.ts`: `EventSignups` gains `offers?: Record<string, Offer>`. Optional field, so
  stored events stay valid; no slot-key change.
- `worker/poll-object.ts`: `offerSeat()`, `withdrawOffer()`, `remind()`; the answer path in `bot.ts`
  resolves an offer when the person signs up.
- `src/app/Signups.tsx`: "could fill" block under `needs()`, readiness on night chips for officers.

## Acceptance tests

Core (`npm test`), against the Ember Hall fixture (10-player, 2/3/5, 8 seated, one standby priest,
one maybe druid with "can flex heal", three usually-free unanswered, one away, one out):

- `readiness()` says 8 of 10, short `{ healer: 1, dps: 1 }`.
- `candidates(…, 'healer')` lists Brannoc (standby) before Ilsabet (maybe) before Moira (usually free).
- The out person and the away person are never candidates; an away person who answers in for the night
  is treated as answered, as `roster()` does today.
- On a team-only raid, non-members are never candidates.
- A person who declined an offer for the night is not listed again for that night.
- An offer answered after the event's version changed is refused.
- A yes to an offer fills an empty seat; with no empty seat it goes to standby and never displaces a
  seated person.

Worker:

- Non-officer `offerSeat` / `remind` → 403. A stood-down officer's token → 403.
- Two offers for one healer seat accepted together seat one and standby the other.
- Reminders: a second reminder to the same person for the same night is refused.

End to end (`npm run test:e2e`), with screenshots at phone and desktop sizes in `e2e/shots/`:

- Officer opens Ember Hall: sees `8 of 10 · needs 1 healer, 1 dps` and "could heal" with Brannoc first.
- Officer taps **seat** on Brannoc: roster shows 9/10, "could heal" gone, "could dps" still there.
- Officer taps **ask** on Tamsin: row shows "asked"; signing Tamsin in as that person makes 10/10 and
  the "could fill" block disappears.
- The same night opened by a non-officer: no readiness on chips, no "could fill", no reminders, no
  absence notes.
- `e2e/type.mjs` passes on every new screenshot (nothing under 14px, Fraunces for text).

## Open questions for Faye

- Auto-seat on yes, or standby for the officer to confirm (above).
- Whether "not usually free" people appear behind "more" or not at all.
- Whether readiness on night chips should also show to the raid's own team, or officers only.
