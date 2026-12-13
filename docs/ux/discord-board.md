# Discord board · one living schedule per channel

Status: **prototype**. The message builders and their tests are in `src/core/discordBoard.ts` and
`src/core/discordBoard.test.ts`. Nothing in the Worker calls them yet, and the bot still posts a card per
night (`raidCard` in `src/core/card.ts`).

## The problem today

Each night of each raid or event gets its own card in #signups. A busy two weeks therefore means:

- **A mass mention with every new card.** With the default `members` ping, every linked person on the
  raid is named in the channel each time a card goes up. A guild running three teams and a pug night
  gets four of these a week. Call-offs and moves name everyone signed up again.
- **The full roster in public.** Every card lists everyone by role, plus standby, maybe and out.
- **Out notes in public.** "Out ❌ · Rowan — *family thing*" can be read by the whole channel.
- **Eight buttons on every card**: in, late, maybe, out, muster, role / spec, on my alt, add note. Ten
  cards make eighty buttons, and the next raid is somewhere up the scrollback.

## The design

Each channel gets **one message**, which the bot edits instead of posting new ones. It shows the next
**14 days**, grouped by day in the guild's zone. Each night takes one line with counts and needs, and no
names. Below the days, a menu opens any night. Opening a night replies **privately** (an ephemeral
message only the opener sees) with its details, where the opener stands, the roster and the same
sign-up buttons as before.

### Example: the board in #signups

Rendered from the builder for Sunday 13 December, guild zone Eastern, server time Central. Discord shows
each `<t:…:t>` in the viewer's own zone; times below are as an Eastern viewer sees them.

    ┌ Raids and events ─────────────────────────────────────────── (link: muster)
    │ Tue Dec 15
    │ 8:00 PM (7–10pm server) **Ember Hall** · 8/10 · needs 1 healer, 1 dps · 1 maybe
    │ Wed Dec 16
    │ ~~9:00 PM Pug night~~ · called off
    │ Thu Dec 17
    │ 8:00 PM (7–10pm server) **Barrow Deeps** · 10/10 · full
    │ Sat Dec 19
    │ 7:00 PM (6–9pm server) **Onyxia** · roster in 5 days · 31 available for 40 · 3 maybe
    │ Tue Dec 22
    │ 8:00 PM (7–10pm server) **Ember Hall** · 4/10 · needs 1 tank, 2 healers, 3 dps
    │                                                     updated today at 12:00 PM
    └
    [ sign up or see who’s coming                 ▾ ]
        Tue Dec 15 · Ember Hall      7–10pm server · needs 1 healer, 1 dps
        Thu Dec 17 · Barrow Deeps    7–10pm server · full
        Sat Dec 19 · Onyxia          6–9pm server · 31 available for 40
        Tue Dec 22 · Ember Hall      7–10pm server · needs 1 tank, 2 healers, 3 dps
    [ open muster ]

Today's and tomorrow's headings read "today · Sun Dec 13" and "tomorrow · Mon Dec 14". A called-off
night stays on the board, struck through, until it passes, but leaves the menu. The roster time "in 5
days" is a Discord relative timestamp, so it counts down without any edits.

### Example: the private panel after choosing "Thu Dec 17 · Barrow Deeps"

    Barrow Deeps                                     (only you can see this)
    Thursday, December 17, 2026 8:00 PM – 11:00 PM (in 4 days) · 7–10pm server time
    Bring fire resistance
    Your answer   You’re in, with a seat.
    Tanks 2/2      Healers 3/3                 DPS 5/5
    Rowan · warrior   Ash · priest (30m late)   …
    Standby 2 · Maybe 1 · Out 1 — 1 can’t make it
    [in] [late] [maybe] [out]
    [role / spec] [on my alt] [add note] [muster]

The viewer's current answer is the green button. A member sees each person's name, class and lateness,
but only their own note. An officer sees every note and who is out by name.

### Curated nights: signing up is not being picked

Some nights (Onyxia with 31 people for 40 seats, or a progression team's bench) shouldn't seat whoever
answers first. A night can be **curated**:

- The buttons read **available · late · maybe · can’t**. Answering says "I can come", not "I have a
  seat".
- Officers pick from the available people on the page. Picks are stored the way seat and bench moves are
  stored now (`moves[id] = 'seat' | 'bench'`), so the existing organizer tools and the roster code still
  apply.
- Until the roster is **published**, the board line reads "roster to come" (or "roster in 5 days" once an
  officer sets a date) with "31 available for 40". Members see role counts only ("4 tanks · 9 healers ·
  18 dps"). Officers see "Picked so far (only officers see this)" and "Available, not picked".
- Once it's published, the line reads "roster posted · 40/40". The panel shows the roster and standby,
  and tells the viewer "You’re on the roster", "You’re on standby" or "you’re not on this roster".
- Open nights work as they do now and stay the default.

`standing()` returns the viewer's place as one of: seated, standby, picked, not picked, pending, maybe,
out or none. The panel and any future direct message use the same words.

### What the bot keeps doing

| Today | On the board |
|---|---|
| A card per night, posted the lead time ahead | The night joins the board's next edit; the 14-day window replaces lead time on the board. Lead time still decides when the heads-up counts the night as new. |
| Card edited on every sign-up | Board edited when what it shows changes (`boardSync` compares a fingerprint that leaves out the timestamp), batched with the same 5-per-5-seconds care as now |
| in / late (+ how late) / maybe / out | Same presses on the panel, `b:` ids, same `Press` grammar |
| role / spec, on my alt, add note | Same, on the panel; the asks (`specAsk`, `altAsk`, `lateAsk`, `noteModal`) get a prefix argument so their presses come back as `b:` |
| Claim your name / join with a class for unlinked accounts | Unchanged: opening a night as an unknown account shows `onboardAsk` first |
| Roster by role, standby, maybe, out | On the panel. Members see counts for out; officers see names and notes |
| Seat / bench by officers, with a private message to the person | Unchanged |
| Reminder before the night | **A direct message to those coming**, not a channel post naming them |
| Nudge to those who haven't answered | Unchanged (already a direct message) |
| Call-off / move notice naming everyone signed up | A direct message to each person signed up. The board line is struck through or marked "new time" |
| Ping on each new card (role or `members`) | **One weekly heads-up** (`weeklyDigest`), roles only: "3 nights this week, 2 still looking for people: <board link>". `members` and `none` post nothing in the channel |
| Per-team channel override | Each channel gets its own board, listing the nights routed to it by `channelOf` |
| Calendar feed, page sign-up | Unchanged |

## Permissions

The bot needs these in each board channel:

- **View Channel, Send Messages, Embed Links**: post the board.
- **Read Message History**: edit its own message after a restart (it is addressed by id; no reads
  needed otherwise).
- **Mention @everyone, @here, and All Roles** only if a guild picks a role for the heads-up that isn't
  mentionable. The board itself sends `allowed_mentions: { parse: [] }` always, and the heads-up allows
  only the listed role ids.
- **Manage Messages** (optional): pin the board. Without it, officers pin it by hand. The bot never
  deletes anyone else's messages.

No new OAuth scopes. Ephemeral replies and direct messages already work with the interaction
token and the bot's existing DM path.

Who can do what stays the same: anyone can open the menu. The Worker checks every press against the
poll, as `validateSignup` / `checkPlaying` do now. Whether a panel shows officer detail comes from
the poll's officers list, looked up at press time, never from the custom id.

## Lifecycle

1. **Created** when a channel first has a night within 14 days: `boardSync(undefined, msg) → 'post'`.
   The message id is stored per channel (`BoardRecord { channel, message, fingerprint }`) in the poll's
   Durable Object, beside today's `CardRecord`s.
2. **Edited** when a sign-up, move, call-off or new event changes what the board shows. The edit is
   skipped when the fingerprint is unchanged. All of a channel's changes in one alarm run become one
   edit.
3. **Refreshed on its own** at `nextRefresh`: the next night's end (it drops off) or the guild's
   midnight (headings shift; day 14 comes into view). A night's start needs no edit, because Discord
   renders the relative timestamps.
4. **Reposted** if the message was deleted (a 404 marks the record `lost`, and the next run posts a new
   one). Unlike today's lost cards, a board is never abandoned, because it's the channel's only way in.
5. **Emptied, not deleted**, when nothing is planned: "Nothing planned in the next two weeks." and just
   the muster link. It's removed only when Discord is disconnected or the channel unlinked.
6. **Overflow**: past 4 menus of 25 nights, or Discord's 6000 characters for an embed, the extra nights
   are counted in "N more on muster." Both limits are tested with 126 nights in a fortnight.

Presses on a panel answer by **updating that panel** (interaction response 7 on the ephemeral
message) and mark the board dirty. A panel opened yesterday still works: its ids name the poll, owner
and night, and the Worker rebuilds the panel from current state.

## Rollout

1. **Wire behind a per-link setting** `board: boolean` (default off) in `BotSettings`, validated in
   `validateBotSettings`. Off, the bot posts cards exactly as now.
2. **Interaction routing** in `worker/bot.ts`: `bs:` select → look up the night from `parseEntryValue`
   and reply ephemeral with `eventPanel` (or `onboardAsk` for an unlinked account). `b:` presses →
   the same `press()` path as `m:`, but they answer by updating the panel instead of the card. `m:`
   presses keep working, so old cards still in the channel don't break.
3. **Alarm**: with `board` on, build `entryFrom` for every night in the next 14 days per channel,
   then `board()` → `boardSync` → post / edit / skip. Reminders and change notices switch to direct
   messages, and the weekly heads-up replaces the per-card ping.
4. **Switch-over in a channel**: when the board goes up, edit each existing card for an upcoming night
   to a one-line "Signing up has moved to the schedule: <board link>" with only the muster link. Leave
   past cards alone. Pin the board.
5. **Pilot** in one guild channel for two weeks with mock Discord first (`e2e/bot.mjs`). Add cases for:
   a deleted board, lost permissions, a stale panel after a call-off, repeated alarms, a channel
   override and a failed direct message.
6. **Curated nights** come after the board is stable. They need `curation` on an event (`selection:
   'curated'`, `rosterBy`), a `published` flag per night beside the event's sign-ups, and an officer
   "publish roster" action that sends a direct message to each available person saying where they stand.
   Publishing must save the flag and queue the messages in one write, like other changes in the Durable
   Object.
7. **Measure** before turning it on everywhere: bot messages per channel per week, mentions per week,
   and time from post to a full roster, against the two weeks before. Roll back by turning `board` off;
   cards are posted again from the next alarm.

## Decisions left for Faye

- **Heads-up cadence**: weekly on Monday (as built), or only when a night is short of people.
- **Who sees names in the panel**: built as everyone sees names and lateness, and only officers see
  others' notes and who is out. A stricter option shows members counts only.
- **Board title**: "Raids and events", or the guild's own name per channel.
- **Pinning**: whether the bot asks for Manage Messages to pin the board itself.
