import { expect, it } from 'vitest';
import { resolveSpec, parsePlayerDetails } from './players';

const fightSpec = (...args: Parameters<typeof resolveSpec>) => resolveSpec(...args).spec;
const casts = (...names: string[]) => names.map((name) => ({ name, casts: 1 }));

it('recognizes Arcane Power with Arcane Wrath without mistaking shared spells for a spec', () => {
  expect(fightSpec('Mage', 'Fire', casts('Arcane Blast', 'Arcane Missiles', 'Presence of Mind'))).toBe('Fire');
  const arcane = casts('Fire Blast', 'Pyroblast', 'Arcane Wrath', 'Arcane Power');
  expect(fightSpec('Mage', 'Fire', arcane)).toBe('Arcane');
  expect(fightSpec('Mage', null, arcane)).toBe('Arcane');
  expect(fightSpec('Mage', 'Fire', casts('Arcane Wrath (Rank 4)', 'Arcane Power'))).toBe('Arcane'); // some logs carry ranks
  expect(fightSpec('Mage', 'Fire', [...arcane, ...casts('Combustion')])).toBeNull();
  expect(fightSpec('Priest', 'Holy', arcane)).toBe('Holy');
  expect(fightSpec('Mage', null, casts('Arcane Missiles'))).toBeNull();
});

it('does not turn ambiguous kill details into a majority vote', () => {
  const player = { id: 1, name: 'Rain', type: 'Priest', specs: [{ spec: 'Shadow', count: 4 }, { spec: 'Holy', count: 1 }] };
  expect(parsePlayerDetails({ dps: [player] })[0]?.spec).toBe('Shadow');
  expect(parsePlayerDetails({ dps: [player] }, true)[0]?.spec).toBeUndefined();
  expect(parsePlayerDetails({ healers: [{ ...player, specs: [player.specs[1]] }] }, true)[0]).toMatchObject({ spec: 'Holy', role: 'healer' });
});

it('uses distinctive WoWSims core casts and cooldowns on both sides of a comparison', () => {
  const frost = [{ name: 'Frostbolt', casts: 12 }, ...casts('Icy Veins')];
  expect(resolveSpec('Mage', 'Frost', frost).note).toMatch(/Frostbolt and Icy Veins.*WoWSims/);
  expect(fightSpec('Mage', 'Fire', frost)).toBeNull();
  expect(fightSpec('Mage', null, frost)).toBeNull();
  expect(fightSpec('Mage', 'Fire', casts('Frostbolt', 'Icy Veins'))).toBe('Fire');
  expect(fightSpec('Mage', 'Fire', [{ name: 'Frostbolt', casts: 12 }, ...casts('Evocation')])).toBe('Fire');
  const bear = [{ name: 'Maul', casts: 8 }, ...casts('Frenzied Regeneration')];
  expect(fightSpec('Druid', 'Bear', bear)).toBe('Bear');
  expect(fightSpec('Druid', 'Balance', bear)).toBeNull();
  expect(fightSpec('Mage', 'Arcane', [...frost, { name: 'Arcane Wrath', casts: 4 }, ...casts('Arcane Power')])).toBeNull();
});
