# Posting to Discord from the organizer tab

Status: **built**, 2026-12-16 (plan reviewed first: independent plan review by a fresh Claude Opus 5.5: ready with changes, 1 blocker and 7 majors, all folded in below). Source: Faye, 2026-12-16, by voice. Her points, close to her words:

- A guild generally wants **one channel** for sign-ups, with the pinned sign-up post in it. Ship that as the
  default: "one channel in the Discord, and that gets your general interaction hub and a listing of all the
  things." Giving a team its own channel or its own posts is something a guild opts into.
- "Post next raid nights now" is not enough. From the website she wants to pick raids ("I got these two
  raids"), write a message, tag a role, and post that in the channel. Her case: splitting a 20-player team
  into two 10-player raids and having to ping people by hand.
- The organizer tab is too much scrolling.

## What is there today

- `DiscordPanel.tsx` (the organizer tab's Discord section) shows, always open: three timing selects, a
  card-or-schedule choice per channel, and a ping select and a channel select for every raid, then "add a
  message" and "post next raid nights now". With seven raids that is about 2,800 CSS px tall on a phone
  (`e2e/shots/bot-schedule-phone.png`).
- A first connection gets a card per night (`DEFAULT_SETTINGS` has no `boards`). The schedule board is opt-in.
- An officer's message exists (#92): `POST /api/polls/:id/bot/post` with `{ words, channel, ping }` stores
  `words:<channel>` and the alarm posts it after bringing every raid's next night up (`PollObject.words`,
  `wordsMessage`). It can't name raids, and it always comes with a post-now of everything.
- The organizer tab is one column: hub name, availability chart, people (every person a row), away, officers,
  Discord, sharing, settings, delete.

## 1. An announcement: raids, a message, a role

### On the page

At the top of the Discord section, once connected, before any setting:

    Post to #raids
    [ Tue Dec 15 · Ember Hall ] [ Thu Dec 17 · Barrow Deeps ] [ Sat Dec 19 · Onyxia ] …    ← toggles, none on
    [ message box, 4 rows                                                     ]
    ping [ no one ▾ ]      in [ #raids ▾ ]   ← "in" only when the poll posts to more than one channel
    ┌ preview ────────────────────────────────
    │ @Thursday 10
    │ Splitting into two tens this week. Sign up for the one you can make.
    │ Ember Hall · Tue Dec 15, 8:00 PM
    │ Barrow Deeps · Thu Dec 17, 8:00 PM
    │ [Tue Dec 15 · Ember Hall] [Thu Dec 17 · Barrow Deeps] [open muster]
    └
    [ post ]

- The toggles are what `announceable(state, now)` returns, a new function in core that the Worker uses for
  its own check too, so the page never offers a night the Worker refuses: for each of `raidsOf(state, ids)`,
  `nightsOf(poll, r, now, 4)` filtered to `!off && start > now && inDiscordWindow(n, now)` (a week ahead at most), soonest first.
  They are `.toggle` pills with `aria-pressed` (a choice, not an action), in a group named by the heading.
  More than five: the rest sit behind a quiet "more nights". At most `ANNOUNCE_NIGHTS` = 8 can be on.
- A picked night that is team-only gets one line under the toggles: "<name> is team-only: only its team can
  sign up from the post." (Faye's case is two tens cut from a 20-player team; pinging the twenty with two
  closed tens would refuse half the presses.)
- The heading names the channel it will go to. No other label above the toggles or the box; the box's
  accessible name is "message".
- The preview appears once there is a night on or a word typed. It is plain text and pills in the page's own
  styles, not a Discord imitation. Times in it are in the viewer's zone, as Discord will show them.
- "post" is the section's one primary button. It needs a message or a night. While the request is in flight,
  the draft controls are disabled and the button uses `aria-disabled` to keep focus. Once the Worker accepts
  the post, the form clears and the button reads "queued" for 2.5 seconds. A refusal leaves the draft intact.
  The section reloads the bot's info after four seconds to show any problem known by then. Delivery can take longer.
- The draft (nights, words, ping, channel) lives in the composer. All three views stay mounted, so looking
  at the people view mid-compose loses nothing.
- "add a message" under "post next raid nights now" goes: this replaces it on the page.

### The request

`POST /api/polls/:id/bot/announce`, organizers only (`adminOk`), body
`{ words?: string, nights?: { owner: string, night: string }[], channel?: string, ping?: string }`.

`validateAnnouncement(input, link)` in `src/core/bot.ts`, beside `validateWords` and sharing its rules:

- `words`: cleaned as now (line breaks kept, other control characters removed), 0 to `WORDS_MAX` characters.
- `nights`: an array of at most 8, each `owner` and `night` matching the grammar `parseEntryValue` accepts,
  duplicates dropped.
- At least a word or a night, else "Write a message or pick a raid first."
- `channel`: one the poll posts to (`postsTo`), the connected channel when left out.
- `ping`: `none` or a role's id, never the server's own id.

Then in `PollObject.botAnnounce`, with no `await` after the admin check: every night must be one
`announceable` returns now, else 400 "<name>’s night isn’t coming up any more." ("A raid you picked isn’t
coming up any more." when the raid itself has gone) and nothing is stored. `bot-post-now` is **not** set: an
announcement does not put up every raid's next night. The alarm is woken.

**A queue, not one slot.** Today's `words:<channel>` holds one message and a newer one replaces it; with
"one post per raid" a natural flow, that silently loses a post whenever the alarm is held (a token hold, a
5-minute retry, a run short of calls). Records are keyed `words:<channel>:<at>:<n>` (`n` a counter for two in
one millisecond, and part of the nonce), sent oldest first, each deleted once Discord has it. At most
`WORDS_QUEUE` = 5 wait for a channel; a sixth is refused: "Five posts are still waiting to go up in that
channel. Try again in a minute." A record stored under the old key (`words:<channel>`) is still read and
sent. `POST /bot/post` with words keeps working and uses the same queue. `WordsRecord` gains
`nights?: { owner; night }[]`. The run's `wordsDue` snapshot and the `pressed` check stay per key.

### What goes up

`announceMessage` in `src/core/discordBoard.ts` replaces `wordsMessage` (which becomes the case with no
nights). Built by the alarm at send time from the poll as it is then:

- `content`: the role mention on its own first line when there is one, then the words.
  `allowed_mentions` exactly as `wordsMessage` has it: that one role, or `parse: []`.
- One embed when any night remains: a line per night, soonest first,
  `**<name>** · <t:start:F> · <server-time range as the board writes it>`. No counts and no names: the post
  is not edited afterwards, so anything that changes would go stale; the board and the panel carry those.
- A night that has been called off, moved away or ended by send time is left out. With no night left and no
  words, the record is dropped unsent.
- Buttons: one per remaining night, labelled "<Tue Dec 15> · <name>" cut to Discord's 80 characters for a
  button (not `LIMITS.label`, which is a menu option's 100). The date is absolute, from the night in the
  guild's zone: never `shortDay`, whose "today" and "tomorrow" are only right on a message that is edited
  daily. Four to a row, then a link button "open muster". Each id is `an:<poll>:<owner>:<night>`.
- A failed post waits 30 seconds after a 5xx or five minutes otherwise. Rate limits have their own wait
  and cost no attempt. See `discord-board.md` for the queue rules.

### Opening a night from the announcement

`an:` is its own prefix, routed in `worker/bot.ts` beside `bs:` to a `PollObject.openAnnounced` that checks
only that the interaction's server is the linked one (`linkedTo`) and answers with `panel(...)`. `opensFrom`
and the board's `bs:` ids are untouched, so a board's rule (its own channel) is not loosened, and an old
announcement's buttons keep working after an override is removed or the poll moves channel (a night that is
over answers with the "isn’t coming up any more" panel, as anywhere).

A press on the panel goes through `press(..., 'panel')`, which calls `touch([key])`, so the night's card is
edited when its channel has cards and its board when it has one (checked in the plan review:
`poll-object.ts` 2034–2036, 1505–1514; "ask for people" and its board link appear only on board channels).

## 2. One channel by default

- The layout rides on the code: `POST /bot/code` takes `{ layout?: 'board' | 'cards' }` (default `board`),
  kept in `bot-code` and applied inside `botConnect` when there is **no link before**: `board` stores
  `boards: [channel]`. Setting it after connecting would race the alarm, which posts a board at once. The
  page asks for no layout (so: board); the end-to-end helpers that expect cards ask for `cards`.
- A connection with a link before keeps the stored settings. Nothing is migrated: a guild on cards stays on
  cards. One fix on the way: moving to another channel today drops the old main channel's board
  (`withKnownBoards`); a main channel that had a board keeps one in the new channel.
- Disconnecting clears the link and its settings, as now, so connecting again afterwards is a first
  connection and gets the board.
- **What a default guild hears.** A board pings for nothing by itself: each raid's ping is `members` until a
  role is picked, and `members` means no weekly heads-up and no "ask for people"; reminders and nudges are
  off by default. That is deliberate (quiet until asked), and the announcement is how an officer pings. The
  settings say so instead of misleading: on a board channel the `members` option reads "no one yet" and the
  group's line reads "Pick a role for a raid to ping it in the weekly heads-up and to show “ask for people”."
- `/muster connect` answers for a board: "Connected. The schedule goes up here in a moment, and it keeps
  itself up to date." (cards: the sentence it has now).
- The invite asks for Pin Messages too (`1 << 51`, see discord-board.md "Permissions"), so a new server's
  board is pinned. A server that added muster before must grant it by hand or pin the message itself.

## 3. The Discord section, shorter

Connected, in this order:

1. One line: "Posting in **#raids** in Lamplight." and the problem line when there is one.
2. The announcement composer (section 1).
3. `<details>` with the summary "settings", closed by default, holding everything else:
   - Linked count and the not-linked names (as now).
   - **Reminders**: "Remind those coming", "Nudge who hasn’t answered, privately". "Posts go up" only when
     some channel has cards (a board shows seven days whatever the lead is).
   - **Roles**: one row per raid, the raid's name as the label and its ping select, under one line of
     explanation for the group instead of a hint per raid (the line and the `members` wording as in
     section 2).
   - **This channel shows**: the segmented "one schedule" / "a card per raid" for the connected channel.
   - **Team channels**, behind a quiet "give a team its own channel" unless an override already exists:
     a channel select per team raid, and the same segmented choice for each distinct team channel.
   - "post next raid nights now" (cards somewhere) or "bring the schedule up to date" (boards only): the
     plain post-now, no message.
   - "disconnect discord", as now.

Every setting sends the same request it sends today.

## 4. The organizer tab in views

The jump links (`.org-jump`) become tabs (`role="tablist"`, built like `.avail-switch` in `PollPage.tsx`)
that choose which part is shown. All three stay mounted and the others are `hidden`, so switching neither
refetches the Discord section nor drops a half-written post or a person being edited:

- **discord**: the Discord section. The view shown first.
- **people**: people (with the "No times yet" names, which are about people), away, officers.
- **hub**: hub name, open or closed to new people, sharing, change days and hours, delete.

The chosen view is kept in `sessionStorage` per poll (read and written in try/catch) so a refresh stays put.
The old `#org-…` anchors go: nothing links to them. The away list's "open this person" stays inside the
people view. The status and error lines stay outside the views.

## Words on screen

Fixed here so the build doesn't invent any; a copy pass may change them before the preview.

| Where | Words |
|---|---|
| Composer heading | Post to #raids |
| Message placeholder | none |
| Ping label / none | ping / no one |
| Channel label | in |
| Overflow | more nights |
| Preview caption | none (a rule above and below) |
| Button | post → queued |
| Refusals | Write a message or pick a raid first. · Pick up to 8 nights. · <name>’s night isn’t coming up any more. |
| Details summary | settings |
| Post-now (boards only) | bring the schedule up to date |
| Team channels opener | give a team its own channel |
| Views | discord · people · hub |
| Team-only hint | <name> is team-only: only its team can sign up from the post. |
| Queue full | Five posts are still waiting to go up in that channel. Try again in a minute. |

## Tests

The bot suite takes about 4 minutes and must not grow by more than 20 seconds.

- `src/core` (vitest, existing files): `announceMessage` with eight nights and long names (labels ≤ 80, ids
  ≤ 100, rows ≤ 5, no "today" or "tomorrow", `allowed_mentions` naming only the role, a gone night left
  out); `validateAnnouncement`'s refusals; `announceable` at the window's edges.
- `e2e/bot.mjs`, extending section (k), no new section: one announcement with two nights and a role → one
  post with two buttons and no cards for other raids; a button pressed in a channel that is not the night's
  own opens its panel, and "in" on it edits the night's card; two announcements back to back both go up.
- At the existing connect lap: a first connection gets a board and the new reply.
- The Chrome part: compose and post once per size with screenshots, settings closed by default, one view
  switch. The assertions on words this plan removes ("Raid posts go to", "New posts for … ping", "add a
  message", "post with message") are rewritten; `run.mjs`'s four organizer entries (near 1058, 1754, 1857,
  1920) switch view first, and the `#org-officers` count-is-0 check switches to people before counting.
- Mutation-check the new end-to-end cases: each fails with its change reverted.

## Not in this change

- Live counts on the announcement (the bot would have to keep editing it). The board and panel have them.
- Scheduling an announcement for later, editing or deleting one from the page, or a history of them.
- Pinging more than one role, or people.
- Migrating a guild that is on cards.
- A "post to Discord" link from a new event on the raids tab (a good follow-up: the composer is a tab away).
- Checking a `bs:` press's own channel against the one in its id (found in the plan review; boards are as
  they were).
