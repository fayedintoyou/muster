import { moments } from './moments.ts';
import { describe, expect, it } from 'vitest';
import { buildFacts } from './facts.ts';
import { buildEvidence, describeSources, evidenceText } from './evidence.ts';

const fight = { start: 5000, end: 65000 };
const roster = [
  { id: 1, name: 'One', class: 'Paladin' },
  { id: 2, name: 'Two' },
  { id: 3, name: 'Three' },
];
const entry = {
  name: 'Test',
  guid: 9,
  total: 300,
  hitCount: 6,
  tickCount: 0,
  critHitCount: 2,
  critTickCount: 0,
  missCount: 1,
  tickMissCount: 0,
};
const sheet = (rows = [entry]) =>
  buildFacts({ casts: { entries: [entry] }, output: { entries: rows }, buffs: { auras: [] } }, fight, 'dps', 'damage');
const page = (...data: unknown[]) => ({ data, nextPageTimestamp: null });
const cast = (offset: number, x: number) => ({
  type: 'cast',
  abilityGameID: 9,
  sourceID: 1,
  timestamp: fight.start + offset,
  resourceActor: 1,
  x,
  y: 100,
  mapID: 0,
  classResources: [{ type: 0, amount: 5, max: 10 }],
});
const hit = (offset: number, sourceID = 1) => ({
  type: 'damage',
  timestamp: fight.start + offset,
  targetID: 10,
  sourceID,
  amount: 1,
  x: offset / 10,
  y: 5,
  mapID: 0,
  resourceActor: 2,
});
describe('fight evidence', () => {
  it('clips to this fight and separates actor positions from target positions and missing samples', () => {
    const e = buildEvidence(sheet(), fight, 1, roster, {
      actions: page(cast(-100, 5), cast(0, 100), { ...cast(300, 9000), resourceActor: 2 }, cast(350, 400), cast(30000, 800)),
      deaths: page({ type: 'death', targetID: 2, timestamp: 35000 }, { type: 'death', targetID: 90, timestamp: 36000 }),
      totems: page({ ...cast(100, 100), abilityGameID: 10614, sourceID: 2 }),
    });
    expect(e.windows[0]).toMatchObject({ movement: 3, mana: 50, casts: 3, wind: null, raidHits: null });
    expect(e.windows[1]).toMatchObject({ movement: null, deaths: ['Two'], casts: 1 });
    expect(e.samples[0]).toMatchObject({ yards: 3, delay: 250 });
    expect(e.actions[0].times).toEqual([0, 300, 350, 30000]);
    expect(evidenceText(e, [])).toContain('0:30 Two died');
  });
  it('requires same-target damage from multiple players, ignores pets and rejects incomplete pages', () => {
    const swings = Array.from({ length: 50 }, (_, i) => hit(i * 1000 + 500, (i % 3) + 1));
    const wind = page(hit(0), hit(12000), hit(52000));
    const run = (melee: unknown) => buildEvidence(sheet(), fight, 1, roster, { wind, melee });
    const e = run(page(...swings, hit(3500, 88), { ...hit(4400), amount: 0 }));
    expect(e.lull).toMatchObject({ players: 3, melee: 50, wind: 1 });
    expect(e.lull?.shift).toBe(49);
    expect(run(page(...swings.map((s) => ({ ...s, targetInstance: 2 })))).lull).toBeUndefined();
    expect(run(page(...swings.map((s) => ({ ...s, sourceID: 1 })))).lull).toBeUndefined();
    const partial = run({ ...page(...swings), nextPageTimestamp: 45000 });
    expect(partial.lull).toBeUndefined();
    expect(partial.windows[0].melee).toBeNull();
  });
  it('combines spell ranks, omits missing comparisons, and changes references with the picked kill', () => {
    const me = sheet([entry, { ...entry, guid: 10 }]);
    const ref = sheet([{ ...entry, total: 900 }]);
    const measures = describeSources(me, [sheet([]), ref])[0].measures;
    expect(measures[0]).toMatchObject({ player: 12, reference: 6, count: 1 });
    expect(measures[1]).toMatchObject({ player: 50, reference: 150, count: 1 });
    expect(describeSources(me, [ref, me])[0].measures[1].reference).toBe(100);
    expect(describeSources(me, [ref])[0].measures[1].reference).toBe(150);
  });
  it('counts ticks and compares effective healing and overheal separately', () => {
    const s = buildFacts(
      { casts: { entries: [] }, output: { entries: [{ ...entry, hitCount: 0, tickCount: 10, overheal: 100 }] }, buffs: { auras: [] } },
      fight,
      'healer',
      'healing',
    );
    const d = describeSources(s, [s])[0];
    expect(d.measures[1].player).toBe(30);
    expect(d.measures.find((m) => m.label === 'overheal %')?.player).toBe(25);
  });
});

describe('review moments', () => {
  const actions = page(...Array.from({ length: 12 }, (_, i) => cast(i * 2000 + (i >= 6 ? 14000 : 0), 100)));
  const death = (time: number, targetID: number) => ({ type: 'death', timestamp: fight.start + time, targetID });
  const read = (extra: Record<string, unknown> = {}) =>
    buildEvidence(sheet(), fight, 1, roster, { actions, melee: page(), deaths: page(), ...extra });
  it('compares the player with their own cadence and counts melee during a cast gap', () => {
    expect(moments(read(), 'One', 'dps').pause?.at).toBe(18000);
    expect(moments(read({ melee: page(hit(18000)) }), 'One', 'dps').pause).toBeUndefined();
    for (const role of ['tank', 'healer'] as const) expect(moments(read(), 'One', role).pause).toBeUndefined();
  });
  it('suppresses gaps for missing events, unmapped spells, death or a sparse rotation', () => {
    for (const extra of [
      { melee: null },
      { deaths: null },
      { deaths: page(death(15000, 1)) },
      { actions: page(...actions.data, { ...cast(17000, 100), abilityGameID: 7 }) },
      { actions: page(...actions.data.slice(1)) },
    ])
      expect(moments(read(extra), 'One', 'dps').pause).toBeUndefined();
  });
  it('separates an earlier totem cast from the first death and shows only relevant lead-up casts', () => {
    const e = read({
      deaths: page(death(10000, 2), death(19000, 1), death(21000, 3)),
      totems: page({ ...cast(100, 100), abilityGameID: 10614 }),
    });
    const d = moments(e, 'One', 'dps').death!;
    expect(d.observation).toBe('Two died. The raid recorded 2 deaths in ten seconds. One died at 0:19.');
    expect(d.lead).toEqual([]);
    expect(moments(e, 'One', 'healer').death?.lead).toHaveLength(5);
    expect(moments(read({ deaths: page(death(10000, 1)) }), 'One', 'dps').death?.observation).toContain('Test at 0:08');
  });
});
