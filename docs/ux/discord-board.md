# Discord board · one living schedule per channel

Status: **built**; a first connection starts on the schedule, and an older connection keeps what it has (see "A first connection" under Lifecycle). The message builders and their tests are in `src/core/discordBoard.ts` and
`src/core/discordBoard.test.ts`. The Worker answers a board's menu and button and a panel's buttons and note
form (`worker/bot.ts`, `PollObject.openNight` and `press`), and the alarm posts, edits and takes down boards
(`PollObject.boardStep`), sends a board night's reminders, call-offs and new times as direct messages, and posts
the weekly heads-up (`PollObject.headsUp`). A channel gets one only when its id is in `settings.boards`, which an
organizer sets for each channel in the Discord settings (`DiscordPanel.tsx`: "one schedule" or "a card per raid"), or that a
first connection puts there. Every other channel still gets a card per night (`raidCard` in `src/core/card.ts`), with every text, ping and timing it had.

## A week ahead

Discord shows a night from exactly 7 × 24 hours before it starts until it ends, in every sign-up post: board lines,
featured cards, a card per night (one-off events, new weekly events and Post now included), an announcement's
night buttons and night roster, and the officers' ask. The alarm is set for the instant a night comes into the
window. A card's ordinary lead time still applies when it is shorter. A post for a night further off (moved there,
or posted before this rule) is taken down and returns without a ping. Call-off and new-time notices still go out;
in a board channel a night is recorded from 14 days ahead for that. The website, calendar and private Raider menu
are not limited.

## Featured team raids

In **Organizer → Discord → settings → This channel shows**, select **one schedule** for the main signup channel,
then **show next raid per team**. This is opt-in because names become visible to everyone
who can read the channel. Turning off the main schedule also clears the setting.

- The main schedule includes the upcoming nights from every schedule channel. The bot tries
  to pin it once. **My raids** opens a private list including unanswered team nights.
  **My signups** includes only nights the viewer has answered, including maybe and out.
- The main channel shows a card for every guild-wide event in the next seven days, alongside
  each team's next active night. A joint run can cover more than one team's next night in a single post.
  An event with no team stays on the main schedule and gets no team-channel card. Its card and the
  schedule menu open the same signup.
  The public card shows seated characters, classes, lateness, who is out by name, and counts for
  standby and maybe.
  Its four attendance buttons and **Details** open private replies. The public card leaves out
  signup notes and the names of players on standby or marked **Maybe**.
- If a player answers **In** or **Late** while already in or late for an overlapping raid in this
  hub, save both answers and tell them privately which other raid overlaps. This includes alts
  and standby players. A **Maybe**, an **Out**, a canceled raid or two raids that meet at the
  same minute do not count. No one has to confirm or change an answer.
- Assign each team a dedicated signup channel under **Team channels**. Leave chat channels unassigned. While
  featured raids are enabled, a newly assigned channel starts with **one schedule**.
  For an existing channel, explicitly choose **one schedule**. The bot tries to pin that
  schedule with a separate regular roster embed grouped by primary role, recruiting status and the named
  recruiting contact if supplied. Regular membership does not guarantee attendance.
  Each active night in the next seven days gets its own dated card in that channel.
  Joint raids appear once in each participating team signup channel. The same signup record
  feeds all copies. Ended and called-off raids leave the lineup.
- Both channels show the nearest raid at the bottom. Public cards use class icons, compact role
  rows and local times alongside server time when configured. A raid switches to **In progress** at the start. Message positions
  are reused, so a copied message link can show another raid later. Each button identifies
  the specific night shown when the card was rendered.
- Only schedules are pinned. If Discord refuses, the posts still work. The alarm edits
  each main-channel featured message in place as the next night changes, retiring it when there is
  no eligible night or the setting is turned off. Normal reminder and weekly notice
  routing stays tied to the original channel. Channels set to **a card per raid** keep
  their existing behavior, including the visibility of notes.

The sections below describe the original schedule mode with featured raids turned off.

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
**seven days** (see "A week ahead"), grouped by day in the guild's zone. Each night takes one line with counts and needs, and no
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
    Standby 2 · Maybe 1
    Out 1
    Wren · hunter
    [in] [late] [maybe] [out]
    [role / spec] [on my alt] [add note] [muster]

The viewer's current answer is the green button. A member sees each person's name, class and lateness,
and who is out by name, but only their own note. An officer sees every note. Who is out is listed on curated
nights too, published or not.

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
| A card per night, posted the lead time ahead | The night joins the board's next edit; the seven-day window replaces lead time on the board. The weekly heads-up doesn't use lead time either: it counts the nights left in the current Monday-to-Sunday week. |
| Card edited on every sign-up | Board edited when what it shows changes (`boardSync` compares a fingerprint that leaves out the timestamp), batched with the same 5-per-5-seconds care as now |
| in / late (+ how late) / maybe / out | Same presses on the panel, `b:` ids, same `Press` grammar |
| role / spec, on my alt, add note | Same, on the panel; the asks (`specAsk`, `altAsk`, `lateAsk`, `noteModal`) get a prefix argument so their presses come back as `b:` |
| Claim your name / join with a class for unlinked accounts | Unchanged: opening a night as an unknown account shows `onboardAsk` first |
| Roster by role, standby, maybe, out | On the panel, out by name for everyone. Only officers see other people’s notes |
| Seat / bench by officers, with a private message to the person | Unchanged |
| Reminder before the night | **A direct message to each person coming** (in or late, seated or standby, and maybe), not a channel post naming them. Once each, and never after the night has started (see "Direct messages" below) |
| Nudge to those who haven't answered | A direct message, as before; on a board night it points at the schedule message and the page instead of "a button on the raid post" |
| Call-off / move notice naming everyone signed up | **A direct message to each person signed up** (in, late or maybe). The board line is struck through or marked "new time" |
| Ping on each new card (role or `members`) | **One weekly heads-up** (`weeklyDigest`), roles only, on Monday from 09:00 in the guild's zone: "3 nights this week, 2 still looking for people: <board link>". `members` and `none` post nothing in the channel |
| A short night | An officer's **ask for people** (a button on their panel), at most once in six hours for a night |
| Post now | Brings the board up to date at once; a raid whose next night is more than seven days off is not shown yet, and the answer says so |
| Per-team channel override | A subgroup inherits the nearest parent’s channel unless it has its own override. Inheritance leaves raid eligibility and roster membership unchanged. A team's channel keeps its own board (or its cards), listing the nights routed to it by `channelOf`. The poll's connected channel, when it has a board, is the full register: it lists **every** night of the poll, including those routed to a team's channel, once each. Everything else about a routed night (its card, pings, weekly heads-up, ask for people, reminders and nudges) stays with the team's channel; nothing is posted in the connected channel for it |
| Calendar feed, page sign-up | Unchanged |

## Permissions

The bot needs these in each board channel (the invite asks for all of them, Pin Messages included):

- **View Channel, Send Messages, Embed Links**: post the board.
- **Read Message History**: edit its own message after a restart (it is addressed by id; no reads
  needed otherwise).
- **Mention @everyone, @here, and All Roles** only if a guild picks a role for the heads-up that isn't
  mentionable. The board itself sends `allowed_mentions: { parse: [] }` always, and the heads-up allows
  only the listed role ids.
- **Pin Messages** (optional, `1 << 51`): pin the board. Pinning has its own permission and its own route
  (`PUT channels/<id>/messages/pins/<message>`) since Discord split it out of Manage Messages; Manage Messages
  no longer pins. The bot asks once per board; a refusal (403, or the 250-pin limit, 30003) is remembered and it
  never asks again for that board, and officers pin it by hand. The invite's permission number includes it, so a
  server that adds muster now grants it; a server that added muster before must grant it by hand or pin the board
  itself. The bot never deletes anyone else's messages.

No new OAuth scopes. Ephemeral replies and direct messages already work with the interaction
token and the bot's existing DM path.

Who can do what stays the same: anyone can open the menu. The Worker checks every press against the
poll, as `validateSignup` / `checkPlaying` do now. Whether a panel shows officer detail comes from
the poll's officers list, looked up at press time, never from the custom id.

## Decisions the owner has made

- **The connected channel's board lists every night.** A raid routed to a team's channel (a per-team override) is still
  on the poll's main board, so the guild's main channel stays the full register. A night is listed once on a board; a
  raid routed to the main channel is unchanged. This is how the main board behaves, not a setting, and it is
  `boardsOf` and `boardEntries` in `worker/poll-object.ts`. Only the listing moves: a night's card, pings, heads-up,
  "ask for people", reminders and nudges still go to the channel it is routed to. The weekly heads-up in the main
  channel keeps counting only the nights routed to the main channel (its count is as it was: it does not count, or ping for, a team's nights).
  A panel opened from the main board works as anywhere: the person signs up as normal, and the answer redraws the
  team's own card or board and the main board, in the same alarm run or the next (each message has its own gap between
  edits; a board is built afresh each run and edited only when it changed). A connected channel with no board (cards) is unchanged: no duplicate cards.
- **The board's title** is "<team name> · schedule" on a team's own override channel and "<poll title> ·
  schedule" on the poll's main channel (and on a channel several teams share, or a team's override that is the
  connected channel). It is `boardTitle` in `src/core/discordBoard.ts`.
- **No automatic "short of people" ping.** A night that is short is shown as short on the board and in the
  weekly heads-up's counts; there is no ping that fires by itself when one is. An officer can trigger one (see
  "The officer's ask for people"), and nothing else pings for it.

## Lifecycle

0. **A first connection** (`PollObject.botConnect`) puts one schedule in the connected channel: the code made on the
   organizer tab carries a `layout` (`POST /bot/code` takes `{ layout?: 'board' | 'cards' }`, the page sends none, so
   `board`), and a connection with no link before stores `boards: [channel]`, so the alarm posts the board at once. `cards`
   is for a guild that asks for a card per night (the end-to-end helpers that expect cards do). Setting it after connecting
   would race the alarm, which posts a board at once. A connection with a link before keeps the stored settings: a guild
   on cards stays on cards, and one that moves to another channel keeps a schedule in the new main channel when the old
   one had it (`movedSettings`; a board in a team's own channel is kept as before). Disconnecting clears the link and its
   settings, so connecting again afterwards is a first connection and gets the schedule. `/muster connect` answers a
   schedule with "Connected. The schedule goes up here in a moment, and it keeps itself up to date." (cards: the sentence it
   had).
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
5. **Emptied, not deleted**, when nothing is planned: "Nothing planned in the next seven days." and just
   the muster link. It is taken down (best effort, from a list that outlives the connection) when the channel
   is removed from `boards`, its team's override is removed or changed, its team is deleted, the poll moves to
   another channel, or Discord is disconnected. What comes down with it:
   - **Pointer cards.** A card turned into a pointer to the board is edited back to a card if its night is still to
     come. One for a night that has ended has nothing to go back to, so it is taken down. A pointer is marked in the
     night's record *before* its edit is sent, so a disconnect while Discord is making the edit still finds it.
   - **A post that may have reached Discord.** A board's post carries a nonce stored before the call. If the channel is
     switched off or Discord disconnected while that post's answer is missing, the nonce goes on the same list: posting
     again with it gives back the message's id (Discord remembers a nonce for a few minutes; muster counts on five), and
     it is deleted. After that time it can't be found, and the organizer is told a schedule message may be left in the
     channel.
   - **Retries wait.** A failed take-down is tried again after 30 seconds, 2 minutes, 8, 32, whatever else wakes the
     alarm, and given up after five tries.
6. **Overflow**: past 4 menus of 25 nights, or Discord's 6000 characters for an embed, the extra nights
   are counted in "N more on muster." Both limits are tested with 126 nights.

Presses on a panel answer by **updating that panel** (interaction response 7 on the ephemeral
message) and mark the board dirty. A press never trusts what the panel showed: its ids name the poll, owner
and night, and the Worker rebuilds the panel from current state.

## Direct messages

For a night whose channel is in `boards`, what was a channel post naming people is a direct message through the queue
(`src/core/outbox.ts`), one row for each person and night. Their text is the channel post's, said to one person. The rows
and the night's flag (`reminded`, or `gone` and `start` for a change) are written in the same synchronous step, so they can
neither be lost nor made twice, and queueing one again is no new row.

| Notice | Who | Row | Taken back when |
|---|---|---|---|
| Reminder (`remind`) | Everyone coming at the guild's chosen time before the start: in, late, standby, and **maybe**. A maybe is included because the channel reminder named them, and a maybe is the one who forgets; the text is the same for all, so an answer that changes in between doesn't make it wrong | until the start | the night moves, is called off or goes; the person answers out or takes their answer back |
| Called off (`off`) | In, late or maybe | until the night would have ended | only when the night comes back on. **Not** by the night being off: it is about that |
| New time (`time`) | In, late or maybe | until the night ends; a newer one replaces an unsent older one, and says the new time as a Discord timestamp | the night is called off or goes |
| "No longer on" (`off`) | As called off, when a raid is taken down | six hours past its start | the night comes back |

- **Order.** Call-off, new-time and reminder rows go before every other row (nudges, seats, standby notices), each group in
  the order made, so 45 queued nudges can't delay a call-off by the runs it takes to send them.
- **Budget.** Unchanged: 44 Discord calls a run, of which the messages get at most 30 and at least 12 (`DM_CALLS`,
  `DM_RESERVE`). A person whose channel isn't open costs two calls, one whose is open costs one.
- **How long a reminder to 45 people takes.** At most 8 runs, in the worst case: nothing cached (two calls each), and the
  cards using their whole 32 calls, which leaves 12 for messages, or six people a run. Runs follow each other 1.5 seconds
  apart and make at most 44 calls, so the worst case is about a minute; with the channels open and the cards idle it is two
  runs, a few seconds. A person who takes no messages (50007) is skipped; a 429 holds the whole queue for what Discord says.
- **It can't arrive after the start.** The shortest lead the settings allow is 15 minutes, so the rows are made at least that
  long before, and a row is dropped, not sent, once its night has started (`stale`), including a row held by a 429 or a backoff.
  The one send already in flight when the start passes is the only gap, and it is a request already on its way.
- A person who answers in after the reminders were made is not reminded: the flag says it was done. A night that moves after
  some were reminded leaves the reminder of the old time withdrawn and the flag set; those people hear of the new time instead.

## The weekly heads-up

Once a week, on or after Monday 09:00 in the guild's zone, each board channel gets one message with `weeklyDigest`: the
roles of the raids that have a night this week (their ping setting, per raid, as a card's ping used it), a count of the nights
this week still to come and not called off, and a link to the board. `members` and `none` have no role, so they post nothing.
It is not sent when there is no such night.

- `bw:<channel>` holds the week (the Monday's date) last announced. A board switched on stores the week it is switched on in,
  so nothing is said that day or that week; the next Monday it can be. A board with no stored week (one switched on before
  this existed) is given the current one the first time the alarm looks.
- The post carries a nonce made from the week, so a run cut off after Discord took it and run again within minutes gets the
  same message back.
- After Discord confirms the post, Muster queues that message ID and channel for deletion 24 hours later.
  This removes only the weekly heads-up. The schedule and signups stay in place. Earlier posts without a saved
  message ID are left alone.
- The alarm wakes for the next Monday 09:00 (`nextDigest`), found by calendar date in the guild's zone, so the hour holds
  across a change to or from summer time. The alarm also comes round at least every six hours, which catches a Monday that
  was missed for a few hours.
- A night is counted once it is in the week, wherever it was made. A dated one-off event more than seven days out is posted
  nowhere when it is made; it shows in Discord once it is
  within seven days and in the heads-up's count in the week it falls in. **The page is where far-off events are seen.**
- The end-to-end run can't move the date, so it sets the heads-up's clock through `digestClock` in the settings. That is
  honoured only when the Worker runs with `BOT_TEST_CLOCK=1`, which only `e2e/bot.mjs` sets.

## Manage signups in Discord

Open **Details** on the raid post, or pick a night from the schedule. In the private reply,
a linked Muster owner or officer can choose **Manage signups** and pick a player. They can
manage a team-only night even if they aren’t on that team.

- **Bench** keeps the player signed up on standby. The usual seating rules fill the opening
  if someone waiting can play the role.
- **Seat** moves a standby player into the lineup. If that would put someone else on
  standby, check both names before confirming. If the player can’t fit, the lineup stays as it is.
- **Remove signup** asks for confirmation for that player and night. It clears their answer
  and any seat or bench decision for that night. Their other dates, team membership and guest
  approval stay intact. They can sign up again.

The picker and confirmations stay private. When a bench or removal opens a seat, Muster
privately tells the linked player who gets it. The shared roster updates as usual. Muster checks the organizer’s access again on every press.
If the roster changed while the menu was open, check the current lineup and choose again.

## The officer's ask for people

On an **officer's** panel, and no one else's, a night that is short of seated people, still to come, and whose raid pings a
role has a button, "ask for people". Pressing it makes the alarm post one message in the night's channel mentioning that
raid's ping role or roles (never `@everyone`, never a person), saying what the night still needs, and linking the board:
"**Ember Hall · Tuesday, Dec 15** still needs 1 healer, 2 dps: <board>". Where the raid's ping is `members` or `none` there is
no role to ask, and no button.

- **Authorized at press time** by the poll's officers list, as every panel's officer view is; a press of the id by a member, by
  an officer stood down since the panel was opened, or from another server, changes nothing and is answered in words.
- **At most once in six hours for a night**, kept in the Durable Object (`ask:<night>`), written in the same step as the check,
  so two presses can't both go out. A second press updates the panel with when the button can be used again and posts nothing.
- The post is made by the alarm, from the night as it is then: if the night has filled, started or been called off by
  then, nothing is posted. A post that keeps failing is given up on after five tries and the officer may ask again.
- The id is `b:<poll>:<owner>:<night>:ask` (33 characters).

## Words to go with a post

The organizer tab's Discord section opens with the composer (`Announce.tsx`; the plan is `docs/ux/announce.md`): "Post to
#raids", a toggle for each night `announceable` returns (the raids' coming nights that are on, still ahead and inside the
coming seven days, soonest first; eight shown, the rest behind "more nights"), a box for the officer's own words (up to 1000
characters, line breaks kept), "ping" (no one, or a role) and "in" (only when the poll posts to more than one channel), a
preview, and "post". Words, nights or both. Everything else in the section sits in a closed "settings" details below it.
`POST /bot/post` with words (the old "add a message") still works and uses the same queue.

- **Authorized and checked in the Durable Object**: officers only (`POST /bot/announce`, `validateAnnouncement`): the words
  with control characters removed, at most 1000 characters; at most 8 nights, each one `announceable` returns at that
  moment (else "<name>’s night isn’t coming up any more."); at least a word or a night; the channel one this poll posts to;
  the ping `none` or a role's id and never the server's own id (the role that reaches everyone). Refused in a plain sentence,
  storing nothing. The checks and the write are one step with no `await`. An announcement puts up no raid's next night: it
  does not set post-now.
- **A queue for each channel** (`words:<channel>:<at>:<n>`, `n` counting those asked for in one millisecond): sent oldest
  first, each deleted once Discord has it. At most five wait for a channel; a sixth is refused ("Five posts are still waiting
  to go up in that channel. Try again in a minute."). A record stored under the old key (`words:<channel>`) is still sent.
- **After the nights.** In a run, a message goes out only once that run has brought the cards and boards up to date, so
  "sign up above" is true. A run with no room left on its meter leaves it for the next run, which comes soon. A run
  posts only the messages that were waiting when it began (`wordsDue`): one that arrives while it waits on Discord is the
  next run's, which it comes back for, so it is never dropped; its key is its own, so it cannot replace one already waiting,
  and its nonce keeps a run cut off after Discord took it from posting it twice.
- **What it says** (`announceMessage`, built when it is sent, from the poll as it is then): the role mention on the first
  line when there is one, then the words as typed, markdown untouched; an embed with a line for each night still on
  (`**name** · <t:start:F> · the server's time`, no counts or names, since it is never edited); and a button for each night,
  four to a row, labelled "Tue Dec 15 · name" (an absolute date, never "today", cut to Discord's 80), then a link "open
  muster". A night called off, moved away or over by then is left out; with no night and no words the record is dropped
  unsent. The message mentions that one role, or no one (`allowed_mentions: { parse: [] }`), so an `@everyone`, `@here`,
  role or person typed into the words pings nobody.
- **A night's button** (`an:<poll>:<owner>:<night>`, its own prefix) opens that night's private panel from the linked server,
  in any channel of it (`PollObject.openAnnounced`). It checks only the server; a board's `bs:` buttons keep their own rule
  (`opensFrom`: the night's channel). A press on the panel goes through `press(…, 'panel')` as ever, so the night's card (or
  board) is edited.
- **Dropped unsent** when its channel stops being one the poll posts to or Discord is disconnected (disconnecting clears
  it). One that keeps failing is given up on after five tries and the organizer is told in a note that stays for a day, and it
  holds back the ones after it in its channel until then. A 5xx waits 30 seconds and other counted failures wait five
  minutes. A 429 after the client retry replaces the wait with Discord’s retry delay (at least 1.5 seconds, default
  30 seconds) without using a try. A 401 follows the bot’s token hold. The page says “queued” on acceptance.
- It doesn't say who sent it.

## Not in this pull request

No `curation` is passed to any builder, and there is no organizer control for any of it.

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
- **Notes are private in Discord only, for now.** The page's public state still carries notes. The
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
     or button id is the night's own channel (its raid's channel), or the poll's connected channel when that has a board (it
     lists every night). A night is not opened from any other channel. Panel presses and the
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
     (Until 4b, a channel with a board still had its reminders and call-off notices as channel posts naming people; 4b
     replaced them.)
   - **4b, direct messages, the heads-up and the officer's ask** (built). For a channel in `boards`; every other channel is
     as it was. See "Direct messages", "The weekly heads-up" and "The officer's ask for people" below.
5. **The organizer's switch** in `DiscordPanel.tsx` (built), in the section's closed "settings": "This channel shows" for the
   connected channel, and, behind "give a team its own channel" until one exists, a channel for each team raid and the same
   choice for each distinct team channel, saved through the settings as the full `boards` list. When any channel has a
   schedule the panel says in one line, under "Roles", what a raid that pings no role loses (the weekly heads-up and "ask for
   people"), and on a schedule's channel the people-or-no-one option reads "no one yet".
   Then the pilot in one channel.

Left for the later pull requests by the review of the first (the first two were settled in pull request 3,
as written there):

- Deleting a team leaves its channel in `boards` until the next settings save (pruned in 4a: `deleteTeam` drops the
  team's override and prunes `boards`).
- `nextRefresh` doesn't know about Monday 09:00; the alarm wakes for the heads-up itself (`nextDigest`).

`e2e/bot.mjs` (mock Discord) cases the output review will look for: nothing changes with the setting off;
switch-over posts one board with no mentions and edits upcoming cards; the whole panel flow including
late, spec, alt and note; an unlinked account is not signed up by looking; a member's panel names who
is out and hides others' notes, an officer's shows the notes, and standing an officer down takes effect on the next
press; a press on a called-off night; reminders, call-offs and moves to 40 or more people across several
alarms with no duplicates, one blocked person, and a 429; the heads-up once a week; the officer's ask; a deleted board, a
deleted channel and a lost permission; a channel override added and removed; and turning the setting off
with every answer kept and no second reminder.

## Decisions left for Faye

Built with the first option unless she says otherwise.

- **Heads-up cadence**: once a week on Monday morning (an officer-triggered ping for a short night is separate; see
  "Decisions the owner has made").
- **Who sees names in the panel**: decided 2026-12-15. Everyone sees names and lateness, and who is out by
  name; only officers see others' notes.
- **Pinning**: built as the bot asking for Pin Messages and pinning once, best effort; officers pin by hand if it
  is refused. The invite's permission number includes it.

### Personal notifications

In **/raider → Notifications**, linked players can turn **Event updates**, **1 hour before**
and **Starting now** on or off separately. Each starts off. Choices are private and apply
to every night on this guild schedule where the player is in, late, on standby or maybe.
Answering out or withdrawing removes pending personal alerts.

Event updates cover organizer changes such as a new title, duration, note or size.
Other players signing up do not trigger them. Existing guild notices still apply.
A board's one-hour reminder covers the personal one too. Start alerts expire five
minutes after the scheduled start so a delayed queue cannot announce a stale start.
