import { expect, it } from 'vitest';
import { fillPool } from './fillPool';
import { raidsOf, nightsOf } from './event';
import { eventKey, roster } from './signup';
import type { Person } from './types';

const poll = { title: 'Guild', mode: 'weekly' as const, tz: 'UTC', slot: 30 as const, roles: ['healer'], size: 10, makeup: {} };
const people = ['regular', 'guest', 'away', 'busy', 'declined'].map((id): Person => ({
  id, name: id, roles: ['healer'], cls: '', specs: [], spec: '', note: '', marks: { 'w4/1200': 2, 'w4/1230': 2 },
  level60: true, hasPassword: false, discord: false, alts: [], updated: 0,
}));
const raid = { start: 'w4/1200', minutes: 60, skips: [], version: 1 };
const team = { id: 'ember', name: 'Ember', size: 10, makeup: {}, closed: false, members: ['regular'], raid };
const date = '2026-12-17';
const absences = { away: [{ from: date, to: date, note: 'private' }] };
const answers = { people: { declined: { status: 'out' as const, at: 1 } }, moves: {} };

function suggestions(closed: boolean, otherStart: number) {
  const state = {
    poll, people, raid: null, events: [],
    teams: [{ ...team, closed }, { ...team, id: 'other', raid: { ...raid, start: `w4/${otherStart}` } }],
    signups: {
      [eventKey('ember', date)]: answers,
      [eventKey('other', date)]: { people: { busy: { status: 'late' as const, late: 15, at: 1 } }, moves: {} },
    },
  };
  const of = raidsOf(state, people.map((p) => p.id))[0];
  const night = nightsOf(poll, of, Date.parse(date), 1)[0];
  const original = roster(people, answers, raid, of.seats, poll, null);
  const result = fillPool(state, of, night, original, absences);
  expect(original.unanswered.map((p) => p.id)).toEqual(['regular']);
  return result.unanswered.map((p) => p.id);
}

it('includes eligible guild substitutes without exposing absences or suggesting overlapping signups', () => {
  expect(suggestions(false, 1230)).toEqual(['regular', 'guest']);
  expect(suggestions(false, 1260)).toEqual(['regular', 'guest', 'busy']);
  expect(suggestions(true, 1260)).toEqual(['regular']);
});
