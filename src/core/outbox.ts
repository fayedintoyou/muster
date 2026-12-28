// The rules of the bot's direct-message queue, free of Worker APIs so `npm test` can run them.
//
// Each message to each person is one stored row. The Worker writes a row in the same step as the change
// that causes it, and each alarm sends a bounded number, deleting every row as its send succeeds.
//
// Delivery is at-least-once, not exactly once. A row is deleted only after Discord has answered that it took
// the message, and the Worker can be stopped between Discord taking it and the delete (a crash, a deploy, the
// platform evicting the object); the next alarm then sends it again. Deleting first instead would lose a
// message in the same gap, which is worse for a raid notice. So the gap is kept as short as the code can:
// the message's POST doesn't read Discord's reply body, and the delete is the very next statement.

/**
 * What a message is for; part of its key, so the same notice twice is one row. 'remind', 'off' and 'time' are the
 * notices of a night in a channel with a schedule board: the reminder to those coming, the call-off, and a new time.
 */
export type NoticeKind = 'seat' | 'bench' | 'nudge' | 'old' | 'remind' | 'off' | 'time' | 'updates' | 'hour' | 'start';

/** The kinds that go out before the rest (see `inOrder`): a call-off, a new time and a reminder can't wait behind a queue of nudges. */
export const URGENT: readonly NoticeKind[] = ['off', 'time', 'remind', 'hour', 'start'];

/** One queued message to one person. */
export interface Notice {
  /** The person's Discord id. */
  user: string;
  text: string;
  kind: NoticeKind;
  /** The Discord channel the bot was connected to when this was queued; a row for any other is dropped. */
  channel: string;
  /** After this instant the message is no use and is dropped, not sent late. */
  until: number;
  /** When it was queued, so rows go out in the order they were made. */
  at: number;
  /** The night's event key (`<owner>/<night>`), for rows about one night; they go if the night is called off, moved or deleted. */
  night?: string;
  /** A seat or bench notice the seats bore out when it was queued: it is checked again before it goes. */
  held?: boolean;
  /** Failed sends so far that count against it: Discord's 5xx and network trouble, not a 429. */
  tries: number;
  /** Not before this instant: the backoff after a failed try. */
  notBefore: number;
}

/**
 * A row's storage key. A person's seat or bench notice for a night is one row: a second one before the
 * first has gone out replaces it, so someone moved back and forth hears the last word once. A nudge is
 * per night and person, written together with the night's `nudged` flag, so it can't be queued twice. So is
 * a reminder (with `reminded`) and a call-off (with `gone`); a new time replaces an unsent earlier one.
 */
export function noticeKey(kind: NoticeKind, night: string, user: string, unique = ''): string {
  const group = kind === 'seat' || kind === 'bench' ? 'move' : kind;
  return `q:${group}:${night}:${user}${unique ? `:${unique}` : ''}`;
}

export const START_GRACE = 5 * 60_000;

// ---- The subrequest budget ----
//
// The Workers Free plan allows 50 subrequests (fetches) in one invocation, and an alarm is one. Every Discord
// call counts as one, a retry after a 429 as another, and ONE meter counts them all. One alarm run splits the
// SUBREQUEST_CAP calls it allows itself like this:
//   - the application emojis, once in ten minutes: 1
//   - card posts, edits, removals and the channel notices that go with them: up to CARD_CAP in all, counting
//     the emojis. A piece of work starts only when its worst case still fits (`cardFits`); what doesn't fit
//     goes back to the next run, which the alarm schedules 1.5 seconds on.
//   - direct messages: whatever is left, so never fewer than DM_RESERVE, and at most DM_CALLS. A send
//     starts only when its worst case still fits (`dmRoom`).
// Both sides always fit their first piece of work in a fresh run (CARD_CAP and DM_RESERVE are each far above
// the worst case of one piece, CARD_WORST and 3), so a run always makes progress, and neither side can use
// the other's share: card edits can't starve the messages, and a long queue of messages can't hold back cards.
// A recipient with no cached DM channel costs 2 calls (open it, post); one with a cached channel costs 1,
// and 3 when the cached channel turns out to be gone (post, open, post again).

export const SUBREQUEST_LIMIT = 50;
export const SUBREQUEST_MARGIN = 6;
export const SUBREQUEST_CAP = SUBREQUEST_LIMIT - SUBREQUEST_MARGIN;
export const DM_CALLS = 30;
/** What the direct messages are always left with, whatever the cards did. */
export const DM_RESERVE = 12;
/** The most the cards, notices and reminders may use in a run, the emojis included. */
export const CARD_CAP = SUBREQUEST_CAP - DM_RESERVE;
/** The most calls one night's work can take: an edit, a called-off or moved notice, and a reminder, each with one 429 retry. */
export const CARD_WORST = 6;

/** Whether a piece of card work whose worst case is `worst` calls still fits, given `used` calls this run. */
export function cardFits(used: number, worst: number): boolean {
  return used + worst <= CARD_CAP;
}

/** The most calls one message can take: 2 with no cached channel, 3 when a cached one has to be replaced. */
export function dmWorstCost(cached: boolean): number {
  return cached ? 3 : 2;
}

/**
 * How many calls the direct messages may still use: DM_CALLS minus what they have used (`dmUsed`), and never
 * past the cap in all, given `used` calls this run, cards included.
 */
export function dmRoom(used: number, dmUsed: number): number {
  return Math.max(0, Math.min(DM_CALLS - dmUsed, SUBREQUEST_CAP - used));
}

// ---- The schedule board's share ----
//
// Board work (posting, editing, pinning and taking down a channel's one message) draws on the same meter and
// inside the cards' CARD_CAP. It goes first in a run, and may use at most BOARD_CALLS of the run's calls, so
// a long queue of boards can't take every card's room, and a long queue of cards can't hold a board back: each
// side is left at least CARD_CAP - BOARD_CALLS - 1 (the emojis) or BOARD_CALLS. Like a card, a piece of board
// work starts only when its worst case still fits, and what doesn't fit waits for the next run.

/** The most calls the boards may use in a run. */
export const BOARD_CALLS = 10;
/** Posting a board: the post with one 429 retry, then the pin. */
export const BOARD_POST_WORST = 3;
/** Editing a board: the edit with one 429 retry, then, when Discord says the message is gone, posting a new one and pinning it. */
export const BOARD_EDIT_WORST = 5;
/** Taking one message down: the delete with one 429 retry. */
export const BOARD_REMOVE_WORST = 2;
/** Pinning a board that was posted earlier: one call, no retry. */
export const BOARD_PIN_WORST = 1;

/**
 * Whether board work whose worst case is `worst` calls still fits: `used` is the meter's count now, `start`
 * what it was when the boards began, so the boards use at most BOARD_CALLS, and the run at most CARD_CAP.
 */
export function boardFits(used: number, start: number, worst: number): boolean {
  return used - start + worst <= BOARD_CALLS && cardFits(used, worst);
}

/** How often one board message may be edited: presses in between are gathered into the next edit. */
export const BOARD_EDIT_GAP_MS = 5_000;

/** When a board's edit that was just made lets the next one go: `at` is when it was made. */
export function nextBoardEdit(at: number | undefined, now: number, gap = BOARD_EDIT_GAP_MS): number {
  return at === undefined ? now : Math.max(now, at + gap);
}

/** What the board does after a call on its message or channel fails. */
export type BoardOutcome = 'halt' | 'wait' | 'gone' | 'later' | 'access' | 'retry';

/**
 * Discord's answers to a board call, by what they mean for it:
 * - 'halt': 401, the token is refused; the run stops and every call waits (the existing halt path).
 * - 'wait': 429 after the one retry; the boards stop until Discord's `retryAfter`.
 * - 'gone': 10008, unknown message: the one board message was deleted, so a new one is posted. Only this.
 * - 'later': 30046, too many edits to an old message: back off and edit again later; the board isn't lost.
 * - 'access': 10003 (unknown channel), 50001 / 50013 or any 403: keep the record, tell the organizer, back off.
 *   Never a second board: when access returns the old message is edited if it is still there.
 * - 'retry': anything else (Discord's own trouble, a network error, a refusal that isn't about access): back off.
 */
export function boardOutcome(error: SendFailure): BoardOutcome {
  if (error.status === 401) return 'halt';
  if (error.status === 429) return 'wait';
  if (error.code === 10008) return 'gone';
  if (error.code === 30046) return 'later';
  if (error.code === 10003 || error.code === 50001 || error.code === 50013 || error.status === 403) return 'access';
  return 'retry';
}

/**
 * How long a board waits after its `tries`-th failure in a row: 30 seconds, 2 minutes, 8, 32, then an hour.
 * `speed` shortens it, as `backoff` does; only the end-to-end run sets it above 1.
 */
export function boardBackoff(tries: number, speed = 1): number {
  return Math.min(3_600_000, 30_000 * 4 ** Math.max(0, tries - 1)) / speed;
}

/** The most calls it takes to learn a lost post's message and delete it: post and delete, each with one 429 retry. */
export const BOARD_NONCE_WORST = 4;

/**
 * How long Discord remembers a post's nonce, as far as muster relies on it: it says "a few minutes". Past this, posting
 * again with the nonce can't be trusted to give the first message back, so a board that may be orphaned is left for the
 * organizer to remove. `speed` shortens it, as `backoff` does; only the end-to-end run sets it above 1.
 */
export const NONCE_WINDOW_MS = 5 * 60_000;

/** Whether a nonce made at `at` can still be used, at `now`, to get its message back. */
export function nonceFresh(at: number, now: number, speed = 1): boolean {
  return now - at < NONCE_WINDOW_MS / speed;
}

/** Pin permission Discord asks for (PIN_MESSAGES, 1 << 51); Manage Messages no longer pins. */
export const PIN_MESSAGES_PERMISSION = 2n ** 51n;

/** Whether a failed pin means "don't ask again": no permission (403), or the channel's 250 pins are used (30003). */
export function pinRefused(error: SendFailure): boolean {
  return error.status === 403 || error.code === 30003 || error.code === 50013 || error.code === 50001;
}

/** Pin tries that fail for another reason (Discord's own trouble) before the bot stops asking. */
export const PIN_TRIES = 3;

// ---- Errors ----

/** What the queue does with a row after a send fails. */
export type Outcome = 'drop' | 'drop-and-note' | 'wait' | 'retry' | 'halt';

export interface SendFailure {
  /** The HTTP status, or none for a network error. */
  status?: number;
  /** Discord's JSON error code. */
  code?: number;
}

/** Discord's error codes for a person who can't be messaged: 50007, cannot send messages to this user. */
const NO_DMS = 50007;

/**
 * A 401 means the bot's token is wrong or revoked, so every call fails the same way and each one counts toward
 * Discord's invalid-request limit (10,000 in ten minutes, then a temporary ban). It is no row's fault: the row
 * stays, and the whole run stops ('halt') until the hold ends.
 */
export function classify(error: SendFailure): Outcome {
  if (error.status === 401) return 'halt';
  if (error.code === NO_DMS) return 'drop';
  if (error.status === undefined) return 'retry';
  if (error.status === 429) return 'wait';
  if (error.status >= 500 || error.status === 408) return 'retry';
  return 'drop-and-note';
}

export const MAX_TRIES = 5;

/**
 * How long after the `tries`-th failed try to wait: 5 seconds, 20, 80, 320. `speed` shortens every wait; only
 * the end-to-end run sets it above 1, so that giving up can be seen in seconds.
 */
export function backoff(tries: number, speed = 1): number {
  return (5_000 * 4 ** Math.max(0, tries - 1)) / speed;
}

/** How long a 401 holds every call to Discord: long enough to stay far from the invalid-request limit. */
export const AUTH_HOLD_MS = 5 * 60_000;

/** How long a note about a message that wasn't delivered stays for the organizer, if nothing clears it first. */
export const DELIVERY_NOTE_MS = 24 * 3_600_000;

/** Whether a delivery note written at `at` is still worth showing at `now`. */
export function noteFresh(at: number, now: number): boolean {
  return now - at < DELIVERY_NOTE_MS;
}

/**
 * Whether a queued message about a night no longer fits it: the night is gone or called off, or, for a nudge or a
 * reminder, now starts at another time than when it was queued (its words count down to the start). A seat or
 * bench notice names only the date, so a changed time leaves it true. A new-time notice is moot once the night is
 * off or gone. A call-off notice is the opposite: it is about the night being off, so only the night coming back
 * on takes it back (and one for a raid that was taken down stays, since that night is gone). `night` is the night
 * as it is now, or none.
 */
export function aboutOldNight(row: Pick<Notice, 'kind' | 'until'>, night: { off: boolean; start: number; end: number } | undefined): boolean {
  if (row.kind === 'start') return !night || night.off || row.until !== night.start + START_GRACE;
  if (row.kind === 'hour') return !night || night.off || row.until !== night.start;
  if (row.kind === 'updates') return !night || night.off || row.until !== night.end;
  if (row.kind === 'off') return Boolean(night && !night.off);
  if (row.kind !== 'nudge' && row.kind !== 'seat' && row.kind !== 'bench' && row.kind !== 'remind' && row.kind !== 'time') return false;
  if (!night || night.off) return true;
  return (row.kind === 'nudge' || row.kind === 'remind') && row.until !== night.start;
}

/** A rate limit's wait, in milliseconds: at least half a second, and an hour at most. */
export function holdFor(retryAfter: number | undefined): number {
  return Math.min(3_600_000, Math.max(500, retryAfter ?? 1_000));
}

/**
 * Discord's retry wait in milliseconds from a 429's JSON `retry_after` (seconds, may have decimals) and its
 * `Retry-After` header (seconds); the longer of the two, undefined when neither is a number.
 */
export function retryAfterMs(body: unknown, header: string | null | undefined): number | undefined {
  const fromBody = typeof (body as { retry_after?: unknown } | null)?.retry_after === 'number' ? (body as { retry_after: number }).retry_after : undefined;
  const fromHeader = header !== null && header !== undefined && header.trim() !== '' && Number.isFinite(Number(header)) ? Number(header) : undefined;
  const seconds = [fromBody, fromHeader].filter((s): s is number => s !== undefined && s >= 0);
  return seconds.length ? Math.ceil(Math.max(...seconds) * 1000) : undefined;
}

// ---- Which rows go out ----

/** Whether a row should be thrown away unsent: another channel now, or the night is over. */
export function stale(row: Pick<Notice, 'channel' | 'until'>, channel: string, now: number): boolean {
  return row.channel !== channel || row.until <= now;
}

/** When the queue next needs the alarm: soon if something can go now, else when the first row or the hold is due. */
export function queueWake(rows: Pick<Notice, 'notBefore'>[], now: number, hold: number, soon = 1_500): number {
  if (rows.length === 0) return Infinity;
  const first = Math.min(...rows.map((r) => r.notBefore));
  const at = Math.max(first, hold);
  return at <= now ? now + soon : at;
}

/**
 * Rows in the order they go out: call-offs, new times and reminders first, each group in the order made. Without
 * this, 45 queued nudges would hold a call-off back for as many runs as it takes to send them.
 */
export function inOrder<T extends { row: Pick<Notice, 'at'> & { kind?: NoticeKind }; key: string }>(rows: T[]): T[] {
  const first = (r: T) => (r.row.kind && URGENT.includes(r.row.kind) ? 0 : 1);
  return [...rows].sort((a, b) => first(a) - first(b) || a.row.at - b.row.at || (a.key < b.key ? -1 : 1));
}

// ---- The old outbox ----

/** Notices the old code stored in 'bot-outbox' (a seat or bench notice each) as rows, to be sent after all. */
export function fromOutbox(old: unknown, channel: string, now: number, lasts = 6 * 3_600_000): [string, Notice][] {
  if (!Array.isArray(old)) return [];
  const rows: [string, Notice][] = [];
  old.forEach((m, i) => {
    if (!m || typeof m.user !== 'string' || typeof m.text !== 'string' || !m.user || !m.text) return;
    rows.push([
      noticeKey('old', String(now), m.user, String(i)),
      { user: m.user, text: m.text, kind: 'old', channel, until: now + lasts, at: now + i, tries: 0, notBefore: 0 },
    ]);
  });
  return rows;
}
