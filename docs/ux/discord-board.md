# Discord board · one living schedule per channel

Status: **built, off by default**. The message builders and their tests are in `src/core/discordBoard.ts` and
`src/core/discordBoard.test.ts`. The Worker answers a board's menu and button and a panel's buttons and note
form (`worker/bot.ts`, `PollObject.openNight` and `press`), and the alarm posts, edits and takes down boards
(`PollObject.boardStep`). A channel gets one only when its id is in `settings.boards`; no organizer control sets
that yet, so it can be set only through the settings API. Every other channel still gets a card per night
(`raidCard` in `src/core/card.ts`).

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
names. Below the days, a menu opens any night (a channel with just one night to open gets a button instead, because a menu keeps its one option checked and can't be picked twice; its id is `bs:<channel>:<poll>:<owner>:<night>`). Opening a night replies **privately** (an ephemeral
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
| A card per night, posted the lead time ahead | The night joins the board's next edit; the 14-day window replaces lead time on the board. The weekly heads-up doesn't use lead time either: it counts the nights left in the current Monday-to-Sunday week. |
| Card edited on every sign-up | Board edited when what it shows changes (`boardSync` compares a fingerprint that leaves out the timestamp), batched with the same 5-per-5-seconds care as now |
| in / late (+ how late) / maybe / out | Same presses on the panel, `b:` ids, same `Press` grammar |
| role / spec, on my alt, add note | Same, on the panel; the asks (`specAsk`, `altAsk`, `lateAsk`, `noteModal`) get a prefix argument so their presses come back as `b:` |
| Claim your name / join with a class for unlinked accounts | Unchanged: opening a night as an unknown account shows `onboardAsk` first |
| Roster by role, standby, maybe, out | On the panel. Members see counts for out; officers see names and notes |
| Seat / bench by officers, with a private message to the person | Unchanged |
| Reminder before the night | **A direct message to those coming**, not a channel post naming them |
| Nudge to those who haven't answered | Unchanged (already a direct message) |
| Call-off / move notice naming everyone signed up | A direct message to each person signed up. The board line is struck through or marked "new time" |
| Ping on each new card (role or `members`) | **One weekly heads-up** (`weeklyDigest`), roles only, on Monday from 09:00 in the guild's zone: "3 nights this week, 2 still looking for people: <board link>". `members` and `none` post nothing in the channel |
| Per-team channel override | Each channel gets its own board, listing the nights routed to it by `channelOf` |
| Calendar feed, page sign-up | Unchanged |

## Permissions

The bot needs these in each board channel (the invite's permissions are unchanged by the alarm pull request):

- **View Channel, Send Messages, Embed Links**: post the board.
- **Read Message History**: edit its own message after a restart (it is addressed by id; no reads
  needed otherwise).
- **Mention @everyone, @here, and All Roles** only if a guild picks a role for the heads-up that isn't
  mentionable. The board itself sends `allowed_mentions: { parse: [] }` always, and the heads-up allows
  only the listed role ids.
- **Pin Messages** (optional, `1 << 51`): pin the board. Pinning has its own permission and its own route
  (`PUT channels/<id>/messages/pins/<message>`) since Discord split it out of Manage Messages; Manage Messages
  no longer pins. The bot asks once per board; a refusal (403, or the 250-pin limit, 30003) is remembered and it
  never asks again for that board, and officers pin it by hand. The invite's permission number does not include
  it yet. The bot never deletes anyone else's messages.

No new OAuth scopes. Ephemeral replies and direct messages already work with the interaction
token and the bot's existing DM path.

Who can do what stays the same: anyone can open the menu. The Worker checks every press against the
poll, as `validateSignup` / `checkPlaying` do now. Whether a panel shows officer detail comes from
the poll's officers list, looked up at press time, never from the custom id.

## Decisions the owner has made

- **The board's title** is "<team name> · schedule" on a team's own override channel and "<poll title> ·
  schedule" on the poll's main channel (and on a channel several teams share, or a team's override that is the
  connected channel). It is `boardTitle` in `src/core/discordBoard.ts`.
- **No automatic "short of people" ping.** A night that is short is shown as short on the board and in the
  weekly heads-up's counts; there is no ping that fires by itself when one is. An officer can trigger one (to be
  built in the next pull request), and nothing else pings for it.

## Lifecycle

1. **Created** when a channel is switched on (even with nothing planned: it shows the empty state):
   `boardSync(undefined, msg) → 'post'`. The message id is stored per channel (`b:<channel>`:
   `BoardRecord { channel, message, fingerprint }` plus when it was last edited and whether pinning was
   refused) in the poll's Durable Object, beside today's per-night `c:` records. The id is recorded in the
   statement after the post returns. The post carries a nonce (`enforce_nonce`), stored before the call, so a run cut
   off between Discord taking the post and the record sends it again and gets the same message back. That holds
   for the few minutes Discord remembers a nonce; a retry after that, or a message posted for a channel dropped in
   the meantime, can leave a second board, which is why every board a run posts that it can't record is put on a
   list to take down.
2. **Edited** when a sign-up, move, call-off or new event changes what the board shows. Every alarm run builds each
   board again from the poll and compares fingerprints, so a board needs no dirty list: the edit is skipped when
   nothing changed, and all of a channel's changes in one run become one edit. Edits to one message are at
   least 5 seconds apart, so a flurry of presses is a few edits.
3. **Refreshed on its own** at `nextRefresh`: the next night's end (it drops off) or the guild's
   midnight (headings shift; day 14 comes into view). A night's start needs no edit, because Discord
   renders the relative timestamps.
4. **Reposted** if the message was deleted: only Discord's "unknown message" (10008) on an edit means that. The
   record is marked `lost` and a new board is posted once. A missing channel (10003) or a lost permission (403)
   keeps the record, tells the organizer (the problem shown with the other bot problems), backs off 30 seconds, 2
   minutes, 8, 32, then an hour, and edits the old message when access returns: never a second board. "Too many
   edits to an old message" (30046) backs off the same way without a note, a 429 stops the boards until Discord
   says go on, and a refused token takes the existing halt path. Unlike today's lost cards, a board is never
   abandoned, because it's the channel's only way in.
5. **Emptied, not deleted**, when nothing is planned: "Nothing planned in the next two weeks." and just
   the muster link. It is taken down (best effort, from a list that outlives the connection) when the channel
   is removed from `boards`, its team's override is removed or changed, its team is deleted, the poll moves to
   another channel, or Discord is disconnected.
6. **Overflow**: past 4 menus of 25 nights, or Discord's 6000 characters for an embed, the extra nights
   are counted in "N more on muster." Both limits are tested with 126 nights in a fortnight.

Presses on a panel answer by **updating that panel** (interaction response 7 on the ephemeral
message) and mark the board dirty. A press never trusts what the panel showed: its ids name the poll, owner
and night, and the Worker rebuilds the panel from current state.

## Rollout

Revised after an independent plan review (Gemini 4 Neon, 2026-12-13), which found the first version not
ready. Its findings, checked against the code, are folded in below. Every pull request is safe to deploy
with the setting off, and none of them passes `curation` to the builders: curated nights wait for officer
selection (raid-board.md §3–4), because the prototype reads public seat and bench moves.

What the review changed:

- **Direct messages need a queue.** `discord.dm` makes two calls a person, and the Workers Free plan allows
  50 subrequests an invocation, so a reminder to 25 people already fails; today's `bot-outbox` is deleted
  before it is sent, and `reminded` would be set after the loop, so a failure repeats messages to the first
  people. Messages go into a durable per-recipient queue written in the same step as the night's flag,
  drained a bounded number per alarm, with the DM channel id cached.
- **A night still needs its own record.** The board record alone can't tell that a night moved, was called
  off or was already reminded. Keep the per-night record (today's `c:` record, with the message optional)
  and carry `reminded`, `nudged`, `gone` and `start` over at switch-over.
- **The panel is its own mode.** Presses from a panel always mark the board dirty, answer by updating the
  panel (late, spec and alt asks included, and the note form), and a press on a called-off night shows the
  called-off panel rather than an error. Opening a night as an unlinked account only shows it; claiming a
  name happens on the first press.
- **Settings can change under a running alarm.** A generation number bumped by connect, settings and
  disconnect is checked before every write that follows an `await`.
- **Discord's errors by code.** Repost the board only on "unknown message" (10008). A missing channel
  (10003) or lost permission (403) keeps the record and shows the problem to the organizer. A person who
  doesn't take messages (50007) is skipped for good; a 429 stops the batch until `retry_after`. Edits to
  an old message are rate limited (30046), so board edits are gathered over several seconds.
- **The setting is per channel**, as raid-board.md says, not per poll. Turning it off removes the board
  and re-renders the upcoming cards; removing a team's channel override removes that channel's board.
- **Builder faults found by running them** (fixed in pull request 1): the panel recounted wrongly when the
  embed was cut twice; the weekly heads-up could lose its link behind 100 role mentions and would fire at
  midnight or mid-week on switch-on; a one-night board's menu couldn't be picked twice (it is a button
  now); a night under way past midnight got yesterday's date in a multi-page placeholder; `parsePanelId`
  accepted late steps that aren't real ones.
- **Panels are short-lived.** The review says a press on a panel older than 15 minutes fails. That is
  unverified here (a press is a new interaction), so don't promise either way: build panels to rebuild
  from current state on every press, and try an old panel in real Discord during the pilot.
- **Privacy is Discord-only for now.** The page's public state still carries notes and who is out. The
  panel's member view hides them, but the link beside it does not, until the page's state is filtered.

The pull requests, in order:

1. **Builder fixes and the setting's shape.** The faults above in `discordBoard.ts`, a prefix argument on
   the asks in `card.ts`, and a per-channel `boards` list in `BotSettings` with its validation. No Worker
   behaviour changes. `boards` lists Discord channel ids, each the poll's connected channel or a team's
   override. A change that leaves `boards` out keeps the stored list (the page doesn't know the field);
   `[]` clears it; removing an override, or moving the poll to another channel, drops boards that no longer
   match. `weeklyDigest` returns `{ message, week }`; the caller stores `week` as `lastWeek`.
2. **Sending.** `DiscordError` keeps Discord's `code` and `retry_after`; the DM channel cache; the durable
   queue with a subrequest budget per alarm, replacing `bot-outbox` for everything; the generation check.
   Today's cards use it too, so it is tested before any board exists. One meter counts every Discord call of an
   alarm run: cards may use 32 of its 44, messages keep at least 12, and what doesn't fit waits for the next run.
   A 401 keeps every row, stops the run and holds all calls for five minutes. A disconnect or reconnect during a
   run stops it writing. Messages about a night are taken back when it is called off, moved or deleted, a move
   is undone, or the person answers. Delivery is at-least-once.
3. **Interactions.** The menu (`bs:`), panel presses (`b:`) and the note form, in panel mode. `m:` presses
   on old cards keep working. Built as follows (it is tested by sending the interactions directly):
   - Opening a night (menu value or one-night button) replies with the panel as a new private message, for
     whoever pressed, from current state. It records nothing: an account muster doesn't know sees the night
     with no answer, and is asked to claim a name only when it presses a button. It is refused, with a short
     private note, unless the interaction's server is the one the bot is linked to and the channel in a menu
     or button id is the poll's connected channel or a team's override (`postsTo`). Panel presses and the
     note form check the server too.
   - Officer detail comes only from the poll's officers list, looked up by the pressing Discord account at
     every press, as the page does (`officers` and a linked Discord account). Whoever connected the bot, or
     holds the maker's link, is not an officer unless picked.
   - Panel mode is an argument (`'card' | 'panel'`) to `press`, `saveSignupNote` and, through the `:b` mark
     below, `onboard`. Every change marks the night (`touch`); the answer is always the panel updated in place
     (response 7), a late, spec or alt ask replacing it (with `embeds: []` so the roster doesn't stay above the
     ask), and an answered ask bringing the rebuilt panel back (with `content: ''`).
   - A night that is off, moved or gone records nothing and updates the panel to the called-off view, or to
     "This night isn't coming up any more" with only the muster link (`goneNightPanel`). A press that can't
     be taken (team only, no alt to pick, a form without an answer first) still replies with a separate
     private message, as on a card.
   - A claim or join begun on a panel puts `:b` at the end of its `c:`, `j:` and `s:` ids; ids without it
     read exactly as before. It ends on the panel, with the claim's words above it.
   - The panel never waits for the custom emojis: its asks use the ones already cached, or none.
4. **The alarm**, in two pull requests.
   - **4a, posting and keeping the board** (built; `PollObject.boardStep`, `alarm`). One message per channel in
     `boards`: posted when there is none, edited when its fingerprint changed (at most every 5 seconds), pinned once
     if Discord allows, taken down when the channel leaves `boards`, its team's override is removed or changed, its
     team is deleted, the poll moves to another channel, or Discord is disconnected. A night keeps its `c:` record
     with the message optional, so a moved, called-off or removed night is still noticed once. Switching a channel
     on edits each upcoming card into the pointer line (`movedCard`); switching it off edits them back, with no ping
     and no second reminder or nudge, and posts a card, quietly, for a night that never had one when its lead
     time comes. Errors by Discord code, the budget (boards go first with at most `BOARD_CALLS` = 10 of a run's
     calls, inside the cards' `CARD_CAP`), and the guards after each await are as in the Lifecycle above. A card
     press on a channel with a board marks the night, so the count follows; a press on a card already turned into a
     pointer answers with the pointer, not the buttons.
     **Until 4b, for a channel with a board, reminders, nudges and call-off or move notices work as they do for a
     card:** the reminder before a night is still a channel post naming those coming; a nudge is still a direct
     message; a night called off or moved still gets a channel post naming those signed up (and the board line is
     struck through or marked "new time"); a night whose raid was taken down still gets its "no longer on" post.
     What is missing without a card: no ping when a night is added (there is no card to ping from, and the weekly
     heads-up is 4b), and nothing is edited on the card of a night called off, since the board shows it. The old
     `bot-outbox`, the queue and the weekly heads-up are unchanged.
   - **4b, direct messages and the heads-up** (next): reminders and call-off or move notices as queued direct
     messages; the weekly heads-up (Monday from 09:00 in the guild's zone; switching a board on stores the current
     week as already announced, so it says nothing that week); an officer-triggered "short of people" ping.
5. **The organizer's switch** in `DiscordPanel.tsx`, with screenshots, and the pilot in one channel.

Left for the later pull requests by the review of the first (the first two were settled in pull request 3,
as written there):

- Deleting a team leaves its channel in `boards` until the next settings save (pruned in 4a: `deleteTeam` drops the
  team's override and prunes `boards`).
- `nextRefresh` doesn't know about Monday 09:00; the alarm has to wake for the heads-up itself.

`e2e/bot.mjs` (mock Discord) cases the output review will look for: nothing changes with the setting off;
switch-over posts one board with no mentions and edits upcoming cards; the whole panel flow including
late, spec, alt and note; an unlinked account is not signed up by looking; a member's panel hides others'
notes and who is out, an officer's shows them, and standing an officer down takes effect on the next
press; a press on a called-off night; reminders, call-offs and moves to 40 or more people across several
alarms with no duplicates, one blocked person, and a 429; the heads-up once a week; a deleted board, a
deleted channel and a lost permission; a channel override added and removed; and turning the setting off
with every answer kept and no second reminder.

## Decisions left for Faye

Built with the first option unless she says otherwise.

- **Heads-up cadence**: once a week on Monday morning (an officer-triggered ping for a short night is separate; see
  "Decisions the owner has made").
- **Who sees names in the panel**: everyone sees names and lateness, and only officers see others' notes
  and who is out. A stricter option shows members counts only.
- **Pinning**: built as the bot asking for Pin Messages and pinning once, best effort; officers pin by hand if it
  is refused. The invite's permission number does not include it yet.
