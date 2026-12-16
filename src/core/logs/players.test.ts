import { expect, it } from 'vitest';
import { fightSpec, parsePlayerDetails } from './players';

const casts = (...names: string[]) => names.map((name) => ({ name, casts: 1 }));

it('recognizes Arcane Power with Arcane Wrath without mistaking shared spells for a spec', () => {
  expect(fightSpec('Mage', 'Fire', casts('Arcane Blast', 'Arcane Missiles', 'Presence of Mind'))).toBe('Fire');
  const arcane = casts('Fire Blast', 'Pyroblast', 'Arcane Wrath', 'Arcane Power');
  expect(fightSpec('Mage', 'Fire', arcane)).toBe('Arcane');
  expect(fightSpec('Mage', null, arcane)).toBe('Arcane');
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
