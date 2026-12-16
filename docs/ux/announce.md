# Posting to Discord from the organizer tab

Status: **plan**, 2026-12-16. Source: Faye, 2026-12-16, by voice. Her points, close to her words:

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
  message" and "post next raid nights now". With seven raids that is about 5,700px tall on a phone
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

- The toggles are the nights still to come in the next 14 days that are not called off, across every raid,
  team raid and event, soonest first, from `raidsOf` and `nightsOf` in core (the same nights the board
  lists). They are `.toggle` pills (a choice, not an action). More than eight: the rest sit behind a quiet
  "more nights". At most `ANNOUNCE_NIGHTS` = 8 can be on.
- The heading names the channel it will go to. No other label above the toggles or the box; the box's
  accessible name is "message".
- The preview appears once there is a night on or a word typed. It is plain text and pills in the page's own
  styles, not a Discord imitation. Times in it are in the viewer's zone, as Discord will show them.
- "post" is the section's one primary button, disabled until there is a message or a night. While it is
  being sent it is disabled; afterwards it reads "posted" for 2.5 s, the form clears, and focus stays on it.
  A refusal is shown as the section's error and nothing is cleared.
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

Then in `PollObject.botAnnounce`, with no `await` after the admin check: every night must be a night of a
raid that exists now, not called off and not ended (`nightOf`), else 400 "<name>’s night isn’t coming up any
more." and nothing is stored. The record is the existing `words:<channel>` (`WordsRecord` gains
`nights?: { owner; night }[]`), written with `at`, and the alarm is woken. `bot-post-now` is **not** set:
an announcement does not put up every raid's next night.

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
- Buttons: one per remaining night, labelled "<Tue Dec 15> · <name>" cut to Discord's 80 characters, with
  the id a board's one-night button has (`bs:<channel>:<poll>:<owner>:<night>`, the channel being the one
  posted in), four to a row, then a link button "open muster". Pressing one opens that night's private
  panel, the same `openNight` as the board.
- The nonce, tries, the "wasn’t posted" note and the meter are `PollObject.words` as it is.

### Opening a night from the announcement

`opensFrom` today allows the night's own channel, or the connected channel when it has a board. An
announcement can be posted in any channel the poll posts to about any night, so `opensFrom` also allows
any channel for which `postsTo(link, channel)` holds. Custom ids only exist on messages the bot posted, and
the server check (`linkedTo`) stays.

A press on the panel goes through `press(..., 'panel')`, which marks the night (`touch`), so the night's own
card or board redraws whichever kind its channel has. **To verify in review**: that a panel press for a
night whose channel has cards redraws the card, and that nothing in panel mode assumes a board exists.

## 2. One channel by default

- A **first** connection (`botConnect` with no link before) stores `boards: [channel]`: the connected channel
  gets the one schedule message, which the bot pins when it may, and which lists every night. It also calls
  `startWeeks` for it, as `botSettings` does, so no heads-up goes out the week it is connected.
- A reconnection (a link before, same or another channel) keeps the stored settings as now. Nothing is
  migrated: a guild on cards stays on cards until an organizer changes it.
- `DEFAULT_SETTINGS` itself stays without `boards` (it is also the fallback for stored links).
- End-to-end helpers that connect and then expect cards set `boards: []` after connecting.

## 3. The Discord section, shorter

Connected, in this order:

1. One line: "Posting in **#raids** in Lamplight." and the problem line when there is one.
2. The announcement composer (section 1).
3. `<details>` with the summary "settings", closed by default, holding everything else:
   - Linked count and the not-linked names (as now).
   - **Reminders**: "Remind those coming", "Nudge who hasn’t answered, privately". "Posts go up" only when
     some channel has cards (a board shows two weeks whatever the lead is).
   - **Roles**: one row per raid, the raid's name as the label and its ping select, under one line of
     explanation for the group instead of a hint per raid. With a board: "Each raid’s role is pinged in the
     weekly heads-up and by “ask for people”."
   - **This channel shows**: the segmented "one schedule" / "a card per raid" for the connected channel.
   - **Team channels**, behind a quiet "give a team its own channel" unless an override already exists:
     a channel select per team raid, and the same segmented choice for each distinct team channel.
   - "post next raid nights now" (cards somewhere) or "bring the schedule up to date" (boards only): the
     plain post-now, no message.
   - "disconnect discord", as now.

Every setting sends the same request it sends today.

## 4. The organizer tab in views

The jump links (`.org-jump`) become a `.segmented` radiogroup that chooses which part is shown; the others
are not rendered:

- **discord**: the Discord section. Shown first when the bot is set up on this copy of muster.
- **people**: people, away, officers.
- **hub**: hub name, availability chart (open or closed to new people), sharing, change days and hours, delete.

The chosen view is kept in `sessionStorage` per poll (read and written in try/catch) so a refresh stays put.
A link to `#org-people`, `#org-discord` and the other old anchors opens the view that holds it. The away
list's "open this person" stays inside the people view. The status and error lines stay outside the views.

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
| Button | post → posted |
| Refusals | Write a message or pick a raid first. · Pick up to 8 nights. · <name>’s night isn’t coming up any more. |
| Details summary | settings |
| Post-now (boards only) | bring the schedule up to date |
| Team channels opener | give a team its own channel |
| Views | discord · people · hub |

## Tests

The bot suite takes about 4 minutes and must not grow by more than 20 seconds.

- `src/core`: `validateAnnouncement` and `announceMessage` in the existing vitest files: the refusals, the
  mention rule (an `@everyone` typed into the words pings no one), eight nights fitting Discord's rows and
  label limit, a gone night left out.
- `e2e/bot.mjs`: extend section (k) rather than adding one: an announcement with two nights and a role goes
  up once in the chosen channel with both buttons and no cards for other raids; pressing a button opens that
  night's panel from a channel that is not the night's own; a night called off before the alarm runs is left
  out; a refused request stores nothing. One case for the first connection: a board, not cards.
- The Chrome part: compose and post from the page at phone and desktop sizes with screenshots; the settings
  closed by default; the three views, and an old anchor opening the right one. `e2e/type.mjs` covers the new
  screens.
- Mutation-check the new end-to-end cases: each fails with its change reverted.

## Not in this change

- Live counts on the announcement (the bot would have to keep editing it). The board and panel have them.
- Scheduling an announcement for later, editing or deleting one from the page, or a history of them.
- Pinging more than one role, or people.
- Migrating a guild that is on cards.
