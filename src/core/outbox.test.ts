import { describe, expect, it } from 'vitest';
import {
  AUTH_HOLD_MS,
  BOARD_CALLS,
  BOARD_EDIT_GAP_MS,
  BOARD_EDIT_WORST,
  BOARD_NONCE_WORST,
  BOARD_PIN_WORST,
  BOARD_POST_WORST,
  BOARD_REMOVE_WORST,
  CARD_CAP,
  CARD_WORST,
  DELIVERY_NOTE_MS,
  DM_CALLS,
  DM_RESERVE,
  MAX_TRIES,
  NONCE_WINDOW_MS,
  PIN_MESSAGES_PERMISSION,
  PIN_TRIES,
  START_GRACE,
  SUBREQUEST_CAP,
  SUBREQUEST_LIMIT,
  URGENT,
  aboutOldNight,
  backoff,
  boardBackoff,
  boardFits,
  boardOutcome,
  cardFits,
  classify,
  dmRoom,
  dmWorstCost,
  fromOutbox,
  holdFor,
  inOrder,
  nextBoardEdit,
  nonceFresh,
  noteFresh,
  noticeKey,
  pinRefused,
  queueWake,
  retryAfterMs,
  stale,
} from './outbox';

describe('the notice key', () => {
  it('is the same for the same notice', () => {
    expect(noticeKey('nudge', 'raid/2026-12-01', '42')).toBe(noticeKey('nudge', 'raid/2026-12-01', '42'));
  });
  it('differs by night, person and kind', () => {
    const base = noticeKey('nudge', 'raid/2026-12-01', '42');
    expect(noticeKey('nudge', 'raid/2026-12-02', '42')).not.toBe(base);
    expect(noticeKey('nudge', 'raid/2026-12-01', '43')).not.toBe(base);
    expect(noticeKey('old', 'raid/2026-12-01', '42')).not.toBe(base);
  });
  it('makes a person’s seat and bench notices for a night one row, so a newer one replaces an unsent older one', () => {
    expect(noticeKey('seat', 'raid/2026-12-01', '42')).toBe(noticeKey('bench', 'raid/2026-12-01', '42'));
  });
});

describe('the subrequest budget', () => {
  it('keeps a whole alarm under the plan’s limit with margin', () => {
    expect(SUBREQUEST_CAP).toBeLessThan(SUBREQUEST_LIMIT);
    expect(SUBREQUEST_LIMIT - SUBREQUEST_CAP).toBeGreaterThanOrEqual(5);
    expect(DM_CALLS).toBeLessThanOrEqual(SUBREQUEST_CAP);
  });
  it('allows the full DM budget when little else was spent', () => {
    expect(dmRoom(1, 0)).toBe(DM_CALLS);
  });
  it('shrinks with the calls the cards used, and with the DM calls already made', () => {
    expect(dmRoom(SUBREQUEST_CAP - 10, 0)).toBe(10);
    expect(dmRoom(1 + 12, 12)).toBe(DM_CALLS - 12);
    expect(dmRoom(SUBREQUEST_CAP + 3, 0)).toBe(0);
  });
  it('charges a person with no cached channel 2 calls, and one with a cached channel its worst case of 3', () => {
    expect(dmWorstCost(false)).toBe(2);
    expect(dmWorstCost(true)).toBe(3);
  });
  it('sends to 15 people with no cached channel in a run, and no more', () => {
    let used = 1;
    let sent = 0;
    while (dmRoom(used, used - 1) >= dmWorstCost(false)) {
      used += 2;
      sent += 1;
    }
    expect(sent).toBe(15);
    expect(used).toBeLessThanOrEqual(SUBREQUEST_CAP);
  });
});

describe('the budget split between cards and messages', () => {
  it('leaves the messages their reserve however much the cards did', () => {
    expect(CARD_CAP + DM_RESERVE).toBe(SUBREQUEST_CAP);
    expect(dmRoom(CARD_CAP, 0)).toBeGreaterThanOrEqual(DM_RESERVE);
    expect(dmRoom(CARD_CAP, 0)).toBeGreaterThanOrEqual(dmWorstCost(true));
  });
  it('fits a night’s worst case in a fresh run, so a run always makes progress', () => {
    expect(cardFits(1, CARD_WORST)).toBe(true);
    expect(cardFits(0, CARD_WORST)).toBe(true);
  });
  it('lets work start only while its worst case fits', () => {
    expect(cardFits(CARD_CAP - 2, 2)).toBe(true);
    expect(cardFits(CARD_CAP - 1, 2)).toBe(false);
    expect(cardFits(CARD_CAP, 2)).toBe(false);
  });
  it('finishes 55 card edits over a few runs, none over the cap', () => {
    let left = 55;
    let runs = 0;
    while (left > 0) {
      let used = 1; // the emojis
      while (left > 0 && cardFits(used, 2)) {
        used += 1;
        left -= 1;
      }
      expect(used).toBeLessThanOrEqual(CARD_CAP);
      runs += 1;
      expect(runs).toBeLessThan(10);
    }
    expect(runs).toBe(2);
  });
});

describe('what an error means for a row', () => {
  it('skips for good a person who doesn’t take messages, whatever the status', () => {
    expect(classify({ status: 403, code: 50007 })).toBe('drop');
  });
  it('waits on a 429', () => {
    expect(classify({ status: 429 })).toBe('wait');
  });
  it('tries again after Discord’s own trouble and network errors', () => {
    expect(classify({ status: 500 })).toBe('retry');
    expect(classify({ status: 503 })).toBe('retry');
    expect(classify({ status: 408 })).toBe('retry');
    expect(classify({})).toBe('retry');
  });
  it('drops and notes any other refusal', () => {
    expect(classify({ status: 403, code: 50001 })).toBe('drop-and-note');
    expect(classify({ status: 403, code: 50013 })).toBe('drop-and-note');
    expect(classify({ status: 404, code: 10003 })).toBe('drop-and-note');
    expect(classify({ status: 400 })).toBe('drop-and-note');
  });
  it('halts on a 401, which is no row’s fault and would fail every call the same way', () => {
    expect(classify({ status: 401 })).toBe('halt');
    expect(classify({ status: 401, code: 0 })).toBe('halt');
    expect(AUTH_HOLD_MS).toBeGreaterThanOrEqual(60_000);
  });
  it('backs off, then gives up after a few tries', () => {
    expect([1, 2, 3, 4].map((tries) => backoff(tries))).toEqual([5_000, 20_000, 80_000, 320_000]);
    expect(backoff(4, 100)).toBe(3_200);
    expect(MAX_TRIES).toBe(5);
  });
});

describe('a rate limit’s wait', () => {
  it('reads the body’s seconds as milliseconds, rounded up', () => {
    expect(retryAfterMs({ message: 'You are being rate limited.', retry_after: 64.57, global: false }, null)).toBe(64_570);
    expect(retryAfterMs({ retry_after: 0.0004 }, null)).toBe(1);
  });
  it('reads the header when the body has none, as Cloudflare’s 429s do', () => {
    expect(retryAfterMs(undefined, '65')).toBe(65_000);
    expect(retryAfterMs({}, '2')).toBe(2_000);
  });
  it('takes the longer of the two', () => {
    expect(retryAfterMs({ retry_after: 1.5 }, '65')).toBe(65_000);
    expect(retryAfterMs({ retry_after: 70 }, '65')).toBe(70_000);
  });
  it('is undefined when neither says', () => {
    expect(retryAfterMs({}, null)).toBeUndefined();
    expect(retryAfterMs({ retry_after: 'soon' }, 'later')).toBeUndefined();
    expect(retryAfterMs(null, '')).toBeUndefined();
  });
  it('is held for at least half a second and at most an hour', () => {
    expect(holdFor(undefined)).toBe(1_000);
    expect(holdFor(1)).toBe(500);
    expect(holdFor(5_000)).toBe(5_000);
    expect(holdFor(86_400_000)).toBe(3_600_000);
  });
});

describe('which rows go out, and when to wake', () => {
  const row = { channel: 'c1', until: 1_000 };
  it('drops a row for a night that is over, or for another channel', () => {
    expect(stale(row, 'c1', 999)).toBe(false);
    expect(stale(row, 'c1', 1_000)).toBe(true);
    expect(stale(row, 'c2', 10)).toBe(true);
  });
  it('wakes soon when a row can go now, at its time when it must wait, after the hold when held, and never for an empty queue', () => {
    expect(queueWake([], 100, 0)).toBe(Infinity);
    expect(queueWake([{ notBefore: 0 }, { notBefore: 500 }], 100, 0)).toBe(1_600);
    expect(queueWake([{ notBefore: 5_000 }, { notBefore: 9_000 }], 100, 0)).toBe(5_000);
    expect(queueWake([{ notBefore: 0 }], 100, 7_000)).toBe(7_000);
    expect(queueWake([{ notBefore: 8_000 }], 100, 7_000)).toBe(8_000);
    expect(queueWake([{ notBefore: 0 }], 100, 50)).toBe(1_600);
  });
  it('sends in the order made', () => {
    const rows = [
      { key: 'b', row: { at: 2 } },
      { key: 'c', row: { at: 1 } },
      { key: 'a', row: { at: 2 } },
    ];
    expect(inOrder(rows).map((r) => r.key)).toEqual(['c', 'a', 'b']);
  });
});

describe('the old outbox', () => {
  it('becomes rows to be sent, none lost', () => {
    const rows = fromOutbox(
      [
        { user: '1', text: 'one' },
        { user: '1', text: 'one' },
        { user: '2', text: 'two' },
      ],
      'c1',
      1_000,
    );
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map(([key]) => key)).size).toBe(3);
    expect(rows.map(([, r]) => r.text)).toEqual(['one', 'one', 'two']);
    for (const [key, r] of rows) {
      expect(key.startsWith('q:')).toBe(true);
      expect(r).toMatchObject({ channel: 'c1', kind: 'old', tries: 0, notBefore: 0 });
      expect(r.until).toBeGreaterThan(1_000);
      expect(stale(r, 'c1', 1_001)).toBe(false);
    }
  });
  it('skips what isn’t a message, and reads nothing from what isn’t a list', () => {
    expect(fromOutbox([{ user: 1, text: 'x' }, null, { user: '', text: 'x' }, { user: '3', text: 'ok' }], 'c', 0).map(([, r]) => r.user)).toEqual(['3']);
    expect(fromOutbox(undefined, 'c', 0)).toEqual([]);
    expect(fromOutbox({ user: '1', text: 'x' }, 'c', 0)).toEqual([]);
  });
});

describe('messages about a night that has changed', () => {
  const nudge = { kind: 'nudge' as const, until: 1000 };
  const seat = { kind: 'seat' as const, until: 2000 };
  it('stay while the night is as it was', () => {
    expect(aboutOldNight(nudge, { off: false, start: 1000, end: 2000 })).toBe(false);
    expect(aboutOldNight(seat, { off: false, start: 1000, end: 2000 })).toBe(false);
  });
  it('go when the night is gone, called off, or starts or ends at another time', () => {
    expect(aboutOldNight(nudge, undefined)).toBe(true);
    expect(aboutOldNight(nudge, { off: true, start: 1000, end: 2000 })).toBe(true);
    expect(aboutOldNight(nudge, { off: false, start: 1500, end: 2500 })).toBe(true);
    // A seat notice names the date only, so a longer night leaves it true.
    expect(aboutOldNight(seat, { off: false, start: 1000, end: 2500 })).toBe(false);
    expect(aboutOldNight(seat, { off: true, start: 1000, end: 2500 })).toBe(true);
    expect(aboutOldNight({ kind: 'bench', until: 2000 }, undefined)).toBe(true);
  });
  it('never takes back a message that isn’t about one night', () => {
    expect(aboutOldNight({ kind: 'old', until: 5 }, undefined)).toBe(false);
  });
});

describe('the notices of a night in a channel with a board', () => {
  const night = { off: false, start: 1000, end: 2000 };
  const called = { ...night, off: true };
  it('are one row each for a person and night, so queueing them again is no new row', () => {
    for (const kind of ['remind', 'off', 'time'] as const) {
      expect(noticeKey(kind, 'raid/2026-12-15', '42')).toBe(noticeKey(kind, 'raid/2026-12-15', '42'));
      expect(noticeKey(kind, 'raid/2026-12-15', '42')).not.toBe(noticeKey('nudge', 'raid/2026-12-15', '42'));
      expect(noticeKey(kind, 'raid/2026-12-15', '42')).not.toBe(noticeKey(kind, 'raid/2026-12-15', '43'));
      expect(noticeKey(kind, 'raid/2026-12-15', '42')).not.toBe(noticeKey(kind, 'raid/2026-12-16', '42'));
    }
    expect(new Set(['remind', 'off', 'time', 'nudge'].map((k) => noticeKey(k as 'remind', 'raid/2026-12-15', '42'))).size).toBe(4);
  });
  it('take a reminder back when the night moves, is called off or goes, like a nudge', () => {
    const remind = { kind: 'remind' as const, until: 1000 };
    expect(aboutOldNight(remind, night)).toBe(false);
    expect(aboutOldNight(remind, called)).toBe(true);
    expect(aboutOldNight(remind, undefined)).toBe(true);
    expect(aboutOldNight(remind, { ...night, start: 1500 })).toBe(true);
  });
  it('withdraws personal alerts after a move, cancellation or removal', () => {
    for (const row of [
      { kind: 'hour', until: night.start },
      { kind: 'start', until: night.start + START_GRACE },
      { kind: 'updates', until: night.end },
    ] as const) {
      expect(aboutOldNight(row, night)).toBe(false);
      expect(aboutOldNight(row, { ...night, start: 1500, end: 2500 })).toBe(true);
      expect(aboutOldNight(row, called)).toBe(true);
      expect(aboutOldNight(row, undefined)).toBe(true);
    }
  });
  it('take a new-time notice back when the night is called off or goes, but not when it moves again', () => {
    const time = { kind: 'time' as const, until: 2000 };
    expect(aboutOldNight(time, night)).toBe(false);
    expect(aboutOldNight(time, { ...night, start: 1500 })).toBe(false);
    expect(aboutOldNight(time, called)).toBe(true);
    expect(aboutOldNight(time, undefined)).toBe(true);
  });
  it('never take a call-off notice back because the night is off or gone, only if the night comes back', () => {
    const off = { kind: 'off' as const, until: 2000 };
    expect(aboutOldNight(off, called)).toBe(false);
    expect(aboutOldNight(off, undefined)).toBe(false);
    expect(aboutOldNight(off, { ...called, start: 1500 })).toBe(false);
    expect(aboutOldNight(off, night)).toBe(true);
  });
  it('go first, ahead of any number of nudges, each group in the order made', () => {
    const rows = [
      ...Array.from({ length: 45 }, (_, i) => ({ key: `n${String(i).padStart(2, '0')}`, row: { at: i, kind: 'nudge' as const } })),
      { key: 'seat', row: { at: 50, kind: 'seat' as const } },
      { key: 'off2', row: { at: 61, kind: 'off' as const } },
      { key: 'remind', row: { at: 70, kind: 'remind' as const } },
      { key: 'off1', row: { at: 60, kind: 'off' as const } },
      { key: 'time', row: { at: 65, kind: 'time' as const } },
    ];
    const order = inOrder(rows).map((r) => r.key);
    expect(order.slice(0, 4)).toEqual(['off1', 'off2', 'time', 'remind']);
    expect(order.slice(4, 6)).toEqual(['n00', 'n01']);
    expect(order.at(-1)).toBe('seat');
    expect(URGENT).toEqual(['off', 'time', 'remind', 'hour', 'start']);
  });
});

describe('a board post that may have reached Discord without its answer', () => {
  it('can be resolved by posting again with its nonce for a few minutes, and not after', () => {
    expect(nonceFresh(1_000, 1_000 + NONCE_WINDOW_MS - 1)).toBe(true);
    expect(nonceFresh(1_000, 1_000 + NONCE_WINDOW_MS)).toBe(false);
    // The end-to-end run's faster clock shortens it the way it shortens every wait.
    expect(nonceFresh(0, 4_000, 100)).toBe(false);
    expect(nonceFresh(0, 2_000, 100)).toBe(true);
  });
  it('takes at most four calls to resolve: the post and the delete, each with a retry', () => {
    expect(BOARD_NONCE_WORST).toBe(2 * BOARD_REMOVE_WORST);
  });
});

describe('the note about an undelivered message', () => {
  it('is shown for a day', () => {
    expect(noteFresh(1000, 1000 + DELIVERY_NOTE_MS - 1)).toBe(true);
    expect(noteFresh(1000, 1000 + DELIVERY_NOTE_MS)).toBe(false);
  });
});

describe('the boards’ share of the calls', () => {
  it('leaves the cards and the messages their room whatever the boards did', () => {
    // The emojis take 1; after the boards' share the cards still fit a night's worst case, and the messages keep their reserve.
    expect(1 + BOARD_CALLS + CARD_WORST).toBeLessThanOrEqual(CARD_CAP);
    expect(dmRoom(CARD_CAP, 0)).toBeGreaterThanOrEqual(DM_RESERVE);
  });
  it('fits each piece of board work in a fresh run, so a run always makes progress', () => {
    for (const worst of [BOARD_POST_WORST, BOARD_EDIT_WORST, BOARD_REMOVE_WORST, BOARD_PIN_WORST]) {
      expect(boardFits(1, 1, worst)).toBe(true);
      expect(worst).toBeLessThanOrEqual(BOARD_CALLS);
    }
    // A repost after "unknown message" is an edit and a post with a pin, each with a retry at worst.
    expect(BOARD_EDIT_WORST).toBeGreaterThanOrEqual(2 + BOARD_POST_WORST);
  });
  it('starts work only while its worst case fits, in the board share and in the run', () => {
    expect(boardFits(1 + BOARD_CALLS - 3, 1, 3)).toBe(true);
    expect(boardFits(1 + BOARD_CALLS - 2, 1, 3)).toBe(false);
    // The cards used nearly everything before the boards began: the run's cap still holds.
    expect(boardFits(CARD_CAP - 2, CARD_CAP - 2, 3)).toBe(false);
    expect(boardFits(CARD_CAP - 3, CARD_CAP - 3, 3)).toBe(true);
  });
  it('gets through more channels than one run holds, in several runs, none over the cap', () => {
    let left = 25; // channels each needing a post and a pin
    let runs = 0;
    while (left > 0) {
      let used = 1;
      const start = used;
      while (left > 0 && boardFits(used, start, BOARD_POST_WORST)) {
        used += 2;
        left -= 1;
      }
      expect(used).toBeLessThanOrEqual(CARD_CAP);
      expect(used - start).toBeLessThanOrEqual(BOARD_CALLS + 1);
      runs += 1;
      expect(runs).toBeLessThan(20);
    }
    expect(runs).toBeGreaterThan(1);
  });
});

describe('what an error means for a board', () => {
  it('reposts only when Discord says the message is unknown', () => {
    expect(boardOutcome({ status: 404, code: 10008 })).toBe('gone');
    expect(boardOutcome({ status: 404, code: 10003 })).toBe('access');
    expect(boardOutcome({ status: 404 })).toBe('retry');
  });
  it('keeps the record when the channel is missing or the permission is gone', () => {
    expect(boardOutcome({ status: 403 })).toBe('access');
    expect(boardOutcome({ status: 403, code: 50013 })).toBe('access');
    expect(boardOutcome({ status: 403, code: 50001 })).toBe('access');
    expect(boardOutcome({ status: 404, code: 10003 })).toBe('access');
  });
  it('backs off on Discord’s limit for edits to old messages, and treats it as nothing lost', () => {
    expect(boardOutcome({ status: 400, code: 30046 })).toBe('later');
  });
  it('waits on a 429, halts on a 401, and tries again after trouble on Discord’s side', () => {
    expect(boardOutcome({ status: 429 })).toBe('wait');
    expect(boardOutcome({ status: 401 })).toBe('halt');
    expect(boardOutcome({ status: 502 })).toBe('retry');
    expect(boardOutcome({})).toBe('retry');
  });
  it('backs off 30 seconds, 2 minutes, 8, 32, then an hour', () => {
    expect([1, 2, 3, 4, 5, 9].map((n) => boardBackoff(n))).toEqual([30_000, 120_000, 480_000, 1_920_000, 3_600_000, 3_600_000]);
    expect(boardBackoff(2, 100)).toBe(1_200);
  });
});

describe('gathering edits', () => {
  it('lets the first edit go at once and holds the next until the gap has passed', () => {
    expect(nextBoardEdit(undefined, 1_000)).toBe(1_000);
    expect(nextBoardEdit(1_000, 2_000)).toBe(1_000 + BOARD_EDIT_GAP_MS);
    expect(nextBoardEdit(1_000, 1_000 + BOARD_EDIT_GAP_MS + 1)).toBe(1_000 + BOARD_EDIT_GAP_MS + 1);
  });
  it('is several seconds, as Discord’s limit on edits to old messages needs', () => {
    expect(BOARD_EDIT_GAP_MS).toBeGreaterThanOrEqual(3_000);
  });
});

describe('pinning', () => {
  it('asks for the Pin Messages permission, which Manage Messages no longer covers', () => {
    expect(PIN_MESSAGES_PERMISSION).toBe(0x0008000000000000n);
  });
  it('stops asking after a refusal or a full channel, and after a few other failures', () => {
    expect(pinRefused({ status: 403, code: 50013 })).toBe(true);
    expect(pinRefused({ status: 403 })).toBe(true);
    expect(pinRefused({ status: 400, code: 30003 })).toBe(true);
    expect(pinRefused({ status: 502 })).toBe(false);
    expect(PIN_TRIES).toBeGreaterThan(1);
  });
});
