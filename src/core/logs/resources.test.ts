import { expect, it } from 'vitest';
import { buildEvidence } from './evidence.ts';
import { buildFacts } from './facts.ts';
import { resourceReview } from './resources.ts';
import type { Span } from './types.ts';

const fight = { start: 0, end: 60000 };
const page = (data: unknown[]) => ({ data, nextPageTimestamp: null });
function sample(timestamp: number, type: number, amount: number, abilityGameID = 100) {
  return { type: 'cast', sourceID: 1, abilityGameID, timestamp, resourceActor: 1, classResources: [{ type, amount, max: 1000 }] };
}
const events = [sample(1000,1,1000),sample(3000,1,1000),sample(5000,1,1000)];
const swing = { ...sample(3000,1,1000), type: 'damage', amount: 20 };
function warrior(actions = events, melee = [swing], spender = '') {
  const p = buildFacts({
    casts: { entries: spender ? [{ name: spender, guid: 200, total: 1 }] : [] },
    output: { entries: [] }, buffs: { auras: [] },
  }, fight, 'tank', 'damage');
  const evidence = buildEvidence(p, fight, 1, [{ id: 1, name: 'Test' }], { actions: page(actions), melee: page(melee), deaths: page([]) });
  return { p, evidence, review: resourceReview('Warrior', 'Protection', p, evidence)! };
}

it('requires full, distinct source samples, a landed white hit and no recorded swing spender', () => {
  const { evidence, review } = warrior();
  expect(evidence.power?.rage).toEqual([[1000,100],[3000,100],[5000,100]]);
  expect(review.notes[0]).toMatchObject({ title: 'Repeated full rage', at: 3000 });
  expect(review.notes[0].action).toContain('mitigation');
  expect(warrior(events, []).review.notes).toEqual([]);
  expect(warrior(events, [{ ...swing, sourceID: 2 }]).review.notes).toEqual([]);
  expect(warrior(events, [swing, { ...swing, classResources: [{type:1,amount:999,max:1000}] }]).review.notes).toEqual([]);
  for (const name of ['Heroic Strike','Cleave']) {
    expect(warrior([...events,sample(4000,1,1000,200)], [swing], name).review.notes).toEqual([]);
    expect(warrior(events, [swing], name).review.notes).toEqual([]);
  }
});

it('rejects stale, partial, wrong-owner, invalid, sparse and death-interrupted evidence', () => {
  const { p, evidence } = warrior();
  const note = () => resourceReview('Warrior','Protection',p,evidence)!.notes;
  evidence.markers.push({time:2500,label:'death',selfDeath:true});
  expect(note()).toEqual([]);
  evidence.markers = [];
  evidence.unavailable.push('casts and movement');
  expect(note()).toEqual([]);
  const invalid = [sample(400,1,-1), sample(450,1,1001), sample(500,1,NaN), {...sample(600,1,1000),resourceActor:2}];
  expect(warrior(invalid, []).evidence.power?.rage).toEqual([]);
  expect(warrior([events[0],events[1],sample(14000,1,1000)]).review.notes).toEqual([]);
  const incomplete = buildEvidence(p, fight, 1, [], { actions:{data:events,nextPageTimestamp:6000} });
  expect(incomplete.power?.rage).toEqual([]);
});

function mage(missiles: number[], mana: Span[], spells = ['Arcane Blast','Arcane Wrath','Arcane Missiles','Evocation']) {
  const times = [[3000,6000,13000,16000], [8000,18000], missiles, [22000]];
  const buffs = ['Missile Barrage','Clearcasting','Arcane Power'];
  const sheet = buildFacts({
    casts: { entries: spells.map((name,i) => ({name, guid: 100+i, total: times[i].length})) },
    buffs: { auras: buffs.map((name,i) => ({ name, guid: 200+i, bands:[{startTime:1000,endTime:8000}] })) },
    output: { entries: [] },
  }, fight, 'dps','damage');
  const actions = times.flatMap((list,i) => list.map(t => sample(t,0,new Map(mana).get(t) ?? 800,100+i)));
  const e = buildEvidence(sheet, fight, 1, [], {actions:page(actions),deaths:page([])});
  return { sheet, e, r: resourceReview('Mage','Arcane',sheet,e)! };
}

it('compares observed Wrath intervals and Barrage overlap without assuming stacks or procs', () => {
  const { r, e, sheet } = mage([], [[13000,90],[16000,70],[18000,50]]);
  expect(r.notes.map(n => n.title)).toEqual(['Missile Barrage timing','Low mana before the finish']);
  expect(r.notes[1].detail).toContain('Evocation');
  expect(r.cycles).toEqual([
    { time:8000,blasts:2,missiles:0,mana:80,clear:2,power:true },
    { time:18000,blasts:2,missiles:0,mana:5,clear:0,power:false },
  ]);
  expect(mage([8000], []).r.notes).toEqual([]);
  e.unavailable.push('casts and movement');
  expect(resourceReview('Mage','Arcane',sheet,e)?.cycles).toBeUndefined();
  expect(resourceReview('Mage','Fire',sheet,e)?.notes.some(n => n.title.includes('Barrage'))).toBe(false);
});

it('reads casts that carry a rank as the same spells', () => {
  const { r } = mage([8000], [], ['Arcane Blast (Rank 5)', 'Arcane Wrath (Rank 4)', 'Arcane Missiles (Rank 7)', 'Evocation']);
  expect(r.stats).toContain('4 Blast · 2 Wrath · 1 Missiles');
  expect(r.cycles).toHaveLength(2);
});

it('does not turn an isolated low sample or an end-of-fight burn into early mana trouble', () => {
  expect(mage([4000],[[8000,0]]).r.notes).toHaveLength(0);
  const {sheet,e} = mage([4000],[]);
  e.power!.mana = [[0,80],[51000,4],[53000,1]];
  expect(resourceReview('Mage','Arcane',sheet,e)?.notes).toHaveLength(0);
});
