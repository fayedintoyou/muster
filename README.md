# muster

Find a raid team, plan a night and fill the roster at https://muster.fayelore.com.

Make a poll, drop the link in Discord, and everyone marks when they're free. Each person sees the times
in their own time zone, and muster ranks the best windows.

- **Team directory.** Compare weekly schedules, regular rosters and officer-published openings.
  See how your hours and characters fit before opening a roster.
- **Raid agenda.** See your next raid, your answer and your seat. Officers can review missing roles
  and potential substitutes. See the [guild experience release notes](docs/ux/release.md).
- **Weekly or specific dates.** Weekly polls ask about a typical week, for a standing raid schedule.
- **Nights that run past midnight** stay one column: an 8pm–1am raid is Tuesday night, not two days.
- **Your own time zone**, picked up from the browser and changeable. A 24-hour clock where that's the
  local habit.
- **Painting that works on a phone**: press and drag a rectangle, tap one slot, or tap a night or a
  time to fill the column or row. Holding a drag near the screen's edge scrolls. Answers save as you go.
- **Available or if needed**, two kinds of free.
- **Everyone's answers as lit panes**: brighter means more people free. Hover or tap for who.
- **Best times** for a raid length: the windows the most people can make whole, any later start that
  keeps the same people, who's missing and who can make part of it.
- **Roles** (optional, tank/healer/dps by default): counted for each window, with a red flag on any role
  nobody covers.
- **Leave people out, or mark them must come**: bench an alt, or only show windows the raid leader can make.
- **Copy for Discord**: a `<t:…>` timestamp that Discord shows in each reader's own time.
- **Link previews**: a poll's link unfurls in Discord with its name, nights and how many have answered.
- **A Discord bot**: connect a channel from the organizer tab, and each raid night is posted ahead of time
  with in, late, maybe and out buttons, pinging the team's role or people. The post edits itself as people
  sign up on Discord or the page; called-off and moved nights, reminders, nudges for who hasn't answered,
  and an organizer's seat or bench are all sent on their own.
- **Post a roster to team chat** from Organizer → Discord. Under **choose posting channels**, pick
  the channels all organizers can choose from. The list starts with signup channels. Changing it
  leaves automatic signup posts alone and drops pending announcements for removed channels.
  Use **insert roster** for a regular team or a night's seated players. Preview the role counts and
  class icons, add a message or convert the roster to editable text. Pings default to no one. Choose
  a role or ping the linked players on the formatted roster. The bot needs permission to send messages
  and embed links in the destination.
- **Edit later**: the browser that made the poll can change its name, nights, times or roles, remove
  people, or delete it, and can copy a private link to do the same from another device.

## Playing entirely in Discord

The live schedule includes the private menu and guide. Its optional website button opens the guild page.
Start with `/raider-help` or **Getting started** for a private guide to your first RSVP and every raider command.
Use `/raider` in a connected raid channel or tap **Raider menu** on a raid post. The menu is private.
Choose **Join** to enter a character name, class and up to two specs, or **Claim my character** for
an existing unlocked entry. Ask an officer for help with a protected character. Never share a password.

- **Details** opens a private copy of the roster. **Refresh roster** shows newer signups.
  Muster tries to close the copy ten minutes after you open it. The public post and your signup stay in place.
  Tap **Details** again any time.
- **Characters** manages your main, alts, level and standing note.
- **Availability** uses the chart’s time zone. Pick a night and choose **Available** or **If needed**.
  Tap **Choose hours** and enter both times, like `7pm` and `10:30pm`. Repeat to add another range.
  Use **Unavailable** to remove saved hours. **All day** or **Whole window** asks for confirmation.
  On charts that extend past midnight, early morning hours belong to the selected night. For midnight-to-midnight
  charts, enter overnight hours in two parts, ending the first at midnight.
  Use **Absences** to manage specific dates away. Only you and organizers see those dates.
- **Teams** shows schedules, openings, contacts and how your characters and hours fit.
- **`/who`** shows which teams you’re on. Add **name** (a main or alt, or the start of one) or **member** to
  look someone else up. Only you see the answer.
- **My raids** lists your usual nights and ones you answered. **Browse raids** includes open runs.
  Choose a night to see the roster and RSVP. Joining the guild alone leaves your answer blank.
  The raid card lists who is **Out**. If you answer **In** or **Late** for two raids that overlap,
  both answers are saved. Only you see the warning about the other raid.
- For a team-only raid, choose **Request a spot**. An organizer opens **Raider menu** → **Guest requests**
  to approve or decline. After approval, press **Refresh** and then **in**. The permission lasts one night.
  Regular members keep priority, and joining as a guest leaves your teams unchanged.
- **Guild availability** shows shared hours. **Best times** compares raid lengths.

## How it's built

- `src/core/`: plain TypeScript with no DOM: time zones (Intl only), the grid, best windows,
  validation. Shared by the page and the Worker; unit-tested in `src/core/core.test.ts`.
- `src/app/`: the page, React and one stylesheet. The look borrows the room's night, lamp and moon,
  Fraunces and IBM Plex Mono.
- `worker/`: the Cloudflare Worker (`index.ts`: API and link previews) and the Durable Object that
  holds each poll (`poll-object.ts`).
- `e2e/run.mjs`: a browser run in real Chrome: people in New York (phone, touch), Berlin (desktop,
  24-hour clock) and over the API, checking painting, edge scrolling, best times, must-come, Discord
  copy, editing and the unfurl. Screenshots go to `e2e/shots/`.

## Working on it

```sh
npm ci
npm run dev        # build the page, then serve everything on http://localhost:8787
npm run dev:ui     # the page with hot reload on :5173 (run `npx wrangler dev` alongside for the API)
npm test           # unit tests
npm run typecheck
npm run test:e2e   # builds, starts its own wrangler dev, drives Chrome (CHROME=/path/to/chrome)
npm run art        # re-render public/og.png and public/apple-touch-icon.png
```

Deploying: [docs/deploy.md](docs/deploy.md).
