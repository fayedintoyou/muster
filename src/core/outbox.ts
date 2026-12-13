// The rules of the bot's direct-message queue, free of Worker APIs so `npm test` can run them.
//
// Each message to each person is one stored row. The Worker writes a row in the same step as the change
// that causes it, and each alarm sends a bounded number, deleting every row as its send succeeds.

/** What a message is for; part of its key, so the same notice twice is one row. */
export type NoticeKind = 'seat' | 'bench' | 'nudge' | 'old';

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
  /** Failed sends so far that count against it: Discord's 5xx and network trouble, not a 429. */
  tries: number;
  /** Not before this instant: the backoff after a failed try. */
  notBefore: number;
}

/**
 * A row's storage key. A person's seat or bench notice for a night is one row: a second one before the
 * first has gone out replaces it, so someone moved back and forth hears the last word once. A nudge is
 * per night and person, written together with the night's `nudged` flag, so it can't be queued twice.
 */
export function noticeKey(kind: NoticeKind, night: string, user: string, unique = ''): string {
  const group = kind === 'seat' || kind === 'bench' ? 'move' : kind;
  return `q:${group}:${night}:${user}${unique ? `:${unique}` : ''}`;
}

// ---- The subrequest budget ----
//
// The Workers Free plan allows 50 subrequests (fetches) in one invocation, and an alarm is one. Every
// Discord call counts as one, a retry after a 429 as another. One alarm run spends them like this:
//   - the application emojis, once in ten minutes: 1
//   - card posts, edits, notices and reminders: not bounded here, counted as they happen
//   - direct messages: at most DM_CALLS, and never past SUBREQUEST_CAP in all
//   - SUBREQUEST_MARGIN left over for what isn't counted
// A recipient with no cached DM channel costs 2 calls (open it, post); one with a cached channel costs 1,
// and 3 when the cached channel turns out to be gone (post, open, post again). A send starts only when
// its worst case still fits, so a run never overshoots.

export const SUBREQUEST_LIMIT = 50;
export const SUBREQUEST_MARGIN = 6;
export const SUBREQUEST_CAP = SUBREQUEST_LIMIT - SUBREQUEST_MARGIN;
export const DM_CALLS = 30;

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

// ---- Errors ----

/** What the queue does with a row after a send fails. */
export type Outcome = 'drop' | 'drop-and-note' | 'wait' | 'retry';

export interface SendFailure {
  /** The HTTP status, or none for a network error. */
  status?: number;
  /** Discord's JSON error code. */
  code?: number;
}

/** Discord's error codes for a person who can't be messaged: 50007, cannot send messages to this user. */
const NO_DMS = 50007;

export function classify(error: SendFailure): Outcome {
  if (error.code === NO_DMS) return 'drop';
  if (error.status === undefined) return 'retry';
  if (error.status === 429) return 'wait';
  if (error.status >= 500 || error.status === 408) return 'retry';
  return 'drop-and-note';
}

export const MAX_TRIES = 5;

/** How long after the `tries`-th failed try to wait: 5 seconds, 20, 80, 320. */
export function backoff(tries: number): number {
  return 5_000 * 4 ** Math.max(0, tries - 1);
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

/** Rows in the order they were made. */
export function inOrder<T extends { row: Pick<Notice, 'at'>; key: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => a.row.at - b.row.at || (a.key < b.key ? -1 : 1));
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
