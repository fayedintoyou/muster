import * as Result from 'effect/Result';
import { describe, expect, it } from 'vitest';
import { type Team, validateRecruit } from './team';
import type { OneOff } from './event';
import type { EventSignups } from './signup';
import type { Alt, Person, Poll, PollState } from './types';
import { raidsOf } from './event';
import { applyRosterChange, placementOf } from './roster';
import { roster } from './signup';
import { hoursFit, matchesFilter, nightShort, regularComposition, roleFit, runTimes, teamRuns, teamSummary } from './teamview';

// The team summary members compare: composition, schedule in their own time, next night, and fit.

const NY = 'America/New_York';
const CHICAGO = 'America/Chicago';
const BERLIN = 'Europe/Berlin';

const poll: Poll = {
  id: 'hub1',
  created: 0,
  updated: 0,
  title: 'Lantern Company',
  notes: '',
  mode: 'weekly',
  days: ['w2', 'w4'],
  start: 19 * 60,
  end: 0,
  slot: 30,
  tz: NY,
  realm: CHICAGO,
  roles: ['tank', 'healer', 'dps'],
  classes: ['warrior', 'priest', 'druid', 'mage'],
  length: 180,
  size: 10,
  makeup: { tank: 2, healer: 3 },
  discordOnly: false,
  closed: false,
};

function person(id: string, cls: string, specs: string[], roles: string[], marks: Person['marks'] = {}, alts: Alt[] = []): Person {
  return { id, name: id, roles, cls, specs, spec: '', note: '', level60: true, marks, hasPassword: false, discord: false, alts, updated: 0 };
}

const tank = (id: string) => person(id, 'warrior', ['protection'], ['tank']);
const healer = (id: string) => person(id, 'priest', ['holy'], ['healer']);
const dps = (id: string) => person(id, 'mage', ['frost'], ['dps']);

// Thursday 8–11pm in New York: the slot key's number is New York minutes after Thursday's midnight.
const THURSDAY_RAID = { start: 'w4/1200', minutes: 180, skips: [] as string[], version: 1 };

function team(over: Partial<Team> = {}): Team {
  return { id: 'ember1', name: 'Ember Hall', members: [], size: 10, makeup: { tank: 2, healer: 3 }, closed: false, raid: THURSDAY_RAID, ...over };
}

function state(over: Partial<PollState> = {}): PollState {
  return { poll, people: [], raid: null, teams: [], events: [], signups: {}, groups: {}, layouts: {}, officers: [], owners: [], version: 1, ...over };
}

// 2 tanks, 2 healers (one a druid who can also tank), 5 dps: 9 of a 2/3/5 ten.
const regulars = [
  tank('t1'),
  tank('t2'),
  healer('h1'),
  person('h2', 'druid', ['restoration', 'feral'], ['tank', 'healer', 'dps']),
  dps('d1'),
  dps('d2'),
  dps('d3'),
  dps('d4'),
  dps('d5'),
];
const ember = team({ members: regulars.map((p) => p.id) });

// Wednesday 16 December 2026, 7am in New York: the next raid is Thursday 17 December.
const WINTER = Date.UTC(2026, 11, 16, 12);

describe('regular composition', () => {
  it('reports 2 of 3 healers for a 2/2/5 roster against a 2/3/5 ten, counting a flex player once', () => {
    const c = regularComposition(ember, [ember], regulars);
    expect(c.counts).toEqual({ tank: 2, healer: 2, dps: 5 });
    expect(c.want).toEqual({ tank: 2, healer: 3, dps: 5 });
    expect(c.short).toEqual({ healer: 1 });
    expect(c.flex).toEqual([{ id: 'h2', role: 'healer', also: ['tank', 'dps'] }]);
  });

  it('has no quotas for a team of any size', () => {
    const c = regularComposition(team({ size: 0, makeup: {}, members: ['t1', 'd1'] }), [], regulars);
    expect(c.want).toBeNull();
    expect(c.short).toEqual({});
  });

  it('can field two tanks in each ten and only two in the combined twenty', () => {
    const flex = (id: string) => person(id, 'warrior', ['fury', 'protection'], ['dps', 'tank']);
    const players = [tank('a'), tank('b'), flex('c'), flex('d')];
    const parent = team({ id: 'main', size: 20, members: ['a', 'b', 'c', 'd'] });
    const first = team({ id: 'one', parent: 'main', members: ['a', 'c'], specByMember: { c: 'protection' } });
    const second = team({ id: 'two', parent: 'main', members: ['b', 'd'], specByMember: { d: 'protection' } });
    const count = (t: Team) => regularComposition(t, [parent, first, second], players).counts;
    expect(count(first).tank).toBe(2);
    expect(count(second).tank).toBe(2);
    expect(count(parent)).toMatchObject({ tank: 2, dps: 2 });
    expect(players[2].specs).toEqual(['fury', 'protection']);
    // Removing an available spec must also remove its effect on the roster.
    players[2].specs = ['fury'];
    expect(count(first).tank).toBe(1);
  });

  it('counts a sub-group’s members on its parent once', () => {
    const parent = team({ id: 'par123', members: ['t1'], size: 20, makeup: { tank: 2, healer: 5 } });
    const child = team({ id: 'chi123', parent: 'par123', members: ['t1', 'h1'], raid: null });
    expect(regularComposition(parent, [parent, child], regulars).members.map((p) => p.id)).toEqual(['t1', 'h1']);
  });
});

describe('roster changes', () => {
  const people = [person('c', 'warrior', ['fury', 'protection'], ['tank', 'dps']), dps('d')];
  const teams = [
    team({ id: 'main', size: 20, specByMember: { c: 'protection' } }),
    team({ id: 'one', parent: 'main', members: ['c'], specByMember: { c: 'protection' } }),
    team({ id: 'two', parent: 'main', members: ['c', 'd'] }),
  ];
  const at = (id: string, list: Team[]) => placementOf(id, 'main', list);

  it('saves nothing when anyone it names has moved since', () => {
    const before = structuredClone(teams);
    const result = applyRosterChange(teams, people, {
      family: 'main',
      was: { c: at('c', teams), d: { teams: ['one'], specs: {} } },
      now: { c: { teams: [], specs: {} }, d: { teams: ['two'], specs: {} } },
    });
    expect(result).toMatchObject({ ok: false, conflict: true });
    expect(teams).toEqual(before);
  });

  it('is undone by swapping was and now, for someone on both tens with their roles', () => {
    const was = { c: at('c', teams) };
    // A role that's their main is never stored, and the undo still finds them where the change left them.
    const now = { c: { teams: ['two'], specs: { two: 'fury' } } };
    const moved = applyRosterChange(teams, people, { family: 'main', was, now });
    if (!moved.ok) throw new Error(moved.error);
    expect(at('c', moved.teams)).toEqual({ teams: ['two'], specs: {} });
    const undone = applyRosterChange(moved.teams, people, { family: 'main', was: now, now: was });
    if (!undone.ok) throw new Error(undone.error);
    expect(at('c', undone.teams)).toEqual(was.c);
    expect(at('d', undone.teams)).toEqual(at('d', teams));
  });
});

describe('seating by the team’s roles', () => {
  const alt: Alt = { id: 'alt1', name: 'Cee', cls: 'warrior', specs: ['protection', 'fury'], roles: ['tank', 'dps'] };
  const c = person('c', 'warrior', ['protection', 'fury'], ['tank', 'dps'], {}, [alt]);
  const teams = [
    team({ id: 'main', size: 20, specByMember: { c: 'fury' } }),
    team({ id: 'one', parent: 'main', members: ['c'] }),
  ];
  const seatOf = (owner: string, answer: Partial<EventSignups['people'][string]> = {}) => {
    const of = raidsOf(state({ people: [c], teams }), ['c']).find((r) => r.owner === owner)!;
    const event: EventSignups = { people: { c: { status: 'in', at: 1, ...answer } }, moves: {} };
    return roster([c], event, of.raid, of.seats, poll, null).seating.seated[0].role;
  };

  it('seats someone as each team has them, their main where it says nothing', () => {
    expect(seatOf('main')).toBe('dps');
    expect(seatOf('one')).toBe('tank');
  });

  it('lets a night’s own spec or alt win over the team’s', () => {
    expect(seatOf('main', { specs: ['protection'] })).toBe('tank');
    expect(seatOf('main', { as: 'alt1' })).toBe('tank');
  });
});

describe('open spots', () => {
  it('are never counted as people, never seated, but a no-size team wants their role', () => {
    const spot = { id: 'sp1', role: 'healer', cls: 'druid', specs: ['restoration'] };
    const held = team({ members: regulars.map((p) => p.id), spots: [spot] });
    const s = teamSummary(state({ people: regulars, teams: [held] }), held, { now: WINTER });
    expect(s.composition.counts).toEqual({ tank: 2, healer: 2, dps: 5 });
    expect(s.composition.open).toEqual({ tank: 0, healer: 1, dps: 0 });
    expect(s.composition.short).toEqual({ healer: 1 });
    expect(s.wanted).toContain('healer');
    const [raid] = raidsOf(state({ people: regulars, teams: [held] }), regulars.map((p) => p.id));
    expect(raid.seats?.members).toEqual(held.members);
    // With no size the roster is short of nothing, so the spot alone says what's wanted.
    const open = team({ size: 0, makeup: {}, members: ['t1'], spots: [spot] });
    expect(teamSummary(state({ people: regulars, teams: [open] }), open, { now: WINTER }).wanted).toEqual(['healer']);
  });
});

describe('recruiting declarations', () => {
  const ids = new Set(['rowan', 'h1']);

  it('is undeclared until an officer says otherwise', () => {
    expect(validateRecruit(null, ids)).toEqual(Result.succeed(null));
    expect(validateRecruit({ status: null }, ids)).toEqual(Result.succeed(null));
    expect(teamSummary(state({ people: regulars, teams: [ember] }), ember, { now: WINTER }).team.recruit).toBeUndefined();
  });

  it('keeps the roles wanted, a short note and a contact in the hub', () => {
    const r = validateRecruit({ status: 'recruiting', roles: ['dps', 'healer', 'healer'], note: '  Thursday   healer ', contact: 'rowan' }, ids, 5);
    expect(r).toEqual(Result.succeed({ status: 'recruiting', roles: ['healer', 'dps'], note: 'Thursday healer', contact: 'rowan', updated: 5 }));
  });

  it('allows substitutes welcome and closed, and closed wants no roles', () => {
    expect(validateRecruit({ status: 'subs', roles: ['tank'] }, ids, 1)).toMatchObject({ _tag: 'Success', success: { status: 'subs', roles: ['tank'], contact: null } });
    expect(validateRecruit({ status: 'closed', roles: ['tank'], contact: 'rowan', note: 'old' }, ids, 1))
      .toMatchObject({ _tag: 'Success', success: { status: 'closed', roles: [], contact: null, note: '' } });
    expect(Result.isSuccess(validateRecruit({}, ids))).toBe(false);
  });

  it('turns away unknown statuses, roles and contacts', () => {
    expect(Result.isSuccess(validateRecruit({ status: 'open' }, ids))).toBe(false);
    expect(Result.isSuccess(validateRecruit({ status: 'recruiting', roles: ['bard'] }, ids))).toBe(false);
    expect(Result.isSuccess(validateRecruit({ status: 'recruiting', contact: 'stranger' }, ids))).toBe(false);
    expect(Result.isSuccess(validateRecruit({ status: 'recruiting', note: 7 }, ids))).toBe(false);
    expect(Result.isSuccess(validateRecruit('recruiting', ids))).toBe(false);
  });

  it('cuts a long note to the limit', () => {
    const r = validateRecruit({ status: 'subs', note: 'x'.repeat(500) }, ids);
    expect(Result.isSuccess(r) && r.success?.note.length).toBe(120);
  });
});

describe('next night', () => {
  const key = 'ember1/2026-12-17';
  const coming = (ids: string[], out: string[] = []): EventSignups => ({
    people: Object.fromEntries([
      ...ids.map((id, i) => [id, { status: 'in' as const, at: i }]),
      ...out.map((id, i) => [id, { status: 'out' as const, at: 100 + i }]),
    ]),
    moves: {},
  });

  it('changes only the dated need when a regular dps marks out', () => {
    const s = teamSummary(
      state({ people: regulars, teams: [ember], signups: { [key]: coming(['t1', 't2', 'h1', 'h2', 'd1', 'd2', 'd3', 'd4'], ['d5']) } }),
      ember,
      { now: WINTER },
    );
    expect(s.next?.night.night).toBe('2026-12-17');
    expect(s.next?.roster.seating.seated.length).toBe(8);
    expect(nightShort(s.next!.roster)).toEqual({ healer: 1, dps: 1 });
    // The regular roster still reads 5 of 5 dps.
    expect(s.composition.counts.dps).toBe(5);
    expect(s.composition.short).toEqual({ healer: 1 });
  });

  it('never seats a flex player twice', () => {
    // The druid could tank or heal, but takes one seat: with no other tanks the night still needs one.
    const s = teamSummary(state({ people: regulars, teams: [ember], signups: { [key]: coming(['t1', 'h2']) } }), ember, { now: WINTER });
    expect(s.next?.roster.seating.seated.length).toBe(2);
    const short = nightShort(s.next!.roster);
    // Two of the five tank and healer seats are taken, whichever the druid sits in.
    expect((short.tank ?? 0) + (short.healer ?? 0)).toBe(3);
  });

  it('skips a called-off night', () => {
    const skipped = team({ ...ember, raid: { ...THURSDAY_RAID, skips: ['2026-12-17'] } });
    const s = teamSummary(state({ people: regulars, teams: [skipped] }), skipped, { now: WINTER });
    expect(s.next?.night.night).toBe('2026-12-24');
  });

  it('says team only to someone not on a closed run, and not to its members', () => {
    const closed = team({ ...ember, closed: true });
    const st = state({ people: [...regulars, dps('visitor')], teams: [closed] });
    expect(teamSummary(st, closed, { now: WINTER, meId: 'visitor' }).next?.teamOnly).toBe(true);
    st.signups[key] = { ...coming(['visitor', 'd1']), guests: ['visitor'] };
    const approved = teamSummary(st, closed, { now: WINTER, meId: 'visitor' }).next!;
    expect(approved.teamOnly).toBe(false);
    expect(approved.roster.seating.seated.map(s => s.id)).toContain('visitor');
    const full = roster(st.people, st.signups[key], THURSDAY_RAID, { ...closed, size: 1, makeup: {} }, poll, null);
    expect(full.standby).toEqual(['visitor']);
    expect(teamSummary(st, closed, { now: WINTER + 7 * 86_400_000, meId: 'visitor' }).next?.teamOnly).toBe(true);
    expect(teamSummary(st, closed, { now: WINTER, meId: 'd1' }).next?.teamOnly).toBe(false);
  });
});

describe('schedules', () => {
  it('has no runs while unscheduled', () => {
    const s = teamSummary(state({ people: regulars, teams: [team({ raid: null })] }), team({ raid: null }), { now: WINTER });
    expect(s.recurring).toEqual([]);
    expect(s.oneOffs).toEqual([]);
    expect(s.next).toBeNull();
  });

  it('lists several weekly nights and keeps one-off dates apart, leaving out called-off events', () => {
    const event = (id: string, over: Partial<OneOff>): OneOff => ({
      id,
      name: id,
      at: Date.UTC(2026, 11, 19, 1),
      minutes: 120,
      size: 0,
      makeup: {},
      team: 'ember1',
      note: '',
      off: false,
      version: 1,
      ...over,
    });
    const events = [
      event('tues01', { repeat: 'weekly', at: Date.UTC(2026, 11, 16, 1) }),
      event('pug001', { at: Date.UTC(2026, 11, 20, 1) }),
      event('gone01', { off: true }),
      event('other1', { team: 'wick01' }),
    ];
    const s = teamSummary(state({ people: regulars, teams: [ember], events }), ember, { now: WINTER });
    expect(s.recurring.map((r) => r.run.owner)).toEqual(['ember1', 'tues01']);
    expect(s.oneOffs.map((r) => r.run.owner)).toEqual(['pug001']);
    // Thursday the 17th comes before the Tuesday event's next night, the 22nd.
    expect(s.next?.run.owner).toBe('ember1');
    expect(s.recurring[1].next?.night).toBe('2026-12-22');
  });

  it('drops a one-off night that’s over', () => {
    const past: OneOff = { id: 'past01', name: 'Past', at: Date.UTC(2026, 11, 10, 1), minutes: 60, size: 0, makeup: {}, team: 'ember1', note: '', off: false, version: 1 };
    expect(teamRuns(state({ teams: [ember], events: [past] }), ember, WINTER).map((r) => r.run.owner)).toEqual(['ember1']);
  });
});

describe('a Thursday 8–11pm Eastern raid on other clocks', () => {
  const nextOn = (now: number) => teamRuns(state({ teams: [ember] }), ember, now)[0].next!;

  it('reads Thursday 7–10pm in Central, which is also server time', () => {
    const t = runTimes(nextOn(WINTER), CHICAGO, CHICAGO);
    expect([t.local.weekday, t.local.minutes, t.localEnd.minutes]).toEqual([4, 19 * 60, 22 * 60]);
    expect(t.server).toBeNull();
  });

  it('reads Friday 2–5am in Berlin, with Thursday 7pm server time on its own day', () => {
    const t = runTimes(nextOn(WINTER), BERLIN, CHICAGO);
    expect([t.local.weekday, t.local.d, t.local.minutes, t.localEnd.minutes]).toEqual([5, 18, 120, 300]);
    expect([t.server?.weekday, t.server?.minutes]).toEqual([4, 19 * 60]);
    expect(t.serverOtherDay).toBe(true);
  });

  it('follows the weeks the clocks change on different dates', () => {
    // US clocks went forward on 8 March 2026, Berlin's on 29 March; US back on 1 November, Berlin's 25 October.
    for (const [now, minutes] of [
      [Date.UTC(2026, 2, 11, 12), 60],
      [Date.UTC(2026, 6, 15, 12), 120],
      [Date.UTC(2026, 9, 28, 12), 60],
      [Date.UTC(2026, 10, 4, 12), 120],
    ] as const) {
      const n = nextOn(now);
      const berlin = runTimes(n, BERLIN, CHICAGO);
      expect([berlin.local.weekday, berlin.local.minutes]).toEqual([5, minutes]);
      // Central keeps the same hour as Eastern all year.
      expect(runTimes(n, CHICAGO, CHICAGO).local.minutes).toBe(19 * 60);
    }
  });
});

describe('hours fit', () => {
  const thursday = (from: number, to: number, mark: 1 | 2 = 2) =>
    Object.fromEntries(Array.from({ length: (to - from) / 30 }, (_, i) => [`w4/${from + i * 30}`, mark])) as Person['marks'];

  it('is unknown for a new visitor with no hours', () => {
    expect(hoursFit({}, THURSDAY_RAID, null, poll).kind).toBe('unknown');
  });

  it('fits only with every slot covered', () => {
    expect(hoursFit(thursday(1200, 1380), THURSDAY_RAID, null, poll)).toEqual({ kind: 'free', free: 180, ifNeeded: 0, total: 180 });
  });

  it('says partial for someone free for two of the three hours', () => {
    expect(hoursFit(thursday(1200, 1320), THURSDAY_RAID, null, poll)).toEqual({ kind: 'partial', free: 120, ifNeeded: 0, total: 180 });
  });

  it('tells if needed apart from free', () => {
    const marks = { ...thursday(1200, 1320), ...thursday(1320, 1380, 1) };
    expect(hoursFit(marks, THURSDAY_RAID, null, poll).kind).toBe('if needed');
  });

  it('says busy for hours on other nights', () => {
    expect(hoursFit({ 'w2/1200': 2 }, THURSDAY_RAID, null, poll).kind).toBe('busy');
  });

  it('finds the late slots of a run past midnight in the evening’s column', () => {
    // A one-off at 12:30am Friday, in a poll whose Thursday window runs past midnight.
    const marks = { 'w4/1470': 2, 'w4/1500': 2 } as Person['marks'];
    expect(hoursFit(marks, { start: '2026-12-18/30', minutes: 60 }, null, poll).kind).toBe('free');
  });

  it('reads a weekly event against that night’s date in a poll of dates', () => {
    const datesPoll = { ...poll, mode: 'dates' as const };
    const marks = { '2026-12-17/1200': 2, '2026-12-17/1230': 2 } as Person['marks'];
    expect(hoursFit(marks, { start: 'w4/1200', minutes: 60 }, { night: '2026-12-17' }, datesPoll).kind).toBe('free');
  });
});

describe('role fit and filters', () => {
  const ashvale: Alt = { id: 'alt1', name: 'Ashvale', cls: 'priest', specs: ['holy'], roles: ['healer'] };
  const main = person('me', 'mage', ['frost'], ['dps'], { ...Object.fromEntries([1200, 1230, 1260, 1290, 1320, 1350].map((m) => [`w4/${m}`, 2])) }, [ashvale]);

  it('names an eligible alt separately from the main', () => {
    expect(roleFit(main, ['healer', 'dps'])).toEqual({ main: ['dps'], alts: [{ alt: ashvale, roles: ['healer'] }] });
    expect(roleFit(main, ['tank'])).toEqual({ main: [], alts: [] });
  });

  it('filters by role, fit and declared recruiting without reordering', () => {
    const recruiting = team({ ...ember, id: 'rec123', name: 'Wick', recruit: { status: 'recruiting', roles: ['tank'], note: '', contact: null, updated: 0 } });
    const unscheduled = team({ ...ember, id: 'uns123', name: 'Later', raid: null, members: ['t1'] });
    const teams = [ember, recruiting, unscheduled];
    const st = state({ people: [...regulars, main], teams });
    const summaries = teams.map((t) => teamSummary(st, t, { now: WINTER, meId: 'me' }));
    const pick = (f: Parameters<typeof matchesFilter>[1]) => summaries.filter((s) => matchesFilter(s, f)).map((s) => s.team.name);
    expect(pick({ role: null, fits: false, recruiting: false })).toEqual(['Ember Hall', 'Wick', 'Later']);
    expect(pick({ role: 'tank', fits: false, recruiting: false })).toEqual(['Wick', 'Later']);
    expect(pick({ role: null, fits: true, recruiting: false })).toEqual(['Ember Hall', 'Wick']);
    expect(pick({ role: null, fits: false, recruiting: true })).toEqual(['Wick']);
    expect(summaries[0].roles).toEqual({ main: [], alts: [{ alt: ashvale, roles: ['healer'] }] });
  });

  it('respects the declared role even if the roster is short of a different role', () => {
    const recruit = { roles: ['tank'], note: '', contact: null, updated: 0 };
    const summary = (status: 'closed' | 'recruiting', roles = recruit.roles) => {
      const t = team({ ...ember, recruit: { ...recruit, roles, status } });
      return teamSummary(state({ people: regulars, teams: [t] }), t, { now: WINTER });
    };
    expect(summary('closed').wanted).toEqual([]);
    expect(summary('recruiting').wanted).toEqual(['tank']);
    expect(summary('recruiting', []).wanted).toEqual(['tank', 'healer', 'dps']);
  });

  it('never calls a short roster recruiting', () => {
    const s = teamSummary(state({ people: regulars, teams: [ember] }), ember, { now: WINTER });
    expect(s.wanted).toEqual(['healer']);
    expect(matchesFilter(s, { role: null, fits: false, recruiting: true })).toBe(false);
  });
});
