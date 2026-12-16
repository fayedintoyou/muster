import { expect, it } from 'vitest';
import { choices, usage, unrecorded, type GearAnswer } from './gear';

const weapon = { id: 1, name: 'Sword', temporaryEnchant: '25', permanentEnchant: '1900' };
const item = { id: 2, name: 'Charm' };
const gear = Array.from({ length: 18 }, (_, slot) => (slot === 15 ? weapon : slot === 12 || slot === 13 ? item : { id: 0 }));

it('reads positional ranks and explicit summary slots without mixing permanent and temporary effects', () => {
  const set = choices(gear);
  expect(set).toEqual(
    choices(
      [
        { ...weapon, slot: 15 },
        { ...item, slot: 12 },
        { ...item, slot: 13 },
      ],
      true,
    ),
  );
  expect(set).toMatchObject({ main: ['Shadow Oil'], enchant: ['Crusader'], off: [], trinkets: ['Charm', 'Charm'] });
  expect(choices(gear.slice(0, 14))).toBeNull();
  expect(choices([])).toBeNull();
});
it('uses readable slots, includes unknowns and keeps a player-only choice at zero', () => {
  const other = choices(
    [
      { slot: 15, id: 1 },
      { slot: 16, id: 2, temporaryEnchant: 99999 },
    ],
    true,
  )!;
  const data: GearAnswer = {
    status: 'ready',
    fetched: 0,
    total: 3,
    ranked: [choices(gear)!, other],
    player: choices([{ slot: 15, id: 2, temporaryEnchant: 2506 }], true),
  };
  expect(usage(data, 'main').size).toBe(2);
  expect(usage(data, 'main').rows).toContainEqual({ name: unrecorded, count: 1, mine: false });
  expect(usage(data, 'main').rows).toContainEqual({ name: 'Critical +2%', count: 0, mine: true });
  expect(usage(data, 'off')).toMatchObject({ size: 1, rows: [{ name: 'Effect #99999', count: 1 }] });
  expect(usage(data, 'trinkets').rows[0].count).toBe(1);
});

it('counts unordered pairs once, includes identical pairs and keeps unmatched player gear', () => {
  const base = choices(gear)!;
  const pair = (...trinkets: string[]) => ({ ...base, trinkets });
  const data: GearAnswer = {
    status: 'ready',
    fetched: 0,
    total: 4,
    ranked: [pair('A', 'B'), pair('B', 'A'), base, pair('C')],
    player: pair('C', 'B'),
  };
  expect(usage(data, 'pairs')).toEqual({
    size: 3,
    own: ['B + C'],
    rows: [
      { name: 'A + B', count: 2, mine: false },
      { name: 'Charm + Charm', count: 1, mine: false },
      { name: 'B + C', count: 0, mine: true },
    ],
  });
});
