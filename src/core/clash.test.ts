import { expect, it } from 'vitest';
import { clashNotice, raidCard } from './card';
import { clashesFor, elsewhere, rosterFor } from './clash';
import { type OneOff, nightsOf, raidsOf } from './event';
import { eventKey } from './signup';
import type { Person, PollState } from './types';

const people = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id): Person => ({
  id, name: id, roles: ['dps'], cls: '', specs: [], spec: '', note: '', marks: {},
  level60: true, hasPassword: false, discord: false, alts: [], updated: 0,
}));
const poll = { id: 'poll', title: 'Guild', mode: 'weekly' as const, tz: 'UTC', realm: 'UTC', slot: 30 as const, roles: ['dps'], size: 5, makeup: {} };
const team = { id: 'murky', name: 'Murky', size: 5, makeup: {}, closed: false, members: people.map((p) => p.id), raid: null };
const friday = Date.parse('2026-12-18T20:30:00Z');
const night = (id: string, at: number, extra: Partial<OneOff> = {}): OneOff => ({
  id, name: id, at, minutes: 60, size: 5, makeup: {}, team: 'murky', note: '', off: false, version: 1, ...extra,
});
const hour = 3_600_000;
const events = [
  night('first', friday),
  night('second', friday),
  night('later', friday + hour), // starts as the first ends: the same date, no overlap in time
  night('off', friday, { off: true }),
];
const answer = (status: 'in' | 'late' | 'tentative' | 'out') => ({ status, at: 1 });
const state = {
  poll, people, raid: null, teams: [team], events,
  signups: {
    [eventKey('first', '2026-12-18')]: { people: { a: answer('in'), b: answer('late'), c: answer('tentative'), g: answer('in') }, moves: {} },
    [eventKey('second', '2026-12-18')]: { people: { g: answer('out') }, moves: {} },
    [eventKey('later', '2026-12-18')]: { people: { d: answer('in') }, moves: {} },
    [eventKey('off', '2026-12-18')]: { people: { e: answer('in') }, moves: {} },
  },
} as unknown as PollState;

it('does not count someone coming on an overlapping night as yet to answer', () => {
  const of = raidsOf(state, people.map((p) => p.id)).find((r) => r.owner === 'second')!;
  const n = nightsOf(poll, of, friday - hour, 1)[0];
  const r = rosterFor(state, of, n);
  // In or late elsewhere: not asked. Maybe, a night that only adjoins, a night called off: still asked.
  // g answered here (out), which wins over being in on the other night.
  expect(r.unanswered.map((u) => u.id)).toEqual(['c', 'd', 'e', 'f']);
  expect(r.elsewhere).toEqual(['a', 'b']);
  expect([...elsewhere(state, 'second', n)].sort()).toEqual(['a', 'b', 'g']);
  expect(r.out).toEqual(['g']);
  const restricted = { ...state, teams: [{ ...team, closed: true, members: ['b'] }] };
  expect([...elsewhere(restricted, 'second', n)]).toEqual(['b']);
  const key = eventKey('first', n.night);
  const approved = { ...restricted, signups: { [key]: { ...state.signups[key], guests: ['a'] } } };
  expect([...elsewhere(approved, 'second', n)].sort()).toEqual(['a', 'b']);
  const card = raidCard({
    poll, people, team: of.seats, raid: of.raid, night: n, event: state.signups[eventKey('second', n.night)],
    url: 'https://muster.test/e/poll', elsewhere: elsewhere(state, 'second', n),
  });
  expect(JSON.stringify(card)).toContain('0 of 5 seated · 4 yet to answer');
});

it('names the other nights someone is coming to over this one', () => {
  const night = { start: friday, end: friday + hour };
  expect(clashesFor(state, 'second', night, 'a')).toEqual([{ owner: 'first', night: '2026-12-18', name: 'first', start: friday, end: friday + hour }]);
  expect(clashesFor(state, 'second', night, 'b')).toHaveLength(1);
  // Maybe, back to back, called off, this night itself, or a sign-up a closed team no longer counts.
  for (const person of ['c', 'd', 'e', 'f']) expect(clashesFor(state, 'second', night, person)).toEqual([]);
  expect(clashesFor(state, 'first', night, 'a')).toEqual([]);
  expect(clashesFor({ ...state, teams: [{ ...team, closed: true, members: [] }] }, 'second', night, 'a')).toEqual([]);
  // A guest signing up on an alt or on standby is still the same player, including across midnight.
  const midnight = Date.parse('2026-12-19T00:00:00Z');
  const cross = {
    ...state,
    events: events.slice(0, 2).map((event, i) => ({ ...event, closed: true, at: midnight - i * hour / 2 })),
    teams: [{ ...team, members: [] }],
    signups: Object.fromEntries(['first/2026-12-19', 'second/2026-12-18'].map(key => [
      key, { guests: ['a'], people: { a: { ...answer('in'), as: 'alt' } }, moves: { a: 'bench' as const } },
    ])),
  };
  const clashes = clashesFor(cross, 'third', { start: midnight, end: midnight + hour }, 'a');
  expect(clashes.map(c => c.name)).toEqual(['second', 'first']);
  expect(clashNotice(clashes)).toContain('All sign-ups are saved.');

});
