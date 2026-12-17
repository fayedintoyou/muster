import { describe, expect, it } from 'vitest';
import { type OneOff, raidsOf } from './event';
import { GAME_PREFIX, gameCalendarText, gameNights } from './gameCalendar';

// The text an officer pastes into the Muster Roll addon. addon/tests/fixture.txt is what this produces, and the
// addon's own test (luajit addon/tests/run.lua) reads that same file, so the two sides can't drift apart.

const poll = { id: 'hub1', title: 'Lantern Company', mode: 'weekly' as const, tz: 'America/New_York', realm: 'America/Chicago' };
// Tuesday December 15, 2026, noon on the server.
const now = Date.UTC(2026, 11, 15, 18, 0);

const event = (o: Partial<OneOff> & Pick<OneOff, 'id' | 'name' | 'at'>): OneOff => ({
  minutes: 120, size: 20, makeup: {}, team: null, note: '', off: false, version: 1, ...o,
});
const events: OneOff[] = [
  // Sundays 7:30pm Eastern, with the 27th called off.
  event({ id: 'hyjal1', name: 'Hyjal Summit', at: Date.UTC(2026, 11, 21, 0, 30), repeat: 'weekly', skips: ['2026-12-27'] }),
  // A name the game would read as a colour code, and one longer than its calendar keeps.
  event({ id: 'barrow', name: 'Barrow Deeps |cffff0000Murky|r and friends', at: Date.UTC(2026, 11, 19, 2, 0), note: 'Bring flasks.' }),
  event({ id: 'onyxia', name: 'Onyxia', at: Date.UTC(2026, 11, 20, 1, 0), off: true }),
  // Past the three weeks sent.
  event({ id: 'later1', name: 'Far off', at: Date.UTC(2027, 0, 20, 1, 0) }),
];
const raids = raidsOf({ poll, raid: null, teams: [], events }, []);
const where = (owner: string) => (owner === 'barrow' ? '#murky on Discord' : '#signups on Discord');

describe('the text for the game', () => {
  const nights = gameNights(poll, raids, where, now);

  it('lists three weeks of nights in server time, called-off ones marked', () => {
    expect(nights.map((n) => `${n.key} ${n.m}/${n.d} ${n.hour}:${String(n.minute).padStart(2, '0')}${n.off ? ' off' : ''}`)).toEqual([
      'barrow/2026-12-18 12/18 20:00',
      'onyxia/2026-12-19 12/19 19:00 off',
      'hyjal1/2026-12-20 12/20 18:30',
      'hyjal1/2026-12-27 12/27 18:30 off',
      'hyjal1/2027-01-03 1/3 18:30',
    ]);
  });

  it('says where to sign up, and keeps to what the game can show', () => {
    expect(nights[0].title).toBe('Barrow Deeps cffff0000Murky r a');
    expect(nights[0].description).toBe('Sign up in #murky on Discord. Bring flasks.');
    expect(nights[2].description).toBe('Sign up in #signups on Discord.');
  });

  it('matches the file the addon is tested against', async () => {
    const text = gameCalendarText(poll.id, nights, now);
    expect(text.startsWith(GAME_PREFIX)).toBe(true);
    await expect(`${text}\n`).toMatchFileSnapshot('../../addon/tests/fixture.txt');
  });
});
