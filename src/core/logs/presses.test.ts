import { describe, expect, it } from 'vitest';
import { buildPresses, describePresses, playerPresses, readCastPage, type Presses, type PressesView } from './presses.ts';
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

const view = (
  player: Casts,
  group: ReturnType<typeof members>,
  extra: { role?: Role; picked?: number | null; seconds?: number; unread?: number; guide?: [string, string] } = {},
): PressesView =>
  describePresses({
    class: extra.guide?.[0] ?? 'Mage',
    spec: extra.guide?.[1] ?? 'Fire',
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
  it('keeps casts and not begincasts, and is undefined for an incomplete page, an unreadable report, no fight, or a row of the wrong shape', () => {
    const cast = { type: 'cast', timestamp: 1500, abilityGameID: 5 };
    expect(readCastPage(fights, page([{ type: 'begincast', timestamp: 1500, abilityGameID: 5 }, { ...cast, timestamp: 1600 }]))?.events.length).toBe(1);
    expect(readCastPage(fights, page([cast], 9999))).toBeUndefined();
    expect(readCastPage(null, null)).toBeUndefined();
    expect(readCastPage([], page([]))).toBeUndefined();
    expect(readCastPage(fights, page([{ type: 'cast' }]))).toBeUndefined();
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

  it('is agreed only by a strict majority of all the members; a tie is mixed', () => {
    const v = view({ Pyroblast: [1000], Scorch: [2500] }, group);
    expect(v.opener[0]).toMatchObject({ usual: 'Pyroblast', agreed: 6, of: 10 });
    expect(v.opener[1]).toMatchObject({ usual: null, agreed: 5, of: 10 });
    // More than half of ALL the members, not of those who cast anything there: one long opener among ten agrees on nothing.
    const short = members(10, {}, (i): Casts => (i === 0 ? { Pyroblast: [1000], Scorch: [2500] } : { Pyroblast: [1000] }));
    expect(view({ Pyroblast: [1000], Fireball: [2500] }, short).opener[1]).toMatchObject({ usual: null, top: 'Scorch', agreed: 1, of: 10 });
  });

  it('marks only the first position that differs from an agreed one, for a damage dealer only', () => {
    const agreed = members(10, { Pyroblast: [1000], Scorch: [2500], 'Fire Blast': [4000] });
    const v = view({ Fireball: [1000], 'Fire Blast': [2500], Pyroblast: [4000] }, agreed);
    expect(v.opener.map((s) => s.marked)).toEqual([true, false, false]);
    expect(v.words.opener).toEqual(['Ana opened with Fireball; 10 of 10 ranked kills opened with Pyroblast.']);
    const later = view({ Pyroblast: [1000], 'Fire Blast': [2500] }, agreed);
    expect(later.words.opener).toEqual(['Ana’s cast 2 was Fire Blast; ranked kills usually cast Scorch there (10 of 10).']);
    const healer = view({ Fireball: [1000] }, agreed, { role: 'healer' });
    expect(healer.opener.some((s) => s.marked)).toBe(false);
    expect(healer.words.opener).toEqual([]);
    const tank = view({ Fireball: [1000] }, members(10, { Combustion: [5000] }), { role: 'tank' }); // no finding for anyone but a damage dealer
    expect(tank.cooldowns[0]).toMatchObject({ name: 'Combustion', finding: false });
    expect(tank.words.cooldowns).toEqual([]);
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
    ['exactly 20 s after is not more than 20 s', 25_000, 100, false],
    ['a second over 20 s, but inside the first 15% of the fight', 25_001, 200, false],
    ['just over 20 s after and over 15% of a short fight', 25_001, 100, true],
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
});

describe('cadence', () => {
  const group = (gap: number) => members(10, {}, () => ({ Pyroblast: every(gap, 6) }));
  const row = (player: number[], gap = 6000) => view({ Pyroblast: player }, group(gap)).cadence.find((c) => c.name === 'Pyroblast');

  it('needs both: 25% longer and 1.5 s longer', () => {
    expect(row(every(3000, 6), 2000)?.finding).toBe(false); // 50% longer but only 1 s
    expect(row(every(3500, 6), 2000)?.finding).toBe(true);
    expect(row(every(7499, 6))?.finding).toBe(false); // a millisecond short of 1.5 s longer
    expect(row(every(7500, 6))?.finding).toBe(true);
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

  it('agrees no position and raises no finding from one readable member without a pick, and says so in the singular', () => {
    const one = members(1, { Pyroblast: [1000], Combustion: [5000], Scorch: every(6000, 6) });
    const v = view({ Fireball: [1000], Scorch: every(9000, 6) }, one);
    expect(v.opener.every((s) => s.usual === null && !s.marked)).toBe(true);
    expect([...v.cooldowns, ...v.cadence].some((c) => c.finding)).toBe(false);
    expect(v.words.bundle.split('\n')[0]).toBe('Cast order · casts are shown where they finished · Ana against 1 ranked kill');
  });

  it('counts the members who could not be read, and works from those that could', () => {
    const readable = members(8, {}, (i) => ({ Pyroblast: every(i < 4 ? 6000 : 8000, 6) }));
    const v = view({ Pyroblast: every(8000, 6) }, readable, { unread: 2 });
    expect(v.unread).toBe(2);
    expect(v.cadence[0]).toMatchObject({ had: 8, medianGap: 7000, finding: false });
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

  it('never says an ability was available or what a player should do', () => {
    const text = JSON.stringify(v.words);
    expect(text).not.toMatch(/availab|should|ready|missed/i);
  });
});

describe('order and one picked member', () => {
  it('is the same for casts in one millisecond, whichever order they were read in, from either builder', () => {
    const names = new Map([[1, 'Pyroblast'], [2, 'Fireball']]);
    const events = [{ timestamp: 3000, abilityGameID: 1 }, { timestamp: 3000, abilityGameID: 2 }, { timestamp: 9000, abilityGameID: 1 }];
    expect(buildPresses(events, 0, 100_000, names)).toEqual(buildPresses([...events].reverse(), 0, 100_000, names));
    const actions = [{ name: 'Pyroblast', times: [3000, 9000] }, { name: 'Fireball', times: [3000] }];
    const sheet = (a: typeof actions) => ({ ...sheetOf({}), evidence: { ...sheetOf({}).evidence, actions: a } }) as FactSheet;
    expect(playerPresses(sheet(actions))).toEqual(playerPresses(sheet([...actions].reverse())));
    const order = (p: Presses | undefined) => p!.at.map(([, i]) => p!.names[i]);
    expect(order(playerPresses(sheet(actions)))).toEqual(['Fireball', 'Pyroblast', 'Pyroblast']);
    // And so are the members, however they arrive.
    const group = members(3, {}, (i) => ({ Pyroblast: [1000 + i] }));
    expect(view({ Pyroblast: [1000] }, [...group].reverse())).toEqual(view({ Pyroblast: [1000] }, group));
  });

  it('speaks of one player, not a group, when one is picked; and leaves racials and Dark Sacrifice out of openers and cooldowns', () => {
    const rivals = members(10, {}, () => ({ 'Read Leyline': [500], Pyroblast: [1000], Scorch: [2500], Combustion: [6000], Fireball: every(8000, 6, 30_000) }));
    const player = { Fireball: [1000, ...every(20_000, 5, 30_000)], Scorch: [2500] };
    const v = view(player, rivals, { picked: 4 });
    const text = JSON.stringify(v.words) + v.words.bundle;
    expect(v.words.opener).toEqual(['Ana opened with Fireball; Rival 4 opened with Pyroblast.']);
    expect(view({ Pyroblast: [1000], Fireball: [2500] }, rivals, { picked: 4 }).words.opener).toEqual(['Ana’s cast 2 was Fireball; Rival 4 cast Scorch there.']);
    expect(v.words.cooldowns).toEqual(['Combustion wasn’t cast; Rival 4 cast it 1 time.']);
    expect(v.words.cadence).toEqual(['Fireball came round every 20.0 s; Rival 4, every 8.0 s.']);
    expect(text).not.toMatch(/usually|median|of 1\b/);
    expect(v.opener.slice(0, 2).map((s) => s.player)).toEqual(['Fireball', 'Scorch']); // Read Leyline, a racial, shifts nobody
    // The Forever racials and mana returns never become a cooldown row or an opener position.
    const priests = members(10, {}, () => ({ 'Shadow Word: Pain': [1000], "Elune's Light": [500], Eureka: [700], 'Shatter Curse': [800], 'Dark Sacrifice': [900], 'Mind Flay': [2000] }));
    const p = view({ 'Shadow Word: Pain': [1000], 'Mind Flay': [2000] }, priests, { guide: ['Priest', 'Shadow'] });
    expect(p.cooldowns).toEqual([]);
    expect(p.words.cooldowns).toEqual([]);
    expect(p.opener.map((s) => s.usual)).toEqual(['Shadow Word: Pain', 'Mind Flay']);
  });
});
