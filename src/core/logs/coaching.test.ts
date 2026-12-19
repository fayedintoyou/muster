import { expect, it } from 'vitest';
import { playChecks } from './coaching';
import { compare } from './findings';
import { buildFacts } from './facts';
import { describeSources, type Evidence } from './evidence';
import type { Role } from './types';

function sheet(count: number, seconds = 60, role: Role = 'dps', name = 'Fireball', hit = 100, overheal = 0) {
  const spell = { name, guid: 901010 };
  return buildFacts({
    casts: { entries: count ? [{ ...spell, total: count }] : [] },
    buffs: { auras: [] },
    output: { entries: count ? [{ ...spell, total: count * hit, hitCount: count, tickCount: 0, overheal }] : [] },
  }, { start: 0, end: seconds * 1000 }, role, role === 'healer' ? 'healing' : 'damage');
}

const fire = { class: 'Mage', spec: 'Fire' };
const events: Evidence = {
  version: 1, samples: [], windows: [], unavailable: [], buffs: [],
  markers: [{ time: 12000, label: 'Died', selfDeath: true }],
  actions: [{ name: 'Fireball', times: [2000, 5000, 20000, 23000] }, { name: 'Scorch', times: [8000] }],
};
it('uses rates across different fight lengths and identifies intervening actions and death', () => {
  const c = compare(sheet(4), [sheet(16, 120)], fire);
  const [row] = playChecks(c, [], events);
  expect(row).toMatchObject({ label: 'Cast pace', player: 4, reference: 8, moment: { at: 12500 } });
  expect(row.moment?.text).toMatch(/Scorch.*Death at 0:12/);
  expect(row.observation).toContain('about 8');
  expect(playChecks(compare(sheet(4), [sheet(8, 120)], fire))).toEqual([]);
  expect(playChecks(c, [], { ...events, unavailable: ['casts and movement'] })[0].moment).toBeUndefined();
  expect(playChecks(compare(sheet(5), [sheet(10)], fire), [], events)[0].moment).toBeUndefined();
});
it('requires broad agreement before highlighting a slower pace', () => {
  const peers = Array.from({length:10}, (_,i) => sheet(i < 6 ? 10 : 4));
  expect(playChecks(compare(sheet(4), peers, fire))).toHaveLength(0);
  peers[6] = sheet(8);
  expect(playChecks(compare(sheet(4), peers, fire))[0].observation).toContain('7 of 10');
});
it('separates a smaller hit from fewer casts and excludes consumables', () => {
  const me = sheet(10), group = [sheet(10, 60, 'dps', 'Fireball', 150)];
  expect(playChecks(compare(me, group, fire), describeSources(me, group))[0].label).toBe('Output per hit');
  expect(playChecks(compare(me, [sheet(10, 60, 'dps', 'Healing Potion')], fire))).toHaveLength(0);
});
it('compares cooldown counts without claiming another use was available', () => {
  const [row] = playChecks(compare(sheet(1, 60, 'dps', 'Combustion'), [sheet(2, 180, 'dps', 'Combustion')], fire));
  expect(row).toMatchObject({ label: 'Cooldown timing', player: 1, reference: 2 });
  expect(row.observation).toMatch(/1:00.*3:00/);
});
it('keeps healer and tank cast rates out of personal advice and measures overheal directly', () => {
  for (const role of ['healer','tank'] as const) {
    const me = sheet(4, 60, role, 'Greater Heal', 100, 1000);
    const peers = [sheet(10, 60, role, 'Greater Heal')];
    const c = compare(me, peers, { class: 'Priest', spec: 'Holy' });
    expect(playChecks(c)).toEqual([]);
    if (role === 'healer') expect(playChecks(c, describeSources(me, peers))[0].label).toBe('Overhealing');
  }
});
it('shows a timed self buff gap and keeps raid buffs out of class advice', () => {
  const make = (endTime: number) => buildFacts({
    casts: { entries: [] }, output: { entries: [] },
    buffs: { auras: ['Slice and Dice', 'Blessing of Kings'].map((name, i) => ({
      name, guid: i ? 20217 : 910099, bands: [{ startTime: 0, endTime }],
    })) },
  }, { start: 0, end: 60000 }, 'dps', 'damage');
  const mine = make(25000);
  const c = compare(mine, [make(60000)], { class: 'Rogue', spec: 'Combat' });
  const rows = playChecks(c, [], { ...events, buffs: mine.buffs, markers: [] });
  expect(rows).toMatchObject([{ name: 'Slice and Dice', label: 'Buff coverage', moment: { at: 25000 } }]);
  expect(rows[0].action).toContain('combo points');
});
