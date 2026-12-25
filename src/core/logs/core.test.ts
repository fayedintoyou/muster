import { consumableMeta } from './catalog.ts';
import { preparationReview } from './preparation.ts';
import { investigate, windText } from './windfury.ts';
import { describe, expect, it } from 'vitest';
import { buildFacts, FACTS_VERSION, plainSheet } from './facts.ts';
import { compare } from './findings.ts';
import { matchActor } from './players.ts';
import { copyBundle, describeFinding, describeHeadline, describeLead, prepStatus, uses } from './words.ts';
import type { Role, Tags } from './types.ts';

// Hand-made tables in the shape Warcraft Logs answers with, and made-up names. The fight is 60 s long, so a
// cast count is also casts a minute and 6000 ms of a buff is 10% of the fight.
const START = 5000;
const fight = { start: START, end: START + 60000 };
const band = (from: number, to: number) => ({ startTime: START + from, endTime: START + to });
type Aura = { name: string; guid: number; bands: ReturnType<typeof band>[] };
const up = (name: string, share: number, guid = 1): Aura => ({ name, guid, bands: [band(0, share * 60000)] });
const cast = (name: string, total: number, guid = 1) => ({ name, guid, total });

function sheet(casts: ReturnType<typeof cast>[] = [], auras: Aura[] = [], role: Role = 'dps', output: ReturnType<typeof cast>[] = []) {
  return buildFacts({ casts: { entries: casts }, output: { entries: output }, buffs: { auras } }, fight, role, 'damage');
}
const ten = (make: (i: number) => ReturnType<typeof sheet>) => Array.from({ length: 10 }, (_, i) => make(i));
const names = (c: ReturnType<typeof compare>) => c.findings.map((f) => f.name);
const NO_TAGS: Tags = { spells: {}, groups: [] };

describe('fact sheet', () => {
  it('merges same-name entries keeping ids, and joins and clips buff spans', () => {
    const s = buildFacts(
      {
        casts: { entries: [cast('Seal of Mud', 6, 10), cast('Seal of Mud', 6, 11), cast('Bolt', 3, 12)] },
        output: { entries: [{ name: 'Bolt', guid: 12, total: 600 }] },
        buffs: {
          auras: [
            // overlapping spans under one name with two ids count once; the last one runs past the fight's end
            { name: 'Glow', guid: 20, bands: [band(0, 12000), band(6000, 18000)] },
            { name: 'Glow', guid: 21, bands: [band(54000, 90000)] },
            { name: 'Before', guid: 22, bands: [{ startTime: 0, endTime: START }] },
          ],
        },
      },
      fight,
      'dps',
      'damage',
    );
    expect(s.version).toBe(FACTS_VERSION);
    expect(s.casts.find((c) => c.name === 'Seal of Mud')).toMatchObject({ ids: [10, 11], casts: 12, perMinute: 12 });
    expect(s.output[0]).toMatchObject({ total: 600, perSecond: 10 });
    expect(s.buffs).toHaveLength(1);
    expect(s.buffs[0]).toMatchObject({ ids: [20, 21], spans: [[0, 18000], [54000, 60000]], uptime: 0.4 });
  });
});

describe('findings', () => {
  it('fires a buff finding at 20 points under the median and not just inside it', () => {
    const group = ten(() => sheet([], [up('Glow', 1)]));
    expect(names(compare(sheet([], [up('Glow', 0.8)]), group, { tags: NO_TAGS }))).toEqual([]); // unknown: set aside
    const tags: Tags = { spells: { '1': { name: 'Glow', kind: 'own' } }, groups: [] };
    expect(names(compare(sheet([], [up('Glow', 0.8, 1)]), group, { tags }))).toEqual(['Glow']);
    expect(names(compare(sheet([], [up('Glow', 0.81, 1)]), group, { tags }))).toEqual([]);
    const c = compare(sheet([], [up('Glow', 0.8)]), group, { tags: NO_TAGS });
    expect(c.notYoursAlone.map((f) => f.name)).toEqual(['Glow']);
  });

  it('fires cast-less at 25% under the median, and asks about cast-more at twice and a minute more', () => {
    const group = ten(() => sheet([cast('Bolt', 4), cast('Nova', 2)]));
    expect(names(compare(sheet([cast('Bolt', 3), cast('Nova', 2)]), group))).toEqual(['Bolt']);
    expect(names(compare(sheet([cast('Bolt', 3.2), cast('Nova', 2)]), group))).toEqual([]);
    const more = compare(sheet([cast('Bolt', 4), cast('Nova', 4)]), group);
    expect(more.findings.map((f) => [f.name, f.type])).toEqual([['Nova', 'cast-more']]);
    expect(names(compare(sheet([cast('Bolt', 4), cast('Nova', 3)]), group))).toEqual([]);
    // twice the median but under a minute more: not asked
    const rare = ten((i) => sheet(i < 5 ? [cast('Trinket', 1)] : [])); // median 0.5
    expect(names(compare(sheet([cast('Trinket', 1)]), rare))).toEqual([]);
  });

  it('needs the median to exceed the player by half a cast a minute for cast-less', () => {
    const group = ten(() => sheet([cast('Bolt', 1)]));
    expect(names(compare(sheet([cast('Bolt', 0.6)]), group))).toEqual([]); // 40% under, but 0.4 a minute
    expect(names(compare(sheet([cast('Bolt', 0.5)]), group))).toEqual(['Bolt']);
  });

  it('leaves rows tagged auto out of cast findings but keeps them in the sheet', () => {
    const tags: Tags = { spells: { '1': { name: 'Auto', kind: 'auto' } }, groups: [] };
    const me = sheet([cast('Auto', 10)]);
    const group = ten(() => sheet([cast('Auto', 20)]));
    expect(names(compare(me, group, { tags: NO_TAGS }))).toEqual(['Auto']);
    expect(names(compare(me, group, { tags }))).toEqual([]);
    expect(me.casts.map((c) => c.name)).toEqual(['Auto']);
  });

  it('takes the mean of the two middle values as the median of an even group', () => {
    // sorted: 0 0 0 2 2 6 6 6 6 6 -> middles 2 and 6, median 4; 2.9 is under 75% of 4 but not of 6 or over 2
    const casts = [0, 0, 0, 2, 2, 6, 6, 6, 6, 6];
    const c = compare(sheet([cast('Bolt', 2.9)]), casts.map((n) => sheet(n ? [cast('Bolt', n)] : [])));
    expect(c.findings.map((f) => [f.name, f.median])).toEqual([['Bolt', 4]]);
    expect(compare(sheet([cast('Bolt', 3.5)]), casts.map((n) => sheet(n ? [cast('Bolt', n)] : []))).findings).toEqual([]);
  });

  it('sets a cast finding of kind group aside as not yours alone', () => {
    const tags: Tags = { spells: { '1': { name: 'Totem', kind: 'group' } }, groups: [] };
    const c = compare(sheet([cast('Totem', 1)]), ten(() => sheet([cast('Totem', 4)])), { tags });
    expect(c.findings).toEqual([]);
    expect(c.notYoursAlone.map((f) => [f.name, f.type])).toEqual([['Totem', 'cast-less']]);
  });

  it('keeps a consumable cast finding for a tank and drops an own one', () => {
    const tags: Tags = { spells: { '2': { name: 'Potion', kind: 'consumable' } }, groups: [] };
    const group = ten(() => sheet([cast('Bolt', 4, 1), cast('Potion', 2, 2)], [], 'tank'));
    const c = compare(sheet([cast('Bolt', 1, 1)], [], 'tank'), group, { tags });
    expect(c.findings.map((f) => f.name)).toEqual(['Potion']);
  });

  it('refuses a table with a negative total', () => {
    expect(() => sheet([cast('Bolt', -1)])).toThrow(/malformed answer/);
  });

  it('never makes a finding of a row only the player has', () => {
    const c = compare(sheet([cast('Bolt', 4), cast('Secret', 5)], [up('Aura', 0.5)]), ten(() => sheet([cast('Bolt', 4)])), { tags: NO_TAGS });
    expect(c.findings).toEqual([]);
    expect(c.notCompared.map((r) => [r.type, r.name])).toEqual([['buff', 'Aura'], ['cast', 'Secret']]);
  });

  it('needs 7 of the ten, and a median of 0 gives no cast-more', () => {
    const six = ten((i) => sheet(i < 6 ? [cast('Bolt', 4)] : []));
    const seven = ten((i) => sheet(i < 7 ? [cast('Bolt', 4)] : []));
    expect(names(compare(sheet(), six))).toEqual([]);
    expect(names(compare(sheet(), seven))).toEqual(['Bolt']);
    const three = ten((i) => sheet(i < 3 ? [cast('Bolt', 4)] : []));
    expect(compare(sheet([cast('Bolt', 9)]), three).findings).toEqual([]);
    // a smaller group needs 70% of it, rounded up: 3 of 4
    const four = (n: number) => Array.from({ length: 4 }, (_, i) => sheet(i < n ? [cast('Bolt', 4)] : []));
    expect(names(compare(sheet(), four(2)))).toEqual([]);
    expect(names(compare(sheet(), four(3)))).toEqual(['Bolt']);
  });

  it('joins a name group across two names', () => {
    const tags: Tags = { spells: {}, groups: [['Kings', 'Greater Kings']] };
    const group = ten((i) => sheet([], [up(i % 2 ? 'Kings' : 'Greater Kings', 1)]));
    const c = compare(sheet([], [up('Other', 1)]), group, { tags });
    expect(c.notYoursAlone.map((f) => [f.name, f.had])).toEqual([['Kings', 10]]);
    // the player's own two names are joined before the share is taken: 50% + overlapping 50% is not 100%
    const mine = sheet([], [{ name: 'Kings', guid: 1, bands: [band(0, 30000)] }, { name: 'Greater Kings', guid: 2, bands: [band(15000, 45000)] }]);
    expect(compare(mine, group, { tags }).rows.find((r) => r.name === 'Kings')?.player).toBe(0.75);
  });

  it('reads a name with a rank and without one as one row, so another’s totem is not the player’s gap', () => {
    const tags: Tags = { spells: {}, groups: [], groupNames: ['Windfury Totem'] };
    const group = ten(() => sheet([cast('Seal of Mud (Rank 5)', 8, 2)], [], 'dps', [cast('Windfury Totem (Rank 3)', 600, 14)]));
    const c = compare(sheet([cast('Seal of Mud', 3, 1), cast('Seal of Mud (Rank 5)', 5, 2)]), group, { tags });
    expect(c.rows.map((r) => [r.name, r.playerCount, r.medianCount])).toEqual([['Seal of Mud', 8, 8]]);
    expect(c.findings).toEqual([]);
    expect(c.damage.map((d) => [d.name, d.kind])).toEqual([['Windfury Totem', 'group']]);
    expect(c.largestGaps).toEqual([]);
    // Spell id 133 is Fireball's first rank and also an item's: a mage's Fireball is no consumable, whichever side writes ranks.
    expect(plainSheet(sheet([cast('Fireball (Rank 1)', 1, 133), cast('Fireball (Rank 11)', 8, 10151)])).casts.map((r) => r.name)).toEqual(['Fireball']);
    expect(consumableMeta([133, 10151], 'Fireball')).toBeNull();
  });

  it('keeps food damage out of the main ability gaps', () => {
    const group = ten(() => sheet([], [], 'dps', [cast('Dragonbreath Chili', 600, 42)]));
    const result = compare(sheet([], [], 'dps', []), group, { tags: { spells: {}, groups: [] } });
    expect(result.damage[0].kind).toBe('consumable');
    expect(result.largestGaps).toEqual([]);
  });

  it('orders consumables, own rows, then questions, by gap then name; keeps healers to buffs', () => {
    const tags: Tags = {
      spells: { '1': { name: 'Flask', kind: 'consumable' }, '2': { name: 'Buff A', kind: 'own' }, '3': { name: 'Buff B', kind: 'own' } },
      groups: [],
      groupNames: ['Windfury Totem'],
    };
    // 60 s fights, so a total is sixty times the per second: the group does 20 + 10 + 5 + 1 = 36, this player 10 + 9 + 0 + 2 = 21.
    const damage = (bolt: number, zap: number, totem: number, nova: number) => [cast('Bolt', bolt * 60, 11), cast('Zap', zap * 60, 13), cast('Windfury Totem', totem * 60, 14), cast('Nova', nova * 60, 12)];
    const group = ten(() => sheet([cast('Bolt', 4, 11), cast('Nova', 2, 12), cast('Zap', 4, 13)], [up('Flask', 1, 1), up('Buff A', 1, 2), up('Buff B', 1, 3)], 'dps', damage(20, 10, 5, 1)));
    const me = sheet([cast('Bolt', 3, 11), cast('Nova', 4, 12), cast('Zap', 3, 13)], [up('Flask', 0.5, 1), up('Buff A', 0.7, 2), up('Buff B', 0.7, 3)], 'dps', damage(10, 9, 0, 2));
    const all = compare(me, group, { tags });
    expect(all.findings.map((f) => f.name)).toEqual(['Flask', 'Buff A', 'Buff B', 'Bolt', 'Zap', 'Nova']);
    // damage by source: largest gap first, the totem kept apart, a source done more than the group's is last
    expect(all.damage.map((d) => [d.name, d.kind, d.gap])).toEqual([['Bolt', 'own', 10], ['Windfury Totem', 'group', 5], ['Zap', 'own', 1], ['Nova', 'own', -1]]);
    expect([all.perSecond, all.medianPerSecond]).toEqual([21, 36]);
    // the lead names gaps of at least 5% of the median total (1.8 a second): Zap's 1 is too small
    expect(all.largestGaps).toEqual(['Bolt']);
    expect(describeLead(all)).toBe('Largest gaps: Bolt. 1 consumable missing or short.');
    expect(describeHeadline(all)).toBe('21 damage a second; the 10 top-ranked kills’ median was 36.');
    const healer = compare({ ...me, role: 'healer' }, group, { tags });
    expect(healer.restricted).toBe(true);
    expect(healer.findings.map((f) => f.name)).toEqual(['Flask', 'Buff A', 'Buff B']);
  });

  it('compares with one picked player, who counts as "that player had it"', () => {
    const tags: Tags = { spells: { '1': { name: 'Glow', kind: 'own' } }, groups: [] };
    const c = compare(sheet([cast('Bolt', 1)]), [sheet([cast('Bolt', 4)], [up('Glow', 1)])], { tags, picked: true });
    expect(c.findings.map((f) => f.name)).toEqual(['Glow', 'Bolt']);
    expect(describeFinding(c.findings[0]!, 'Rival')).toBe('Glow wasn’t up; Rival had it up 100%.');
    const bundle = copyBundle(sheet(), c, { playerFull: 'Ana Brightwell', player: 'Ana', class: 'Mage', spec: 'Fire', boss: 'Test Boss', rankedBy: 'damage per second', picked: { full: 'Rival Acaster', short: 'Rival' } });
    expect(bundle).toContain('Ana Brightwell, Fire Mage (dps) on Test Boss, compared with Rival Acaster (ranked by damage per second).');
  });

  it('classifies Forever consumables, gear procs, healer HoTs and spec rotations using the WoWSims catalog', () => {
    const me = sheet(
      [
        cast('Seal of Command', 6, 20920),
        cast('Judgement', 7, 20271),
        cast('Holy Strike', 5, 1250000),
        cast('Seal of Wisdom', 3, 20166),
        cast('Superior Spellblasting Potion', 1, 1251931),
      ],
      [
        up('Supreme Power', 1, 17628),
        up('Well Fed', 1, 1249520),
        up('Vengeance', 0.98, 20050),
        up('Seal of Command', 0.36, 20920),
        up('Echo of Command', 0.37, 1311703),
        up('Seal of Wisdom', 0.22, 20166),
        up('Renew', 0.3, 25315),
      ],
      'dps',
      [cast('Seal of Command', 4200, 20920), cast('Melee', 8400, 1)],
    );
    const group = ten((i) =>
      sheet(
        [
          cast('Seal of Command', 11, 20920),
          cast('Judgement', 7, 20271),
          cast('Holy Strike', 6, 1250000),
          ...(i < 2 ? [cast('Haste', 1, 13494)] : []),
          ...(i < 1 ? [cast('Seal of Fury', 2, 20423)] : []),
        ],
        [
          up('Supreme Power', 1, 17628),
          up('Elixir of the Mongoose', 1, 17538),
          up('Well Fed', 1, 1249520),
          up('Vengeance', 0.98, 20050),
          up('Seal of Command', 0.72, 20920),
          up('Echo of Command', 0.73, 1311703),
          up('Renew', 0.2, 25315),
          ...(i < 8 ? [up('Destiny', 0.5, 17152)] : []),
        ],
        'dps',
        [
          cast('Seal of Command', 11000, 20920),
          cast('Melee', 9600, 1),
          cast('Shadow Bolt', 1500, 999888),
          ...(i < 6 ? [cast('Flame Lash', 700, 27655)] : []),
        ],
      ),
    );
    const c = compare(me, group, { class: 'Paladin', spec: 'Retribution' });
    // Pre-pull consumable wording never says "100% uptime"
    const mongoose = c.findings.find((f) => f.name === 'Elixir of the Mongoose')!;
    expect(describeFinding(mongoose)).toBe('Elixir of the Mongoose was not seen; all 10 had it.');
    expect(prepStatus(1)).toBe('active throughout');
    expect(prepStatus(0.2)).toBe('active for 20%');
    expect(prepStatus(0)).toBe('not seen');
    expect(uses(1)).toBe('1 use');
    expect(uses(2)).toBe('2 uses');
    // Echo of Command is Ret's own mechanic, never dumped into Raid buffs; Destiny & Renew stay out of Raid buffs too
    expect(c.findings.some((f) => f.name === 'Echo of Command')).toBe(true);
    expect(c.notYoursAlone).toEqual([]);
    // Cross-class Shadow Bolt and Flame Lash are gear procs, not core ability gaps
    expect(c.largestGaps).not.toContain('Shadow Bolt');
    expect(c.rotation.source?.label).toBe('WoWSims Forever');
    expect(c.rotation.core.map((r) => r.name)).toContain('Seal of Command');
    expect(c.rotation.offRotation.map((r) => r.name)).toContain('Seal of Wisdom');
    expect(c.rotation.cooldowns.map((r) => r.name)).toContain('Vengeance');
    expect(c.rotation.extras.map((r) => r.name)).toContain('Haste');
    expect(c.rotation.gear.map((r) => r.name)).toEqual(expect.arrayContaining(['Shadow Bolt', 'Destiny', 'Flame Lash']));
  });
});

describe('finding a ranked player in a report', () => {
  const actors = [
    { id: 4, name: 'Mira Dusk', subType: 'Mage', server: 'Normal' },
    { id: 7, name: 'Tamsin', subType: 'Hunter', server: 'Vale' },
    { id: 9, name: 'Tamsin', subType: 'Priest', server: 'Vale' },
  ];
  it('matches the whole name, or the name and server together, and the class', () => {
    expect(matchActor(actors, 'Mira Dusk', 'Mage')?.id).toBe(4);
    expect(matchActor(actors, 'Tamsin Vale', 'Hunter')?.id).toBe(7);
    expect(matchActor(actors, 'Tamsin Vale', 'Warlock')).toBeUndefined();
    expect(matchActor(actors, 'Mira Dusk', 'Priest')).toBeUndefined();
  });
});

describe('Windfury evidence', () => {
  const hit = (ms: number, sourceID = 1) => ({ type: 'damage', timestamp: START + ms, amount: 10, sourceID });
  const page = (...data: unknown[]) => ({ data, nextPageTimestamp: null });
  const melee = page(...[1, 2, 3, 30000, 32000, 34000].map(t => hit(t)));
  const wind = page(hit(4000, 2), hit(5000, 3), hit(5500, 3), { type: 'cast', timestamp: START + 40000 }, { ...hit(32000), amount: 0 });
  it('distinguishes a shared lull from hits by others, without inferring uptime', () => {
    const w = investigate(sheet(), fight, 1, wind, melee)!;
    expect(w.windows.map(b => [b.melee, b.own, b.others])).toEqual([[3, 0, 3], [3, 0, 0]]);
    expect(w.check).toContain('0:30–1:00');
    expect(w.check).toContain('Others recorded 3');
    expect(w.limit).toContain('No Windfury uptime');
    expect(w.limit).toContain('before any logged in-fight cast');
    expect(windText(w)).toContain('Recorded casts: 0:40');
  });
  it('uses aura bands for uptime and counts only earlier swings', () => {
    const w = investigate(sheet([], [up('Windfury Totem', 0.5)]), fight, 1, page(hit(30000)), melee)!;
    expect(w.limit).toContain('50%');
    expect(w.observed).toContain('after 3 melee events');
  });
  it('keeps pre-pull placement separate and compares active raiders including zero-hit players', () => {
    const roster = [{ id: 1, name: 'Ana' }, { id: 2, name: 'Dev' }, { id: 3, name: 'Fen' }];
    const pre = page({ type: 'cast', sourceID: 2, timestamp: START - 4000 }, { type: 'cast', timestamp: START });
    const w = investigate(sheet(), fight, 1, page(hit(5000, 2), hit(5000, 99)), page(hit(1000), hit(30000, 3), hit(22, 99)), roster, pre)!;
    expect(w.placements).toEqual(['−0:04 · Dev']);
    expect(w.players.map(p => [p.name, p.melee, p.hits])).toEqual([['Ana', 1, 0], ['Fen', 1, 0], ['Dev', 0, 1]]);
    expect(w.players[1].bins[1].melee).toBe(1);
    expect(w.windows[0].others).toBe(1);
    expect(w.prePull).toContain('may have been active');
    expect(w.limit).not.toContain('parties');
    expect(windText(w)).toContain('Fen | 1 | 0');
  });
  it('suppresses incomplete, missing or unrelated evidence', () => {
    for (const partial of [undefined, {}, page(null), { ...wind, nextPageTimestamp: 55000 }]) {
      expect(investigate(sheet(), fight, 1, partial, melee)).toBeNull();
      expect(investigate(sheet(), fight, 1, wind, partial)).toBeNull();
    }
    expect(investigate(sheet(), fight, 1, page(), melee)).toBeNull();
    expect(investigate(sheet(), fight, 1, wind, page())).toBeNull();
  });
});

describe('consumable checklist', () => {
  const food = up('Well Fed', 1, 1249520);
  const flask = up('Supreme Power', 1, 17628);
  const tank = up('Flask of the Titans', 1, 17626);
  const elixir = up('Greater Arcane Elixir', 1, 17539);
  const sample = ten(() => sheet([], [food]));
  const review = (...bands: Aura['bands']) => {
    const p = sheet([], [{ ...food, bands }]);
    return preparationReview(compare(p, sample), {
      buffs: p.buffs, markers: [{ time: 30000, label: 'death', selfDeath: true }],
    });
  };

  it('separates missing prep from uncommon options and proc damage', () => {
    const c = compare(sheet(), ten(i => sheet([], i < 6 ? [food, elixir] : [food], 'dps', [cast('Dragonbreath Chili', 100, 15852)])));
    const r = preparationReview(c);
    expect(r.missing.map(x => x.row.name)).toEqual(['Well Fed']);
    expect(r.other.map(x => x.row.name)).toEqual(['Greater Arcane Elixir']);
    expect(r.effects[0].name).toBe('Dragonbreath Chili');
    expect(r.summary).not.toContain('Chili');
  });

  it('counts distinct kills across flask choices without flagging a different flask', () => {
    const group = ten(i => sheet([], [i < 5 ? flask : tank]));
    expect(preparationReview(compare(sheet(), group)).missing[0].row).toMatchObject({ name: 'flask', had: 10 });
    const c = compare(sheet([], [tank]), ten(() => sheet([], [flask])));
    expect(c.consumablesShort).toBe(0);
    expect(preparationReview(c).missing).toEqual([]);
    const mixed = ten(i => sheet([], i < 5 ? [elixir, up('Elixir of the Mongoose', 1, 17538)] : []));
    expect(compare(sheet(), mixed).prepCounts?.elixir).toBe(5);
  });

  it('distinguishes pull, mid-fight, death and end gaps even at very high coverage', () => {
    expect(review(band(0, 60000)).full).toHaveLength(1);
    expect(review(band(1000, 60000)).summary).toContain('First seen at 0:01');
    expect(review(band(0, 30000), band(40000, 60000)).summary).toContain('0:30 to 0:40 (0:10). Death recorded at 0:30');
    expect(review(band(0, 59900)).summary).toContain('>99%');
    const gap = review(band(0, 5000), band(7000, 20000), band(35000, 60000)).partial[0].timing;
    expect(gap?.at).toBe(20000);
    expect(gap?.detail).toContain('2 gaps');
    expect(gap?.detail).not.toContain('Death');
    expect(preparationReview(compare(sheet([], [up('Well Fed', .5, 1249520)]), sample)).summary).not.toContain('Last seen');
  });

  it('counts combat uses once and keeps temporary effects out of prep', () => {
    const p = sheet([cast('Healing Potion', 1, 4042)], [up('Healing Potion', .1, 4042)]);
    const r = preparationReview(compare(p, [p]));
    const group = ten(() => p);
    expect(preparationReview(compare(sheet(), group)).summary).toContain('10 of 10 comparison players used Healing Potion');
    const effectOnly = preparationReview(compare(sheet([], [up('Healing Potion', .1, 4042)]), group));
    expect(effectOnly.summary).toBe('');
    expect(effectOnly.combat).toMatchObject([{ effectSeen: true, playerCount: 0 }]);
    expect(r.combat).toHaveLength(1);
    expect(r.combat[0].playerCount).toBe(1);
    expect(r.issues).toHaveLength(0);
  });
});
