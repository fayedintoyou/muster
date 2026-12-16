import { it, expect } from 'vitest';
import { phases, targets, reconcileSegments } from './targets';
const casts = [
  { time: 10000, spell: 1, health: 66 },
  { time: 20000, spell: 18392, health: 64 },
  { time: 35000, spell: 18392, health: 41 },
  { time: 45000, spell: 22686, health: 39 },
];
it('interpolates health between boss casts only with matching airborne and landing evidence', () => {
  expect(phases(251084, 60000, casts).parts.map((p) => [p.start, p.end])).toEqual([
    [0, 15000],
    [15000, 40000],
    [40000, 60000],
  ]);
  expect(
    phases(
      251084,
      60000,
      casts.map((c) => ({ ...c, spell: 1 })),
    ).parts,
  ).toEqual([]);
  expect(phases(251084, 60000, casts.slice(1)).parts).toEqual([]);
  expect(
    phases(
      251084,
      60000,
      casts.map((c) => ({ ...c, health: null })),
    ).parts,
  ).toEqual([]);
  expect(phases(9999, 60000, casts).parts).toEqual([]);
});
it('uses the actual resurgence cast instead of guessing from time or HP', () => {
  expect(phases(3486, 60000, casts).parts).toEqual([]);
  expect(phases(3486, 60000, [{ time: 38000, spell: 1302496, health: null }]).parts[1].start).toBe(38000);
});
it('groups repeated names and distinguishes no damage from a missing table', () => {
  const hit = { name: 'Whelp', total: 42 };
  expect(targets([hit, hit], [{ name: 'Boss', total: 18 }, hit, hit])).toEqual([
    { name: 'Whelp', player: 84, raid: 84 },
    { name: 'Boss', player: 0, raid: 18 },
  ]);
  expect(targets(null, [hit])).toBeNull();
  expect(targets([], [hit])).toEqual([{ name: 'Whelp', player: 0, raid: 42 }]);
});

it('rejects phase totals that disagree even when the overall sum is unchanged', () => {
  const section = (name: string, player: number, raid: number) => ({ name: 'test', start: 0, end: 1000, rows: [{ name, player, raid }] });
  const all = section('Boss', 10, 100);
  expect(reconcileSegments([all, section('Boss', 6, 60), section('Boss', 4, 40)])).toBe(true);
  expect(reconcileSegments([all, section('Boss', 6, 60), section('Add', 4, 40)])).toBe(false);
  expect(reconcileSegments([all, all, all])).toBe(false);
});
