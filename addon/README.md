# Muster Roll, muster's addon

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

## Syncing recipes

The addon can also hand your professions to muster, so the recipe checklist doesn't have to be ticked by hand.

1. In the game, open each profession's window once (the gathering professions have none to open).
2. Type `/muster recipes`. The box holds a line of text, already selected: press Ctrl+C.
3. In Discord, run `/craft recipe edit` for the character and paste the text into **paste from the game**
   on the page. It shows the skills and recipes it found, and nothing is saved until you press **save**.

The window says which professions it has read and which still need their window opened. It reads only your
own professions, not a linked recipe or a guild member's. Recipes the game knows are ticked and the ones it
doesn't are unticked; if the game's recipe numbers turn out not to be muster's, the page only adds ticks and
says so, so nothing logged by hand is lost. The text's format is written down in `MusterRoll/Professions.lua`
and in `src/core/crafting/gamePaste.ts`.

## Installing

With WowUp: Get Addons, **Install from URL**, and paste `https://github.com/fayedintoyou/muster`. It then
updates with each release.

By hand: download `MusterRoll-<version>.zip` from the repository's
[releases](https://github.com/fayedintoyou/muster/releases) and unzip it into
`World of Warcraft\_forever_\Interface\AddOns\`.

## Releasing

Set `## Version` in `MusterRoll/MusterRoll.toc`, merge, then tag that commit `addon-v<version>` and push the tag:
`.github/workflows/addon-release.yml` runs the addon's tests and publishes the zip. The tag and the version
must agree, or an addon manager would offer the same update for ever.

## What hasn't been tried in the game yet

The game's rules here come from the [Guild Raids & Events](https://github.com/Nedyar/GuildRaidsEvents)
addon's notes on WoW Forever (build 71037), not from our own play:

- **Announcements.** The addon makes a guild event that is locked, so it takes no sign-ups. A "guild
  announcement" would suit better, but the one the game made on 2026-12-16 was refused with "Enter a
  title." `/muster kind announcement` tries them again; `/muster kind signup` goes back.
- **Title length.** muster cuts titles to 31 bytes, the limit of the retail game's calendar.
- **Reading a description.** Taking an event out depends on the game giving an open event's description,
  as the retail game does. If it doesn't, nothing is taken out and the window says to remove it by hand.
- **The limit of events.** The game refuses new events past a number it names in its own message, which
  the window shows.
- **Professions.** The `C_TradeSkillUI` calls (`GetBaseProfessionInfo`, `GetAllRecipeIDs`, `GetRecipeInfo`)
  are the retail game's, not tried on this client. That a recipe's id there is the site's spell id is also
  untried: the page's count of recipes in the paste that muster doesn't know is the tell.
- **Skill lines.** The ids that name each profession (171 alchemy, 164 blacksmithing, ...) and what
  `GetProfessions` and `GetProfessionInfo` return are from the retail game.
- **Linked and guild views.** Telling someone else's open recipe list from your own relies on
  `C_TradeSkillUI.IsTradeSkillLinked` and `IsTradeSkillGuild`, which may not exist here; without them the
  addon can't tell, so open only your own professions while using it.
- **A long text.** That the edit box holds and copies a text several thousand characters long.

## Tests

`npm run test:addon` (needs `luajit`) runs the addon's real files against a stand-in for the calendar,
reading `tests/fixture.txt`, which muster's own test writes (`src/core/gameCalendar.test.ts`). Change the
format on both sides and regenerate the file with `npx vitest run src/core/gameCalendar.test.ts -u`.
