# Away: seeing and setting dated absences

A plan. Taste calls are marked **for Faye**.

## The moment this is for

It's mid-December. The officers are working out Christmas week: which raid nights can still fill, and
whether to call any off. Several people have said in Discord that they'll be away. Some of them added
an absence on muster and some didn't.

Dated absences have been in muster since #33 (`src/core/absence.ts`). A person adds a range under their
own times, and every raid night in that range counts them as away. The roster lists them as "away
(note)", the pre-raid direct message skips them, and the fill suggestions leave them out. Only
organizers and the person themselves see an absence.

Three things are missing:

1. **Officers can't see a week at a glance.** To find out who's out Dec 21–28, an officer has to open
   each raid night's roster.
2. **Officers can't add an absence for someone.** The Worker already accepts one from an organizer
   (`setAbsences` checks `isAdmin`), but the only editor is the person's own, under their times. When
   someone says "I'm out next week" in Discord, an officer can't enter it for them.
3. **Discord can't set one.** People live in Discord, and the only way to add an absence is on the site.

## 1. Away list on the organizer tab

A new section on the organizer tab, `#org-away`, with an entry in the section menu ("away") right after
people. It only appears when at least one current absence exists. It uses the
`AbsencesContext` the page already loads for organizers, so it needs no new read.

- It lists every current absence (ones not yet ended), sorted by first night, then by name. One line
  each: name, range (`absenceRange`), and the note muted after a middle dot. The list is plain, with no
  table and no cards.
- **Which raid nights it touches.** Under each line, muted: the raid nights in the range that the person
  is rostered for, by raid name and day ("Ember Hall Thu Dec 24, Fri Dec 25"). Only list nights where
  they'd otherwise count: their team's nights plus guild-wide nights, using the rules `roster()` already
  applies. If there are more than four, show the first three and "+n more". This is what turns a list of
  dates into "who's missing from what". Compute it in `src/core/` (a pure function next to `awayOn`),
  not in the component.
- **A week filter.** Only when at least one current absence starts more than 14 days out: a `.segmented`
  choice of "next 2 weeks" or "all", defaulting to "next 2 weeks". Otherwise no control.
  **For Faye:** whether 2 weeks is the right default window.
- The name links to that person's row in the people section (`#org-person-<id>`), where the officer can
  change the absence (part 2).

## 2. Officers set someone's absences

In the people section, `OrgPerson` gets a fourth action next to edit, unlock and remove: **"dates
away"**. It opens the same editor as `MyAbsences`, for that person, saving with the organizer's
`admin` key.

- Generalise `MyAbsences` into `AbsenceEditor({ poll, personId, auth, absences, onSaved, intro })`. The
  person's own editor passes their token and the current intro sentence. The officer's version passes
  `{ admin }` and a short intro naming the person ("Bo sees these too." and nothing more). Use the
  person's name, never a guessed pronoun.
- After a save, the page's absences map updates through the same `setOwn` (rename it `setFor`), so the
  away list, rosters and calendar change straight away.
- A row whose person has a current absence shows its range after their name, muted, so officers can
  see it without opening anything.
- The Worker needs no change: `setAbsences` already allows an organizer. Check that an officer's
  sign-in (not only the maker's link) gets `isAdmin` there, and fix it if not.

## 3. `/away` in Discord

`/muster` needs Manage Events (`default_member_permissions` in `scripts/discord-setup.mjs`), so absences
need their own top-level command that anyone can run: **`/away`**, guild channels only (`contexts: [0]`).

```
/away first:<date> last:<date>? note:<text>?
```

- `first` is required. `last` defaults to `first`, which makes a single night. Dates are read like
  `/muster event` reads them ("fri", "tomorrow", "Dec 22", "12/22", "2026-12-22"), in the guild's time
  zone. Factor the date half of `parseWhen` (`src/core/event.ts`) into an exported `parseDay(text, zone,
  now)` and use it in both places. It is a refactor, so `/muster event` must behave as before.
- The channel picks the guild hub via `GUILDS.pollFor(channel)`, as `/muster event` does. In a channel
  that isn't connected, say so in one line.
- The Discord user must already be linked to a person on that hub (`p.discord?.id === actor.id`). If
  they aren't, reply with a link to the hub to join or sign in. Never create a person from `/away`.
- A new Durable Object method, `awayFromDiscord(actor, guild, input)`, adds the absence to the person's
  current list and runs it through `validateAbsences` (same limits, same errors). The whole read and
  write happens with no `await` between them, as AGENTS.md requires.
- The reply is ephemeral. It lists the person's current absences, one line each with a **remove** button
  (`style: 2`). Its custom id is `aw:<poll>:<from>:<to>`, at most 100 characters, and is checked on
  press. A remove press replaces the message (`UPDATE`) with the new list. When the list is empty, the
  reply says so and links to the hub.
- `/away` with no options isn't possible, because `first` is required. To see your absences in Discord
  you add one or press remove. **For Faye:** whether a separate `/away list` is worth adding. I'd leave
  it out for now; the hub link covers it.
- Every reply carries `allowed_mentions: { parse: [] }`.
- Register `/away` in `scripts/discord-setup.mjs`. Running the script against the real app is a separate
  step that changes what everyone in the guild's server sees, so it waits for Faye's go-ahead and isn't
  part of the build.

## What stays the same

- Privacy: absences are still visible only to organizers and the person. The away list sits behind the
  organizer tab. Nothing new goes into the public poll state or into a public Discord message.
- Limits: 12 absences, 60 nights each, starting up to a year ahead, from `ABSENCE_LIMITS`.
- Signing up for a night still overrides an absence for that night.

## Tests (budget)

The full e2e run takes about N minutes now (the builder measures this first and reports it). Together,
these additions must add no more than 30 seconds.

- `e2e/run.mjs`: extend the existing "Dated absences" section (around line 909). Don't add a new
  section. The maker opens the organizer tab, sees Bo in the away list with the raid nights it touches,
  adds a second absence for another person through "dates away", and sees it in the list and on that
  night's roster. Add one screenshot of the away list at phone size.
- `e2e/bot.mjs`: one case for `/away` (add, then remove by button), and one for an unlinked user getting
  the join link. Extend an existing interaction section; don't add a new one.
- `parseDay`: a few cases in the existing `parseWhen` unit tests, because this is a refactor of tested
  code. No other new unit tests.

## Out of scope

- An "away" marker on the raids calendar for officers. `docs/ux/calendar.md` keeps other people's
  absences off the calendar. The away list covers the question.
- Recurring absences ("every Sunday"): weekly availability already covers that.
- Telling officers in Discord when someone adds an absence.

## Changes from the plan review (binding; they override anything above)

1. **Setup script.** `scripts/discord-setup.mjs` sends one `PUT applications/{id}/commands`, which replaces
   every command. Add `/away` as a second element of that same array, never a second PUT.
2. **Time zone.** Absence dates are in `poll.tz`, never `poll.realm`. `/away` uses
   `parseDay(text, poll.tz, now)`. Its option descriptions don't say "server time".
3. **`parseDay` shape.** `parseDay(text, zone, now) -> Result<{ date: YMD; weekday: boolean }>`.
   `parseWhen` still parses the time first, so the zone can come from the time text ("9pm ET"), then calls
   `parseDay` with that zone. Its error order and messages stay as they are, and so does its "sat on a
   Saturday afternoon means next week" roll-forward.
4. **A month-day that has just passed.** For `/away`, a date with no year that falls on yesterday or today
   stays in this year; it doesn't roll to next year. Every `/away` reply shows the saved ranges with
   weekday and date, so a wrong year is visible.
5. **`last` is read from `first`.** Parse `last` with `now` set to the start of `first`, so
   `first:fri last:mon` means the Monday after that Friday.
6. **Nights an absence touches** (a pure function in `src/core/`). For each `RaidOf` from the state's
   raids (as `roster()` and the calendar get them), take `nightsOf(poll, r, zonedInstant(from, 0, tz), 10)`
   or enough nights to cover 60 days. Keep nights with `from <= night <= to`. Drop `off` nights. Count the
   person when `r.seats` is null or `r.seats.members` includes them, as `roster()`'s pool does
   (`src/core/signup.ts:264`). Leave out nights the person has answered for, since an answer wins over an
   absence.
7. **Discord buttons.** There's no Components V2 here. Use one button per absence, labelled
   `remove <range>` (under 80 characters), five to an action row (12 fit in 3 rows). An empty list sends
   `components: []`.
   - Move `absenceRange` and its `day` helper to `src/core/format.ts` so the Worker can use it.
   - Route `aw:` in `worker/bot.ts` before the `parseCustomId` fall-through.
   - On a press, check `linkedTo(guild)` and find the person from `actor.id`, never from anything in the
     id. A press by another Discord user, or one naming a poll linked to another guild, removes nothing.
8. **Linking to a row.** Each person's `<li>` gets `id="org-person-<id>"`. Following a link from the away
   list clears the people search and filter, so the row is visible.
9. **Plumbing.** `Organizer` reads absences from `AbsencesContext`, and gets the setter as a prop
   (`onAbsences(personId, list)`), as it already gets `onPerson`. `OrgPerson`'s `doing` gains `'away'`.
10. **Not on the hub.** An unlinked Discord user gets the hub URL (`this.url()`), where they join or sign
    in with Discord. One line.

### Tests, revised

- `run.mjs`: the officer-added absence starts on the Thursday of the 10-player raid and runs about 40 days,
  so a four-nights-ahead bug fails. Assert the "+n more" count. Assert that Bo's first night, which he
  answered "late", is not in his list of touched nights.
- `bot.mjs`: in the `/muster event` section, cover `/away` add, then remove by button. Add one assertion
  that a press from another Discord user is refused, and one that an unlinked user gets the hub link.
- `parseDay`: three cases in the existing `parseWhen` tests: "dec 13" on Dec 14 stays this year, "fri" on
  a Friday, and `parseWhen("sat", "2pm")`'s roll-forward unchanged.
