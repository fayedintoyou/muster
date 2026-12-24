import * as Result from 'effect/Result';
import { describe, expect, it } from 'vitest';
import { attendanceForWindow, bestWindows, sharedSlots, tallySlots } from './best';
import { buildGrid } from './grid';
import { nextOccurrence, discordTimestamps } from './occurrence';
import { slotKeys } from './slots';
import { localTime, tzOffset, windowLength, zonedInstant } from './time';
import { formatMinute, formatRange, serverTime } from './format';
import { cleanMarks, validateClass, validateSettings } from './validate';
import { seat } from './seating';
import { raidCalendar, raidNights, validateRaid } from './raid';
import { type Team, memberSubTeams, orderedTeams, raidsClash, teamClashes, teamMembers, validateTeam } from './team';
import { checkPlaying, nextSignup, playing, roster, usuallyFree, validateSignup } from './signup';
import { awayOn, currentAbsences, spanDays, validateAbsences } from './absence';
import { arrange, groupCount, groupHints, moveInGroups, validateGroupMove } from './groups';
import { ANNOUNCE_NIGHTS, DEFAULT_SETTINGS, MAX_BOARDS, channelOf, firstSettings, movedSettings, postsTo, validateAnnouncement, validateBotSettings, validateLayout, withKnownBoards } from './bot';
import { currentEvents, eventRaid, nightsOf, parseDay, parseWhen, raidsOf, validateEvent } from './event';
import { claimSelectId, joinClassId, joinSpecAsk, joinSpecId, noteModal, onboardAsk, parseCustomId, parseOnboardId, raidCard } from './card';
import type { Person, PollSettings } from './types';

const NY = 'America/New_York';
const weekly: PollSettings = {
  title: 'Raid nights',
  notes: '',
  mode: 'weekly',
  days: ['w2', 'w4'],
  start: 20 * 60,
  end: 60,
  slot: 30,
  tz: NY,
  realm: '',
  size: 0,
  makeup: {},
  discordOnly: false,
  closed: false,
  roles: ['tank', 'healer', 'dps'],
  classes: [],
  length: 90,
};
// Wednesday 25 November 2026, 00:37 in New York.
const NOW = Date.UTC(2026, 10, 25, 5, 37);

function person(id: string, marks: Record<string, 1 | 2>, roles: string[] = []): Person {
  return { id, name: id, roles, cls: '', specs: [], spec: '', note: '', level60: null, marks, hasPassword: false, discord: false, alts: [], updated: 0 };
}

describe('time', () => {
  it('knows daylight saving offsets', () => {
    expect(tzOffset(Date.UTC(2026, 0, 15, 12), NY)).toBe(-300);
    expect(tzOffset(Date.UTC(2026, 6, 15, 12), NY)).toBe(-240);
    expect(tzOffset(Date.UTC(2026, 6, 15, 12), 'Asia/Kolkata')).toBe(330);
  });

  it('turns local wall time into instants and back', () => {
    const at = zonedInstant({ y: 2026, m: 12, d: 1 }, 20 * 60, NY);
    expect(new Date(at).toISOString()).toBe('2026-12-02T01:00:00.000Z');
    const past = zonedInstant({ y: 2026, m: 12, d: 1 }, 24 * 60 + 30, NY);
    expect(new Date(past).toISOString()).toBe('2026-12-02T05:30:00.000Z');
    expect(localTime(at, 'Europe/Berlin')).toMatchObject({ y: 2026, m: 12, d: 2, minutes: 120, weekday: 3 });
  });

  it('treats an end at or before the start as running past midnight', () => {
    expect(windowLength(1200, 60)).toBe(300);
    expect(windowLength(1080, 1320)).toBe(240);
    expect(windowLength(600, 600)).toBe(1440);
  });
});

describe('slots', () => {
  it('keys each slot by its night and poll-local minute', () => {
    const keys = slotKeys(weekly);
    expect(keys).toHaveLength(20);
    expect(keys.slice(0, 3)).toEqual(['w2/1200', 'w2/1230', 'w2/1260']);
    expect(keys[9]).toBe('w2/1470');
  });
});

describe('grid', () => {
  it('keeps a night that crosses midnight in one column', () => {
    const grid = buildGrid(weekly, NY, NOW);
    expect(grid.columns.map((c) => c.weekday)).toEqual([2, 4]);
    expect(grid.rows.map((r) => r.minute)).toEqual([1200, 1230, 1260, 1290, 1320, 1350, 1380, 1410, 1440, 1470]);
    expect(grid.cells[8][0]?.key).toBe('w2/1440');
  });

  it('shows the same night in another time zone', () => {
    const berlin = buildGrid(weekly, 'Europe/Berlin', NOW);
    expect(berlin.columns.map((c) => c.weekday)).toEqual([3, 5]);
    expect(berlin.rows[0].minute).toBe(120);
    const la = buildGrid(weekly, 'America/Los_Angeles', NOW);
    expect(la.columns.map((c) => c.weekday)).toEqual([2, 4]);
    expect(la.rows.map((r) => r.minute)).toEqual([1020, 1050, 1080, 1110, 1140, 1170, 1200, 1230, 1260, 1290]);
  });

  it('lines rows up across a daylight-saving change between dates', () => {
    const poll: PollSettings = { ...weekly, mode: 'dates', days: ['2026-10-31', '2026-11-02'] };
    const london = buildGrid(poll, 'Europe/London', NOW);
    expect(london.columns.map((c) => [c.date.m, c.date.d])).toEqual([[11, 1], [11, 3]]);
    expect(london.rows[0].minute).toBe(0);
    expect(london.rows).toHaveLength(12);
    expect(london.cells[0][1]).toBeNull();
    expect(london.cells[2][1]?.key).toBe('2026-11-02/1200');
    expect(london.cells[11][0]).toBeNull();
  });

  it('aligns a full-week 24-hour poll to midnight in the viewer’s own zone', () => {
    const fullWeek: PollSettings = {
      ...weekly,
      days: ['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w0'],
      start: 0,
      end: 0,
    };
    const la = buildGrid(fullWeek, 'America/Los_Angeles', NOW);
    expect(la.columns.map((c) => c.weekday)).toEqual([1, 2, 3, 4, 5, 6, 0]);
    expect(la.rows[0].minute).toBe(0);
    expect(la.rows[la.rows.length - 1].minute).toBe(1410);
    // Monday 9pm Pacific is Tuesday 12am Eastern.
    expect(la.cells[42][0]?.key).toBe('w2/0');
    // Sunday 11pm Pacific is Monday 2am Eastern.
    expect(la.cells[46][6]?.key).toBe('w1/120');
    // Every poll slot appears once.
    expect(la.byKey.size).toBe(7 * 48);

    // Same when the poll itself starts at 6am (keys 360..1770).
    const sixToSix = buildGrid({ ...fullWeek, start: 360, end: 360 }, 'America/Los_Angeles', NOW);
    expect(sixToSix.cells[46][6]?.key).toBe('w0/1560');
    expect(sixToSix.byKey.size).toBe(7 * 48);
  });
});

describe('best windows', () => {
  const grid = buildGrid(weekly, NY, NOW);
  const tue = (h: number, m = 0) => `w2/${h * 60 + m}`;
  const thu = (h: number, m = 0) => `w4/${h * 60 + m}`;
  const fill = (keys: string[], mark: 1 | 2 = 2) => Object.fromEntries(keys.map((k) => [k, mark]));
  const tueEvening = [tue(20), tue(20, 30), tue(21), tue(21, 30), tue(22), tue(22, 30)];
  const thuLate = [thu(21), thu(21, 30), thu(22), thu(22, 30), thu(23), thu(23, 30), thu(24), thu(24, 30)];

  const people = [
    person('ana', { ...fill(tueEvening), ...fill(thuLate) }, ['tank']),
    person('bo', { ...fill(tueEvening.slice(1)), ...fill(thuLate, 1) }, ['healer']),
    person('cy', fill(thuLate.slice(0, 4)), ['dps', 'healer']),
  ];

  it('counts who is free in each slot', () => {
    const t = tallySlots(grid, people);
    expect(t.get(tue(20, 30))).toEqual({ yes: ['ana', 'bo'], maybe: [] });
    expect(t.get(thu(22))).toEqual({ yes: ['ana', 'cy'], maybe: ['bo'] });
  });

  it('counts the slots two people are both free, if needed included', () => {
    expect(sharedSlots(grid, people[0].marks, people[1].marks)).toBe(5 + 8);
    expect(sharedSlots(grid, people[1].marks, people[2].marks)).toBe(4);
    expect(sharedSlots(grid, fill(tueEvening), people[2].marks)).toBe(0);
    expect(sharedSlots(grid, { 'w9/60': 2 }, { 'w9/60': 2 })).toBe(0);
  });

  it('ranks the windows the most people can make, with who is missing', () => {
    const result = bestWindows(grid, { length: 90, people, roles: weekly.roles });
    const top = result.candidates[0];
    expect(top.col).toBe(1);
    expect(top.attend).toEqual(['ana', 'bo', 'cy']);
    expect(top.yes).toEqual(['ana', 'cy']);
    expect(grid.columns[1].slots[top.first].key).toBe(thu(21));
    expect(grid.columns[1].slots[top.last].key).toBe(thu(21, 30));
    expect(top.roles).toEqual({ tank: 1, healer: 2, dps: 1 });
    const second = result.candidates.find((c) => c.col === 0)!;
    expect(second.attend).toEqual(['ana', 'bo']);
    expect(second.missing).toEqual(['cy']);
  });

  it('only offers windows that include required people', () => {
    const result = bestWindows(grid, { length: 120, people, required: new Set(['cy']) });
    expect(result.candidates.every((c) => c.attend.includes('cy'))).toBe(true);
    const none = bestWindows(grid, { length: 180, people, required: new Set(['cy']) });
    expect(none.candidates).toEqual([]);
    expect(none.requiredUnmet).toBe(true);
  });

  it('notes people who can make part of a window', () => {
    const result = bestWindows(grid, { length: 120, people });
    const tueBest = result.candidates.find((c) => c.col === 0)!;
    expect(tueBest.attend).toContain('ana');
    expect(tueBest.missing.length + tueBest.attend.length).toBe(3);
  });

  it('cuts the window down to a whole night when the raid runs longer', () => {
    const result = bestWindows(grid, { length: 600, people });
    expect(result.clamped).toBe(true);
    expect(result.span).toBe(10);
  });

  it('finds windows that cross midnight on a 24-hour poll', () => {
    const fullWeek: PollSettings = {
      ...weekly,
      days: ['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w0'],
      start: 0,
      end: 0,
    };
    const g = buildGrid(fullWeek, NY, NOW);
    // Friday 11pm–Saturday 2am, and Sunday 11pm–Monday 1am.
    const lateFri = ['w5/1380', 'w5/1410', 'w6/0', 'w6/30', 'w6/60', 'w6/90'];
    const lateSun = ['w0/1380', 'w0/1410', 'w1/0', 'w1/30'];
    const group = [
      person('a', fill([...lateFri, ...lateSun])),
      person('b', fill([...lateFri, ...lateSun])),
    ];
    const r = bestWindows(g, { length: 180, people: group });
    expect(r.candidates[0].col).toBe(4);
    expect(g.columns[4].slots[r.candidates[0].first].key).toBe('w5/1380');
    expect(r.candidates[0].attend).toEqual(['a', 'b']);

    const sunWrap = bestWindows(g, { length: 120, people: [person('a', fill(lateSun)), person('b', fill(lateSun))] });
    expect(sunWrap.candidates[0].col).toBe(6);
    expect(g.columns[6].slots[sunWrap.candidates[0].first].key).toBe('w0/1380');

    // Non-consecutive 24-hour dates do not stitch across the missing day.
    const gapDates = buildGrid(
      { ...weekly, mode: 'dates', days: ['2026-12-04', '2026-12-06'], start: 0, end: 0 },
      NY,
      NOW,
    );
    const gapPeople = [
      person('a', fill(['2026-12-04/1380', '2026-12-04/1410', '2026-12-06/0', '2026-12-06/30'])),
      person('b', fill(['2026-12-04/1380', '2026-12-04/1410', '2026-12-06/0', '2026-12-06/30'])),
    ];
    expect(bestWindows(gapDates, { length: 120, people: gapPeople }).candidates).toEqual([]);
  });
});

describe('seating', () => {
  const p = (id: string, roles: string[]) => person(id, {}, roles);
  it('seats each person once, moving a flexible one to make room', () => {
    const s = seat([p('ben', ['tank', 'dps']), p('ana', ['dps'])], new Set(['ben', 'ana']), 2, { tank: 1, healer: 0 });
    expect(s.seated).toEqual([{ id: 'ben', role: 'tank' }, { id: 'ana', role: 'dps' }]);
    expect(s.flex).toEqual([{ id: 'ben', role: 'tank' }]);
  });

  it('seats the sure before the if-needed, and says who is left over', () => {
    const s = seat([p('maybe', ['healer']), p('sure', ['healer'])], new Set(['sure']), 2, { tank: 0, healer: 1 });
    expect(s.seated).toEqual([{ id: 'sure', role: 'healer' }]);
    expect(s.extra).toEqual(['maybe']);
    expect(s.filled).toEqual({ tank: 0, healer: 1, dps: 0 });
  });

  it('counts a seat taken only if needed', () => {
    const s = seat([p('cy', ['dps'])], new Set(), 10, { tank: 2, healer: 3 });
    expect(s.ifNeeded).toEqual(['cy']);
    expect(s.want).toEqual({ tank: 2, healer: 3, dps: 5 });
  });

  it('ranks windows by how full a raid they seat', () => {
    const grid = buildGrid({ ...weekly, days: ['w2', 'w4'], start: 20 * 60, end: 21 * 60 }, NY);
    const tue = { 'w2/1200': 2, 'w2/1230': 2 } as const;
    const thu = { 'w4/1200': 2, 'w4/1230': 2 } as const;
    const people = [
      person('d1', tue, ['dps']),
      person('d2', tue, ['dps']),
      person('d3', tue, ['dps']),
      person('tank', thu, ['tank']),
      person('heal', thu, ['healer']),
    ];
    const r = bestWindows(grid, { length: 60, people, raid: { size: 2, makeup: { tank: 1, healer: 1 } } });
    expect(grid.columns[r.candidates[0].col].day).toBe('w4');
    expect(r.candidates[0].seating?.seated.length).toBe(2);
  });
});

describe('a locked-in raid', () => {
  // Tuesdays and Thursdays 8pm–1am New York; now is Wednesday 25 November, 00:37.
  const raid = { start: 'w4/1200', minutes: 180, skips: ['2026-12-03'], version: 2 };

  it('only locks in a time the poll has', () => {
    expect(Result.isSuccess(validateRaid({ start: 'w4/1200', minutes: 180 }, weekly))).toBe(true);
    expect(Result.isSuccess(validateRaid({ start: 'w3/1200', minutes: 180 }, weekly))).toBe(false);
    expect(Result.isSuccess(validateRaid({ start: 'w4/1200', minutes: 7 }, weekly))).toBe(false);
  });

  it('lists the coming nights, with called-off ones marked', () => {
    const nights = raidNights(weekly, raid, NOW, 3);
    expect(nights.map((n) => [n.night, n.off])).toEqual([
      ['2026-11-26', false],
      ['2026-12-03', true],
      ['2026-12-10', false],
    ]);
    expect(localTime(nights[0].start, NY).minutes).toBe(20 * 60);
  });

  it('keeps a raid that runs past midnight on its night, and counts one under way', () => {
    // Tuesday night's 12:30am raid started seven minutes ago.
    const late = raidNights(weekly, { ...raid, start: 'w2/1470', skips: [] }, NOW, 1)[0];
    expect(late.night).toBe('2026-11-24');
    expect(localTime(late.start, NY)).toMatchObject({ d: 25, minutes: 30 });
  });

  it('writes a weekly calendar in the poll’s zone, leaving out nights called off', () => {
    const ics = raidCalendar({ id: 'abcdefgh', title: 'Raid nights', mode: 'weekly', tz: NY }, raid, 'https://x/e/abcdefgh', NOW);
    expect(ics).toContain('DTSTART;TZID=America/New_York:20261126T200000');
    expect(ics).toContain('RRULE:FREQ=WEEKLY');
    expect(ics).toContain('EXDATE;TZID=America/New_York:20261203T200000');
    expect(ics).toContain('SEQUENCE:2');
    expect(ics).toContain('DURATION:PT180M');
  });
});

describe('teams', () => {
  it('keeps only people in the poll, once each', () => {
    const r = validateTeam({ name: '  Thursday   10 ', members: ['a', 'zz', 'a', 'b'], size: 10, makeup: { tank: 2, healer: 3 } }, new Set(['a', 'b']));
    expect(Result.isSuccess(r) && r.success).toEqual({ name: 'Thursday 10', members: ['a', 'b'], size: 10, makeup: { tank: 2, healer: 3 }, closed: false });
    expect(Result.isSuccess(validateTeam({ name: ' ', members: [] }, new Set()))).toBe(false);
  });

  it('keeps open spots only for roles and classes the poll has, and only a save that adds them is held to the cap', () => {
    const poll = { roles: ['tank', 'healer', 'dps'], classes: ['priest', 'druid', 'warrior'] };
    const people = new Set(['a', 'b']);
    const held = [{ id: 'sp1', role: 'healer', cls: '', specs: [] }];
    const saved: Team = { id: 't1', name: 'T', members: ['a', 'b'], size: 4, makeup: {}, closed: false, raid: null, spots: held };
    const save = (spots: unknown, members: string[] = ['a', 'b'], size = 4, existing: Team[] = [saved]) =>
      validateTeam({ name: 'T', members, size, makeup: {}, spots }, people, existing, 't1', poll);
    const spot = (over: object) => ({ id: 'n1', role: 'healer', cls: '', specs: [] as string[], ...over });
    const rows: [string, unknown, boolean][] = [
      ['a role the poll lacks', [spot({ role: 'bard' })], false],
      ['a class the poll lacks', [spot({ cls: 'mage' })], false],
      ['a class that can’t play the role', [spot({ role: 'tank', cls: 'priest' })], false],
      ['a spec that can’t play the role', [spot({ cls: 'priest', specs: ['shadow'] })], false],
      ['a class that fits', [spot({ cls: 'druid', specs: ['restoration'] })], true],
      ['adding the last one that fits', [...held, spot({})], true],
      ['adding two over the cap', [...held, spot({}), spot({ id: 'n2' })], false],
    ];
    for (const [what, spots, ok] of rows) expect([what, Result.isSuccess(save(spots))]).toEqual([what, ok]);
    // A rename keeps spots it didn't add, even when people have since filled the team.
    const full = { ...saved, members: ['a', 'b', 'c', 'd'] };
    expect(Result.isSuccess(save(held, ['a', 'b', 'c', 'd'], 4, [full]))).toBe(true);
    // A parent's cap counts its sub-groups' spots; a team of any size isn't squeezed by its people.
    const parent: Team = { id: 'p1', name: 'P', members: [], size: 20, makeup: {}, closed: false, raid: null };
    const child: Team = { id: 'c1', name: 'C', parent: 'p1', members: Array.from({ length: 10 }, (_, i) => `m${i}`), size: 10, makeup: {}, closed: false, raid: null, spots: held };
    const ten = Array.from({ length: 10 }, (_, i) => spot({ id: `x${i}` }));
    const asParent = (spots: unknown, size = 20) => validateTeam({ name: 'P', members: [], size, makeup: {}, spots }, people, [parent, child], 'p1', poll);
    expect(Result.isSuccess(asParent(ten))).toBe(false);
    expect(Result.isSuccess(asParent(ten.slice(0, 9)))).toBe(true);
    const crowd = new Set(Array.from({ length: 12 }, (_, i) => `m${i}`));
    expect(Result.isSuccess(validateTeam({ name: 'Any', members: [...crowd], size: 0, makeup: {}, spots: [spot({})] }, crowd, [], undefined, poll))).toBe(true);
    // And a team that never had spots is unchanged.
    expect(Result.getOrThrow(save(undefined))).not.toHaveProperty('spots');
  });

  it('finds people on two teams whose raids overlap', () => {
    expect(raidsClash({ start: 'w4/1200', minutes: 180 }, { start: 'w4/1290', minutes: 120 })).toBe(true);
    expect(raidsClash({ start: 'w4/1200', minutes: 90 }, { start: 'w4/1290', minutes: 120 })).toBe(false);
    expect(raidsClash({ start: 'w4/1200', minutes: 180 }, { start: 'w2/1200', minutes: 180 })).toBe(false);
    const raid = (start: string) => ({ start, minutes: 180, skips: [], version: 1 });
    const teams = [
      { id: 'one', name: 'One', members: ['faye', 'bo'], size: 0, makeup: {}, closed: false, raid: raid('w4/1200') },
      { id: 'two', name: 'Two', members: ['bo'], size: 0, makeup: {}, closed: false, raid: raid('w4/1260') },
      { id: 'tre', name: 'Three', members: ['faye'], size: 0, makeup: {}, closed: false, raid: raid('w2/1200') },
    ];
    const clashes = teamClashes(teams);
    expect(clashes.get('one')?.map((c) => [c.person, c.team.id])).toEqual([['bo', 'two']]);
    expect(clashes.get('tre')).toEqual([]);

    const nested = teamClashes([
      teams[0],
      { ...teams[1], parent: 'one' },
      { ...teams[1], id: 'child', parent: 'two' },
      { ...teams[1], id: 'sibling', parent: 'one' },
    ]);
    expect(nested.get('one')).toEqual([]);
    expect(nested.get('two')?.map(c => c.team.id)).toEqual(['sibling']);
    expect(nested.get('child')?.map(c => c.team.id)).toEqual(['sibling']);
  });

  it('counts weekly times however they were made, and one raid for two teams once', () => {
    const teams: Team[] = [
      { id: 'one', name: 'One', members: ['bo'], size: 0, makeup: {}, closed: false, raid: null },
      { id: 'two', name: 'Two', members: ['bo'], size: 0, makeup: {}, closed: false, raid: null },
    ];
    const at = (owner: string) => ({ owner, start: 'w4/1200', minutes: 180 });
    expect(teamClashes(teams, (t) => [at(`event-${t.id}`)]).get('one')?.map((c) => c.team.id)).toEqual(['two']);
    expect(teamClashes(teams, () => [at('event-both')]).get('one')).toEqual([]);
  });

  it('asks for each team’s times once, however many teams there are to compare it with', () => {
    const teams: Team[] = Array.from({ length: 8 }, (_, i) => ({ id: `t${i}`, name: `Team ${i}`, members: ['bo'], size: 0, makeup: {}, closed: false, raid: null }));
    const asked: string[] = [];
    const clashes = teamClashes(teams, (t) => {
      asked.push(t.id);
      return [{ owner: t.id, start: 'w4/1200', minutes: 180 }];
    });
    expect(clashes.get('t0')).toHaveLength(7);
    expect(asked).toEqual(teams.map((t) => t.id));
  });
});

describe('occurrences', () => {
  it('finds the next Tuesday for a weekly slot, after midnight included', () => {
    expect(new Date(nextOccurrence(weekly, 'w2/1200', NOW)!).toISOString()).toBe('2026-12-02T01:00:00.000Z');
    expect(new Date(nextOccurrence(weekly, 'w2/1470', NOW)!).toISOString()).toBe('2026-12-02T05:30:00.000Z');
    expect(new Date(nextOccurrence(weekly, 'w4/1200', NOW)!).toISOString()).toBe('2026-11-27T01:00:00.000Z');
  });

  it('writes Discord timestamps', () => {
    expect(discordTimestamps('Raid *night*', 1_764_637_200_000, 1_764_648_000_000)).toBe(
      '**Raid night** · <t:1764637200:F> – <t:1764648000:t> (<t:1764637200:R>)',
    );
  });
});

describe('format', () => {
  it('writes compact times', () => {
    expect(formatMinute(1200, true)).toBe('8pm');
    expect(formatMinute(1470, true)).toBe('12:30am');
    expect(formatMinute(1470, false)).toBe('00:30');
    const at = zonedInstant({ y: 2026, m: 12, d: 1 }, 20 * 60, NY);
    expect(formatRange(at, at + 3 * 3600_000, NY, true)).toBe('8–11pm');
    expect(formatRange(at + 3 * 3600_000, at + 6 * 3600_000, NY, true)).toBe('11pm–2am');
  });

  it('gives server time only when it reads differently', () => {
    const at = zonedInstant({ y: 2026, m: 12, d: 1 }, 20 * 60, NY);
    expect(serverTime('America/Chicago', NY, at, at + 3 * 3600_000)).toMatch(/^7(:00)?\s?(–|-)\s?10(:00)?\s?pm$|^19:00–22:00$/);
    expect(serverTime('America/Chicago', 'America/Chicago', at)).toBeNull();
    expect(serverTime('', NY, at)).toBeNull();
  });
});

describe('validation', () => {
  it('accepts a weekly poll and orders its days Monday first', () => {
    const r = validateSettings({ ...weekly, days: ['w0', 'w4', 'w2'] }, NOW);
    expect(Result.isSuccess(r) && r.success.days).toEqual(['w2', 'w4', 'w0']);
  });

  it('checks a raid size and its tanks and healers', () => {
    const r = validateSettings({ ...weekly, size: 10, makeup: { tank: 2, healer: 3 } }, NOW);
    expect(Result.isSuccess(r) && r.success.makeup).toEqual({ tank: 2, healer: 3 });
    expect(Result.isSuccess(validateSettings({ ...weekly, size: 10, makeup: { tank: 6, healer: 6 } }, NOW))).toBe(false);
    expect(Result.isSuccess(validateSettings({ ...weekly, size: 41, makeup: {} }, NOW))).toBe(false);
    const any = validateSettings({ ...weekly, size: 0, makeup: { tank: 2 } }, NOW);
    expect(Result.isSuccess(any) && any.success.makeup).toEqual({});
  });

  it('keeps a server time zone, and treats a missing one as none', () => {
    const r = validateSettings({ ...weekly, realm: 'America/Chicago' }, NOW);
    expect(Result.isSuccess(r) && r.success.realm).toBe('America/Chicago');
    const { realm: _, ...old } = weekly;
    const none = validateSettings(old, NOW);
    expect(Result.isSuccess(none) && none.success.realm).toBe('');
  });

  it('sorts and dedupes dates', () => {
    const r = validateSettings({ ...weekly, mode: 'dates', days: ['2026-12-03', '2026-12-01', '2026-12-03'] }, NOW);
    expect(Result.isSuccess(r) && r.success.days).toEqual(['2026-12-01', '2026-12-03']);
  });

  it('refuses what it cannot schedule', () => {
    expect(Result.isSuccess(validateSettings({ ...weekly, tz: 'Mars/Olympus' }, NOW))).toBe(false);
    expect(Result.isSuccess(validateSettings({ ...weekly, realm: 'Mars/Olympus' }, NOW))).toBe(false);
    expect(Result.isSuccess(validateSettings({ ...weekly, start: 1205 }, NOW))).toBe(false);
    expect(Result.isSuccess(validateSettings({ ...weekly, title: '  ' }, NOW))).toBe(false);
    const many = Array.from({ length: 31 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`);
    expect(Result.isSuccess(validateSettings({ ...weekly, mode: 'dates', days: many, slot: 15, start: 0, end: 0 }, NOW))).toBe(false);
    expect(Result.isSuccess(validateSettings({ ...weekly, mode: 'dates', days: ['2031-01-01'] }, NOW))).toBe(false);
  });

  // Unit test, by exception: saved people can't be made with the old spec through the Worker any more, so an
  // e2e can't reach a druid still on "feral".
  it('keeps a druid’s old "feral" where it’s saved, and asks a new one which feral', () => {
    const fresh = validateClass('druid', ['feral'], ['druid']);
    expect(Result.isFailure(fresh) && fresh.failure).toBe('Pick feral tank or feral dps instead of feral.');
    const kept = validateClass('druid', ['feral'], ['druid'], ['feral']);
    expect(Result.isSuccess(kept) && kept.success.specs).toEqual(['feral']);
    // And for one night, only on a character that still has it.
    const druid = { cls: 'druid', specs: ['feral', 'restoration'], alts: [] };
    expect(Result.isSuccess(checkPlaying(druid, { status: 'in', specs: ['feral'] }, undefined))).toBe(true);
    expect(Result.isSuccess(checkPlaying({ ...druid, specs: ['restoration'] }, { status: 'in', specs: ['feral'] }, undefined))).toBe(false);
    // A night picked as "feral" before the split gives way once they've picked feral dps (or tank) on their character.
    const cat = { id: 'm', name: 'Mahawt', roles: ['dps'], cls: 'druid', specs: ['feral dps'], spec: '', note: '', level60: true, marks: {}, hasPassword: false, discord: true, alts: [], updated: 0 };
    expect(playing(cat, { specs: ['feral'] }, ['tank', 'healer', 'dps'])).toMatchObject({ specs: ['feral dps'], roles: ['dps'], changed: false });
  });

  it('keeps only marks for the poll’s slots', () => {
    const keys = new Set(slotKeys(weekly));
    const r = cleanMarks({ 'w2/1200': 2, 'w2/1230': 1, 'w3/1200': 2, 'w2/1260': 5 }, keys);
    expect(Result.isSuccess(r) && r.success).toEqual({ 'w2/1200': 2, 'w2/1230': 1 });
  });
});

describe('sign-ups', () => {
  const raid = { start: 'w4/1200', minutes: 60 };
  const poll = { size: 0, makeup: {}, slot: 30 as const, roles: ['tank', 'healer', 'dps'], mode: 'weekly' as const };
  const at = (n: number) => ({ status: 'in' as const, at: n });

  it('seats the team first, then the guild first come, then standby', () => {
    const people = [
      person('tankA', {}, ['tank']),
      person('healA', {}, ['healer']),
      person('dpsA', {}, ['dps']),
      person('dpsB', {}, ['dps']),
      person('guest1', {}, ['dps']),
      person('guest2', {}, ['dps', 'healer']),
    ];
    const team = { members: ['tankA', 'healA', 'dpsA', 'dpsB'], size: 4, makeup: { tank: 1, healer: 1 } };
    // The guests signed up before two of the team, yet the team's members are seated first.
    const event = {
      people: { guest1: at(1), guest2: at(2), tankA: at(3), healA: at(4), dpsA: at(5) },
      moves: {},
    };
    const r = roster(people, event, raid, team, poll, null);
    expect(r.seating.seated.map((s) => s.id).sort()).toEqual(['dpsA', 'guest1', 'healA', 'tankA']);
    expect(r.standby).toEqual(['guest2']);
    expect(r.unanswered.map((u) => u.id)).toEqual(['dpsB']);
  });

  it('lets an organizer seat or bench anyone', () => {
    const people = [person('a', {}, ['dps']), person('b', {}, ['dps']), person('c', {}, ['dps'])];
    const team = { members: ['a', 'b'], size: 2, makeup: {} };
    const event = { people: { a: at(1), b: at(2), c: at(3) }, moves: { c: 'seat' as const, a: 'bench' as const } };
    const r = roster(people, event, raid, team, poll, null);
    expect(r.seating.seated.map((s) => s.id).sort()).toEqual(['b', 'c']);
    expect(r.standby).toEqual(['a']);
  });

  it('keeps your place when you switch between in and late, not after dropping out', () => {
    const first = nextSignup(undefined, { status: 'in' }, 10);
    expect(nextSignup(first, { status: 'late', late: 30 }, 20).at).toBe(10);
    const out = nextSignup(first, { status: 'out' }, 30);
    expect(nextSignup(out, { status: 'in' }, 40).at).toBe(40);
  });

  it('says whether the poll has someone free for the raid', () => {
    expect(usuallyFree(person('x', { 'w4/1200': 2, 'w4/1230': 2 }), raid, 30)).toBe('free');
    expect(usuallyFree(person('x', { 'w4/1200': 2, 'w4/1230': 1 }), raid, 30)).toBe('if needed');
    expect(usuallyFree(person('x', { 'w4/1200': 2 }), raid, 30)).toBe('busy');
  });

  it('checks what a sign-up says', () => {
    expect(validateSignup({ status: 'late', late: 30 })).toEqual(Result.succeed({ status: 'late', late: 30 }));
    expect(Result.isSuccess(validateSignup({ status: 'late' }))).toBe(false);
    expect(Result.isSuccess(validateSignup({ status: 'maybe' }))).toBe(false);
    expect(validateSignup({ status: null })).toEqual(Result.succeed(null));
  });
});

describe('dated absences', () => {
  const today = { y: 2026, m: 12, d: 1 };
  const span = (from: string, to: string, note = '') => ({ from, to, note });

  it('counts both ends, across a new year', () => {
    expect(spanDays({ y: 2026, m: 12, d: 22 }, { y: 2027, m: 1, d: 2 })).toBe(12);
    expect(spanDays(today, today)).toBe(1);
  });

  it('covers every night from the first to the last', () => {
    const list = [span('2026-12-22', '2027-01-02', 'holidays')];
    expect(awayOn(list, '2026-12-21')).toBeUndefined();
    expect(awayOn(list, '2026-12-22')?.note).toBe('holidays');
    expect(awayOn(list, '2026-12-31')).toBeDefined();
    expect(awayOn(list, '2027-01-02')).toBeDefined();
    expect(awayOn(list, '2027-01-03')).toBeUndefined();
    expect(awayOn(undefined, '2026-12-22')).toBeUndefined();
  });

  it('checks dates, order, length and how many', () => {
    expect(validateAbsences([span('2026-12-22', '2027-01-02', '  family \n trip ')], today)).toEqual(Result.succeed([span('2026-12-22', '2027-01-02', 'family trip')]));
    expect(Result.isSuccess(validateAbsences([span('2026-12-22', '2026-12-21')], today))).toBe(false);
    expect(Result.isSuccess(validateAbsences([span('2026-02-30', '2026-03-01')], today))).toBe(false);
    // 60 nights is fine, 61 isn't.
    expect(Result.isSuccess(validateAbsences([span('2026-12-01', '2027-01-29')], today))).toBe(true);
    expect(Result.isSuccess(validateAbsences([span('2026-12-01', '2027-01-30')], today))).toBe(false);
    expect(Result.isSuccess(validateAbsences([span('2028-01-01', '2028-01-02')], today))).toBe(false);
    const thirteen = Array.from({ length: 13 }, (_, i) => span(`2027-01-${10 + i}`, `2027-01-${10 + i}`));
    expect(Result.isSuccess(validateAbsences(thirteen, today))).toBe(false);
    expect(Result.isSuccess(validateAbsences(thirteen.slice(0, 12), today))).toBe(true);
  });

  it('drops absences already over, and sorts the rest', () => {
    const checked = validateAbsences([span('2027-01-05', '2027-01-06'), span('2026-11-01', '2026-11-30'), span('2026-11-30', '2026-12-01')], today);
    expect(Result.isSuccess(checked) && checked.success.map((a) => a.from)).toEqual(['2026-11-30', '2027-01-05']);
    expect(currentAbsences([span('2026-11-01', '2026-11-30'), span('2026-12-01', '2026-12-01')], today)).toEqual([span('2026-12-01', '2026-12-01')]);
  });
});

describe('groups', () => {
  it('makes 8 groups for a 40, 4 for a 20, 2 for a 10, and enough for a raid of any size', () => {
    expect([40, 20, 10].map((size) => groupCount(size, 3))).toEqual([8, 4, 2]);
    expect(groupCount(0, 12)).toBe(3);
    expect(groupCount(0, 0)).toBe(1);
  });

  it('keeps only tonight’s seated, once each and five to a group; the rest are unplaced', () => {
    const stored = [['a', 'gone', 'b'], ['a', 'c', 'd', 'e', 'f', 'g', 'h'], ['past the last group']];
    const { groups, unplaced } = arrange(stored, ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'new'], 2);
    expect(groups).toEqual([['a', 'b'], ['c', 'd', 'e', 'f', 'g']]);
    expect(unplaced).toEqual(['h', 'new']);
  });

  it('lays a template over another night: people missing are left out, new people unplaced', () => {
    const template = [['tank', 'shaman', 'priest'], ['rogue', 'mage']];
    expect(arrange(template, ['mage', 'priest', 'tank', 'newcomer'], 2)).toEqual({
      groups: [['tank', 'priest'], ['mage']],
      unplaced: ['newcomer'],
    });
  });

  it('moves someone into a group, out of one, and won’t overfill one', () => {
    const groups = [['a', 'b', 'c', 'd', 'e'], ['f']];
    expect(moveInGroups(groups, 'f', { group: 0 })).toMatchObject({ _tag: 'Failure' });
    expect(moveInGroups(groups, 'a', { group: 1 })).toEqual(Result.succeed([['b', 'c', 'd', 'e'], ['f', 'a']]));
    expect(moveInGroups(groups, 'x', { group: 1 })).toEqual(Result.succeed([['a', 'b', 'c', 'd', 'e'], ['f', 'x']]));
    expect(moveInGroups(groups, 'f', { group: null })).toEqual(Result.succeed([['a', 'b', 'c', 'd', 'e'], []]));
    expect(groups).toEqual([['a', 'b', 'c', 'd', 'e'], ['f']]);
  });

  it('swaps two people, either of whom may be unplaced', () => {
    const groups = [['a', 'b'], ['c']];
    expect(moveInGroups(groups, 'a', { swap: 'c' })).toEqual(Result.succeed([['c', 'b'], ['a']]));
    expect(moveInGroups(groups, 'x', { swap: 'b' })).toEqual(Result.succeed([['a', 'x'], ['c']]));
    expect(moveInGroups(groups, 'c', { swap: 'x' })).toEqual(Result.succeed([['a', 'b'], ['x']]));
  });

  it('checks a move against the night’s groups', () => {
    expect(validateGroupMove({ group: 7 }, 8)).toEqual(Result.succeed({ group: 7 }));
    expect(Result.isSuccess(validateGroupMove({ group: 8 }, 8))).toBe(false);
    expect(Result.isSuccess(validateGroupMove({ group: 1.5 }, 8))).toBe(false);
    expect(validateGroupMove({ group: null }, 8)).toEqual(Result.succeed({ group: null }));
    expect(validateGroupMove({ swap: 'abc' }, 8)).toEqual(Result.succeed({ swap: 'abc' }));
    expect(Result.isSuccess(validateGroupMove('x', 8))).toBe(false);
  });

  it('hints at the group-only things a group has', () => {
    expect(groupHints(['priest', 'warrior', 'shaman'])).toEqual(['totems', 'priest']);
    expect(groupHints(['rogue', 'mage'])).toEqual([]);
  });
});

describe('discord cards and bot settings', () => {
  it('routes a subgroup to its nearest configured ancestor unless it has its own channel', () => {
    const base = { members: [], size: 10, makeup: {}, closed: false, raid: null };
    const teams = [
      { ...base, id: 'parent', name: 'Parent' },
      { ...base, id: 'child', name: 'Child', parent: 'parent' },
      { ...base, id: 'leaf', name: 'Leaf', parent: 'child' },
    ];
    const route = (channels: Record<string, string>) =>
      channelOf({ channel: 'guild', settings: { ...DEFAULT_SETTINGS, channels } }, 'leaf', teams);
    expect(route({})).toBe('guild');
    expect(route({ parent: 'one' })).toBe('one');
    expect(route({ parent: 'one', child: 'two' })).toBe('two');
    expect(route({ child: 'two', leaf: 'three' })).toBe('three');
  });

  it('validates per-raid channel overrides and falls back to the default channel', () => {
    const owners = new Set(['raid', 'team1']);
    const r = validateBotSettings({ channels: { team1: '900000000000000099' } }, owners, DEFAULT_SETTINGS);
    expect(Result.isSuccess(r) && r.success.channels).toEqual({ team1: '900000000000000099' });
    if (Result.isSuccess(r)) {
      expect(channelOf({ channel: '900000000000000002', settings: r.success }, 'team1')).toBe('900000000000000099');
      expect(channelOf({ channel: '900000000000000002', settings: r.success }, 'raid')).toBe('900000000000000002');
    }
    expect(Result.isSuccess(validateBotSettings({ channels: { team1: 'bad' } }, owners, DEFAULT_SETTINGS))).toBe(false);
    const cleared = validateBotSettings({ channels: { team1: 'default' } }, owners, { ...DEFAULT_SETTINGS, channels: { team1: '900000000000000099' } });
    expect(Result.isSuccess(cleared) && cleared.success.channels).toEqual({});
  });

  describe('the per-channel boards setting', () => {
    const owners = new Set(['raid', 'team1', 'team2']);
    const MAIN = '900000000000000002';
    const TEAM = '900000000000000099';
    const stored = { ...DEFAULT_SETTINGS, channels: { team1: TEAM } };
    const check = (input: unknown, before = stored) => validateBotSettings(input, owners, before, MAIN);

    it('leaves settings stored before the field existed exactly as they were, and adds nothing', () => {
      const old = { lead: 3, remind: 30, nudge: 12, pings: { team1: '900000000000000007' }, channels: { team1: TEAM } };
      expect(check({}, old)).toEqual(Result.succeed(old));
      expect(check({ lead: 5 }, old)).toEqual(Result.succeed({ ...old, lead: 5 }));
      expect(JSON.stringify(check({ lead: 5 }, old))).not.toContain('boards');
      expect(check({ boards: [] }, old)).toEqual(Result.succeed(old));
    });

    it('shares names only by explicit opt-in and clears consent when the main schedule goes away', () => {
      const optedIn = { ...stored, boards: [MAIN, TEAM], featured: true };
      expect(check({ boards: [MAIN, TEAM], featured: true })).toEqual(Result.succeed(optedIn));
      expect(check({}, optedIn)).toEqual(Result.succeed(optedIn));
      expect(check({ boards: [TEAM] }, optedIn)).toEqual(Result.succeed({ ...stored, boards: [TEAM] }));
      expect(Result.isFailure(check({ featured: 'true' }))).toBe(true);
    });

    it('takes the main channel and team channels, once each', () => {
      expect(check({ boards: [MAIN, TEAM, MAIN] })).toMatchObject({ _tag: 'Success', success: { boards: [MAIN, TEAM] } });
      // A team channel can be named in the same change that sets it.
      const r = check({ channels: { team2: '900000000000000055' }, boards: ['900000000000000055'] });
      expect(r).toMatchObject({ _tag: 'Success', success: { boards: ['900000000000000055'] } });
    });

    it('refuses what is not a channel the settings know, or not a list', () => {
      for (const bad of [['abc'], [123], [null], ['900000000000000777'], MAIN, { 0: MAIN }, [`${MAIN}\n`], ['9'.repeat(26)]]) {
        expect(Result.isSuccess(check({ boards: bad })), JSON.stringify(bad)).toBe(false);
      }
      // Without the connected channel to compare with, only an override can be a board.
      expect(Result.isSuccess(validateBotSettings({ boards: [MAIN] }, owners, stored))).toBe(false);
      expect(validateBotSettings({ boards: [TEAM] }, owners, stored)).toMatchObject({ _tag: 'Success', success: { boards: [TEAM] } });
    });

    it('caps how many a request may carry', () => {
      // Known channels, so only the cap can be what refuses them.
      expect(check({ boards: Array(MAX_BOARDS + 1).fill(MAIN) })).toMatchObject({ _tag: 'Failure', failure: expect.stringMatching(/up to 25/) });
      expect(Result.isSuccess(check({ boards: Array(MAX_BOARDS).fill(MAIN) }))).toBe(true);
    });

    it('keeps a stored list when the page saves another setting, and clears it only when told to', () => {
      const withBoards = { ...stored, boards: [MAIN, TEAM] };
      // What the page sends today: a few fields, never boards.
      expect(check({ lead: 2 }, withBoards)).toMatchObject({ _tag: 'Success', success: { lead: 2, boards: [MAIN, TEAM] } });
      expect(check({ pings: { raid: 'none' } }, withBoards)).toMatchObject({ _tag: 'Success', success: { boards: [MAIN, TEAM] } });
      expect(check({ boards: [MAIN] }, withBoards)).toMatchObject({ _tag: 'Success', success: { boards: [MAIN] } });
      const cleared = check({ boards: [] }, withBoards);
      expect(Result.isSuccess(cleared) && 'boards' in cleared.success).toBe(false);
    });

    it('drops a board when its team channel is removed, and when the poll moves to another channel', () => {
      const withBoards = { ...stored, boards: [MAIN, TEAM] };
      expect(check({ channels: { team1: 'default' } }, withBoards)).toMatchObject({ _tag: 'Success', success: { channels: {}, boards: [MAIN] } });
      expect(withKnownBoards(withBoards, MAIN)).toEqual(withBoards);
      expect(withKnownBoards(withBoards, '900000000000000003')).toEqual({ ...stored, boards: [TEAM] });
      expect(withKnownBoards({ ...stored, boards: [MAIN] }, '900000000000000003')).toEqual(stored);
      expect(withKnownBoards(stored, MAIN)).toBe(stored);
    });
  });

  describe('an announcement and where a first connection puts its posts', () => {
    const MAIN = '900000000000000002';
    const link = { guild: '900000000000000001', channel: MAIN, settings: { ...DEFAULT_SETTINGS, channels: { team1: '900000000000000003' } } };
    const night = (d: number) => ({ owner: 'raid', night: `2026-12-${String(d).padStart(2, '0')}` });
    const refused = (input: unknown) => {
      const r = validateAnnouncement(input, link);
      return Result.isFailure(r) ? r.failure : null;
    };

    it('refuses what the Worker would not take, in the plan’s words', () => {
      expect(refused({})).toBe('Write a message or pick a raid first.');
      expect(refused({ words: ' \n ', nights: [] })).toBe('Write a message or pick a raid first.');
      expect(refused({ nights: Array.from({ length: ANNOUNCE_NIGHTS + 1 }, (_, i) => night(10 + i)) })).toBe('Pick up to 8 nights.');
      expect(refused({ nights: [{ owner: 'raid', night: '2026-13-40' }] })).toBe('Pick raid nights from the list.');
      expect(refused({ words: 'x', channel: '900000000000000099' })).toBe('Choose a Discord channel.');
      expect(refused({ words: 'x', ping: link.guild })).toMatch(/reaches everyone/);
      expect(refused({ words: 'x', ping: 'everyone' })).toBe('Ping a role, or no one.');
      expect(refused({ words: 'x'.repeat(1001) })).toMatch(/1000 characters/);
    });

    it('takes words or nights alone, drops repeats, and defaults the channel and the ping', () => {
      expect(validateAnnouncement({ nights: [night(14), night(14), night(15)] }, link)).toEqual(
        Result.succeed({ words: '', nights: [night(14), night(15)], channel: MAIN, ping: 'none' }),
      );
      expect(Result.isSuccess(validateAnnouncement({ words: 'hi', channel: '900000000000000003', ping: '900000000000000009' }, link))).toBe(true);
    });

    it('starts a first connection on the schedule unless cards are asked for, and carries a main schedule to a new channel', () => {
      expect(validateLayout(undefined)).toEqual(Result.succeed('board'));
      expect(validateLayout({ layout: 'cards' })).toEqual(Result.succeed('cards'));
      expect(Result.isFailure(validateLayout({ layout: 'grid' }))).toBe(true);
      expect(firstSettings('board', MAIN).boards).toEqual([MAIN]);
      expect(firstSettings('cards', MAIN).boards).toBeUndefined();
      const NEW = '900000000000000004';
      const team = '900000000000000003';
      expect(movedSettings({ ...DEFAULT_SETTINGS, boards: [MAIN] }, MAIN, NEW).boards).toEqual([NEW]);
      expect(movedSettings({ ...DEFAULT_SETTINGS, boards: [MAIN] }, MAIN, MAIN).boards).toEqual([MAIN]);
      expect(movedSettings({ ...DEFAULT_SETTINGS, channels: { team1: team }, boards: [MAIN, team] }, MAIN, NEW).boards).toEqual([team, NEW]);
      expect(movedSettings(DEFAULT_SETTINGS, MAIN, NEW)).toEqual(DEFAULT_SETTINGS);
    });
  });

  it('round-trips walk-up onboarding custom ids and renders emojis on cards', () => {
    expect(parseOnboardId(claimSelectId('abcdefgh', 'team1', '2026-12-09', 'in'))).toEqual({
      kind: 'claim',
      poll: 'abcdefgh',
      owner: 'team1',
      night: '2026-12-09',
      intent: 'in',
    });
    expect(parseOnboardId(joinClassId('abcdefgh', 'raid', '2026-12-09', 'late'))).toEqual({
      kind: 'joinClass',
      poll: 'abcdefgh',
      owner: 'raid',
      night: '2026-12-09',
      intent: 'late',
    });
    expect(parseOnboardId(joinSpecId('abcdefgh', 'raid', '2026-12-09', 'in', 'paladin', 2))).toEqual({
      kind: 'joinSpec',
      poll: 'abcdefgh',
      owner: 'raid',
      night: '2026-12-09',
      intent: 'in',
      cls: 'paladin',
      specIndex: 2,
    });
    const ask = onboardAsk({
      poll: 'abcdefgh',
      owner: 'raid',
      night: '2026-12-09',
      intent: 'in',
      url: 'https://muster.fayelore.com/e/abcdefgh',
      claimable: [{ id: 'p1', name: 'Gwaka', cls: 'warrior', specs: ['protection'] }],
      classes: ['warrior', 'paladin'],
    });
    expect(ask.components).toHaveLength(3);

    const card = raidCard({
      poll: { id: 'abcdefgh', title: 'Barrow Deeps', tz: NY, realm: 'America/Chicago', size: 10, makeup: { tank: 2, healer: 3 }, slot: 30, roles: ['tank', 'healer', 'dps'], mode: 'weekly' },
      people: [
        { ...person('p1', {}, ['tank']), cls: 'warrior', specs: ['protection'] },
        { ...person('p2', {}, ['dps']), cls: 'mage', specs: ['frost'] },
      ],
      team: null,
      raid: { start: 'w4/1200', minutes: 180 },
      night: { night: '2026-12-10', start: NOW, end: NOW + 180 * 60_000, off: false },
      event: { people: { p1: { status: 'in', at: 1, note: 'can flex dps' }, p2: { status: 'out', at: 2, note: 'out of town' } }, moves: {} },
      url: 'https://muster.fayelore.com/e/abcdefgh',
      elsewhere: new Set(),
      emojis: { tank: { id: '111', name: 'muster_tank' }, warrior: { id: '222', name: 'muster_warrior' } },
    });
    const json = JSON.stringify(card);
    expect(json).toContain('<:muster_tank:111> Tanks 1/2');
    expect(json).toContain('<:muster_warrior:222> p1 · warrior — *can flex dps*');
    expect(json).toContain('p2 — *out of town*');
    const outBtn = (card.components as { components: { label?: string; style?: number }[] }[])[0].components.find((b) => b.label === 'out');
    expect(outBtn?.style).toBe(2);
    const noteBtn = (card.components as { components: { label?: string; custom_id?: string }[] }[])[1].components.find((b) => b.label === 'add note');
    expect(noteBtn?.custom_id && parseCustomId(noteBtn.custom_id)?.press).toBe('note');
    const modal = noteModal('abcdefgh', 'raid', '2026-12-10', 'can flex dps') as { custom_id: string };
    expect(parseCustomId(modal.custom_id)?.press).toBe('note');

    const v1 = validateSignup({ status: 'in', note: '  hard stop at 11pm  ' });
    expect(Result.isSuccess(v1) && v1.success?.note).toBe('hard stop at 11pm');
    if (Result.isSuccess(v1) && v1.success) {
      const s1 = nextSignup(undefined, v1.success, 100);
      expect(s1.note).toBe('hard stop at 11pm');
      const s2 = nextSignup(s1, { status: 'tentative' }, 200);
      expect(s2.note).toBe('hard stop at 11pm');
      const s3 = nextSignup(s2, { status: 'in', note: null }, 300);
      expect(s3.note).toBeUndefined();
    }
  });
});

describe('claim and join ids from a card and from a panel', () => {
  // Written out, as they stood before panels: buttons already posted in Discord carry them.
  const before = {
    claim: 'c:abcdefgh:team1:2026-12-09:in',
    join: 'j:abcdefgh:raid:2026-12-09:late',
    spec: 's:abcdefgh:raid:2026-12-09:in:paladin:2',
  };

  it('reads the ids posted before panels exactly as it did', () => {
    expect(parseOnboardId(before.claim)).toEqual({ kind: 'claim', poll: 'abcdefgh', owner: 'team1', night: '2026-12-09', intent: 'in' });
    expect(parseOnboardId(before.join)).toEqual({ kind: 'joinClass', poll: 'abcdefgh', owner: 'raid', night: '2026-12-09', intent: 'late' });
    expect(parseOnboardId(before.spec)).toEqual({ kind: 'joinSpec', poll: 'abcdefgh', owner: 'raid', night: '2026-12-09', intent: 'in', cls: 'paladin', specIndex: 2 });
    // And the builders still make them, with or without saying 'm'.
    expect(claimSelectId('abcdefgh', 'team1', '2026-12-09', 'in')).toBe(before.claim);
    expect(joinClassId('abcdefgh', 'raid', '2026-12-09', 'late', 'm')).toBe(before.join);
    expect(joinSpecId('abcdefgh', 'raid', '2026-12-09', 'in', 'paladin', 2)).toBe(before.spec);
  });

  it('marks a claim or join that began on a panel with a closing :b, within Discord’s 100 characters', () => {
    expect(parseOnboardId(`${before.claim}:b`)).toEqual({ kind: 'claim', poll: 'abcdefgh', owner: 'team1', night: '2026-12-09', intent: 'in', panel: true });
    expect(parseOnboardId(`${before.join}:b`)).toMatchObject({ kind: 'joinClass', intent: 'late', panel: true });
    expect(parseOnboardId(`${before.spec}:b`)).toMatchObject({ kind: 'joinSpec', cls: 'paladin', specIndex: 2, panel: true });
    expect(claimSelectId('abcdefgh', 'team1', '2026-12-09', 'in', 'b')).toBe(`${before.claim}:b`);
    expect(joinSpecId('abcdefgh', 'raid', '2026-12-09', 'in', 'paladin', 2, 'b')).toBe(`${before.spec}:b`);
    const longest = joinSpecId('abcdefgh', 'abcdefgh', '2026-12-09', 'tentative', 'sixteen-chars-ok', 3, 'b');
    expect(longest.length).toBeLessThanOrEqual(100);
    expect(parseOnboardId(longest)).toMatchObject({ kind: 'joinSpec', cls: 'sixteen-chars-ok', panel: true });
  });

  it('refuses ids that are not one of those', () => {
    for (const id of [`${before.claim}:`, `${before.claim}:b:b`, `${before.claim}:m`, `${before.claim}:B`, `${before.spec}:b:b`, `${before.spec}:x`, `c:abcdefgh:team1:2026-12-09:in${':b'.repeat(60)}`, `c:abcdefgh:team1:2026-13-45x:in:b`, 'c:ABCDEFGH:team1:2026-12-09:in:b']) {
      expect(parseOnboardId(id), id).toBeNull();
    }
  });

  it('puts the panel mark on every id its asks carry, and nothing on the card’s', () => {
    const args = {
      poll: 'abcdefgh',
      owner: 'raid',
      night: '2026-12-09',
      intent: 'tentative' as const,
      url: 'https://muster.fayelore.com/e/abcdefgh',
      claimable: [{ id: 'p1', name: 'Gwaka', cls: 'warrior', specs: ['protection'] }],
      classes: ['warrior'],
    };
    const ids = (message: { components?: object[] }) =>
      (message.components as { components: { custom_id?: string }[] }[]).flatMap((row) => row.components.map((c) => c.custom_id).filter((id): id is string => Boolean(id)));
    expect(ids(onboardAsk(args)).every((id) => !id.endsWith(':b'))).toBe(true);
    expect(ids(onboardAsk({ ...args, prefix: 'b' }))).toEqual(['c:abcdefgh:raid:2026-12-09:tentative:b', 'j:abcdefgh:raid:2026-12-09:tentative:b', 'raider', 'raider-help']);
    expect(ids(joinSpecAsk({ ...args, cls: 'warrior', prefix: 'b' })).every((id) => id.endsWith(':b') && parseOnboardId(id)?.panel)).toBe(true);
    expect(ids(joinSpecAsk({ ...args, cls: 'warrior' })).every((id) => parseOnboardId(id) && !parseOnboardId(id)?.panel)).toBe(true);
  });

  it('reads the intent of a press that isn’t an answer, from a panel only, and every old id as before', () => {
    const base = { poll: 'abcdefgh', owner: 'raid', night: '2026-12-09' };
    expect(parseOnboardId('c:abcdefgh:raid:2026-12-09:none:b')).toEqual({ kind: 'claim', ...base, intent: 'none', panel: true });
    expect(parseOnboardId('j:abcdefgh:raid:2026-12-09:none:b')).toEqual({ kind: 'joinClass', ...base, intent: 'none', panel: true });
    expect(parseOnboardId('s:abcdefgh:raid:2026-12-09:none:paladin:2:b')).toMatchObject({ kind: 'joinSpec', intent: 'none', cls: 'paladin', specIndex: 2, panel: true });
    // A card never carries it.
    for (const id of ['c:abcdefgh:raid:2026-12-09:none', 'j:abcdefgh:raid:2026-12-09:none', 's:abcdefgh:raid:2026-12-09:none:paladin:2']) expect(parseOnboardId(id), id).toBeNull();
    // Ids posted before it existed read as they did.
    expect(parseOnboardId('c:abcdefgh:raid:2026-12-09:in')).toEqual({ kind: 'claim', ...base, intent: 'in' });
    expect(parseOnboardId('c:abcdefgh:raid:2026-12-09:late:b')).toEqual({ kind: 'claim', ...base, intent: 'late', panel: true });
    expect(parseOnboardId('j:abcdefgh:raid:2026-12-09:out')).toEqual({ kind: 'joinClass', ...base, intent: 'out' });
    expect(claimSelectId('abcdefgh', 'raid', '2026-12-09', 'none', 'b')).toBe('c:abcdefgh:raid:2026-12-09:none:b');
    for (const id of [claimSelectId('abcdefgh', 'k3m9xq4a', '2026-12-09', 'tentative', 'b'), joinSpecId('abcdefgh', 'k3m9xq4a', '2026-12-09', 'none', 'death knight', 3, 'b')]) expect(id.length).toBeLessThanOrEqual(100);
  });

  it('knows which channels a poll posts to', () => {
    const link = { channel: '900000000000000002', settings: { ...DEFAULT_SETTINGS, channels: { team1: '900000000000000008' } } };
    expect(postsTo(link, '900000000000000002')).toBe(true);
    expect(postsTo(link, '900000000000000008')).toBe(true);
    expect(postsTo(link, '900000000000000009')).toBe(false);
    expect(postsTo(link, '')).toBe(false);
  });
});

describe('recurring and multi-team events', () => {
  it('validates weekly repeat, skips, and multi-team lists', () => {
    const teamIds = new Set(['t1', 't2']);
    const res = validateEvent(
      {
        name: 'Guild — Hyjal Summit',
        at: zonedInstant({ y: 2026, m: 12, d: 13 }, 20 * 60, NY),
        minutes: 180,
        size: 20,
        makeup: { tank: 2, healer: 5 },
        teams: ['t1', 't2'],
        repeat: 'weekly',
        skips: ['2026-12-27'],
        note: 'Joint 20-man',
      },
      teamIds,
      NOW,
    );
    expect(Result.isSuccess(res)).toBe(true);
    if (Result.isFailure(res)) return;
    expect(res.success.repeat).toBe('weekly');
    expect(res.success.team).toBe('t1');
    expect(res.success.teams).toEqual(['t1', 't2']);
    expect(res.success.skips).toEqual(['2026-12-27']);

    const ev = { id: 'ev1111', ...res.success, version: 1 };
    expect(currentEvents([ev], ev.at + 30 * 86_400_000)).toHaveLength(1);
    const raid = eventRaid(ev, NY);
    expect(raid.start).toBe('w0/1200');
    expect(raid.skips).toEqual(['2026-12-27']);

    const list = raidsOf(
      {
        poll: weekly,
        raid: null,
        teams: [
          { id: 't1', name: 'Murky', members: ['a', 'b'], size: 10, makeup: {}, closed: false, raid: null },
          { id: 't2', name: 'Terky', members: ['b', 'c'], size: 10, makeup: {}, closed: false, raid: null },
        ],
        events: [ev],
      },
      ['a', 'b', 'c', 'd'],
    );
    expect(list[0].mode).toBe('weekly');
    expect(list[0].seats?.members).toEqual(['a', 'b', 'c']);
    expect(list[0].teams?.map((t) => t.name)).toEqual(['Murky', 'Terky']);
  });

  it('starts a weekly event on its first night, not the same weekday a week earlier', () => {
    // Made on Saturday Dec 12 for Monday Dec 21: Monday Dec 14 isn't one of its nights.
    const made = zonedInstant({ y: 2026, m: 12, d: 12 }, 60, NY);
    const at = zonedInstant({ y: 2026, m: 12, d: 21 }, 20 * 60 + 30, NY);
    const ev = { id: 'ev2222', name: 'Mondays', at, minutes: 180, size: 20, makeup: {}, team: null, note: '', off: false, repeat: 'weekly' as const, version: 1 };
    const of = { raid: eventRaid(ev, NY), mode: 'weekly' as const };
    expect(nightsOf({ tz: NY }, of, made, 3).map((n) => n.night)).toEqual(['2026-12-21', '2026-12-28', '2027-01-04']);
    expect(nightsOf({ tz: NY }, of, made, 1)[0].start).toBe(at);
    // Once it has begun, it carries on from whichever week it is.
    expect(nightsOf({ tz: NY }, of, at + 8 * 86_400_000, 1)[0].night).toBe('2027-01-04');
    // Made many weeks ahead, it still lists its nights.
    const far = { ...of, raid: { ...of.raid, from: at + 70 * 86_400_000 } };
    expect(nightsOf({ tz: NY }, far, made, 2).map((n) => n.night)).toEqual(['2027-03-01', '2027-03-08']);
  });

  it('parses optional timezone suffixes in parseWhen', () => {
    const et = parseWhen('2026-12-11', '9pm ET', 'America/Chicago', NOW);
    const ct = parseWhen('2026-12-11', '8pm', 'America/Chicago', NOW);
    expect(Result.isSuccess(et) && Result.isSuccess(ct)).toBe(true);
    if (Result.isSuccess(et) && Result.isSuccess(ct)) expect(et.success).toBe(ct.success);
  });

  it('reads a day for parseWhen and for absences', () => {
    const dec14 = zonedInstant({ y: 2026, m: 12, d: 14 }, 9 * 60, NY);
    // A month and day just gone is next year's for an event, and this year's for an absence that began yesterday.
    expect(parseDay('dec 13', NY, dec14)).toEqual(Result.succeed({ date: { y: 2027, m: 12, d: 13 }, weekday: false }));
    expect(parseDay('dec 13', NY, dec14, 1)).toEqual(Result.succeed({ date: { y: 2026, m: 12, d: 13 }, weekday: false }));
    // A weekday said on that weekday is today.
    const fri = zonedInstant({ y: 2026, m: 12, d: 18 }, 12 * 60, NY);
    expect(parseDay('fri', NY, fri)).toEqual(Result.succeed({ date: { y: 2026, m: 12, d: 18 }, weekday: true }));
    // "sat 2pm" said on Saturday afternoon is next Saturday.
    const sat = parseWhen('sat', '2pm', NY, zonedInstant({ y: 2026, m: 12, d: 19 }, 15 * 60, NY));
    expect(sat).toEqual(Result.succeed(zonedInstant({ y: 2026, m: 12, d: 26 }, 14 * 60, NY)));
  });

  it('evaluates live attendance and role counts for any proposed event window', () => {
    const grid = buildGrid(weekly, NY, NOW);
    const people: Person[] = [
      person('a', { 'w4/1200': 2, 'w4/1230': 2 }, ['tank']),
      person('b', { 'w4/1200': 2, 'w4/1230': 1 }, ['healer']),
      person('c', { 'w4/1200': 2 }, ['dps']),
    ];
    // Thu Dec 10, 2026 at 8pm ET (1200 min) for 1 hour (2 slots)
    const thu8pm = zonedInstant({ y: 2026, m: 12, d: 10 }, 20 * 60, NY);
    const inside = attendanceForWindow(weekly, grid, people, thu8pm, 60);
    expect(inside.inGrid).toBe(true);
    expect(inside.yes.map((p) => p.id)).toEqual(['a']);
    expect(inside.maybe.map((p) => p.id)).toEqual(['b']);
    expect(inside.attend.map((p) => p.id)).toEqual(['a', 'b']);
    expect(inside.yesRoles).toEqual({ tank: 1, healer: 0, dps: 0 });
    expect(inside.roles).toEqual({ tank: 1, healer: 1, dps: 0 });

    // Mon Dec 7 (not in weekly's Tue/Thu grid)
    const mon8pm = zonedInstant({ y: 2026, m: 12, d: 7 }, 20 * 60, NY);
    const outside = attendanceForWindow(weekly, grid, people, mon8pm, 60);
    expect(outside.inGrid).toBe(false);
    expect(outside.attend).toEqual([]);
  });

  it('rolls up nested sub-group rosters across arbitrary hierarchy depths and rejects cycles', () => {
    const t40 = { id: 'squad4', name: 'Onyxia 40', members: ['z'], size: 40, makeup: {}, closed: false, raid: null };
    const t20 = { id: 'hyjal1', name: 'Hyjal 20', parent: 'squad4', members: ['e'], size: 20, makeup: {}, closed: false, raid: null };
    const murky = { id: 'murky1', name: 'Murky', parent: 'hyjal1', members: ['a', 'b'], size: 10, makeup: {}, closed: false, raid: null };
    const terky = { id: 'terky1', name: 'Terky', parent: 'hyjal1', members: ['b', 'c'], size: 10, makeup: {}, closed: false, raid: null };
    const all = [t40, t20, murky, terky];

    expect(teamMembers(t20, all)).toEqual(['a', 'b', 'c', 'e']);
    expect(teamMembers(t40, all)).toEqual(['a', 'b', 'c', 'e', 'z']);
    expect(memberSubTeams('a', 'hyjal1', all).map((t) => t.name)).toEqual(['Murky']);
    expect(memberSubTeams('b', 'hyjal1', all).map((t) => t.name)).toEqual(['Murky', 'Terky']);
    expect(orderedTeams(all).map((o) => `${o.depth}:${o.team.name}`)).toEqual([
      '0:Onyxia 40',
      '1:Hyjal 20',
      '2:Murky',
      '2:Terky',
    ]);

    // Cycle & self-parent rejection
    const ids = new Set(['a', 'b', 'c', 'e', 'z']);
    expect(Result.isSuccess(validateTeam({ name: 'Hyjal 20', parent: 'hyjal1', members: [], size: 20, makeup: {} }, ids, all, 'hyjal1'))).toBe(false);
    expect(Result.isSuccess(validateTeam({ name: 'Hyjal 20', parent: 'murky1', members: [], size: 20, makeup: {} }, ids, all, 'hyjal1'))).toBe(false);
    expect(Result.isSuccess(validateTeam({ name: 'Hyjal 20', parent: 'squad4', members: ['e'], size: 20, makeup: {} }, ids, all, 'hyjal1'))).toBe(true);

    // Event linked to parent 20-man team automatically seats all sub-group + direct members
    const ev = {
      id: 'ev2020',
      name: 'Hyjal Summit',
      at: Date.UTC(2026, 11, 15, 2, 0),
      minutes: 120,
      size: 20,
      makeup: {},
      team: 'hyjal1',
      note: '',
      off: false,
      version: 1,
    };
    const raids = raidsOf({ poll: weekly, raid: null, teams: all, events: [ev] }, ['a', 'b', 'c', 'e', 'z']);
    expect(raids[0].seats?.members).toEqual(['a', 'b', 'c', 'e']);
  });
});
