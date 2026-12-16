import { describe, expect, it } from 'vitest';
import { buildFacts } from '../../core/logs/facts';
import { compare } from '../../core/logs/findings';
import { describeSources } from '../../core/logs/evidence';
import { preparationReading, readAbility } from './reading';

const player = (hits: number, role: 'dps' | 'healer' = 'dps') =>
  buildFacts(
    {
      casts: { entries: [{ name: 'Cleanse', guid: 123, total: hits === 4 ? 8 : 1 }] },
      buffs: { auras: [] },
      output: { entries: [{ name: 'Melee', guid: 1, total: hits * 100, hitCount: hits, tickCount: 0 }] },
    },
    { start: 0, end: 60000 },
    role,
    role === 'healer' ? 'healing' : 'damage',
  );

describe('reader-facing comparisons', () => {
  it('reports a measured interval without claiming lost range', () => {
    const p = player(4),
      group = [player(10)];
    const result = readAbility(
      'Melee',
      compare(p, group, { picked: true }),
      'Ana',
      'Dev',
      describeSources(p, group)[0],
      [1000, 3000, 21900, 25000],
    );
    expect(result.observation).toContain('18.9 seconds (0:03–0:21)');
    expect(result.action).toContain('whether');
  });
  it('treats extra casts as an assignment question', () => {
    const result = readAbility('Cleanse', compare(player(4), [player(10)], { picked: true }), 'Ana', 'Dev');
    expect(result.category).toBe('Raid coordination');
    expect(result.observation).toContain('Dev');
  });
  it('keeps healing output in the context of assignments', () => {
    const result = readAbility('Melee', compare(player(4, 'healer'), [player(10, 'healer')], { picked: true }), 'Ana', 'Dev');
    expect(result.action).toContain('assignments');
  });
  it('does not infer a missing food buff from damage alone', () => {
    expect(preparationReading('Ana', [], ['Chili']).observation).toContain('can’t tell');
  });
});
