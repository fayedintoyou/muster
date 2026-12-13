# Roster Selection Mode — Independent Technical & UX Review

Independent review of the current Muster codebase (`AGENTS.md`, `src/core/*`, `worker/*`, `src/app/*`, `e2e/*`) evaluating an **opt-in signup pool, private draft roster, explicit publish, and private outcome notices** workflow against **default automatic seating**.

**Triggering concern (from an officer):** In the current app, automatic overflow puts late signups immediately on public `standby`, which looks indistinguishable from an officer deliberately benching them—implying leader rejection when no leader has decided anything.

---

## 1. Executive Summary & Mode Comparison

### Recommendation

1. **Keep default automatic seating (`auto`) as the default** for all existing and newly created raids/teams/events. It requires zero officer intervention, matches `docs/ideas.md` ("team first, then guild first-come, auto-fills"), and works well for casual, open, or under-subscribed nights.
2. **Add an opt-in officer-selection mode (`selection: 'pool'`)** at the team, raid, or event level for oversubscribed runs where officers want to collect availability first, compose a balanced roster privately, publish once, and notify people gently in private.
3. **Ship two immediate hygiene fixes to default `auto` mode regardless of whether selection mode lands first:**
   - Stop leaking `event.moves` (`'seat' | 'bench'`) in the public `GET /api/polls/:id` JSON payload (`worker/poll-object.ts:232-240, 297`).
   - Distinguish neutral auto-overflow wording from an officer's bench decision, and notify players who are silently displaced when an officer hand-seats someone else via `moveSignup` (`worker/poll-object.ts:926-949, 1768-1778`).

### Comparison: Default Automatic Seating vs. Opt-In Selection Mode

| Dimension | Default Automatic Seating (`auto`) | Opt-In Selection Mode (`pool` → `draft` → `published`) |
|---|---|---|
| **When someone signs up `in`/`late`** | Immediately seated or placed on `standby` by `roster()` (`src/core/signup.ts:213-275`) and Kuhn's matching (`src/core/seating.ts:51-106`). | Added to a neutral **signup pool** (`N signed up · M seats`). Nobody is seated or on standby until an officer publishes. |
| **Signal to the 11th player** | Immediately sees `in · standby` on web and `🪑 Standby` on the Discord card—same bucket and label as an officer `bench` (`signup.ts:267`). | Sees `in · signed up (roster pending)`. No race to click first; no implied rejection. |
| **Officer roster editing** | Every `moveSignup` click writes `s:<key>.moves`, edits the public Discord card in ~1.5s, and fires an immediate DM (`poll-object.ts:944-947`). | Edits live in an isolated, officer-only **private draft** (`d:<key>`). Zero Discord edits and zero DMs while experimenting. |
| **Role stability for flex players** | `seat()` can silently reassign a flex player's role (e.g., Warrior tank → dps) when another tank signs up (`seating.ts:65-83`). | Draft and published rosters pin explicit `(personId, role)` pairs; new signups never reshuffle published roles. |
| **Outcome communication** | Only `moveSignup` (`seat` / `bench`) triggers a DM (`tellMoved`); auto-seated, auto-standby, and silently displaced players get no notice. | Explicit **Publish** triggers durable, idempotent, delta-only private outcome notices (DM + private in-app banner for unlinked/DM-blocked players). |
| **Officer workload** | Zero for routine nights. | Requires an explicit publish step before pull (needs a clear unpublished-roster reminder for officers so a night isn't forgotten). |
| **Best fit** | Under-subscribed runs, open guild nights, fixed 10-man teams with rare overflow. | Oversubscribed progression raids, rotating benches, mixed guild/alt nights where fairness and comp matter more than click speed. |

### Taste Calls for Faye (`AGENTS.md:14`)

- **Post-publish visibility of non-seated players:** After publish, should non-seated signups appear on the public Discord card & web page under a neutral label (e.g., `Reserve` / `Available`), or remain **private** (public card shows only the seated lineup; reserve players see their own status privately in DM + on muster, and officers see the full reserve list)? See §4.5 for privacy trade-offs.
- **Who receives DMs on publish:** Every `in`/`late` signup (both seated and reserve), only reserves, or configurable via a checkbox on the publish confirmation step?
- **Auto-mode standby wording:** Should `auto` mode keep the word `standby` or distinguish overflow from benching (e.g., `waiting (10/10 full)` vs `standby`)?
- **Per-night override vs. raid-level setting:** Should an officer be able to flip a single weekly night into `pool` mode (e.g., holiday/progression week) without changing the team's default for future weeks?

---

## 2. Current-Code Audit: Where the Concern & Structural Gaps Live

Inspecting the current codebase reveals five concrete mechanisms that cause the problem today or would break a naive draft implementation:

1. **Conflated `standby` bucket (`src/core/signup.ts:267`):**
   - `standby: [...seating.extra, ...benched]` merges automatic overflow (`seating.extra`) and manual officer benches (`moves[id] === 'bench'`) into one array.
   - `src/core/card.ts:239-244` renders that single array publicly as `🪑 Standby N`.
   - `src/app/Signups.tsx:582-593` renders it publicly as `standby`; `src/core/readiness.ts:83-99` reports `in · standby` identically whether the player arrived 11th or was benched.
2. **Public JSON leaks `event.moves` (`worker/poll-object.ts:232-240, 288-303`):**
   - `GET /api/polls/:id` (`PollObject.read()` → `state()`) is unauthenticated and returns raw `EventSignups` including `moves: Record<string, 'seat' | 'bench'>`.
   - Even though `src/app/Signups.tsx:431` hides the `benched` badge from non-officers, any viewer inspecting the network response can see `"moves": { "<id>": "bench" }`.
3. **Unbatched public edits and premature DMs on `moveSignup` (`worker/poll-object.ts:926-949, 1768-1778`):**
   - Every single `seat`/`bench` click immediately bumps public `version`, schedules a Discord card edit (`this.touch([key])` in 1.5s), and enqueues a DM (`this.tellMoved`).
   - `tellMoved` only notifies the moved `personId`—if seating Player A from standby causes `seat()` to push Player B out to `seating.extra`, Player B receives **no DM at all** and only discovers they were dropped if they re-check the card.
   - `move === null` (`undo bench` / `undo seat`) sends no notice even if it moves the player between seated and standby.
4. **Ten+ consumers assume `roster()` always produces immediate seats:**
   - `src/core/card.ts:218`, `src/core/teamview.ts:225`, `src/app/Signups.tsx:33` (`useRoster` / `rosterOf`, feeding `RaidCard`, `EventPanel`, `NextRaid`, `Agenda`), `src/core/readiness.ts`, `src/core/fillPool.ts`, `worker/poll-object.ts:255` (`nightGroups`), and `worker/poll-object.ts:1702` (`alarm()` nudges).
   - Any selection mode that bypasses `src/core/signup.ts` (`roster()`) will leave `TeamsPanel`, `NextRaid`, `Agenda`, `Groups`, and Discord cards disagreeing with each other.
5. **Fragile DM outbox (`worker/poll-object.ts:1749-1751` & `worker/discord-api.ts:56-59`):**
   - `alarm()` deletes `bot-outbox` *before* iterating and sending DMs, swallows all errors with `.catch(() => undefined)`, and calls `POST users/@me/channels` + `POST channels/{id}/messages` (2 subrequests per user, uncached) sequentially. That is survivable for a single `tellMoved` DM, but unsafe for 10–40 bulk outcome DMs on publish.

---

## 3. Concrete Design

### 3.1 Opt-In Configuration (Backward-Compatible, No Slot-Key Changes)

Per `AGENTS.md:5-6`, slot keys (`w2/1260`, `2026-12-01/1470`) and night keys (`YYYY-MM-DD` in `poll.tz`) remain untouched. All new fields are optional so existing stored objects stay valid with zero migrations.

```ts
// src/core/signup.ts
export type SelectionMode = 'auto' | 'pool';
```

- **Where the default lives:**
  - `Team.selection?: SelectionMode` (`src/core/team.ts`) — omitted defaults to `'auto'`.
  - `Raid.selection?: SelectionMode` (`src/core/raid.ts`) — for the poll's own raid; omitted defaults to `'auto'`.
  - `OneOff.selection?: SelectionMode` (`src/core/event.ts`) — for events. If omitted on a team-linked event, inherit from linked team(s) using the same pattern as `OneOff.closed` (`src/core/event.ts:33, 167`): if any linked team is `'pool'`, default `'pool'` (safe/conservative—prevents accidental auto-standby on a joint run involving a pool-mode team), overridable explicitly on the event.
  - `Seats.selection?: SelectionMode` (`src/core/signup.ts:197`) — threaded through `raidsOf()` (`src/core/event.ts:149-182`) so every consumer sees one resolved default.
- **Per-night snapshot (`EventSignups`):**
  - Pin the effective mode on a night's `EventSignups` once selection activity begins (or when published) so changing a team's setting later affects *future unpublished* nights without scrambling an already-published night.

### 3.2 Storage & Data Model (Strict Public vs. Private Split)

Never store draft selections in `s:<event>` or `PollState`. Mirror the existing `absences` isolation pattern (`worker/poll-object.ts:88-89, 951-968`).

#### A. Public night record (`s:<owner>/<night>` — sanitized before returning in `state()`)

```ts
export interface PublishedSeat {
  id: string;
  /** Pinned role ('tank' | 'healer' | 'dps' | ''); never reshuffled by later signups. */
  role: string;
}

export interface PublishedRoster {
  /** Monotonic publish counter (1, 2, 3…), used as idempotency key for notices. */
  seq: number;
  at: number;
  /** Officer personId, or 'maker' if published via maker admin link. */
  by: string;
  /** Explicit seated assignments in officer-chosen roles. */
  seated: PublishedSeat[];
  /**
   * Explicit non-seated signups at publish time (reserves).
   * Stored on server for delta computation and personal/officer reads;
   * omitted from public PollState JSON if Faye chooses private post-publish reserves.
   */
  reserve: string[];
  /** Whether non-seated reserves are shown publicly on web/Discord (if configurable) or kept private. */
  publicReserve?: boolean;
}

export interface EventSignups {
  people: Record<string, Signup>;
  /** Used in 'auto' mode only; MUST be stripped from public PollState JSON! */
  moves: Record<string, Move>;
  /** Explicit mode pinned for this night when different from/frozen against raid default. */
  mode?: SelectionMode;
  /** Present once published in 'pool' mode. */
  published?: PublishedRoster;
}
```

> **Public projection rule:** `PollObject.state()` (`worker/poll-object.ts:288-303`) must return a sanitized `PublicEventSignups`:
> - Strip `moves` completely from `state()` (officers receive `moves` via the officer-gated endpoint or only when authenticated—see §4.1).
> - Never include draft state (`d:*`) in `state()`.
> - If post-publish reserves are private, strip `published.reserve` from `state()` and serve each signed-in player only their own outcome via an auth-gated endpoint (`GET /api/polls/:id/outcomes`, same auth model as `/absences`).

#### B. Private officer draft record (`d:<owner>/<night>` — officer-only KV prefix)

```ts
export interface RosterDraft {
  /** Optimistic concurrency counter, bumped on every draft save/publish/clear. */
  version: number;
  updatedAt: number;
  updatedBy: string; // officer personId or 'maker'
  /** Explicit seated picks with pinned role. */
  seated: PublishedSeat[];
  /** Optional explicit ordering/notes for reserve players (never sent to players). */
  reserve: string[];
  /** Private draft party groups; copied to `g:<owner>/<night>` ONLY on publish. */
  groups?: Groups;
}
```

#### C. Durable private outcome notice queue (`n:<owner>/<night>/<seq>` — internal KV prefix)

Replaces fire-and-forget `bot-outbox` for publish notices:

```ts
export type NoticeOutcome = 'seated' | 'role_changed' | 'reserve';
export type DeliveryState = 'pending' | 'sent' | 'blocked' | 'unlinked' | 'failed';

export interface NoticeEntry {
  personId: string;
  discordId?: string;
  outcome: NoticeOutcome;
  role?: string; // for 'seated' / 'role_changed'
  state: DeliveryState;
  attempts: number;
  lastError?: string;
  updatedAt: number;
}

export interface PublishNoticeBatch {
  owner: string;
  night: string;
  seq: number;
  createdAt: number;
  entries: Record<string, NoticeEntry>;
}
```

Also cache per-user DM channel IDs (`dm:<discordUserId>` → `channelId`) in DO storage (cleared on 404/403) to cut DM API calls in half (1 call instead of 2 per recipient).

### 3.3 Core Pure State Machine (`src/core/signup.ts` & `src/core/readiness.ts`)

Keep all roster projection pure in `src/core/` (`AGENTS.md:3-4`):

1. **Extend `Roster` and `Place`:**
   - `Roster` gains:
     - `stage: 'auto' | 'collecting' | 'published'`
     - `pool: string[]` — in `collecting` stage, all `in`/`late` signups (sorted by `at` or team-first for display; neutral—none are seated or standby).
     - `latePool: string[]` — in `published` stage, players who signed up `in`/`late` *after* `published` (or weren't in `published.seated` / `published.reserve`), so they read neutrally as "signed up after roster posted · waiting for an opening" instead of "benched".
     - `mismatched: { id: string; seatedRole: string; playingRoles: string[] }[]` — published seated players whose current `playing()` specs/alt no longer match their published role (surfaced to officers, never silently ejected).
   - `Place` (`src/core/readiness.ts:81`) expands to:
     ```ts
     export type Place =
       | { kind: 'seated'; role: string }
       | { kind: 'standby'; reason?: 'overflow' | 'reserve' | 'late' }
       | { kind: 'pool' }
       | { kind: 'none' };
     ```
   - `standing()` (`src/core/readiness.ts:94-100`):
     - `pool` → `{ answer: 'in', seat: 'signed up · roster pending' }` (never `standby`).
     - `seated` → `{ answer: 'in', seat: 'seated as healer' }`.
     - `standby` with `reason: 'reserve'` → `{ answer: 'in', seat: 'reserve · on call' }` (or `standby · not on tonight's lineup`, finalized per Faye's tone).
     - `standby` with `reason: 'late'` → `{ answer: 'in', seat: 'signed up after publish' }`.
2. **`roster()` behavior by stage:**
   - **`stage: 'auto'`:** Identical to today.
   - **`stage: 'collecting'` (`selection === 'pool'` and no `event.published`):**
     - `seating.seated = []`, `standby = []`, `pool = coming`.
     - `tentative`, `out`, `away`, `unanswered` behave exactly as today.
   - **`stage: 'published'` (`event.published` exists):**
     - `seating.seated` = `published.seated` filtered to people who still exist in `byId` AND whose current signup is still `in` or `late` (a published player who later clicks `out`, `tentative`, or clears their signup drops out of `seating.seated` cleanly—**never** auto-promoting anyone else!).
     - `seating.filled` computed from those active seated entries against `want`.
     - `standby` = active `in`/`late` players in `published.reserve` (in order); `latePool` = active `in`/`late` players in neither `published.seated` nor `published.reserve`.
     - `mismatched` = active seated players where `s.role && !now.roles.includes(s.role)`.
3. **Pure helper `diffPublish(prev: PublishedRoster | undefined, next: PublishedRoster, activeComing: ReadonlySet<string>)`:**
   - Computes exact delta notices:
     - First publish (`prev === undefined`):
       - Everyone in `next.seated` → `'seated'` (with `role`).
       - Everyone in `next.reserve` (who is still `in`/`late`) → `'reserve'`.
     - Re-publish (`prev !== undefined`):
       - Newly seated (was not in `prev.seated`) → `'seated'`.
       - Still seated, but `role` changed → `'role_changed'`.
       - Was in `prev.seated` and now in `next.reserve` (and still `in`/`late`) → `'reserve'`.
       - Unchanged seated (same role) or unchanged reserve → **no notice** (prevents spam on minor edits).
       - Note: Someone who signed up *late* (not in `prev.seated` or `prev.reserve`) and is explicitly placed in `next.reserve` on re-publish → `'reserve'` (first time they receive an outcome).

### 3.4 Worker API Surface & Concurrency Contract

All draft/publish endpoints require `adminOk(auth.admin)` (`worker/poll-object.ts:319-327`) and follow the DO no-`await`-between-read-and-write rule (`AGENTS.md:8-9`):

| Endpoint | Auth | Purpose & Contract |
|---|---|---|
| `GET /api/polls/:id/drafts` | `adminOk` (403 otherwise) | Returns `{ drafts: Record<eventKey, RosterDraft>, moves: Record<eventKey, Record<string, Move>>, notices: Record<eventKey, PublishNoticeSummary>, draftVersion: number }` for active nights (`night >= yesterday`). Supports `?since=<draftVersion>` → `204` to avoid polling churn. |
| `PUT /api/polls/:id/drafts/:owner/:night` | `adminOk` | Saves `seated`, `reserve`, optional `groups`, requiring `expectedVersion` (returns `409 Conflict` with latest draft if another officer edited concurrently). Validates every `seated` id is currently `in`/`late`, eligible (not `shutOut`), and plays the chosen `role`. **Does NOT call `this.bump()` or `this.touch()`.** |
| `POST /api/polls/:id/drafts/:owner/:night/suggest` | `adminOk` | Optional server-side or pure client-side prefill using `seat()` over current `in`/`late` pool (prefer pure client-side `src/core/seating.ts` so "suggest" is a local preview until saved!). |
| `POST /api/polls/:id/drafts/:owner/:night/publish` | `adminOk` | Requires `expectedVersion` (409 on stale draft). Inside one synchronous DO turn: re-validates all `draft.seated` against live `s:<key>.people` + `byId` + `playing()` roles; writes `event.published` (`seq + 1`), copies `draft.groups` to `g:<key>` if present, writes `n:<key>/<seq>` notice batch for `diffPublish()`, calls `this.bump()`, `this.touch([key])`, and `this.wake(Date.now())`. Returns `{ state, draft, notices }`. |
| `POST /api/polls/:id/drafts/:owner/:night/retry-notices` | `adminOk` | Re-queues `'failed'` (not `'blocked'`/`'unlinked'`) entries in the latest `n:<key>/<seq>` and wakes alarm. |
| `GET /api/polls/:id/outcomes` | `token` or `adminOk` | Needed if post-publish reserves are private: returns the caller's own published outcome per night (or all outcomes for `adminOk`), mirroring `/api/polls/:id/absences`. |

**Guard on legacy `moveSignup` (`PUT /api/polls/:id/moves/:owner/:night/:person`):**
- If the night's effective mode is `'pool'`, `moveSignup()` **must return `409 Conflict`** ("This raid uses a draft roster. Edit and publish the draft instead.") so stale tabs or API callers cannot bypass the private draft and emit premature public updates or DMs.

### 3.5 UI & UX Flow (Following `AGENTS.md` Grammar)

- **Opt-in toggle (`TeamsPanel.tsx` `TeamForm` & `EventsPanel.tsx` `EventForm`):**
  - Inside "Who can sign up?" or a sibling `<fieldset className="field">` titled `How are seats filled?` using `.segmented` (`role="radiogroup"`, roving `tabIndex` + `moveChoice`):
    - `automatic` (default) — *"Seats fill team-first, then sign-up order."*
    - `officer picks` — *"Everyone joins a signup pool. Officers build a private draft and publish the roster."*
  - Fits `AGENTS.md:21-24`: choices use `.segmented`, never `.button`.
- **Player view — before publish (`stage: 'collecting'`):**
  - `NextRaid` (`EventsPanel.tsx:851-932`): status pill reads `in · signed up (roster pending)` in neutral `--ink`/`--muted` (never `--moon` standby). Footer reads `14 signed up · 10 seats` (no `needs X` pressure if over/under).
  - `RaidCard` (`EventsPanel.tsx:458-467`): summary reads `Thu Dec 17, 8–11pm · 14 signed up (10 seats) · roster pending`.
  - `EventPanel` (`Signups.tsx`): displays the neutral **Signed up (14)** pool grouped by role/class (without `/want` cut lines) + `maybe` + `out`. No `standby` section, no `Groups` section.
- **Officer view — private draft (`Signups.tsx`):**
  - Uses the existing `.event-split` rule-separated column (`AGENTS.md:25`, no cards inside cards) or an inline draft mode inside `.event-lineup`:
    - Clear private banner: `Private draft · only officers can see this` (text label + subtle rule, never color alone).
    - Buttons: `.text-button` `fill from usual order` (runs `seat()` locally into draft), per-person role-aware seat/reserve toggles (`>=44px` tall on mobile, person-scoped `aria-label` like `draft Brannoc as healer`), and `Groups` editor writing to `draft.groups` (labeled `draft groups · published with roster`).
    - Primary action button (`.button.small.primary`): **`publish roster`** (or **`publish changes`** when `draft` differs from `event.published`).
    - Clicking **`publish roster`** opens an inline confirmation strip (no nested card) summarizing:
      - `10 seated (2 tank, 3 healer, 5 dps) · 4 reserve`
      - Any officer warnings (`short 1 healer`, `2 levelling`, `1 has an overlapping raid`, `1 away on dated absence`)
      - Notice summary: `Will message 12 people privately on Discord (2 not linked to Discord will see it on muster).` (On re-publish: `Will message 2 people whose spot changed.`)
      - Confirm (`.button.small.primary`) / Cancel (`.text-button`).
- **Player view — after publish (`stage: 'published'`):**
  - `NextRaid` & `Agenda`: shows exact published standing (`in · seated as healer` vs `in · reserve · on call` vs `in · signed up after publish`).
  - Unlinked or DM-blocked players see a quiet, non-alarming personal outcome line right inside `NextRaid` and at the top of the opened `EventPanel` (`"Roster published Thu 5:10pm — you’re seated as healer"` or `"Roster published Thu 5:10pm — you’re on reserve for this night; officers will reach out if a spot opens."`).
- **Officer view — post-publish delivery status:**
  - Compact officer-only status line under the published roster: `Notices: 11 sent · 1 DM blocked (Kestrel) · 2 not linked (Dee, Fay)` with a `.text-button` `retry failed` if any transient `failed` entries exist. Never visible to non-officers.

---

## 4. Privacy & Security Review

### 4.1 Existing Privacy Bugs Discovered in Current Code (Fix Alongside or Before)

| # | Location | Current Leak | Required Fix |
|---|---|---|---|
| **P1** | `worker/poll-object.ts:232-240, 297` | `GET /api/polls/:id` sends raw `EventSignups.moves` (`'bench'`/`'seat'`) to **every anonymous viewer**. `Signups.tsx:431` only hides it in the DOM. | Strip `moves` in `PollObject.state()` (return `{ people, mode, published }` publicly); send `moves` only in the `adminOk`-gated `/drafts` (or `/officer-state`) endpoint. |
| **P2** | `src/app/Signups.tsx:631-647` | Renders named `not answered` people with `(usually free)` to all viewers, contradicting `docs/ideas.md:35-36` ("Lists of who hasn't answered and attendance are for officers only"). | Gate named unanswered lists on `auth.admin`; show non-officers at most the aggregate count (matching `card.ts:261`). |

### 4.2 Private Draft Isolation Guarantees

1. **Zero leakage in public endpoints:** `GET /api/polls/:id` (`PollObject.read`), `GET /e/:id` (`pollPage` / `summary()` / `describePoll()`), and `raidCard()` MUST NEVER read `d:*` or `n:*`.
2. **Draft groups (`g:` leak prevention):** Today `groups` (`g:<owner>/<night>`) is returned publicly in `state()` (`poll-object.ts:298`) and rendered whenever `placedCount > 0` (`Signups.tsx:651`). While a `pool` night is unpublished (or while an officer drafts post-publish changes), group edits MUST be saved inside `d:<owner>/<night>.groups`, **never** written to `g:<owner>/<night>` until publish. Otherwise arranging groups before publish reveals who is being seated!
3. **No version-bump side-channel:** Polling clients call `GET /api/polls/:id?since=<version>` every 15 seconds (`PollPage.tsx:49, 187`). Draft saves MUST increment an isolated `draft-version` key, NOT public `version`, and MUST NOT call `this.touch()`. Non-officers see zero network activity while officers iterate on a draft.
4. **Officer authorization & instant revocation:**
   - Every draft read/write/publish/retry call must check `await this.adminOk(admin)` (`poll-object.ts:319-327`).
   - Standing down an officer (`setOfficer(..., false)`) deletes their `officer-tokens`, and unlinking Discord (`save(..., { discord: null })`) makes `adminOk()` return `false` immediately.
   - On the client, `useDrafts()` MUST clear its in-memory React state the instant `!membership.admin` (mirroring `useAbsences` at `src/app/Absences.tsx:22-25`), and never persist draft payloads to `localStorage`/`sessionStorage`.
   - Also fix stale copy in `poll-object.ts:726, 760, 870` ("Only whoever made the poll…") if touching nearby errors—officers are authorized too.
5. **Post-publish reserve visibility (explicit privacy decision for Faye):**
   - **Option A — Private reserves (strongest alignment with the concern):** Public Discord card and public web roster display **Seated** by role, **Maybe**, and **Out** (plus a count like `4 on reserve` without naming them, or omitting reserve names entirely). Each reserve player learns their status via private DM + their personal authenticated banner on muster (`GET /api/polls/:id/outcomes`). Officers see the full named reserve list.
     - *Pros:* Completely eliminates public "you didn't make the cut" boards; matches private outcome notices literally.
     - *Cons:* Players on reserve can't see how deep the bench is or who else is waiting; requires players who don't use Discord to sign in on muster to see their own reserve status.
   - **Option B — Public neutral reserve list:** Public card and web page show **Seated** by role plus **Reserve (4)** with names (no distinction between bench and overflow, no ranking order exposed).
     - *Pros:* Familiar to Raid-Helper guilds; transparent about who is available to sub if someone drops.
     - *Cons:* Even with a gentle private DM, anyone reading `#raids` still sees who wasn't picked for the 10/20/40.
   - **Recommendation:** Default to **Option A (private reserves)** for `pool` mode (or make it the core behavior of `pool` mode), because publicizing the rejected list undercuts the value of private outcome notices. Confirm with Faye before implementation.
6. **DM privacy & copy hygiene:**
   - Never mention *who else* was seated or benched in a private outcome DM.
   - Never mention officer names ("Rowan put you on reserve")—use guild/raid voice (`"You’re on reserve for Ember Hall · Thu Dec 17. Thanks for signing up—we’ll message you right away if a spot opens."`).
   - Always pass `allowed_mentions: { parse: [] }` on DMs (`poll-object.ts:1710, 1751`).

---

## 5. Interaction with Existing Discord Flows

### 5.1 Raid Card (`src/core/card.ts`)

- **Pre-publish (`stage: 'collecting'`):**
  - Replace the `Tanks X/Y`, `Healers X/Y`, `DPS X/Y` + `🪑 Standby` fields with neutral **signup pool** fields.
  - **40-man embed field limit risk (`card.ts:156-165`):** `list()` truncates any single embed field at 980 characters (`…and N more`). A single flat `Signed up (55)` field would cut off ~20 raiders on a 40-man signup pool! Instead, group the pre-publish pool by playable role (or primary role, each person once, e.g., `🛡️ Tanks · 6`, `💚 Healers · 14`, `⚔️ DPS · 35`, with **no `/want` denominator** so it reads as a pool, not filled/overflow). Keep `❓ Maybe` and `❌ Out` unchanged.
  - Footer: `${poolCount} signed up · ${size} seats · roster not posted yet · tap below, or answer on muster` (plus `· N yet to answer` count if desired).
  - Embed accent color: keep `LAMP` (`0xf2c46d`) while open; optionally distinguish published state in footer (`Roster posted · 10 of 10 seated`).
- **Post-publish (`stage: 'published'`):**
  - Shows published `Tanks X/Y`, `Healers X/Y`, `DPS X/Y` from `r.seating.seated`.
  - Under Option A (private reserves), omit `🪑 Standby` from the public embed and show late post-publish signups only as a neutral count in the footer (`· 2 signed up after publish`) or neutral `Available` field per Faye's choice.
  - Buttons remain identical (`in`, `late`, `maybe`, `out`, `muster`, `role / spec`, `on my alt`, `add note`)—zero change to `custom_id` format (`card.ts:82-92`), so existing posted cards stay compatible!

### 5.2 Button Presses, Modals & Walk-Up Onboarding (`worker/poll-object.ts:1321-1562`)

- **Copy audit in `press()` (`poll-object.ts:1419-1422`):**
  - Currently returns `"Got it: 30 minutes late. See you there."` and `"Got it: you’re in on your main, shadow priest."`
  - In `pool` mode before publish, `"See you there."` falsely promises a seat! Update to mode-aware copy:
    - Collecting: `"Got it: signed up (30 minutes late) for the pool. Officers will message you once the roster is posted."`
    - Published + already seated: `"Got it: 30 minutes late. You’re still seated as healer."`
    - Published + new late signup: `"Got it: added you as available (30 minutes late). The roster is already posted—officers will reach out if a seat opens."`
- **Synchronous `UPDATE` (`{ card }`) on `in` / `tentative` / `out` (`poll-object.ts:1411-1414`):**
  - When a **published seated** player taps `out` or `tentative`, returning `{ card }` updates the public card immediately (now showing `9 of 10 seated`), **without** auto-promoting anyone. Consider queuing a quiet officer alert or surfacing the vacancy immediately in `CouldFill` / readiness chips on the web.
  - When a **published seated** player uses `role / spec` or `on my alt` (`press: spec* | alt* | main | usual`) and switches to a character/spec that can no longer play their published role, warn them ephemerally (`"Saved: shadow priest. Heads up—you were seated as healer; let an officer know so they can adjust the roster."`) rather than silently removing them or hiding the mismatch!
- **Walk-up `onboard()` (`poll-object.ts:1458-1562`):**
  - Works seamlessly with `pool` mode: linking/creating the person signs them into the pool (if collecting) or `latePool` (if already published). Make the confirmation line (`1491`) mode-aware too.

### 5.3 Existing Alarms, Reminders, Nudges & Notices (`worker/poll-object.ts:1564-1778`)

| Existing Bot Feature | Current Behavior | Required Behavior in `pool` Mode |
|---|---|---|
| **Auto-post at lead time** (`1646-1672`) | Posts card `lead` days before, pinging role/members. | Same! Posts the collecting-pool card. |
| **Pre-raid reminder (`remind`)** (`1691-1697`) | Calls `comingUsers()` (`in`, `late`, AND `tentative`—line 1569!), pings them in `#raids` saying "**Raid** starts `<t:s:R>`". | **Split `comingUsers()`:** Once `published`, `remind` must ping **only active `published.seated` users**—never reserves or `tentative` players (pinging reserves in `#raids` saying "starts in 1h" is confusing and stressful). If the night is still **unpublished** when `remind` fires, do NOT pretend everyone is seated; either remind with `"Roster still pending"` or skip public ping and DM officers once (see §7). |
| **Unanswered nudge (`nudge`)** (`1698-1717`) | DMs `list.unanswered` `nudge` hours before start. | Works cleanly during `collecting` stage! Once `published` and full (`short` empty), **suppress automatic unanswered nudges**—nudging people to sign up for a full, already-published raid wastes everyone's time and creates awkward late signups. |
| **Called off / Moved / Taken down** (`1677-1684, 1737-1743`) | Uses `comingUsers()` to notify everyone who signed up. | Keep notifying **all** `in`, `late`, and `tentative` signups (both seated and reserve) so reserves know they don't need to hold their evening open—and **cancel any pending unpublished/unsent outcome DMs** in `n:<key>/*`! |
| **`/muster event` slash command** (`worker/bot.ts:156-182`, `scripts/discord-setup.mjs`) | Creates one-off/weekly event with `name`, `date`, `time`, `length`, `size`, `repeat`, `team`, `note`. | Inherits `selection` from named `team`(s) automatically; optionally add a `selection` choice (`auto` / `pool`) later, which requires re-running `scripts/discord-setup.mjs`. No command schema change needed for v1 if team inheritance + web toggle suffice. |

### 5.4 Scaling & Reliability of Bulk Private Outcome DMs (`alarm()` & `discord-api.ts`)

Publishing a 40-man raid with 15 reserves = **55 private outcome DMs**. Under current `worker/poll-object.ts:1749-1751` and `worker/discord-api.ts:56-59`, this will break:

- **Subrequest limit:** Uncached `discord.dm()` makes 2 HTTP requests per user (`POST users/@me/channels` + `POST channels/{id}/messages`) = **110 subrequests** for 55 players, blowing past Cloudflare Workers' 50-subrequest limit on standard plans (and risking timeouts on paid plans when 429 retries sleep 1–5s each).
- **Alarm starvation:** Running 55 sequential DMs before updating cards or setting the next alarm stalls other raids in the same hub.
- **Concrete redesign for `alarm()`:**
  1. **Card edits and urgent notices first** (keep public raid cards responsive).
  2. **DM channel cache:** Store `dm:<discordUserId>` → `dmChannelId` in DO KV; reuse it so steady-state delivery is **1 subrequest per user**. On `404` / `10003` (Unknown Channel), evict and recreate once.
  3. **Chunked drain with per-entry persistence:** Process at most **10 pending notices per alarm invocation** (well under subrequest and CPU/wall-clock limits). Update each entry's `state` in `n:<key>/<seq>` immediately after its `await discord.dm(...)` completes (re-reading the batch synchronously before writing so concurrent publishes aren't clobbered!). If more `pending` entries remain, schedule `next = Math.min(next, Date.now() + 2000)` to drain the next chunk cleanly.
  4. **Classify Discord errors accurately (`worker/discord-api.ts:39-42`):** Preserve Discord's JSON error `code` on `DiscordError` (today `discord-api.ts:40-41` only parses `detail.message`, dropping `detail.code`!).
     - `status === 403 && code === 50007` ("Cannot send messages to this user") → mark `state: 'blocked'` permanently (do not retry; surface to officer).
     - `status === 429` → mark `pending`, record `retryAfter`, pause the rest of the chunk until `now + retryAfter`.
     - `5xx` / network error → increment `attempts`; retry with backoff up to 3 attempts, then mark `state: 'failed'` (officer can click `retry failed`).
  5. **Idempotency across alarm replays:** Because Cloudflare Durable Object alarms provide at-least-once delivery (`poll-object.ts:1586`), check `entry.state === 'pending'` right before sending and mark `'sent'` right after. Also abort sending if the night was since called off, deleted, moved past start, or superseded by a newer `published.seq`!

### 5.5 Interaction with `docs/ux/officers.md` Proposals (`CouldFill` & Future Offers)

- `CouldFill` (`src/app/Signups.tsx:57-125`) and `fillPool` (`src/core/fillPool.ts`) currently offer a 1-tap `seat` button on standby candidates that calls `api.move(..., 'seat')` (`Signups.tsx:476`).
- In `pool` mode:
  - **Before publish (`collecting`):** `CouldFill` should be hidden or read-only against the *draft* shortages (not against empty `r.seating`, which would falsely claim all 10 seats are short!).
  - **After publish (`published`):** `CouldFill` works against real post-publish vacancies (e.g., a seated healer dropped out), **but** its `seat` button must add that candidate to the **private draft** (with an option to publish immediately or batch) rather than calling legacy `moveSignup()`!

---

## 6. Code Risks & Mitigations

| Risk | Concrete Code Location | Impact | Mitigation |
|---|---|---|---|
| **R1. Lost draft updates between two officers** | `worker/poll-object.ts` (new draft writes) | Officer A and Officer B edit the same night's draft simultaneously; second save silently overwrites the first or publishes someone the other removed. | Require `expectedVersion` on `PUT /drafts/...` and `POST /publish`; reject mismatches with `409` + latest draft so the UI prompts to refresh/merge. |
| **R2. TOCTOU race: player drops `out` or changes spec/alt while officer clicks Publish** | `worker/poll-object.ts:890-923, 1406-1409` vs `publish()` | Officer publishes a roster containing someone who tapped `out` or swapped off healer 2 seconds earlier. | Inside `publish()` (synchronous, zero `await`), re-validate every `draft.seated` against live `s:<key>.people`, `p:<id>`, `shutOut()`, and `playing().roles`. Refuse with `409` listing the exact changed players. |
| **R3. `moveSignup` bypasses private draft** | `worker/poll-object.ts:926-949`, `src/app/Signups.tsx:388, 476` | Stale browser tab or `CouldFill` button calls `PUT /moves/...`, immediately mutating public state and sending a `tellMoved` DM on a `pool` night. | Reject `moveSignup` with `409` whenever the night's effective mode is `'pool'`. |
| **R4. `groups` leaks unpublished draft** | `worker/poll-object.ts:298, 991-1050`, `src/app/Groups.tsx` | Arranging groups before publish writes to public `g:<key>`, exposing who officers plan to seat. | In `pool` mode before publish, route group edits into `d:<key>.groups` (reject `moveToGroup`/`setGroups` on `g:` while unpublished) and copy `d:<key>.groups` → `g:<key>` atomically on publish. |
| **R5. Orphaned drafts / stale notices on event move, delete, call-off, or person removal** | `worker/poll-object.ts:680-707` (`removePerson`), `828-866` (`deleteTeam`), `1085-1100` (`putEvent` move), `1148-1160` (`deleteEvent`) | Moving a one-off event loses the draft; deleting an event or person still fires queued `"You're seated"` DMs; deleting a team flips an event's inherited mode mid-flight. | Carry `d:<id>/<oldNight>` on one-off date moves (matching `s:`/`g:`); delete `d:` and mark pending `n:` entries cancelled on `deleteEvent`, call-off (`skips`/`off`), `unlockRaid`, and `removePerson`; resolve/pin `mode` on `EventSignups` once drafting starts. |
| **R6. Mode flip mid-night (`auto` ↔ `pool`)** | `saveTeam`, `saveEvent`, `lockRaid`, `lockTeamRaid` | Switching a team from `auto` to `pool` (or vice versa) while a night already has signups/moves/published roster produces hybrid/inconsistent state. | Team/raid/event `selection` applies to nights without an explicit `EventSignups.mode` or `published` record. Switching a single live night from `auto` → `pool` discards `moves` into a fresh draft; switching `pool` → `auto` requires confirmation (clears draft; disallowed once published unless explicitly unlocked). |
| **R7. Published player changes spec/alt after publish** | `src/core/signup.ts:143-159`, `worker/poll-object.ts:1395-1409` | Seated healer switches to shadow dps; `roster()` either silently drops them or falsely shows a shadow priest healing. | Keep them seated (never silently eject), record them in `roster().mismatched`, warn them ephemerally in Discord/UI, and highlight the mismatch to officers. |
| **R8. Unlinked or DM-blocked players miss outcomes** | `worker/poll-object.ts:1751`, `worker/discord-api.ts:40-41` | Silently catching DM failures leaves officers thinking everyone was notified while a player shows up (or skips) by mistake. | Parse Discord error `code` in `DiscordError`; track `sent | blocked | unlinked | failed` per recipient; display delivery summary to officers and personal outcome banner on muster. |
| **R9. Re-publish spam** | `diffPublish()` | Fixing one late dropout on a 40-man raid re-DMs all 39 unchanged players. | Compute per-person outcome diff against previous `published` snapshot; message ONLY players whose outcome or role changed. |
| **R10. `alarm()` re-entrancy / unlinked channel mid-drain** | `worker/poll-object.ts:1613-1616` | Bot disconnected or channel moved while draining chunked publish DMs. | Check `live()` before each KV write and stop cleanly on `Unlinked`; clear `n:*` on `botDisconnect()`. |
| **R11. `TeamsPanel`, `NextRaid`, `Agenda`, `RaidCalendar` drift** | `src/core/teamview.ts:225`, `src/app/EventsPanel.tsx:874, 966`, `src/app/RaidCalendar.tsx:57` | `TeamsPanel` says `0/10 seated · needs 2 tanks, 3 healers, 5 dps` for a collecting `pool` night with 14 signups! | Update `teamview.ts` (`nextNight` / `nightShort`), `EventsPanel`, and `Signups.tsx` to branch on `r.stage === 'collecting'` and render `14 signed up · roster pending` instead of `0/10 · needs…`. |

---

## 7. Failure Cases & Edge-Case Matrix

| # | Scenario | What Must Happen |
|---|---|---|
| **F1** | **Officer forgets to publish before raid start** | Show a visible officer-only reminder on `NextRaid` / `Agenda` / night chip (`roster not posted yet`) when `stage === 'collecting'` and raid is within 24h. If `remind` alarm fires while unpublished, do NOT ping `#raids` pretending everyone is seated; optionally DM the connected guild's officers (once, keyed on `CardRecord.unpublishedWarned`) or skip the public reminder. |
| **F2** | **Two officers open draft at the same time; both click Save / Publish** | Second request sends stale `expectedVersion` → Worker returns `409 Conflict` with latest `RosterDraft` + `updatedBy`. UI preserves officer's awareness without silent overwrite. |
| **F3** | **Raider taps `out` in Discord 1 second before officer clicks Publish** | `publish()` validates synchronously inside DO against live `s:<key>` → returns `409` naming the player who just went `out`, does NOT publish, sends zero DMs. |
| **F4** | **Published seated player drops `out` 30 minutes before pull** | They disappear from active `seating.seated`; **no reserve is auto-promoted**. Public card updates (`9 of 10 seated`); officers see `needs 1 healer` + reserve list in `CouldFill`; officer drafts replacement and clicks `Publish changes` → only the newly seated replacement gets a DM (`"A spot opened up — you’re seated as healer for Ember Hall tonight"`). |
| **F5** | **Published seated player swaps spec/alt to an incompatible role** | Player stays seated (no silent bench); player gets ephemeral warning in Discord/web; officers see `role mismatch` badge on that player; roster can be adjusted and re-published. |
| **F6** | **Raider signs up `in` *after* roster is already published** | Placed in `latePool` (not auto-seated, not merged with rejected bench, never bumps a seated player). Ephemeral Discord reply says roster is already posted and officers will reach out if a spot opens. Officers see them as available to draft. |
| **F7** | **Officer publishes under-filled roster (e.g., 8 of 10) or over-size (`size: 0` any size)** | Under-filled publish is allowed (with explicit warning in confirmation preview: `"8 of 10 seated — short 1 healer, 1 dps"`). For `size: 0` ("any size"), `pool` mode is either disabled in form or allows selecting any count without role quotas. |
| **F8** | **40-man raid with 60 signups publishes while Discord returns 429 rate limits** | Public roster & Discord card update immediately. `n:<key>/<seq>` drains in chunks of ≤10 via `alarm()`; on 429, stops chunk and reschedules after `retry_after`; no duplicate DMs sent to already-`'sent'` users. |
| **F9** | **Raider has Discord DMs disabled (`403` / code `50007`)** | Marked `state: 'blocked'` (no infinite retry loop). Officer sees `DM blocked: <Name>` in notice status. Raider still sees their outcome clearly on muster's web page (`NextRaid` + raid card). |
| **F10** | **Raider is not linked to Discord (web-only or added via `addPerson`)** | Marked `state: 'unlinked'` immediately at publish time (0 API calls wasted). Officer sees `Not linked to Discord: <Name>` in notice status. Raider sees outcome on muster when signed in. |
| **F11** | **Discord bot is not connected (web-only hub)** | `pool` mode, private draft, and explicit publish still work 100% on the web! Publish sets `event.published`, skips creating DM jobs, and tells the officer `"Roster published on muster (connect Discord to send private notices)."`. |
| **F12** | **Night is called off or deleted while publish DMs are mid-drain** | `alarm()` checks `n.off` / raid existence before each DM chunk; cancels remaining pending notices so nobody receives `"You're seated"` for a cancelled raid. Existing called-off channel notice still pings all signups (`in`, `late`, `tentative`). |
| **F13** | **Officer is stood down (`setOfficer(..., false)`) while draft editor is open** | Next draft save/publish returns `403`. `PollPage.tsx:287-288` clears `membership.admin`, immediately unmounting draft state from client memory. |
| **F14** | **Player removed from hub (`removePerson`) while in a draft or published roster** | Pending unsent notices for that `personId` are cancelled; `roster()` filters unknown IDs cleanly; `draft` drops unknown IDs on next read/save. |
| **F15** | **One-off event moved to a different date while in draft** | `putEvent` (`poll-object.ts:1085-1100`) moves `d:<id>/<oldNight>` alongside `s:` and `g:` so draft work isn't lost. If already published, `published` moves with `s:` and existing moved-raid notice alerts everyone signed up. |
| **F16** | **Discord post was manually deleted in channel (`record.lost === true`)** | Public web roster still publishes normally and private DMs still deliver (DM delivery does not depend on the channel card existing). |
| **F17** | **Officer publishes, edits draft, then cancels/discards unpublished draft changes** | Add explicit `discard draft changes` (resets `d:<key>` back to `event.published`) so officers aren't trapped with a dirty draft banner forever. |
| **F18** | **Zero-signup or all-out publish attempt** | Publish button disabled / Worker returns `400` if `draft.seated.length === 0` and no reserves, preventing an accidental blank published roster. |

---

## 8. Test Plan

Every change must pass `npm test`, `npm run typecheck`, and `npm run test:e2e` (`AGENTS.md:12-14`), plus new targeted coverage across four layers:

### 8.1 Core Unit Tests (`vitest`, `src/core/*.test.ts`)
- **`roster()` in `pool` mode:**
  - `collecting` stage: 14 signups for a 10-man → `seating.seated = []`, `standby = []`, `pool.length === 14`, `stage === 'collecting'`.
  - `published` stage: explicit `(id, role)` pinned even when flex player could match another role; `published` player who switches to `out` drops out without auto-promoting any reserve; post-publish `in` lands in `latePool`; spec/alt mismatch lands in `mismatched`.
  - `auto` mode regression: existing team-first, first-come, Kuhn matching, `move: 'seat' | 'bench'` tests remain 100% unchanged.
- **`diffPublish()`:**
  - First publish notifies all seated + reserves.
  - Re-publish with 1 swap notifies ONLY the newly seated player, newly reserved player, and any role-changed player (0 notices to unchanged players).
  - Re-publish where a player dropped `out` does NOT notify the `out` player.
- **`standing()` & `teamview.ts`:**
  - `standing()` returns `'signed up · roster pending'` in `collecting`, `'seated as <role>'` when seated, neutral reserve wording on reserve, never `'standby'` before publish.
  - `teamSummary()` / `nextNight()` reports collecting pool accurately without false `0/10 · needs 2 tanks…` shortages.
- **`raidCard()` (`src/core/card.ts`):**
  - `collecting` card shows role-grouped pool without `/want` or `Standby`, stays under 980 chars/field for a 60-signup 40-man raid.
  - `published` card shows seated roles accurately and honors private vs. public reserve rule.

### 8.2 Worker / Durable Object Tests (HTTP + DO storage against `wrangler dev`)
- **Privacy & Auth boundaries:**
  - Unauthenticated `GET /api/polls/:id` NEVER contains `moves`, `draft`, `draft.groups`, or private `reserve` (under Option A).
  - Non-officer `GET/PUT /drafts`, `POST /publish`, `POST /retry-notices` → `403`.
  - Stood-down officer token → `403`; officer who unlinked Discord → `403`.
  - Draft edits do NOT increment public `PollState.version` (`?since=` returns `204`).
- **Concurrency & Atomicity:**
  - Stale `expectedVersion` on draft save or publish → `409 Conflict`.
  - Concurrent player `out` or alt-delete before publish → `409 Conflict`, zero state change, zero notices queued.
  - Legacy `PUT /moves/...` on a `pool` night → `409 Conflict`.
- **Lifecycle cleanup:**
  - Moving a one-off event carries `d:<id>/<oldNight>`.
  - Deleting an event / calling off a night / removing a person cancels pending unsent notices.

### 8.3 Fake-Discord Bot E2E (`e2e/bot.mjs`)
Extend the existing Ed25519 fake-Discord harness (`e2e/bot.mjs:40-103`) to simulate:
- Creating a `pool`-mode team/event → card posts with neutral pool layout (no `Standby`, no `/want`).
- Players tapping `in`, `late`, `role / spec`, `on my alt` → verify mode-aware ephemeral copy (never `"See you there."` pre-publish) and updated pool card.
- Officer saving draft + draft groups → assert **zero** `PATCH` edits to the channel card and **zero** DMs sent.
- Officer publishing → assert **1** `PATCH` to the channel card + private DMs sent to seated & reserve players, using DM channel cache on subsequent re-publish.
- Re-publish with 1 player swapped → assert DMs sent **only** to the 2 changed players (delta-only).
- Error injection in fake Discord server:
  - Return `403 { code: 50007, message: 'Cannot send messages to this user' }` for one user → verify marked `blocked`, not retried, visible to officer.
  - Return `429 { retry_after: 0.2 }` mid-batch → verify remaining DMs deliver on retry with **zero duplicates**.
  - Simulate `remind` alarm after publish → assert `allowed_mentions.users` includes **only** seated players (excludes reserves & `tentative`).
  - Simulate `nudge` alarm after full publish → assert **zero** unanswered nudges sent.
  - Simulate night call-off after publish → assert channel notice still pings both seated and reserve signups.

### 8.4 Browser UI, Accessibility & Visual Gates (`e2e/run.mjs` & `e2e/type.mjs`)
- Test at **320px, 390px, and 1366px** (`e2e/shots/`):
  - `pool` mode collecting state: member view (`NextRaid`, `Agenda`, `RaidCard`, `TeamsPanel`) vs. officer view (private draft workspace + draft groups + publish confirmation).
  - `pool` mode published state: seated member view, reserve member view (including unlinked / DM-blocked personal notice banner), officer view (delivery summary + post-publish re-draft diff).
- Run `e2e/type.mjs` on every new screenshot: Fraunces for UI (`>=14px`), IBM Plex Mono only on axis/links, `>=4.5:1` contrast, `>=44px` tap targets on mobile for every draft toggle and publish button, zero horizontal overflow at 320px, no cards inside cards (`AGENTS.md:15-25`).
- Keyboard checks: `radiogroup` arrow navigation on the `automatic | officer picks` selector, person-scoped `aria-label`s on every draft seat/reserve button, polite `aria-live` announcement on draft save and publish.

---

## 9. Release Gates & Rollback Plan

### Go / No-Go Release Gates

1. **Zero regression on default `auto` mode:** All existing Vitest, `e2e/run.mjs`, and `e2e/bot.mjs` suites pass without modifying existing `auto` assertions (aside from stripping `moves` from public JSON, which must be verified not to break non-admin UI).
2. **Privacy gate verified by automated assertions:**
   - Network payload inspection confirms `GET /api/polls/:id` never exposes `moves`, `d:*`, `n:*`, or private reserves.
   - Officer revocation (`setOfficer(..., false)` and Discord unlink) immediately returns `403` on all draft endpoints and clears client state.
   - Arranging draft groups never writes to `g:*` before publish.
3. **Discord reliability gate:**
   - Fake-Discord test passes for a 20+ recipient publish batch with injected `429` + `403/50007` + alarm replay: zero duplicate DMs, zero lost DMs, blocked users surfaced to officers, card edits unaffected.
   - `remind` post-publish never pings reserves; `nudge` post-publish full never spams unanswered members.
4. **Concurrency gate:**
   - Stale-draft `409` and concurrent-player-dropout `409` tests pass in Worker e2e; code review confirms zero `await` between KV reads and writes in every new DO method (`AGENTS.md:8-9`).
5. **UX & visual gate (`AGENTS.md:12-25`):**
   - `npm test && npm run typecheck && npm run test:e2e` all green.
   - Screenshots in `e2e/shots/` reviewed at 320px, 390px, and desktop; Faye signs off on the taste calls in §1 (especially post-publish reserve visibility and exact copy for reserve notices).

### Phased Rollout & Rollback

- **Phase 1 (Prerequisite privacy & hygiene):** Strip `moves` from public `PollObject.state()`, gate named unanswered list on `auth.admin`, preserve Discord error `code` in `DiscordError`, and fix silent-displacement notification in `auto` mode.
- **Phase 2 (Core + Web selection mode):** Add `selection: 'auto' | 'pool'`, `d:*` private drafts, explicit `publish`, `roster()` stage support across `Signups` / `EventsPanel` / `TeamsPanel` / `Groups`, and web-only outcome banner.
- **Phase 3 (Discord pool card + durable private outcome DMs):** Update `card.ts`, `press()`/`onboard()` copy, chunked `n:*` DM delivery + `dm:*` cache, and post-publish `remind`/`nudge` rules.
- **Rollback safety:**
  - All schema additions are optional fields (`Team.selection`, `OneOff.selection`, `Raid.selection`, `EventSignups.mode`, `EventSignups.published`) and new KV prefixes (`d:*`, `n:*`, `dm:*`); no Durable Object class rename or `wrangler.jsonc` migration is needed (`AGENTS.md:10`).
  - Rolling back Worker + static assets together restores pure `auto` behavior safely without resetting storage (older Workers ignore optional fields and unused `d:*`/`n:*` keys). Before rolling back an active guild using `pool` mode, notify officers that unpublished pool nights will revert to automatic seating under the older build.
