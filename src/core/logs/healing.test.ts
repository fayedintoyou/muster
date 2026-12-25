import { expect, it } from 'vitest';
import { healingReview, rankChecks } from './healing.ts';
import { buildEvidence } from './evidence.ts';
import { buildFacts } from './facts.ts';

const times = { start: 500, end: 60500 };
const players = [{ id: 1, name: 'One' }, { id: 2, name: 'Two' }];
const fact = buildFacts({ casts: { entries: [] }, output: { entries: [] }, buffs: { auras: [] } }, times, 'healer', 'healing');
const evidence = buildEvidence(fact, times, 1, players, {});
const page = (...data: unknown[]) => ({ data, nextPageTimestamp: null });
const hit = { type: 'damage', targetID: 2, timestamp: 6500, amount: 500, resourceActor: 2, hitPoints: 300, maxHitPoints: 1000 };
const heal = { type: 'heal', targetID: 2, sourceID: 3, timestamp: 9100, amount: 100 };
const review = (extra = {}) => healingReview({ incoming: page(hit), restored: page(), deaths: page(), ...extra }, times, 1, players, 0, evidence);

// Boundary events that are hard to stage in a browser must not turn into missed-heal claims.
it('looks past the window boundary for coverage and deaths, but only on the right recipient', () => {
  expect(review().windows[0].low?.at).toBe(6000);
  expect(review({ restored: page(heal) }).windows[0].low).toBeUndefined();
  expect(review({ restored: page({ ...heal, targetID: 1 }) }).windows[0].low).toBeDefined();
  for (const targetID of [1, 2]) {
    expect(review({ deaths: page({ type: 'death', targetID, timestamp: 9000 }) }).windows[0].low).toBeUndefined();
  }
  expect(review({ incoming: page({ ...hit, overkill: 1 }) }).windows).toHaveLength(0);
});
it('requires target health and complete events for a low-health observation', () => {
  for (const change of [{ resourceActor: 1 }, { hitPoints: undefined }, { hitPoints: 0 }, { maxHitPoints: 0 }]) {
    expect(review({ incoming: page({ ...hit, ...change }) }).windows[0].low).toBeUndefined();
  }
  for (const key of ['incoming', 'restored', 'deaths']) {
    expect(review({ [key]: { data: [], nextPageTimestamp: 10000 } }).unavailable).toBeTruthy();
  }
});
it('combines ranks per player before the median, including deliberate downranking', () => {
  const player = (low: number, high: number) => ({ ...fact, casts: [low, high].map((casts, i) =>
    ({ name: 'Flash of Light (Rank ' + (i ? 6 : 4) + ')', casts, perMinute: casts, ids: [i] })) });
  expect(rankChecks(player(4, 3), [player(1, 9), player(8, 2), player(1, 1)])[0].text).toContain('7.0 vs 10.0');
  expect(rankChecks(player(0, 7), [player(1, 9)])).toEqual([]);
  const unranked = { ...fact, casts: [{ name: 'Flash of Light', casts: 30, perMinute: 30, ids: [2] }] };
  expect(rankChecks(player(4, 3), [player(1, 9), player(8, 2), player(1, 1), player(0, 11), unranked])[0].text).toContain('7.0 vs 10.0'); // a log without ranks counts in the pace
});
