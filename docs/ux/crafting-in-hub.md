# Crafting in the hub

Status: built, 2026-12-16 (departures at the end). Source: Faye, "i think we shuld add some stuff into the hub linking the data".
`docs/crafting-port.md` left two things for later: a way into crafting from a hub page, and tying crafting
characters to a hub's people and alts. This is the first slice of both. Written by a planning agent against
`origin/main` at `ffe3667` (file and line for each claim), read and accepted by the orchestrating session;
no separate plan review was run.

## Where things stand

- A hub's page state (`PollState`, `src/core/types.ts:83-102`) has nothing about crafting. A person on the
  page carries `discord: boolean` (`types.ts:66-67`); the account itself, `discord?: { id, name }`, is kept
  only server-side in `StoredPerson` (`worker/poll-object.ts:147-148`) and `publicPerson` turns it into a
  boolean (`poll-object.ts:354`), so no Discord id reaches the page. The Worker reads it through
  `discordIdOf` (`poll-object.ts:1676-1678`).
- A crafting `Character` is `{ owner (Discord user id), ownerName, name, skills, recipes, updated }`
  (`src/core/crafting/types.ts:45-55`). Names are unique per server (`worker/crafting/object.ts:159-160`,
  `227-229`).
- Today the crafting page's data sends every owner's Discord id: `/api/craft/g/<server>/<key>` returns
  `roster()` whole (`worker/crafting/routes.ts:30-32`, `object.ts:293-304`). The page never reads `owner`,
  only `ownerName` (`src/app/crafting/GuildPage.tsx:153`, `200`).

## 1. How a hub finds its server's crafting data

A hub holds at most one Discord connection, the `bot` key, a `BotLink` with one `guild`
(`src/core/bot.ts:27-36`, `poll-object.ts:1491-1493`); `/muster connect` writes it and disconnecting deletes
it. One server can host several hubs (`worker/guild-object.ts:11-29`). `CraftingObject` is named by the
server id.

Rule: a hub shows the crafting data of the server its `BotLink.guild` names, worked out on every read.
Nothing new is stored. Several hubs on one server each match the same crafters against their own people.

What the page shows:

- Not connected: nothing. No link, no hint, no empty state.
- Connected, nobody has logged anything: nothing.
- Characters logged but the server has no page key yet (`pageKey` is made only by `/craft page`,
  `/craft help` and the board): professions on the roster, no link. The hub never creates the key: a read
  must not write.
- The crafting read fails: nothing, and no error shown.

## 2. Who may see it

Anyone with a hub's link can read the hub (`worker/index.ts:83-88`); sign-in controls answering, not
reading. Raid logs chose "anyone with that hub URL can open the guild's logs" (`docs/logs.md:195-198`). Same
here: everyone with the hub link sees which hub people have which professions, and gets a link to the
crafting page. The page key stays required at `/craft/<server>/<key>`; the hub hands over the whole path.

Never sent to the page by the hub's route: `Character.owner` or any person's Discord id; `ownerName` or
`StoredPerson.discord.name`; recipe lists, requests, cooldowns, bounties, edit tokens.

Sent: hub person ids and alt ids (already public), profession ids and skill levels, a matched character's
name only when it is neither the main's nor an alt's, and the crafting page's path.

Also in this slice: `/api/craft/g/…` stops sending `owner` (the page's type becomes
`Omit<Character, 'owner'>`). The hub link widens who reaches that page, and nothing there reads the field.

## 3. Matching a crafting character to a hub person or alt

Worked out on read, nothing stored, in one pure function `matchCrafters(people, characters)` in a new file
`src/core/crafting/hub.ts`. Names are compared with core's `nameKey` (`src/core/validate.ts:45-47`).
Crafting's own stored `nameKey` is not changed.

1. Discord first. If a hub person's linked account equals the character's `owner`, it is theirs (the hub
   refuses one account on two people, `poll-object.ts:667-668`). It sits on the main if its name equals the
   person's name or their first words are equal (Forever names have optional surnames: "Bramble" in the hub
   is "Bramble Oakhart" in crafting); otherwise on an alt whose name matches the same way; otherwise it is
   listed on that person under its own name. A Discord match beats any name match.
2. Name only, when no account matched: the character goes to the hub character (main or alt) whose full
   name key equals its own, only if exactly one character in the whole hub has that key and its person has
   no linked Discord account. No first-word matching here.
3. A name that matches someone whose linked account is a different one: no match.
4. Two hub characters sharing the key: nobody gets it by name.
5. A crafting character with no hub person does not appear in the hub.

## 4. What the hub shows

(a) A `crafting` link beside `raid logs`, and (b) each person's primary professions on the roster in the
availability tab's people list (`src/app/People.tsx:68-79`).

The words, and nothing else:

- The link: `crafting`. An `a.button.small` in `.hub-actions` before `raid logs`, exactly as that link is
  (`src/app/PollPage.tsx:726-731`), with `referrerPolicy="no-referrer"`.
- The roster line, one span in `.person-meta` after the class: `Alchemy 300 · Tailoring 285`. An alt's or a
  separately named character's professions follow with its name:
  `Alchemy 300 · Tailoring 285 · Brakka: Enchanting 300`. Order: the main, then alts in the hub's order,
  then other characters by name; within a character, `PROFESSIONS` order. Names from `PROFESSIONS`
  (`src/core/crafting/types.ts:3-16`). Primary professions only: no Cooking, Fishing or First Aid.
- No heading, no "professions:" label, no icon, no explanation, no empty text.

Phone (390px): `.person-meta` already wraps, so the span drops to its own line under role and class. Same
muted ink as the class, at `--text-m` or larger. Desktop: it follows the class on the same line.

## 5. The data path

A new route, `GET /api/polls/:id/crafting`, in `worker/index.ts` beside the hub's own, answered `no-store`.
Three steps, none of which writes:

1. `POLLS.getByName(id).craftingSource()`: a new read-only `PollObject` method with a synchronous body,
   returning `{ guild, people: [{ id, name, discord?: id, alts: [{ id, name }] }] }`, or `null` with no hub
   or no `bot` link. It never bumps the version.
2. `CRAFTING.getByName(guild).forHub()`: a new read-only method returning
   `{ pageKey?: string, characters: [{ owner, name, skills }] }` from `characters` and `skills` only. It does
   not read `recipes`, does not call `ensurePageKey`, and does not set the alarm as `roster()` does.
3. `matchCrafters(...)` in the Worker, answering
   `{ path?: '/craft/<guild>/<key>', people: { [personId]: { name?: string, profs: [ProfessionId, number][] }[] } }`.
   The path is given only with a key and at least one character.

Not in `PollState`: `state()` is synchronous and every change answers with it, and `read(since)` answers 204
when the hub's version is unchanged, which would hide crafting changes.

The page: `PollPage` fetches the route once when the hub opens, and again only when the people's ids, names,
alts or `discord` flags change (a string built from those, not every version bump). It does not poll. It
imports only `PROFESSIONS` from `src/core/crafting/types.ts`; nothing from `recipes.ts` or the JSON files
enters the main chunk (the existing check at `e2e/craft.mjs:515-519` is the proof).

## 6. What must not change

`/craft` and everything under it; the crafting pages' addresses and the page key's checks;
`CraftingObject`'s tables, ids and settings; hub slot keys, `PollState`'s shape, `GET /api/polls/:id` and its
204; `GuildObject`. No migration, no new binding.

## 7. Tests

End-to-end only, four checks, all in `e2e/craft.mjs` (it already makes a hub and connects it):

1. Matching: the route puts a linked person's two characters (one on the main by first name, one under its
   own name), a name-only match on an unlinked person, and nothing for a colliding name or a name whose
   person is linked to another account. The raw response contains none of the Discord ids or display names.
2. `/api/craft/g/<server>/<key>` contains no `owner` field and none of the Discord ids.
3. After disconnecting, the route answers with no `path` and no people.
4. Chrome: the hub at phone and desktop width shows the `crafting` link (its `href` is the crafting path) and
   the professions line on the matched person. Shots `craft-hub-phone.png` and `craft-hub-desktop.png`, through
   `type.mjs`.

No unit tests.

## 8. What a review will check

- The hub route's JSON and the crafting page's JSON carry no Discord id and no `ownerName`.
- `craftingSource` and `forHub` write nothing: no `kv.put`, no `ensurePageKey`, no `setAlarm`, no `bump`.
- `PollState` and `read()` are unchanged, and `state()` has no new `await`.
- The matching rules hold one by one, including the collision rule and "a Discord match beats a name match".
- Nothing under `src/core/crafting/recipes*` or `*.json` is reachable from the main chunk.
- 14px or more; the link looks like `raid logs`; the new span holds no label words.
- `/craft` behaviour and all addresses unchanged; the existing `craft.mjs` sections pass untouched.

## Taste calls for Faye, with what was built

1. The hub link opens the crafting page for everyone with the hub link (as raid logs do).
2. A link, not a tab.
3. Primary professions only on the roster.
4. Skill levels shown (`Alchemy 300`, not `Alchemy`).
5. A name-only match needs the full name.

## Afterwards (a later pull request each)

- The same professions beside each name in the team editor (`src/app/RosterEditor.tsx`).
- Raid night: who can make the raid's consumables among that night's seated people, worked out on the
  Worker so the recipes stay off the page.
- A person's own card: their characters' professions, with a way to their checklist.
- A stored override for a wrong match, only if real use shows wrong matches.
- Separately, and after this lands: remove the one-time admin routes (`worker/crafting/admin.ts`, `dump.ts`,
  the import, status and clear methods, `scripts/crafting/migrate.mjs`, their e2e section). One trap: the
  alarm reads `generation`, which only `clear` raises; keep the field or drop the guard knowingly.

## As built

- The route's entries carry `alt` (the alt's id, as the hub's state has it) beside `name`: the page names an alt by
  the hub's own record, so a matched alt's name isn't sent twice. `name` is only for a character that is neither.
- A main or an alt holds one character: a second one that would sit there (two surnames on one first name) goes under
  its own name, so a line never names one slot twice.
- The people list is in the availability tab's "everyone" view (`?view=availability&chart=group`), not "your times".
- `/api/craft/g/…` still sends `ownerName`: the crafting page shows it (`GuildPage.tsx`). The plan's section 8 line
  "no `ownerName`" holds for the hub's route only.
- Types: `PageCharacter` and `PageRoster` (`types.ts`) are what the page reads; `whoCan`, `coverage` and `isStale` accept
  them, so the page's character has no `owner` to read.

## Output review (2026-12-16)

A fresh reviewer probed a local Worker at `15bba8c`: no Discord id on either answer, no Discord display name
on the hub's, both new reads write nothing, the hub's own answer and its 204 unchanged, +1,372 B on the entry
chunk. Fixed after it: a character whose whole name is an alt's now sits on that alt before a first word is
tried on the main or an earlier alt; a character's name no longer ends a line with its professions on the
next; three test lines that proved nothing are gone.

Known and left as they are:

- Opening a connected hub starts that server's `CraftingObject`, whose constructor makes its empty tables,
  also for a server that never used `/craft`. Avoiding it needs a record of which servers craft, kept
  somewhere that is not that object.
- A page already open keeps its link and professions after the hub is disconnected or moved to another
  server, until it is reloaded: the connection is not in the hub's page state.
- The crafting page the link opens still shows each crafter's Discord display name, as it always has, and
  its key never changes. With the hub link, everyone who can open the hub can open it.
