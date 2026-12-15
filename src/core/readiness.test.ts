import { describe, expect, it } from 'vitest';
import { type EventSignups, roster } from './signup';
import { agenda, candidates, nextFor, placeOf, readiness, standing } from './readiness';
import type { Person } from './types';

// Ember Hall, from docs/ux/officers.md: a 10 of 2 tanks, 3 healers and 5 dps, Thursdays. Eight are seated;
// one healer and one dps short.
const raid = { start: 'w4/1200', minutes: 60 };
const poll = { size: 10, makeup: { tank: 2, healer: 3 }, slot: 30 as const, roles: ['tank', 'healer', 'dps'], mode: 'weekly' as const };
const FREE = { 'w4/1200': 2, 'w4/1230': 2 } as const;
const IF_NEEDED = { 'w4/1200': 2, 'w4/1230': 1 } as const;

function p(id: string, roles: string[], cls = '', marks: Record<string, 1 | 2> = {}, alts: Person['alts'] = []): Person {
  return { id, name: id, roles, cls, specs: [], spec: '', note: '', level60: true, marks, hasPassword: false, discord: false, alts, updated: 0 };
}

const people = [
  p('Hrolf', ['tank'], 'warrior'),
  p('Senna', ['tank'], 'warrior'),
  p('Wren', ['healer'], 'priest'),
  p('Aldric', ['healer'], 'paladin'),
  p('Kestrel', ['dps'], 'hunter'),
  p('Pip', ['dps'], 'rogue'),
  p('Yara', ['dps'], 'mage'),
  p('Doran', ['dps'], 'warlock'),
  p('Brannoc', ['healer'], 'priest'),
  p('Ilsabet', ['healer'], 'druid'),
  p('Moira', ['healer'], 'paladin', FREE),
  p('Tamsin', ['dps'], 'mage', FREE),
  p('Orrin', ['dps'], 'rogue', IF_NEEDED),
  p('Nell', ['healer'], 'shaman'),
  p('Gil', ['dps'], 'warrior', FREE, [{ id: 'gilly1', name: 'Gilly', cls: 'priest', specs: ['holy'], roles: ['healer'] }]),
  p('Fen', ['healer'], 'druid', FREE),
  p('Corwin', ['healer'], 'priest', FREE),
];
const team = { members: people.map((x) => x.id), size: 10, makeup: { tank: 2, healer: 3 } };
const inAt = (at: number) => ({ status: 'in' as const, at });
const event: EventSignups = {
  people: {
    Hrolf: inAt(1),
    Senna: inAt(2),
    Wren: inAt(3),
    Aldric: inAt(4),
    Kestrel: inAt(5),
    Pip: inAt(6),
    Yara: inAt(7),
    Doran: inAt(8),
    Brannoc: inAt(9),
    Ilsabet: { status: 'tentative', at: 10, note: 'can flex heal' },
    Fen: { status: 'out', at: 11 },
  },
  // Benched by an officer, so he waits on standby though a healer seat is empty.
  moves: { Brannoc: 'bench' },
};
const absences = { night: '2026-12-17', of: { Corwin: [{ from: '2026-12-14', to: '2026-12-20', note: 'holiday' }] }, elsewhere: null };
const r = roster(people, event, raid, team, poll, absences);

describe('readiness', () => {
  it('says 8 of 10, one healer and one dps short', () => {
    expect(readiness(r.seating)).toEqual({ seated: 8, size: 10, short: { healer: 1, dps: 1 } });
  });

  it('has no size and nothing short for a raid of no set size', () => {
    const open = roster(people, event, raid, null, { ...poll, size: 0, makeup: {} }, null);
    expect(readiness(open.seating)).toMatchObject({ size: 0, short: {} });
  });
});

describe('who could fill a seat', () => {
  const healers = candidates(r, people, event, 'healer', poll.roles);

  it('lists standby before maybe before usually free, then free if needed, and not usually free last', () => {
    expect(healers.map((c) => [c.id, c.reason])).toEqual([
      ['Brannoc', 'standby'],
      ['Ilsabet', 'maybe'],
      ['Moira', 'usually free'],
      ['Gil', 'usually free'],
      ['Nell', 'not usually free'],
    ]);
    const dps = candidates(r, people, event, 'dps', poll.roles);
    expect(dps.map((c) => [c.id, c.reason])).toEqual([
      ['Tamsin', 'usually free'],
      ['Gil', 'usually free'],
      ['Orrin', 'free if needed'],
    ]);
  });

  it('only a standby can be seated; usual hours are never a yes', () => {
    expect(healers.filter((c) => c.seatable).map((c) => c.id)).toEqual(['Brannoc']);
  });

  it('carries the night’s note and the alt that plays the role', () => {
    expect(healers.find((c) => c.id === 'Ilsabet')?.note).toBe('can flex heal');
    expect(healers.find((c) => c.id === 'Gil')).toMatchObject({ as: 'gilly1', name: 'Gilly', cls: 'priest' });
  });

  it('never lists the seated, the out or the away', () => {
    const ids = healers.map((c) => c.id);
    for (const id of ['Wren', 'Aldric', 'Fen', 'Corwin']) expect(ids).not.toContain(id);
  });

  it('treats someone away who answers in for the night as answered', () => {
    const back = { ...event, people: { ...event.people, Corwin: { status: 'tentative' as const, at: 12 } } };
    const again = roster(people, back, raid, team, poll, absences);
    expect(candidates(again, people, back, 'healer', poll.roles).map((c) => c.id)).toContain('Corwin');
  });

  it('on a team-only raid, never lists anyone off the team', () => {
    const closed = { ...team, members: team.members.filter((id) => id !== 'Moira'), closed: true };
    const only = roster(people, event, raid, closed, poll, absences);
    expect(candidates(only, people, event, 'healer', poll.roles).map((c) => c.id)).not.toContain('Moira');
  });
});

describe('your standing for a night', () => {
  it('keeps the answer and the seat apart', () => {
    expect(standing(event.people.Wren, placeOf(r, 'Wren'))).toEqual({ answer: 'in', seat: 'seated as healer' });
    expect(standing(event.people.Brannoc, placeOf(r, 'Brannoc'))).toEqual({ answer: 'in', seat: 'standby' });
    expect(standing({ status: 'late', late: 30 }, { kind: 'seated', role: 'dps' })).toEqual({ answer: '30 min late', seat: 'seated as dps' });
    expect(standing(event.people.Ilsabet, placeOf(r, 'Ilsabet'))).toEqual({ answer: 'maybe', seat: '' });
    expect(standing(undefined, placeOf(r, 'Moira'))).toEqual({ answer: 'not answered', seat: '' });
    expect(standing(undefined, placeOf(r, 'Corwin'), true)).toEqual({ answer: 'away', seat: '' });
  });
});

describe('the overview’s nights', () => {
  const H = 60 * 60 * 1000;
  const NOW = Date.UTC(2026, 11, 13, 12);
  const night = (owner: string, inHours: number, extra: { off?: boolean; eligible?: boolean; status?: 'in' | 'out' } = {}) => ({
    owner,
    night: { night: `n${inHours}`, start: NOW + inHours * H, end: NOW + (inHours + 3) * H, off: extra.off ?? false },
    eligible: extra.eligible ?? true,
    status: extra.status,
  });

  it('leads with the soonest night you can come to, past called-off, team-only and ones you’re out of', () => {
    const nights = [night('a', 2, { off: true }), night('b', 4, { eligible: false }), night('c', 6, { status: 'out' }), night('d', 30, { status: 'in' }), night('e', 8)];
    expect(nextFor(nights, NOW)?.owner).toBe('e');
    expect(nextFor([night('a', 2, { off: true })], NOW)).toBeNull();
    // A night under way is still next.
    expect(nextFor([night('a', -1)], NOW)?.owner).toBe('a');
    expect(nextFor([night('a', -4)], NOW)).toBeNull();
  });

  it('lists the coming two weeks, soonest first, without the night shown above', () => {
    const nights = [night('far', 24 * 20), night('b', 30), night('a', 5), night('c', 24 * 10), night('gone', -10)];
    const next = nights[2];
    expect(agenda(nights, NOW, { skip: next, least: 1 }).map((n) => n.owner)).toEqual(['b', 'c']);
    // Always at least the soonest few, however far.
    expect(agenda(nights, NOW, { skip: next, least: 3 }).map((n) => n.owner)).toEqual(['b', 'c', 'far']);
  });
});
