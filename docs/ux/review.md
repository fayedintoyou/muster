# Muster UI / UX Review & Readiness Checks

Independent review of the current Muster web UI in this repository, grounded in `AGENTS.md`, `docs/ideas.md`, `src/app/*`, `e2e/type.mjs`, and rendered screenshots in `e2e/shots/`.

**Scope:** Prioritized **mobile**, **accessibility**, and **navigation** findings for the existing app, followed by concrete acceptance checks for the three proposed additions: **guild overview**, **team directory**, and **officer readiness**.

---

## 1. Current Strengths to Preserve

Before adding new surfaces, keep the baseline qualities that already work well:

- **Strict typography & contrast guardrail (`AGENTS.md`, `e2e/type.mjs`):** Fraunces for readable/tappable UI, IBM Plex Mono restricted to grid/calendar axis labels and share links, `>=14px` body (`>=12px` axis), 4.5:1 normal / 3:1 disabled contrast checked across `320, 360, 390, 768, 1366`px viewports.
- **Clear three-family control grammar (`AGENTS.md`, `src/app/styles.css:4-12`):** Rectangular filled `.button` for actions, pill `.chip` / `.toggle` / recessed `.segmented` for choices, underlined `.text-button` / `a` for quiet actions and links; flat nesting via rules/open columns instead of cards inside cards.
- **Touch-friendly raid card body & grid painting (`src/app/PaintGrid.tsx`, `src/app/styles.css:1611-1613`):** Drag-to-paint with edge scrolling, arrow-key roving tabindex on `PaintGrid`, and 44px minimum height enforced inside `.raid-body` at `<=720px`.

---

## 2. Prioritized Findings (Current App)

### P0 — Fix Before or Alongside Any New Navigation / Surfaces

#### P0.1 — Primary tab bar clips horizontally at 320px and has zero budget for a 5th tab
- **Areas:** Navigation, Mobile
- **Evidence:**
  - `src/app/PollPage.tsx:689-714` renders up to 4 tabs (`raids (N)`, `availability`, `teams (N)`, `organizer`).
  - `src/app/styles.css:651-677, 1212-1221` sets `.tabs { overflow-x: auto; scrollbar-width: none; }` with `.tabs button { flex: 1 0 auto; white-space: nowrap; }`.
  - In `e2e/shots/14c-dense-raid-320.png`, the 4-tab bar visibly clips both edges at 320px (`aids (3)  availability  teams (2)  organizer` — leading `r` and trailing `r` cut off).
  - `e2e/type.mjs:148-153, 225-228` only checks line wrapping inside `.tabs` and exempts elements inside `overflow-x: auto` containers from `offscreen`/`cut` checks, so silent horizontal clipping passes e2e.
- **Impact:** Adding a new top-level tab (e.g., `overview` or `readiness`) will push tabs off-screen at 360px and 390px as well, with no scrollbar or edge fade signaling scrollability.
- **Direction:** Cap top-level mobile tabs at **4 short items** that fit cleanly at 320px without scrolling, or introduce a visible scroll affordance + `type.mjs` assertion verifying `.tabs.scrollWidth <= .tabs.clientWidth` at `320px` (or explicit overflow affordance if scrolling is intentional).

#### P0.2 — `role="tablist"` and `role="radiogroup"` controls lack ARIA keyboard navigation; clickable `<div className="raid-title">` breaks keyboard parity
- **Areas:** Accessibility, Navigation
- **Evidence:**
  - `src/app/PollPage.tsx:689-739` uses `role="tablist"` + `role="tab"` on both `.tabs` and `.avail-switch`, but omits roving `tabIndex` (`0`/`-1`) and `ArrowLeft`/`ArrowRight`/`Home`/`End` handlers.
  - `role="radiogroup"` + `role="radio"` controls in `src/app/PollPage.tsx:524-533`, `src/app/ClassPicker.tsx:115-127`, and `src/app/TeamsPanel.tsx:680-692` likewise lack arrow-key navigation and roving `tabIndex`.
  - `src/app/EventsPanel.tsx:331-355` puts `aria-expanded` / `aria-controls` on `.raid-toggle`, while `<div className="raid-title" onClick={() => onOpen(!open)}>` is a mouse-only clickable `<div>` (`cursor: pointer` in `styles.css:1570`).
  - `src/app/PollPage.tsx:717, 749, 961, 1106` nests inner `role="tablist"` + three `role="tabpanel"` nodes inside the outer `panel-availability` `role="tabpanel"` (hiding inactive subpanels with CSS `display: none` rather than `hidden`/conditional render).
  - Neither `src/app/App.tsx` nor `src/app/PollPage.tsx` provides a skip-to-main-content link before the topbar and sticky tabs.
- **Direction:** Add roving tabindex + arrow-key handlers to all `tablist` and `radiogroup` primitives (matching `PaintGrid.tsx:192-217`); make `.raid-head` disclosure a single semantic button covering the chevron + title (keeping `.raid-answer` outside that button); add a visually-hidden focusable "Skip to content" link.

#### P0.3 — Mobile `RaidCalendar` dot buttons fail touch-target size and rely on unlabelled color/fill encoding
- **Areas:** Mobile, Accessibility
- **Evidence:**
  - `src/app/RaidCalendar.tsx:85-96` and `src/app/styles.css:1542-1552`: At `<=720px`, `.cal-entry` hides all text (`.cal-entry > span { display: none; }`) and shrinks each button to `1.5rem × 1.6rem` (`24×25.6px`) with an `8.8px` dot.
  - In `e2e/shots/06l-raids-phone.png`, Thu Dec 17 renders 3 tiny dots inside a ~49px-wide column with no visible raid name or legend distinguishing solid lamp (`in`/`late`), hollow moon (`tentative`), hollow ink (unanswered), and faded hollow (`out`/`called off`).
  - `e2e/type.mjs:242` skips `.cal-entry` entirely because the `44px` tap-height audit only inspects `.raid-card`, `.people-list .toggle`, and `.people-filter .toggle`.
- **Impact:** Mis-taps on multi-raid days and opaque status encoding for color-vision-deficient or first-time mobile raiders. Also pushes the soonest raid card's one-tap sign-up buttons below the fold on mobile (`e2e/shots/06l-raids-phone.png`, `14-dense-raid-phone.png`).
- **Direction:** On phones, either convert the calendar into a compact day-picker (tapping a day highlights/filters or expands its raids with full >=44px rows) or move it behind a collapsible toggle / below the next-up raid card, and add a visible status legend wherever dots encode sign-up state.

#### P0.4 — Ephemeral client-only tab/view state breaks browser Back, refresh persistence, and deep-linking
- **Areas:** Navigation
- **Evidence:**
  - `src/app/App.tsx:5-28` only routes `/` and `/e/<id>`.
  - `src/app/PollPage.tsx:74-92, 292-323` keeps `tab` and `availView` purely in React state with heuristic defaults; only `?raid=` / `?night=` is read on initial mount and never cleared or updated on navigation.
  - Jumping from a team's linked raid (`TeamsPanel.tsx:347-358` → `PollPage.tsx:1190-1193`) switches to `raids`, but pressing browser Back exits the guild hub instead of returning to `teams`. Refreshing on `teams`, `organizer`, or `availability/best` jumps back to `raids`.
- **Impact:** Proposed **guild overview**, **team directory**, and **officer readiness** all depend on cross-linking (e.g., overview → team → raid; readiness issue → specific team/raid/organizer control) and bookmarkable/shareable officer views.
- **Direction:** Sync primary view and focus target to URL query/hash state (e.g., `?tab=teams&team=<id>`, `?tab=raids&raid=<owner>&night=<night>`, `?tab=organizer#discord`) using `pushState` for cross-section jumps so browser Back and reload behave predictably.

---

### P1 — High-Value Ergonomics, Accessibility & Scaling Fixes

#### P1.1 — Anchor jumps (`scrollIntoView`) land underneath the sticky `.tabs` bar on mobile
- **Areas:** Mobile, Navigation
- **Evidence:**
  - `src/app/styles.css:651-660`: `.tabs` is `position: sticky; top: 0` (`~3.7rem` tall) on viewports `<960px` (visible pinned mid-page in `e2e/shots/06l-raids-phone.png`, `12-organizer-phone.png`, `bot-connected-phone.png`).
  - `src/app/EventsPanel.tsx:147-148, 219` calls `scrollIntoView({ behavior: 'smooth', block: 'start' })` on `#raid-${owner}`, but `.raid-card` has no `scroll-margin-top` (unlike `.group-main` at `styles.css:884` which sets `scroll-margin-top: calc(3.7rem + 1px)`).
  - Additionally, `EventsPanel.tsx:148, 219`, `PollPage.tsx:1122, 1133, 1173`, `HeatGrid.tsx:247`, and `JoinForm.tsx:89, 97` hardcode `behavior: 'smooth'` without honoring `prefers-reduced-motion: reduce` (whereas `Tour.tsx:54` does).
- **Direction:** Apply `scroll-margin-top: calc(3.7rem + 0.75rem)` to jump targets (`.raid-card`, `.team`, `.org-section`) under `<960px`, and centralize a reduced-motion-aware scroll helper.

#### P1.2 — Touch targets below 44px outside `.raid-card`, including an immediate-mutation 21px button
- **Areas:** Mobile, Accessibility
- **Evidence:**
  - `src/app/TeamsPanel.tsx:407-426` & `src/app/styles.css:1322-1330`: `button.flex-swap` (`flex dps ⇄`, seen in `e2e/shots/06c-teams-phone.png`) has `padding: 0.02rem 0.38rem` (~21px tall) and immediately sends an `api.save` mutation changing a member's main spec on one tap.
  - `src/app/styles.css:114-126, 236-246`: `.topbar-discord-btn` (~30px), `.text-button` links in `Organizer.tsx:305-320` (`edit`, `unlock`, `remove` in `e2e/shots/12-organizer-phone.png`), `stand down` (`Organizer.tsx:466`), and `sign out` (`SignIn.tsx:118-133`) sit at ~26–30px height with tight spacing.
  - `src/app/styles.css:1273`: `.team-event-pill` only gets `min-height: 2.75rem` at `<=420px`, missing 428–430px phones (e.g., iPhone Plus / Pro Max).
  - `src/app/TeamsPanel.tsx:722-737`: In `TeamForm`, the checkbox `<label>` excludes `.person-meta`, limiting the tappable hit area to the name line only.
- **Direction:** Extend the `e2e/type.mjs` 44px mobile tap audit to all interactive controls across `topbar`, `tabs`, `teams`, `organizer`, and new surfaces (use `<=720px` or `pointer: coarse` consistently, not `<=420px`). Add confirmation or undo affordance (or move into `edit team`) for `flex-swap`.

#### P1.3 — Repeated row actions lack scoped accessible names, and color-only states lose meaning on desktop or without color
- **Areas:** Accessibility
- **Evidence:**
  - Repeated action labels without subject context:
    - `src/app/Organizer.tsx:314-320`: `unlock` and `remove` lack `aria-label` (though sibling `edit` has `aria-label="edit ${p.name}"`).
    - `src/app/Organizer.tsx:466-468`: `stand down` omits officer name.
    - `src/app/Signups.tsx:337-343`: `bench` / `seat` / `undo` omit player name.
    - `src/app/Alts.tsx:42-52` & `src/app/Absences.tsx:120-130`: `change` / `remove` omit alt name or date range.
  - Missing text/symbol redundancy:
    - `src/app/styles.css:1295-1297`: `.team-role-count.team-role-short { color: var(--lamp); }` is scoped inside `@media (max-width: 720px)`! On desktop (`e2e/shots/06d-teams-hierarchy-desk.png`), short role counts (`0/2`, `2/3`, `1/5`) render in plain `--ink` with no shortage indicator at all; on mobile (`06c-teams-phone.png`, `15c-teams-phone.png`) they rely on color alone.
    - `src/app/Signups.tsx:299-325`: Unlike `Groups.tsx:116-121` (which adds `.visually-hidden` class + role text), the main seated/standby roster relies solely on class text color to convey class unless `now.changed` is true.
    - `src/app/BestTimes.tsx:176, 308` (`data-none`) and `src/app/TeamsPanel.tsx:446` (`.team-clash`, missing `role="alert"` / warning prefix) rely on `--accent` color alone.
  - Missing polite live-region feedback for inline status confirmations (`useCopied` labels, `Organizer.tsx:74` `savedTitle`, `DiscordPanel.tsx:272` `posted`, `TeamsPanel.tsx:416` spec swap).

#### P1.4 — Teams & Organizer tabs do not scale to 30–40+ member guilds, and readiness signals are scattered across 3 tabs
- **Areas:** Navigation, Mobile, IA
- **Evidence:**
  - `src/app/TeamsPanel.tsx` (`e2e/shots/15c-teams-phone.png`, `06d-teams-hierarchy-desk.png`): All teams render fully expanded with 4 admin action buttons per card, no summary/directory index, no search/filter, and sub-groups duplicate every member already shown in their parent card. At 6–24 teams (`TEAM_LIMITS.teams = 24`), finding a team or comparing vacancies requires heavy scrolling.
  - `src/app/Organizer.tsx` + `src/app/DiscordPanel.tsx` (`e2e/shots/12-organizer-phone.png`, `bot-connected-phone.png`): Stacks 8 sections vertically (`Guild hub name`, `Availability chart`, `People`, `Officers`, `Discord`, `Sharing`, `Change days…`, `Delete`). The `People` list has no search/filter (`Organizer.tsx:153-167`), and `DiscordPanel` renders 2 `<select>` inputs per team/raid (`bot-connected-phone.png` shows 15 stacked `<select>` elements).
  - Readiness signals are split across 4 places: raid vacancies & unanswered (`EventsPanel` / `Signups`), team shortages & schedule clashes (`TeamsPanel`), unlinked Discord / no-times-yet / bot errors / closed state (`Organizer` / `DiscordPanel`), and levelling count (`PollPage.tsx:1050-1071`).
- **Privacy boundary gap (`docs/ideas.md:35-36`):** `docs/ideas.md` explicitly states *"Lists of who hasn't answered and attendance are for officers only. Nobody is ranked or shamed in public."* Today, `Signups.tsx:500-516` renders `not answered` member names to all viewers (not gated on `auth.admin`), and `People.tsx:72` displays `no times yet` publicly. New overview/readiness views must enforce this boundary cleanly rather than amplifying it.

---

### P2 — Medium Polish & Consistency Issues

- **Redundant mobile chrome above content:**
  - `src/app/PollPage.tsx:689-714` renders the sticky tab bar even when only 1 tab (`availability`) is available (`e2e/shots/04d-phone-signed-in-with-discord.png`).
  - `src/app/PollPage.tsx:740-744` renders an `edit your times` button directly beneath the `your times | everyone | best times` segmented switch (`e2e/shots/05-everyone-phone.png`, `15-quiet-people-phone.png`).
  - `rename` appears both inline beside `<h1>` (`PollPage.tsx:625-636`) and as the first section in `Organizer` (`Organizer.tsx:62-95`).
- **Multi-line `.segmented` wrap in `TeamForm`:** In `e2e/shots/06c-team-form-roles-phone.png`, `How big?` (`any size | 10 players | 20 players | 40 players`) wraps onto two lines inside its pill-shaped recessed track (`border-radius: 1.5rem`). `e2e/type.mjs:225` does not check `RaidSize`'s `.segmented` for wrapping.
- **Tight 2-column group gap at 390px:** In `e2e/shots/14-dense-raid-phone.png`, `.group-grid` at `380–560px` (`styles.css:1780-1788`, `column-gap: 0.3rem`) places `group 1`'s `totems · aura · priest` nearly touching `group 2`.
- **Dialog focus management:** `ZonePicker.tsx:102-124` does not close on focus-out when tabbing past the `<select>`; `Tour.tsx:44-47` does not return focus to a sensible control on close.
- **Async officer hydration jump:** `PollPage.tsx:265-281` promotes an officer via `api.organize` after initial render, causing the tab list (`raids`, `teams`, `organizer`) to expand dynamically after first paint.
- **Deprecated `.visually-hidden` clip rule:** `styles.css:67-69` uses `clip: rect(0 0 0 0)` without `clip-path: inset(50%)`.

---

## 3. Concrete Checks for Proposed Features

Every check below should be verified before shipping, with phone (`320, 360, 390`px) and desktop (`768, 1366`px) screenshots in `e2e/shots/` plus passing `e2e/type.mjs`.

### A. Proposed Guild Overview

**Goal:** Give members and officers a fast, calm landing snapshot of the guild (next raids, your status, active teams, key actions) without turning the hub into a cluttered dashboard or breaking the 320px tab budget.

1. **Navigation & Tab Budget Check**
   - [ ] Top-level `.tabs` remains `<= 4` visible tabs on mobile OR fits `320px` with `scrollWidth <= clientWidth` (no clipped letters like `14c-dense-raid-320.png`). If `overview` is added, evaluate merging/folding `availability` vs `raids` or shortening labels, and confirm single-tab hubs hide the tab bar.
   - [ ] URL state reflects the active view (`?tab=overview` or default `/e/<id>`) so switching from Overview → Raid / Team / Availability and pressing browser **Back** returns to Overview.
   - [ ] Every summary block on Overview links directly to its owning surface (e.g., next raid → `raids` with that raid opened; a team → `teams` focused on that team; "mark/update your hours" → `availability/mine`) — **do not duplicate full interactive forms or full rosters** inside Overview.
2. **Mobile & Visual Hierarchy Check**
   - [ ] At `390×844` (and `320×568`), a signed-in member sees the guild name, their own next action (sign up for the soonest raid, or add hours if unmarked), and at least one upcoming raid summary **above the fold** without scrolling past a 4-week calendar.
   - [ ] Strictly respects `AGENTS.md`: **no cards inside cards** (separate overview sections with `1px solid var(--line)` rules or open columns, not nested bordered boxes); uses `.button` only for actions, `.chip`/`.toggle` only for choices, `.text-button` for links/jumps.
   - [ ] Handles all lifecycle states gracefully without empty-box sprawl: brand-new hub (0 people, 0 raids, 0 teams), availability-only hub (no raids locked yet), active multi-team hub (30–40 members, 3+ raids), and signed-out visitor (clear single sign-in/join CTA).
   - [ ] No layout jump when officer status hydrates (`PollPage.tsx:265-281`); reserve or transition officer-only overview callouts cleanly.
3. **Accessibility & Privacy Check**
   - [ ] Strict public vs. officer boundary (`docs/ideas.md:35-36`): Overview for non-officers shows **aggregate** counts only (e.g., `8/10 signed up`, `needs 1 tank`) and **never** lists named "haven't answered", "no times yet", "not linked to Discord", or private dated absences.
   - [ ] Semantic heading hierarchy (`h1` guild title → `h2` overview sections → `h3` items), all jump targets `>= 44px` tall on touch screens, and no status encoded by color alone (pair `--lamp` / `--accent` with explicit text like `short 1 tank`, `called off`, `clash`).

---

### B. Proposed Team Directory

**Goal:** Make `teams` scannable and navigable for guilds with multiple teams, sub-groups (e.g., 40-man rolling up two 20-mans or four 10-mans), and 25–40+ members, while preserving honest role/spec visibility.

1. **Navigation & Scannability Check**
   - [ ] At the top of `teams`, provide a compact scannable directory/index (or collapsed-by-default team cards on mobile when `teams.length >= 3`, with the viewer's own team(s) highlighted and easy to open) showing each team's: name, size/fill (`6/10`), role counts (`2/2 T · 3/3 H · 1/5 D`), next scheduled raid link, and clash/shortage flag.
   - [ ] Selecting a team from the directory opens/focuses that team and syncs URL state (`?tab=teams&team=<id>`) with `scroll-margin-top` clearing the sticky `.tabs` bar on mobile.
   - [ ] Search / filter bar (when guild has multiple teams or `>=12` members) filters by member name, class/spec, role, or "unassigned" — using existing control families (`.segmented` / `.chip` + search input, no custom select chrome).
   - [ ] Parent/sub-group hierarchy (`team.parent`) avoids double-reading confusion: make clear which players are inherited via sub-groups vs direct members, and allow collapsing sub-groups or viewing parent roll-up without repeating 20–40 full rows twice on a phone.
2. **Mobile & Touch Ergonomics Check**
   - [ ] Admin card controls (`edit team`, `+ sub-group`, `find a time`, `delete team`) do not crowd the top of every mobile card (`e2e/shots/06c-teams-phone.png` currently burns ~100px per card on 4 controls). Keep secondary/destructive controls tucked inside an overflow/disclosure or inside the expanded team detail.
   - [ ] Every tappable element in the directory (`team` row/toggle, linked raid button, filter chips, `flex-swap`, `Not on a team yet` summary) is `>= 44px` tall at `320–720px`.
   - [ ] Replace single-tap unconfirmed `flex-swap` (`21px` button in `TeamsPanel.tsx:407-426`) with either a `>=44px` control with visible undo/status announcement or move spec-swapping into team edit mode so mobile scrolling cannot accidentally mutate a player's main spec.
   - [ ] Long team names (up to `TEAM_LIMITS.name = 40` chars) and long member/spec strings wrap cleanly at `320px` with zero broken words or sideways scroll (`e2e/type.mjs`).
3. **Accessibility & Visual Clarity Check**
   - [ ] Role shortages (`have < target`) are visually and programmatically indicated on **both mobile and desktop** (fixing the `@media (max-width: 720px)` bug in `styles.css:1297`), using text/icon + color (e.g., `0/2 · short 2` or warning badge + `sr-only` text), never color alone.
   - [ ] Schedule clash warnings (`teamClashes`) appear in the directory summary row (not buried at the bottom of a tall roster card) and include an explicit `Clash:` text prefix + accessible alert/status association.
   - [ ] Every icon-only or repeated action in the directory carries a team- or member-scoped `aria-label` (e.g., `Edit Thursday 10`, `Find a time for Ember`).
   - [ ] Member class and role remain readable without color (`ClassName` text present alongside class-colored icons).

---

### C. Proposed Officer Readiness

**Goal:** Give makers and Discord-authenticated officers one clear, actionable pre-raid & guild-health checklist (who/what needs attention before pull) instead of hunting across `raids`, `teams`, `availability`, and `organizer`.

1. **Access Control, Privacy & Placement Check**
   - [ ] **Strictly officer-only (`Boolean(membership.admin)`):** Never rendered, leaked in public copy, or exposed in public Overview/Teams views. Specifically gates named "no times yet", named "unanswered for next raid", named "Discord not linked", dated absences summary, and Discord bot errors (`docs/ideas.md:35-36`).
   - [ ] **No 5th top-level tab:** Surface Officer Readiness as the top summary inside the `organizer` tab (before the long settings/people/Discord sections) and/or as an admin-only compact banner on Overview linking straight into `organizer#readiness`.
   - [ ] Clearly distinguishes **Maker** vs **Officer** permissions (`maker` flag in `Organizer.tsx:30`): officers never see dead-end copy about picking officers or private admin links; makers see officer-setup status if `state.officers.length === 0`.
2. **Actionable Signal & Deep-Link Check**
   - [ ] Every readiness item pairs a concrete count/fact with a **direct 1-tap action** to resolve it (no read-only dead-end alerts):
     - **Upcoming raid gaps (next 7 days):** short tanks/healers/DPS, seated players still `levelling` (`level60 === false`), dated absences impacting a scheduled night, or unarranged 20/40-man `groups` → links directly to that raid card (`?tab=raids&raid=<owner>&night=<night>`).
     - **Response & roster hygiene:** team members with no chart hours (`quiet`), unassigned guild members, team schedule clashes → links to `organizer#people` (pre-filtered) or `teams` (`?tab=teams&team=<id>`).
     - **Discord & bot health:** bot disconnected, last `info.problem` error, count of raiders not yet linked to Discord, per-raid post/channel coverage → links to `organizer#discord`.
   - [ ] When everything is healthy, collapses to a calm one-line "ready" state (no noisy green dashboard badges or card grids).
   - [ ] Group the long `Organizer` tab into jumpable/collapsible sections (e.g., Readiness → People with search/filter → Teams/Discord → Settings) so officers on mobile don't scroll past 30+ members and 15 `<select>` dropdowns (`e2e/shots/bot-connected-phone.png`).
3. **Mobile & Accessibility Check**
   - [ ] All readiness rows, filter toggles, and jump links meet `>=44px` touch height at `320–720px` and stay legible at `>=14px` Fraunces with `>=4.5:1` contrast (checked by `e2e/type.mjs`).
   - [ ] Severity states (blocking: bot error / 0 tanks / clash vs. advisory: levelling / unlinked Discord / unanswered) use explicit text labels (`blocking` / `heads up` or concise phrasing like `short 1 tank`, `bot error`), never `--accent` / `--lamp` color alone.
   - [ ] Error states (e.g., `info.problem` from Discord API) use `role="alert"`; inline mutations (adding/unlocking/removing people, posting now, toggling closed) announce completion via an `aria-live="polite"` status region and carry person-scoped `aria-label`s on every action button.
   - [ ] Expanding/acting on a readiness item restores or moves keyboard focus intentionally and does not trap focus behind sticky `.tabs` on mobile (`scroll-margin-top` applied to all `#org-*` anchors).

---

## 4. Recommended `e2e/type.mjs` & Screenshot Gate Updates

Before merging Guild Overview, Team Directory, or Officer Readiness, extend `e2e/type.mjs` and `e2e/shots/` to close the blind spots found in this review:

1. **Expand the 44px mobile tap audit (`e2e/type.mjs:239-246`)** beyond `.raid-card` and `.people-list .toggle` to cover `.tabs button`, `.cal-entry`, `.teams :is(button, a, summary)`, `.organizer :is(button, a, summary, select, input:not([type=checkbox]))`, and the new overview/directory/readiness containers.
2. **Add a `.tabs` horizontal-overflow check** (`row.scrollWidth <= row.clientWidth + 1` at `320px`) alongside the existing `.wrapped` check (`e2e/type.mjs:225-228`), and include `RaidSize`'s `.segmented` in the single-line or intentional-wrap audit.
3. **Add keyboard & focus assertions** in `e2e/guild.mjs` / `e2e/run.mjs`: arrow-key switching on `.tabs` and `.avail-switch`, keyboard expand/collapse on raid cards and team directory rows, browser Back after cross-tab jump, and `scrollIntoView` visibility below sticky `.tabs` on mobile.
4. **Capture dense + edge screenshots** at `320px`, `390px`, and `1366px`:
   - Guild Overview: empty hub, active 30-person hub (member view vs. officer view, confirming no public shame lists).
   - Team Directory: 4+ teams with parent/sub-group hierarchy, role shortages, clashes, and filtered search state.
   - Officer Readiness: healthy state vs. populated warnings (short tank, levelling raider, bot error, unlinked members) on phone and desktop.
