# Muster, the addon

Puts the raid nights from muster into the game's calendar, so the guild sees them there. Sign-ups stay
where they are: each event's description says which Discord channel to sign up in.

Only the officers who post raids need it. Everyone else sees the events in the calendar with no addon.

## Using it

1. At the top of muster's organizer tab, press **copy raid nights**. It copies every night of the next
   three weeks at once.
2. In the game, type `/muster` and paste into the box.
3. Press **Add** beside each night. The game makes a calendar event only inside a click, so it is one
   click per night.

After that the addon looks after what it can:

- At login it opens by itself when a pasted night still isn't in the calendar.
- A night another officer already added isn't offered again.
- A night muster has called off, moved or renamed is taken out of the calendar by itself, if this
  character made it. A moved night is then offered again at its new time.

It learns of changes in muster only from a new paste. An older copy pasted after a newer one is refused.

The button is there only when the guild's settings name the server's time zone, since the calendar shows
server time.

It takes out only events it made itself on this character, known by the calendar's own id for each, and
never one made by hand or by someone else. Before one goes, the open event must still carry the
description the addon wrote; otherwise it is left alone and the window says so.

## Installing

Copy the `Muster` folder into `World of Warcraft\_forever_\Interface\AddOns\`.

## What hasn't been tried in the game yet

The game's rules here come from the [Guild Raids & Events](https://github.com/Nedyar/GuildRaidsEvents)
addon's notes on WoW Forever (build 71037), not from our own play:

- **Announcements.** The addon makes a "guild announcement", which takes no sign-ups, if the game has
  them. If it doesn't, or the first one fails, it makes a guild event that is locked instead. `/muster kind`
  says which is in use; `/muster kind signup` or `/muster kind announcement` sets it.
- **Title length.** muster cuts titles to 31 bytes, the limit of the retail game's calendar.
- **Reading a description.** Taking an event out depends on the game giving an open event's description,
  as the retail game does. If it doesn't, nothing is taken out and the window says to remove it by hand.
- **The limit of events.** The game refuses new events past a number it names in its own message, which
  the window shows.

## Tests

`npm run test:addon` (needs `luajit`) runs the addon's real files against a stand-in for the calendar,
reading `tests/fixture.txt`, which muster's own test writes (`src/core/gameCalendar.test.ts`). Change the
format on both sides and regenerate the file with `npx vitest run src/core/gameCalendar.test.ts -u`.
