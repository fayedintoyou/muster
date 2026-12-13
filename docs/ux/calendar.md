# The raids calendar board

What `src/app/RaidCalendar.tsx` and `src/app/board.css` show now, and how to bring officer selection (pool
mode) and a member's own answers onto it without making it harder to scan. The page around it (calendar
and list as two views of the same nights, "Your next raid" first) is in [raid-board.md](raid-board.md).

## What it shows

- **Weeks first.** Each week has its own line: "this week · Dec 13 – 19", "next week", then just
  the dates ("Dec 27 – Jan 2"). The board runs from this Sunday to the last night scheduled: at least two weeks, at most six.
  It starts on last Sunday only when a night that began before this Sunday is still going.
- **Wide (over 720px):** a seven-column grid. Each night shows its local time, the viewer's answer in
  words, and the raid's name underneath. A day with more than three nights shows two and "+N more", which
  opens the rest in place. Every night is still in the page, so links and tests can find it.
- **Phone (720px and under):** the same weeks as lists of only the days that have something on. Each day
  is labelled "Thu 17", and each night is a full-width row at least 44px tall with its time, name and
  answer. A week with nothing on says "nothing planned". No dots, no legend.
- **Answers in words and colour.** in or late: lamp edge and a lamp "in". Unanswered: no edge. maybe: moon edge. out: muted name,
  no edge. called off: struck-through name and the words "called off". Colour is never the only signal.
- **Standby.** A night the viewer said in for but has no seat on reads "standby" with a moon edge, as
  the card above it does.
- **Past the horizon.** Nights after the six weeks drawn aren't dropped. A line under the board names the
  soonest one as a link to its exact night and counts the rest ("Later: Far run, Feb 10 and 1 more").
- **Unchanged contract.** Same props. Picking a night calls `onPick(owner, night)` with the raid's owner
  and its original night key, so a night that starts after midnight still opens the right card. Each night
  is a `.cal-entry` button with the same accessible label ("Ember, Thursday Dec 17, 8pm, you're a
  maybe"), `data-mine` and `data-off`. Days are `.cal-day` in whole weeks of `.cal-week`, and today is
  `[data-today]`.
- **No fold.** It used to fold under the list. Now that the page offers calendar and list as two views, it
  is always open, and the old `muster:raid-calendar` storage key is no longer read.

## Recommendations: pool mode (officer selection)

When a lead opts a night into officer selection, `in` and `late` go into a pool and nobody is seated
until a roster is published (raid-board.md §3–4). The calendar should help people tell those nights apart
without becoming a roster.

1. **Mark the night, not every row.** Add a `data-select="pool" | "published"` attribute to `.cal-entry`.
   Wide, show a short muted word after the time ("pool" / "roster out"); on a phone, put it in the
   answer column when the viewer hasn't answered. Don't add a third line per night.
2. **Pass it as data.** Add an optional field to `CalendarEntry` (for example `selection?: 'pool' |
   'published'`), worked out in `calendarBoard` from the night's signups. Keep it out of `RaidOf` until
   the core model exists. `calendarBoard` is exported so this can be unit-tested like the current cases.
3. **Never show pool size or gaps as confirmed.** No "needs 1 healer" on the calendar for a pool night.
   An unreviewed pool can't say what's missing. Leave counts on the card and in Discord.
4. **Keep the edge colour for the viewer's own answer.** A pool night where the viewer said in still gets
   the lamp edge. The state word changes from "in" to "pending" until the roster is out, then shows
   "seated" or "reserve". Add that to `entryState` and the accessible label ("you're in, roster
   pending").
5. **Published changes.** When a published roster benches the viewer, say "reserve" in words (moon edge,
   not muted), so it doesn't look like the viewer said out. Moves and called-off nights keep their current
   look.

## Recommendations: personal answers

1. **Answer from the card, not the calendar.** A night on the calendar should keep opening its exact
   card. Inline in/maybe/out buttons on the board would put a choice on every row (a `.toggle.quiet` per
   night) and crowd the phone list. The card and "Your next raid" already do this in one tap.
2. **Unanswered nights.** For a signed-in member, an unanswered night they're expected at (team member,
   or an open event) could show a muted "answer?" in the state column, on the phone only, and only for
   the next two weeks. Further out it's noise. Teams the viewer isn't on should show no prompt.
3. **Alts and characters.** When the answer is for an alt, keep the state word short ("in") and add the
   character to the accessible label, not to the row. The card shows who's playing.
4. **Filter rather than shrink.** If a guild runs many teams, add a "mine / everything" choice
   (`.segmented`) above the board, defaulting to "mine" for members on a team. That beats making the rows
   smaller. The `+N more` cutoff stays as the safety net.
5. **Absences.** A night inside the viewer's own dated absence could show "away" in the state column,
   only to that viewer. Other people's absences never appear on the calendar.

## Checks before shipping

- 320, 360, 390, 768 and 1366px. `e2e/type.mjs` covers type sizes, contrast and 44px taps. At 768px a
  long state ("called off") wraps under the time. That's accepted; check it reads well.
- A day with four or more nights wide: "+N more" opens and closes, and focus stays on it.
- A night after midnight, a DST change inside the six weeks, a called-off night, and a one-off more than
  six weeks out (it shows in the "Later" line).
- Keyboard: each night and "+N more" is one Tab stop. Week groups are announced by their label.
