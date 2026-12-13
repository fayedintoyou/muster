import { describe, expect, it } from 'vitest';
import {
  AUTH_HOLD_MS,
  CARD_CAP,
  CARD_WORST,
  DELIVERY_NOTE_MS,
  DM_CALLS,
  DM_RESERVE,
  MAX_TRIES,
  SUBREQUEST_CAP,
  SUBREQUEST_LIMIT,
  aboutOldNight,
  backoff,
  cardFits,
  classify,
  dmRoom,
  dmWorstCost,
  fromOutbox,
  holdFor,
  inOrder,
  noteFresh,
  noticeKey,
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

describe('the note about an undelivered message', () => {
  it('is shown for a day', () => {
    expect(noteFresh(1000, 1000 + DELIVERY_NOTE_MS - 1)).toBe(true);
    expect(noteFresh(1000, 1000 + DELIVERY_NOTE_MS)).toBe(false);
  });
});
