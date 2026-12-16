import { describe, expect, it } from 'vitest';
import { buildPresses, describePresses, readCastPage, type Presses, type PressesView } from './presses.ts';
import type { FactSheet, Role } from './types.ts';

// Made-up names, ids and times throughout. The guide is the pinned WoWSims Forever Fire Mage's: core Pyroblast, Fire
// Blast, Scorch, Arcane Blast, Arcane Missiles, Fireball, Ignite; cooldowns Combustion, Presence of Mind, Blood Fury,
// Berserking, Read Leyline, Evocation.

type Casts = Record<string, number[]>;

const sheetOf = (casts: Casts, seconds = 200, role: Role = 'dps'): FactSheet =>
  ({
    version: 1,
    role,
    metric: 'damage',
    fightSeconds: seconds,
    perSecond: 1,
    castsPerMinute: 1,
    casts: Object.keys(casts).map((name, i) => ({ name, ids: [9000 + i], casts: casts[name]!.length, perMinute: 1 })),
    output: [],
    buffs: [],
    evidence: { actions: Object.entries(casts).map(([name, times]) => ({ name, times })), windows: [], buffs: [], markers: [], unavailable: [], version: 1, samples: [] },
  }) as FactSheet;

const pressesOf = (casts: Casts, seconds = 200): Presses => {
  const names = Object.keys(casts);
  const at = names.flatMap((n, i) => casts[n]!.map((t) => [t, i] as [number, number])).sort((a, b) => a[0] - b[0]);
  return { seconds, names, at };
};

/** n members who all cast `casts`; `vary(i)` changes one member's casts. */
const members = (n: number, casts: Casts, vary: (i: number) => Casts = () => casts) =>
  Array.from({ length: n }, (_, index) => {
    const c = vary(index);
    return { index, name: `Rival ${index}`, presses: pressesOf(c), sheet: sheetOf(c) };
  });

const view = (player: Casts, group: ReturnType<typeof members>, extra: { role?: Role; picked?: number | null; seconds?: number; unread?: number } = {}): PressesView =>
  describePresses({
    class: 'Mage',
    spec: 'Fire',
    role: extra.role ?? 'dps',
    player: sheetOf(player, extra.seconds ?? 200, extra.role ?? 'dps'),
    members: group,
    unread: extra.unread ?? 0,
    picked: extra.picked ?? null,
    names: { player: 'Ana', picked: extra.picked == null ? null : `Rival ${extra.picked}` },
  });

/** Evenly spaced casts of one ability. */
const every = (gap: number, count: number, from = 1000) => Array.from({ length: count }, (_, i) => from + i * gap);

describe('reading a page of cast events', () => {
  const fights = [{ startTime: 1000, endTime: 201_000 }];
  const page = (data: unknown[], next: number | null = null) => ({ data, nextPageTimestamp: next });
  it.each([
    ['a whole page', fights, page([{ type: 'cast', timestamp: 1500, abilityGameID: 5 }]), 1],
    ['a begincast is not a cast', fights, page([{ type: 'begincast', timestamp: 1500, abilityGameID: 5 }, { type: 'cast', timestamp: 1600, abilityGameID: 5 }]), 1],
    ['an incomplete page', fights, page([{ type: 'cast', timestamp: 1500, abilityGameID: 5 }], 9999), undefined],
    ['a report that could not be read', null, null, undefined],
    ['no fight', [], page([]), undefined],
    ['a row of the wrong shape', fights, page([{ type: 'cast' }]), undefined],
  ])('%s', (_what, f, e, kept) => {
    expect(readCastPage(f, e)?.events.length).toBe(kept);
  });
});

describe('a member’s presses', () => {
  const names = new Map([[5, 'Fireball']]);
  it('are from the pull, keep only events named by the sheet and inside the fight, and are undefined when none are left', () => {
    const events = [
      { timestamp: 4000, abilityGameID: 5 },
      { timestamp: 1500, abilityGameID: 5 },
      { timestamp: 2000, abilityGameID: 77 }, // in no cast row of the sheet
      { timestamp: 900, abilityGameID: 5 }, // before the pull
    ];
    expect(buildPresses(events, 1000, 201_000, names)).toEqual({ seconds: 200, names: ['Fireball'], at: [[500, 0], [3000, 0]] });
    expect(buildPresses([events[2]!], 1000, 201_000, names)).toBeUndefined();
  });
});

describe('the opener', () => {
  // The first position: 6 of 10 cast Pyroblast, 4 Fireball; the second: 5 and 5.
  const group = members(10, {}, (i) => ({
    [i < 6 ? 'Pyroblast' : 'Fireball']: [1000],
    [i < 5 ? 'Scorch' : 'Fire Blast']: [2500],
  }));

  it('is agreed only by a strict majority; a tie is mixed', () => {
    const v = view({ Pyroblast: [1000], Scorch: [2500] }, group);
    expect(v.opener[0]).toMatchObject({ usual: 'Pyroblast', agreed: 6, of: 10 });
    expect(v.opener[1]).toMatchObject({ usual: null, agreed: 5, of: 10 });
  });

  it('leaves racial abilities out, so one orc does not shift the positions', () => {
    const orc = { 'Blood Fury': [500], Pyroblast: [1000], Scorch: [2500] };
    expect(view(orc, group).opener.map((s) => s.player)).toEqual(['Pyroblast', 'Scorch']);
  });

  it('marks the first position that differs from an agreed one, for a damage dealer only', () => {
    const v = view({ Fireball: [1000], Pyroblast: [2500] }, group);
    expect(v.opener.map((s) => s.marked)).toEqual([true, false]);
    expect(v.words.opener).toEqual(['Ana’s cast number 1 was Fireball; ranked kills usually cast Pyroblast there (6 of 10).']);
    const healer = view({ Fireball: [1000] }, group, { role: 'healer' });
    expect(healer.opener.some((s) => s.marked)).toBe(false);
    expect(healer.words.opener).toEqual([]);
  });

  it('is only the first eight casts in the first twenty seconds', () => {
    const long = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`Spell ${i}`, [1000 + i * 1000]]));
    expect(view(long, members(3, long)).opener).toHaveLength(8);
    expect(view({ Pyroblast: [20_001] }, members(3, { Pyroblast: [20_001] })).opener).toHaveLength(0);
  });
});

describe('cooldown timing', () => {
  const group = (first: number, uses = 10) => members(10, {}, (i) => ({ Fireball: [1000], ...(i < uses ? { Combustion: [first, first + 120_000] } : {}) }));
  const finding = (player: number | null, seconds = 200, uses = 10) =>
    view({ Fireball: [1000], ...(player === null ? {} : { Combustion: [player] }) }, group(5000, uses), { seconds }).cooldowns.find((c) => c.name === 'Combustion');

  it.each([
    ['more than 20 s after the median and later than 15% of the fight', 40_000, 200, true],
    ['exactly 20 s after is not more than 20 s', 25_000, 100, false],
    ['a second over 20 s, but inside the first 15% of the fight', 25_001, 200, false],
    ['just over 20 s after and over 15% of a short fight', 25_001, 100, true],
    ['never cast', null, 200, true],
    ['cast with the group', 5000, 200, false],
  ])('%s', (_what, first, seconds, expected) => {
    expect(finding(first, seconds)?.finding).toBe(expected);
  });

  it('needs seven of ten to have cast it', () => {
    expect(finding(40_000, 200, 7)).toMatchObject({ had: 7, medianFirst: 5000, medianCount: 2 });
    expect(finding(40_000, 200, 6)).toBeUndefined();
  });

  it('leaves out racials, defensives and mana returns, and a passive that nobody cast', () => {
    const all = members(10, {}, () => ({ Fireball: [1000], 'Blood Fury': [2000], Evocation: [3000], 'Presence of Mind': [4000] }));
    const v = view({ Fireball: [1000] }, all);
    expect(v.cooldowns.map((c) => c.name)).toEqual(['Presence of Mind']);
    expect(v.words.cooldowns).toEqual(['Presence of Mind wasn’t cast; ranked kills cast it 1 time (10 of 10).']);
  });

  it('is marked for no one but a damage dealer', () => {
    const v = view({ Fireball: [1000] }, group(5000), { role: 'tank' });
    expect(v.cooldowns[0]).toMatchObject({ name: 'Combustion', finding: false });
    expect(v.words.cooldowns).toEqual([]);
  });
});

describe('cadence', () => {
  const group = (gap: number) => members(10, {}, () => ({ Pyroblast: every(gap, 6) }));
  const row = (player: number[], gap = 6000) => view({ Pyroblast: player }, group(gap)).cadence.find((c) => c.name === 'Pyroblast');

  it.each([
    ['25% and 1.5 s longer', 7500, true],
    ['a millisecond short of 1.5 s longer', 7499, false],
    ['faster', 5000, false],
  ])('%s', (_what, gap, expected) => {
    expect(row(every(gap, 6))?.finding).toBe(expected);
  });

  it('needs both: 25% longer and 1.5 s longer', () => {
    expect(row(every(3000, 6), 2000)?.finding).toBe(false); // 50% longer but only 1 s
    expect(row(every(3500, 6), 2000)?.finding).toBe(true);
    expect(row(every(21_500, 6), 20_000)?.finding).toBe(false); // 1.5 s longer but only 7.5%
  });

  it('skips a player with fewer than five casts, and an ability fewer than seven of ten cast five times', () => {
    expect(row(every(9000, 4))).toBeUndefined();
    const few = members(10, {}, (i) => ({ Pyroblast: every(6000, i < 6 ? 6 : 4) }));
    expect(view({ Pyroblast: every(9000, 6) }, few).cadence).toEqual([]);
  });

  it('words an observation, with the caveat once', () => {
    const v = view({ Pyroblast: every(7500, 6) }, group(6000));
    expect(v.words.cadence).toEqual(['Pyroblast came round every 7.5 s; ranked kills, every 6.0 s.']);
    expect(v.words.caveat).toMatch(/movement, a mechanic or resources/);
  });
});

describe('who is compared', () => {
  it('narrows every median to the picked member', () => {
    const group = members(10, {}, (i) => ({ Pyroblast: every(i === 3 ? 4000 : 6000, 6) }));
    const all = view({ Pyroblast: every(7500, 6) }, group);
    const one = view({ Pyroblast: every(7500, 6) }, group, { picked: 3 });
    expect(all.cadence[0]).toMatchObject({ medianGap: 6000, had: 10, finding: true });
    expect(one.cadence[0]).toMatchObject({ medianGap: 4000, had: 1 });
    expect(one.words.cadence[0]).toBe('Pyroblast came round every 7.5 s; Rival 3, every 4.0 s.');
    expect(one.members).toHaveLength(10); // the chart can still step through everyone
  });

  it('counts the members who could not be read, and works from those that could', () => {
    const v = view({ Pyroblast: every(7500, 6) }, members(8, { Pyroblast: every(6000, 6) }), { unread: 2 });
    expect(v.unread).toBe(2);
    expect(v.cadence[0]).toMatchObject({ had: 8, finding: true });
  });
});

describe('the lanes and the words', () => {
  const group = members(4, { Pyroblast: every(6000, 6), Fireball: every(3000, 6), Combustion: [5000], Melee: every(2000, 8) });
  const player = { Pyroblast: every(6000, 6), Fireball: every(3000, 6), 'Frost Nova': [9000, 40_000], 'Ice Block': [100] };
  const v = view(player, group);

  it('give every side the same lanes in the same order: the guide’s core, then cooldowns, then what was cast twice (never melee)', () => {
    const names = v.player.lanes.map((l) => l.name);
    expect(names).toEqual(['Pyroblast', 'Fireball', 'Combustion', 'Frost Nova']);
    for (const m of v.members) expect(m.lanes.map((l) => l.name)).toEqual(names);
    expect(v.player.lanes.find((l) => l.name === 'Combustion')!.presses).toEqual([]);
    expect(v.others).toBe(1); // Ice Block, cast once
  });

  it('is the same on a second run, and never says an ability was available or what a player should do', () => {
    expect(view(player, group)).toEqual(v);
    const text = JSON.stringify(v.words);
    expect(text).not.toMatch(/availab|should|ready|missed/i);
  });
});
