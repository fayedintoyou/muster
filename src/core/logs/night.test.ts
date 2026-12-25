import { expect, it } from 'vitest';
import { momentOf, momentText, wallOf } from './ending.ts';
import { raiderNight, reviewNight, type NightIn } from './night.ts';
import { sinceLast } from './since.ts';
import type { FactSheet } from './types.ts';
import type { Death, RaidReference, RaidSheet } from './raid.ts';

// Core tests because the rules are the product and have thresholds a browser journey can't reach. Every name is made up.

const died = (at: number, by: string | null, actor = 1): Death => ({ at, by, actor, name: `Raider ${actor}`, hits: [] });
const sheet = (over: Partial<RaidSheet> = {}): RaidSheet => ({
  version: 2, seconds: 200, kill: true, bossPercent: 0, roles: { tanks: 1, healers: 2, dps: 7 }, deaths: [], debuffs: [], casts: [],
  prep: Array.from({ length: 10 }, (_, i) => ({ actor: i + 1, name: `Raider ${i + 1}`, flask: true, elixir: false, food: true })), ...over,
});
const ids = Array.from({ length: 10 }, (_, i) => i + 1);
const fight = (id: number, encounterID: number, kill = true, bossPercentage = 0, seconds = 200) =>
  ({ id, name: `Boss ${encounterID}`, encounterID, kill, start: id * 1_000_000, end: id * 1_000_000 + seconds * 1000, bossPercentage, players: ids });
const night = (fights: NightIn['fights'], sheets: [number, RaidSheet][], over: Partial<NightIn> = {}): NightIn => ({
  code: 'NightTonight0001', start: 2_000, fights, players: ids.map((id) => ({ id, name: `Raider ${id}`, class: 'Mage' })), sheets: new Map(sheets), references: new Map(), earlier: [], ...over,
});

it('a moment needs three deaths and a quarter of the raid within ten seconds, and names an ability behind half of them', () => {
  const three = [died(60_000, 'Nova (Rank 2)', 1), died(64_000, 'Nova', 2), died(69_999, 'Melee', 3)];
  expect(momentText(momentOf(three, 12)!)).toBe('3 of 12 died within ten seconds from 1:00, 2 of them to Nova');
  expect(momentOf(three, 13)).toBeNull();
  expect(momentOf([three[0]!, three[1]!, died(70_000, 'Nova', 3)], 10)).toBeNull();
  expect(momentOf([died(1000, 'A', 1), died(4000, 'A', 2), died(9000, 'A', 1)], 10)).toBeNull(); // two people, one of them twice
  expect(momentOf([died(1000, 'A', 1), died(1000, 'B', 2), died(1000, 'C', 3)], 10)!.by).toBeNull();
});

it('a wall needs three wipes within five points, the latest among them, on a boss with one health bar', () => {
  const pulls = (...ends: number[]) => ends.map((bossPercent, i) => ({ fight: i, kill: false, seconds: 80, bossPercent }));
  expect(wallOf(pulls(90, 72, 73, 71), false)).toEqual({ count: 3, low: 71, high: 73 });
  expect(wallOf(pulls(72, 73, 71, 40), false)).toBeNull();
  expect(wallOf(pulls(72, 78, 71), false)).toBeNull();
  expect(wallOf(pulls(72, 73, 71), true)).toBeNull();
  expect(wallOf(pulls(1, 1, 0.01), false)).toBeNull();
});

it('says the next pull survived an ability only when that very pull was read, met it and lost nobody to it', () => {
  const wipe = sheet({ kill: false, deaths: [1, 2, 3, 4].map((a) => died(60_000 + a, 'Nova', a)) });
  const fights = [fight(1, 7, false, 40), fight(2, 7)];
  const line = (after: RaidSheet | undefined) => reviewNight(night(fights, [[1, wipe], ...(after ? [[2, after] as [number, RaidSheet]] : [])])).bosses[0]!.lines[0]!;
  const casts = [{ ability: 'Nova', times: [90_000, 70_000] }];
  expect(line(sheet({ casts }))).toEqual({ text: 'First pull: 4 of 10 died within a second from 1:00, all to Nova. Next pull it came at 1:10 and nobody died to it.', spot: { fight: 1, t: 54 } });
  for (const after of [undefined, sheet(), sheet({ casts, deaths: [died(150_000, 'Nova')] }), sheet({ casts, deaths: [died(150_000, null)] })]) expect(line(after).text).not.toMatch(/Next pull/);
});

it('a debuff is a job for next time on three kills under the reference, whatever rank either log writes', () => {
  const kills = [1, 2, 3].map((n) => fight(n, n));
  const reference: RaidReference = { version: 2, rows: [], kills: [1, 2, 3].map((n) => ({ guild: '', report: '', fight: n, seconds: 70, taken: [], totalTaken: 0, handled: [], debuffs: [{ name: 'Faerie Fire (Rank 4)', uptime: 0.95 }, { name: 'Gift of Arthas', uptime: 1 }] })) };
  const references = new Map(kills.map((k) => [k.encounterID, reference]));
  const at = (uptime: number, over: Partial<RaidSheet> = {}) => sheet({ debuffs: [{ name: 'Faerie Fire', uptime }], ...over });
  const next = (last: RaidSheet) => reviewNight(night(kills, [[1, at(0.2)], [2, at(0.5)], [3, last]], { references })).next;
  expect(next(at(0.7))).toEqual([{ kind: 'debuff', title: 'Faerie Fire', text: 'Up 20% to 70% of the fight on 3 kills. The fastest kills had it up 95%.' }]);
  expect(next(at(0.8))).toEqual([]);
  expect(next(at(0.2, { extraBosses: 1 }))).toEqual([]);
});

it('raises preparation only from kills whose whole raid was read', () => {
  const bare = sheet().prep!.map((p) => ({ ...p, flask: false }));
  const next = (prep: RaidSheet['prep']) => reviewNight(night([fight(1, 1), fight(2, 2)], [[1, sheet({ prep })], [2, sheet({ prep })]])).next;
  expect(next(bare).map((n) => n.text)).toEqual(['About 100% of the raid had neither recorded at the pull on 2 of the 2 kills read.']);
  expect(next(bare.slice(0, 9))).toEqual([]);
});

it('one raider: what repeats, leaving out Melee, unknown causes, the raid’s own moments and a kill’s last seconds', () => {
  const kills = [1, 2, 3].map((n) => fight(n, n));
  const one = (...deaths: Death[][]) => raiderNight(night(kills, deaths.map((d, i) => [i + 1, sheet({ deaths: d })])), 1)!.one?.text;
  expect(one([died(50_000, 'Nova')], [died(60_000, 'Nova (Rank 2)')], [])).toBe('Nova was the killing blow on Boss 1 and Boss 2.');
  expect(one([died(50_000, 'Melee')], [died(60_000, 'Melee')], [])).toBe('Died on 2 kills: Boss 1 at 0:50 and Boss 2 at 1:00.');
  const mass = [1, 2, 3].map((a) => died(60_000, 'Nova', a));
  for (const other of [mass, [died(60_000, null)], [died(196_000, 'Nova')]]) expect(one([died(50_000, 'Nova')], other, [])).toBeUndefined();
});

it('last time is that raider’s own kill, matched only when one person in it has the name and class', () => {
  const before = (players: NightIn['players']) => ({ code: 'NightEarlier0001', start: 1_000, fights: [fight(4, 1, true, 0, 300)], players });
  const mine = (players: NightIn['players']) => raiderNight(night([fight(1, 1)], [], { earlier: [before(players)] }), 1)!.kills[0]!;
  expect(mine([{ id: 9, name: 'Raider 1', class: 'Mage' }]).before).toMatchObject({ code: 'NightEarlier0001', fight: 4, seconds: 300, actor: 9 });
  expect(mine([{ id: 9, name: 'Raider 1', class: 'Rogue' }]).before).toBeNull();
  expect(mine([8, 9].map((id) => ({ id, name: 'Raider 1', class: 'Mage' }))).before).toBeNull();
  expect(mine([]).read).toBe(false);
  const twice = { code: 'NightEarlier0001', start: 1_000, fights: [{ ...fight(4, 1), players: [2] }, fight(5, 1, true, 0, 300)], players: [{ id: 1, name: 'Raider 1', class: 'Mage' }] };
  expect(raiderNight(night([fight(1, 1)], [], { earlier: [twice] }), 1)!.kills[0]!.before).toMatchObject({ fight: 5 });
});

it('beside their own last kill: the spec’s casts and lasting consumables that moved, and a healer’s casts never', () => {
  const kill = (casts: [string, number][], buffs: [string, number, number][]): FactSheet => ({
    version: 1, role: 'dps', metric: 'damage', fightSeconds: 200, perSecond: 500.4, castsPerMinute: 0, output: [],
    casts: casts.map(([name, perMinute]) => ({ name, ids: [1], casts: 1, perMinute })),
    buffs: buffs.map(([name, id, uptime]) => ({ name, ids: [id], uptime, spans: [] })),
  });
  const then = kill([['Fireball', 10], ['Scorch', 2], ['Somebody’s Toy', 1]], []);
  const now = kill([['Fireball', 12.4], ['Scorch', 3], ['Somebody’s Toy', 9]], [['Greater Arcane Elixir', 17539, 1], ['Blessing of Kings', 20217, 1]]);
  expect(sinceLast(now, then, { class: 'Mage', spec: 'Fire', role: 'dps' })).toEqual({
    output: { metric: 'damage', then: 500, now: 500 }, seconds: { then: 200, now: 200 },
    changes: [{ name: 'Greater Arcane Elixir', unit: null, then: 'not seen', now: 'on' }, { name: 'Scorch', unit: 'a minute', then: '2.0', now: '3.0' }],
  });
  expect(sinceLast(now, then, { class: 'Mage', spec: 'Fire', role: 'healer' }).changes.map((c) => c.name)).toEqual(['Greater Arcane Elixir']);
});
