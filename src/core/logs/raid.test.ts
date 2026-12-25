import { describe, expect, it } from 'vitest';
import { NOTED_ENCOUNTERS, encounterNotes, type EncounterNotes } from './encounters';
import {
  RAID_VERSION, buildRaidView, clock, pullsOf, reduceBuffs, reduceDeaths, reduceDebuffs, reduceHealth, reduceRefRows, reduceTaken, sheetComplete,
  type Death, type RaidInput, type RaidSheet, type RefKill, type TakenRow,
} from './raid';

// Made-up names and numbers throughout. A fight of 60 s, so a total taken is also a rate a minute.
const NOTES: EncounterNotes = {
  name: 'Test Boss',
  sources: [{ label: 'A guide', url: 'https://example.test/guide' }],
  mechanics: [
    { ability: 'Flame Wave', kind: 'avoidable', response: 'Step out.' },
    { ability: 'Sap Charge', kind: 'unavoidable', response: 'Heal through.' },
  ],
};
const row = (ability: string, total: number, source: TakenRow['source'] = 'enemy'): TakenRow => ({ ability, id: 1, total, hits: 4, players: 3, source });
const refKill = (n: number, taken: TakenRow[], debuffs: RefKill['debuffs'] = []): RefKill => ({ guild: `Guild ${n}`, report: `Report${n}XXXXXXX`, fight: n, seconds: 60, taken, totalTaken: 10_000, handled: [], debuffs });
const death = (at: number, actor = 1, by: string | null = 'Flame Wave', hits: Death['hits'] = []): Death => ({ at, actor, name: `P${actor}`, by, hits });
const sheet = (over: Partial<RaidSheet> = {}): RaidSheet => ({
  version: RAID_VERSION, seconds: 60, kill: true, bossPercent: 0, roles: { tanks: 2, healers: 4, dps: 14 },
  taken: [row('Flame Wave', 2000)], totalTaken: 10_000, deaths: [], handled: [], debuffs: [], ranking: null, health: [[0, 100], [60_000, 0]], casts: [],
  prep: [{ actor: 1, name: 'Ana', flask: true, elixir: false, food: true }, { actor: 2, name: 'Bo', flask: false, elixir: false, food: true }], prepAsked: 2,
  ...over,
});
// Fast kills that ran up to 150 s, with a median of 2 deaths, 2 tanks and 4 healers.
const fast = Array.from({ length: 3 }, () => ({ seconds: 100, deaths: 2, tanks: 2, healers: 4 })).concat([{ seconds: 150, deaths: 2, tanks: 2, healers: 4 }]);
const reference = (kills: RefKill[], rows = fast) => ({ version: RAID_VERSION, rows, kills });
const sap = (n = 3, theirs = 1000, debuff?: number) => [1, 2, 3].slice(0, n).map((i) => refKill(i, [row('Sap Charge', theirs)], debuff === undefined ? [] : [{ name: 'Faerie Fire', uptime: debuff }]));
const input = (over: Partial<RaidInput> = {}): RaidInput => ({
  night: { code: 'NightCode0001', start: 0 },
  fight: { id: 1, name: 'Test Boss', encounter: 9001, kill: true, seconds: 60, bossPercent: 0 },
  sheet: sheet(), reference: reference([1, 2, 3].map((n) => refKill(n, [row('Flame Wave', 1000)]))), pulls: [], notes: NOTES, ...over,
});
const view = (over: Partial<RaidInput> = {}) => buildRaidView(input(over));
const ranking = (deaths: number | null, healers = 4) => ({ speed: null, deaths, damageTaken: null, tanks: 2, healers });
const lines = (over: Partial<RaidInput> = {}) => view({ reference: reference(sap()), sheet: sheet({ ranking: ranking(2) }), ...over }).words.findings;
const wipe = (s: RaidSheet, seconds = 60) => ({ fight: { id: 1, name: 'Test Boss', encounter: 9001, kill: false, seconds, bossPercent: 31 }, sheet: { ...s, kill: false, seconds } });
const prepOf = (had: number, of = 20) => Array.from({ length: of }, (_, i) => ({ actor: i, name: `P${i}`, flask: i < had, elixir: i < had, food: i < had }));

describe('the avoidable-mechanic finding', () => {
  // The raid took 2000 a minute; the other kills a median of 1000. It needs twice that, two kills that took any, and 1% of all taken.
  it('is made at its thresholds and not below them', () => {
    const made = (ours: number, theirs: number[], taken = 10_000) => {
      const v = view({ sheet: sheet({ taken: [row('Flame Wave', ours)], totalTaken: taken }), reference: reference(theirs.map((t, i) => refKill(i + 1, [row('Flame Wave', t)]))) });
      return [v.mechanics[0]!.finding, v.words.findings.some((f) => f.startsWith('Flame Wave: the raid took'))];
    };
    expect(made(1999, [1000, 1000, 1000])).toEqual([false, false]);
    expect(made(2000, [1000, 1000, 1000])).toEqual([true, true]);
    expect(made(2000, [1000, 1000, 0])).toEqual([true, true]); // two of three took any
    expect(made(5000, [1000, 0, 0])).toEqual([false, false]); // one did
    expect(made(2000, [1000, 1000, 1000], 200_001)[0]).toBe(false); // under 1% of what was taken
    expect(made(2000, [1000, 1000, 1000], 200_000)[0]).toBe(true);
  });
  it('is not made with no reference, on a wipe, or for a mechanic no guide calls avoidable; a kind comes only from the notes', () => {
    expect(view({ reference: undefined }).mechanics[0]!.finding).toBe(false);
    expect(view({ ...wipe(sheet({ taken: [row('Flame Wave', 9000)] })) }).mechanics[0]!.finding).toBe(false);
    const v = view({ sheet: sheet({ taken: [row('Sap Charge', 9000), row('Unwritten Slam', 500)] }), reference: reference(sap(2, 1)) });
    expect(v.mechanics.map((m) => [m.ability, m.finding, m.note?.kind])).toEqual([['Sap Charge', false, 'unavoidable'], ['Unwritten Slam', false, undefined]]);
  });
});

describe('what is left out, merged, and absent', () => {
  it('reads who a damage row is from, merges rows of one name (players hit are the union of targets), and leaves player-sourced rows out unless a guide names them', () => {
    const target = (name: string, type = 'Mage') => ({ name, type });
    const taken = reduceTaken({ data: { entries: [
      { name: 'Slam', guid: 5, total: 90, hitCount: 3, actorType: 'Boss', targets: [target('A'), target('B'), target('Pet', 'Pet')] },
      { name: 'Slam (Rank 2)', guid: 5, total: 10, hitCount: 1, actorType: 'Boss', targets: [target('B'), target('C')] },
      { name: 'Demonic Rune', guid: 6, total: 10, hitCount: 1, actorType: 'Shaman', targets: [target('S', 'Shaman')] },
      { name: 'Rot', guid: 7, total: 50, tickCount: 9, sources: [{ type: 'Warrior' }, { type: 'Druid' }], targets: [target('A')] },
      { name: 'Rot', guid: 8, total: 40, tickCount: 3, sources: [{ name: 'Test Boss', type: 'Boss' }, { type: 'Warrior' }], targets: [target('D')] },
      { name: 'Nothing', guid: 9, total: 5 },
    ] } })!;
    expect(taken.total).toBe(205);
    expect(taken.rows).toEqual([
      { ability: 'Slam', id: 5, total: 100, hits: 4, players: 3, source: 'enemy' },
      { ability: 'Rot', id: 7, total: 90, hits: 12, players: 2, source: 'enemy' }, // an enemy among the sources makes it an enemy's
      { ability: 'Demonic Rune', id: 6, total: 10, hits: 1, players: 1, source: 'player' },
    ]);
    const v = view({ sheet: sheet({ taken: [row('Flame Wave', 1500), row('Flame Wave', 500, 'player'), row('Demonic Rune', 700, 'player'), row('Sap Charge', 300, 'player')] }) });
    expect(v.mechanics.map((m) => [m.ability, m.perMinute])).toEqual([['Flame Wave', 2000], ['Sap Charge', 300]]); // an old sheet's two rows are one mechanic
  });
  it('names a part that was not read and shows it absent, never as a zero; a sheet missing a part is not complete', () => {
    const v = view({ sheet: sheet({ taken: undefined, deaths: undefined, health: undefined, casts: undefined, castsWhy: 'incomplete', prep: undefined, ranking: undefined }) });
    expect([v.mechanics, v.deaths, v.health, v.prep]).toEqual([[], [], [], []]);
    expect(v.standing.ours.deaths).toBeNull();
    expect(v.words.standing.some((l) => /death/.test(l))).toBe(false);
    for (const part of ['hit the raid', 'Deaths', 'health', 'more than one page', 'Preparation', 'own ranking']) expect(v.unavailable.join(' ')).toContain(part);
    expect(sheetComplete(sheet())).toBe(true);
    expect(sheetComplete(sheet({ health: undefined }))).toBe(false);
    expect(sheetComplete(sheet({ prepAsked: 3 }))).toBe(false); // some players' buffs were not read
  });
  it('says how many players’ preparation, and how many reference kills, were read; an empty ranking gets one notice', () => {
    const v = view({ sheet: sheet({ prepAsked: 5 }), reference: reference([refKill(1, [])]) });
    expect(v.unavailable).toContain('Preparation couldn’t be read for 3 of 5 players.');
    expect(v.unavailable).toContain('Only 1 of the fastest kills could be read in detail.');
    expect(view({ reference: undefined }).unavailable).toContain('Other guilds’ kills of this boss couldn’t be read.');
    expect(view({ reference: reference([], []) }).unavailable.filter((u) => /kills/.test(u))).toEqual(['No kills of this boss are logged yet.']);
  });
  it('gives an encounter with no notes the whole view, and a fight with no length no infinite rate', () => {
    const v = view({ notes: undefined, sheet: sheet({ deaths: [death(5000)] }) });
    expect([v.sources, v.deaths[0]!.kind, v.standing.fastest?.count, encounterNotes(1)]).toEqual([[], undefined, 4, undefined]);
    expect(v.mechanics.every((m) => m.note === undefined && !m.finding)).toBe(true);
    const flat = view({ sheet: sheet({ seconds: 0, handled: [{ type: 'dispel', ability: 'X', count: 3 }] }) });
    expect([flat.mechanics[0]!.perMinute, flat.handled[0]!.perMinute]).toEqual([0, 0]);
  });
  it('gives a wipe its length and the boss’s health, beside nothing', () => {
    const v = view({ ...wipe(sheet({ ranking: { speed: { percent: 50, of: 9 }, deaths: 1, damageTaken: 5, tanks: null, healers: null } }), 100) });
    expect([v.standing.speed, v.standing.fastest, v.standing.ours.damageTaken, v.words.standing]).toEqual([null, null, null, []]);
    expect(v.words.headline).toBe('A wipe after 1:40, with the boss at 31%.');
  });
  it('stands a kill beside the fastest kills (singular for one), drops the fraction of a second as the comparison page does, and leaves who lacked a flask out of the bundle', () => {
    const s = sheet({ deaths: [death(10_000, 1), death(20_000, 2), death(30_000, 3)], ranking: { speed: { percent: 27, of: 3788 }, deaths: 3, damageTaken: 1234, tanks: null, healers: null } });
    const v = view({ sheet: s });
    expect(v.words.headline).toBe('Killed in 1:00, faster than 27% of 3,788 logged kills.');
    expect(v.words.standing).toEqual(['Kill time 1:00; the 4 fastest logged kills ran 1:40 to 2:30, median 1:40.', '3 deaths; the median of those kills was 2.', '2 tanks and 4 healers; the median of those kills was 2 and 4.']);
    expect(view({ sheet: s, reference: reference([], [fast[0]!]) }).words.standing[0]).toBe('Kill time 1:00; the fastest logged kill ran 1:40 to 1:40, median 1:40.');
    expect(v.prep.find((p) => p.slot === 'flask')).toEqual({ slot: 'flask', had: 1, of: 2, without: [{ actor: 2, name: 'Bo' }] });
    expect(v.words.bundle).toContain('flask 1 of 2');
    expect(v.words.bundle).not.toMatch(/\bBo\b/);
    expect(clock(268_837)).toBe('4:28');
    expect(pullsOf([{ id: 1, encounterID: 9, kill: true, start: 0, end: 268_837, bossPercentage: 0 }], 9)[0]!.seconds).toBe(268.837);
  });
});

describe('the readings', () => {
  const pull = 1000;
  const end = pull + 200_000;
  const aura = (name: string, start: number, to: number) => ({ name, guid: 0, bands: [{ startTime: start, endTime: to }] });
  const up = (a: ReturnType<typeof aura>, to = end) => Object.entries(reduceBuffs({ data: { auras: [a] } }, pull, to)!).filter(([, v]) => v).map(([k]) => k);
  it('counts a buff that is up at the end of the first second', () => {
    expect(up(aura('Flask of the Titans', 0, 9000))).toEqual(['flask']);
    expect(up(aura('Greater Arcane Elixir', pull + 1, end))).toEqual(['elixir']); // Warcraft Logs can start a band a millisecond after the pull
    expect(up(aura('Flask of the Titans', pull + 2000, end))).toEqual([]); // drunk two seconds in
    expect(up(aura('Well Fed', 0, pull + 500))).toEqual([]); // gone before the second is over
    expect(up(aura('Arcane Brilliance', 0, 9000))).toEqual([]);
    expect(up(aura('Well Fed', 0, pull + 400), pull + 400)).toEqual(['food']); // a fight shorter than a second
    expect(reduceBuffs({ data: {} }, pull, end)).toBeUndefined();
  });
  it('thins the boss’s health to a sample a percent on the fight’s clock, and always keeps the first and the last', () => {
    const at = (data: number[][], extra: object[] = []) => reduceHealth({ data: { series: [{ type: 'Boss', data }, ...extra] } }, 10_000, 4);
    expect(at([[10_000, 100], [10_500, 100], [11_000, 99], [11_400, 99], [12_000, 98], [14_000, 98]])?.health).toEqual([[0, 100], [1000, 99], [2000, 98], [4000, 98]]); // a flat tail
    expect(at([[10_000, 80], [11_000, 60], [12_000, 70], [13_000, 70]])?.health).toEqual([[0, 80], [1000, 60], [2000, 70], [3000, 70]]); // a heal
    expect(at([[10_000, 100], [14_000, 100]])?.health).toEqual([[0, 100], [4000, 100]]); // a wipe that never left 100%
    expect(at([[10_000, 100], [14_000, 0]], [{ type: 'Boss', data: [[10_000, 100]] }])?.bosses).toBe(2);
    expect(reduceHealth({ data: { series: [{ type: 'NPC', data: [[0, 1], [1, 2]] }] } }, 0, 4)).toBeUndefined();
  });
  it('keeps each death’s three largest hits from the five seconds before, and skips pets', () => {
    const hit = (timestamp: number, ability: string, amount: number) => ({ type: 'damage', timestamp, amount, ability: { name: ability } });
    const table = { data: { entries: [
      { id: 2, name: 'Pet Name', timestamp: 90_000, events: [] },
      { id: 1, name: 'Ana', timestamp: 70_000, killingBlow: { name: 'Flame Wave' }, events: [hit(69_900, 'Flame Wave', 500), hit(68_000, 'Slam', 900), hit(66_000, 'Rot', 100), hit(65_000, 'Old Hit', 5000), hit(64_000, 'Too Early', 9000), hit(70_100, 'After', 9000), hit(69_000, 'Bite', 300)] },
    ] } };
    expect(reduceDeaths(table, 60_000, [{ id: 1, name: 'Ana' }])).toEqual([
      { at: 10_000, actor: 1, name: 'Ana', by: 'Flame Wave', hits: [{ ability: 'Old Hit', amount: 5000 }, { ability: 'Slam', amount: 900 }, { ability: 'Flame Wave', amount: 500 }] },
    ]);
  });
  it('joins a debuff’s bands across enemies and ranks, and leaves out one with no uptime; an empty ranking is an answer', () => {
    const faerie = (guid: number, bands: [number, number][]) => ({ name: guid === 9907 ? 'Faerie Fire (Rank 4)' : 'Faerie Fire', guid, totalUptime: 0, bands: bands.map(([startTime, endTime]) => ({ startTime, endTime })) });
    const out = reduceDebuffs({ data: { auras: [faerie(9907, [[0, 30_000], [20_000, 40_000]]), faerie(9908, [[60_000, 80_000]]), { name: 'Sunder Armor', guid: 11597, totalUptime: 0, bands: [] }] } }, 100);
    expect(out).toEqual([{ name: 'Faerie Fire', uptime: 0.6 }]);
    const bare = { ...faerie(9907, []), totalUptime: 90_000 };
    expect(reduceDebuffs({ data: { auras: [bare, faerie(9908, [[90_000, 100_000]])] } }, 100)).toEqual([{ name: 'Faerie Fire', uptime: 0.9 }]);
    expect(reduceRefRows({ rankings: [] })).toEqual({ rows: [], candidates: [] });
    expect(reduceRefRows({ rankings: [{ nothing: true }] })).toBeUndefined();
  });
});

describe('deaths: one counted number', () => {
  it('raises the deaths finding at the median plus three, and the plain line stands in until then', () => {
    const at = (deaths: number) => {
      const s = sheet({ deaths: Array.from({ length: deaths }, (_, i) => death(20_000 + i, i + 1)) });
      const v = view({ reference: reference([]), sheet: s });
      return [v.words.findings.find((f) => /^\d+ deaths;/.test(f)), v.words.standing.some((l) => /^\d+ deaths;/.test(l))];
    };
    expect(at(4)).toEqual([undefined, true]);
    expect(at(5)).toEqual(['5 deaths; the 4 fastest kills’ median was 2. The first was at 0:20, to Flame Wave.', false]);
    const one = view({ reference: reference([], [fast[0]!]), sheet: sheet({ deaths: Array.from({ length: 5 }, (_, i) => death(20_000 + i, i + 1)) }) });
    expect(one.words.findings[0]).toBe('5 deaths; the fastest kill had 2. The first was at 0:20, to Flame Wave.');
  });
  it('states the same count in the standing, the findings, the avoidable line and the bundle, and leaves a causeless second entry out of it', () => {
    // Five entries, one a second entry for a priest's first (Spirit of Redemption ending): four deaths, and the rankings may say five.
    const entries = [death(20_000, 1), death(30_000, 2), death(31_000, 3), death(32_000, 4), death(33_000, 1, null)];
    const v = view({ reference: reference([]), sheet: sheet({ ranking: ranking(5), deaths: entries }) });
    expect(v.deaths.map((d) => d.echo)).toEqual([undefined, undefined, undefined, undefined, true]);
    expect(v.standing.ours.deaths).toBe(4);
    expect(v.words.standing[1]).toBe('4 deaths; the median of those kills was 2.');
    expect(v.words.findings).toContain('4 of the 4 deaths were to Flame Wave, which a guide calls avoidable.');
    expect(v.words.bundle).toContain('Deaths (4): 0:20 P1, Flame Wave; 0:30 P2');
    // More than 20 s later, or with a killing blow: a second death.
    expect(view({ sheet: sheet({ deaths: [death(20_000, 1), death(50_000, 1, null)] }) }).deaths[1]!.echo).toBeUndefined();
    expect(view({ sheet: sheet({ deaths: [death(20_000, 1), death(30_000, 1, 'Flame Wave')] }) }).deaths[1]!.echo).toBeUndefined();
  });
  it('uses the rankings’ figure only when the deaths were not read', () => {
    expect(view({ sheet: sheet({ deaths: undefined, ranking: ranking(7) }) }).standing.ours.deaths).toBe(7);
  });
  it('names the abilities on the avoidable-deaths line, for one death, one ability, and several', () => {
    const avoid = (...by: string[]) => view({ sheet: sheet({ deaths: by.map((b, i) => death(1000 * (i + 1), i + 1, b)) }) }).words.findings.find((f) => /avoidable\.$/.test(f));
    expect(avoid('Flame Wave')).toBe('The death was to Flame Wave, which a guide calls avoidable.');
    expect(avoid('Flame Wave', 'Flame Wave', 'Flame Wave')).toBe('3 of the 3 deaths were to Flame Wave, which a guide calls avoidable.');
    expect(avoid('Flame Wave', 'Sap Charge')).toBe('1 of the 2 deaths was to Flame Wave, which a guide calls avoidable.');
  });
});

describe('the findings a raid leader would raise', () => {
  it('raises a costly mechanic no guide calls avoidable at its thresholds, on a wipe only from a minute of fight', () => {
    const made = (ours: number, taken: number, had: number, over: Partial<RaidInput> = {}) =>
      view({ sheet: sheet({ taken: [row('Sap Charge', ours)], totalTaken: taken }), reference: reference([1, 2, 3].map((n) => refKill(n, n <= had ? [row('Sap Charge', 1000)] : []))), ...over }).words.findings.find((f) => f.startsWith('Sap Charge did'));
    expect(made(1499, 3000, 3)).toBeUndefined();
    expect(made(1500, 3000, 3)).toBe('Sap Charge did 1,500 damage a minute; median 1,000 on 3 of the fastest kills.');
    expect(made(1500, 15_001, 3)).toBeUndefined(); // under a tenth of what was taken
    expect(made(1500, 15_000, 3)).toBeDefined();
    expect(made(1500, 15_000, 1)).toBeUndefined(); // one reference kill took any
    expect(made(1500, 15_000, 2)).toBeDefined();
    const short = (seconds: number) => made(1500, 3000, 3, wipe(sheet({ taken: [row('Sap Charge', 1500)], totalTaken: 3000 }), seconds));
    expect([short(59), short(60) !== undefined]).toEqual([undefined, true]);
    expect(view({ sheet: sheet({ taken: [row('Flame Wave', 5000)], totalTaken: 5000 }) }).words.findings.some((f) => f.startsWith('Flame Wave did'))).toBe(false); // an avoidable one has its own
  });
  it('raises a boss debuff the fastest kills kept up when ours is 20 points under, from two reference kills with it', () => {
    const made = (theirs: number, ours: number, over: Partial<RaidInput> = {}) =>
      view({ sheet: sheet({ debuffs: ours ? [{ name: 'Faerie Fire', uptime: ours }] : [] }), reference: reference(sap(3, 1000, theirs)), ...over }).words.findings.find((f) => f.startsWith('Faerie Fire'));
    expect(made(0.89, 0.5)).toBeUndefined();
    expect(made(0.9, 0.71)).toBeUndefined();
    expect(made(0.9, 0.7)).toBe('Faerie Fire was up 70% of the fight; 90% on the fastest kills.');
    expect(made(0.95, 0)).toBeUndefined(); // never up here: maybe nobody in this raid brings it
    expect(made(0.95, 0.001)).toBe('Faerie Fire was up under 1% of the fight; 95% on the fastest kills.');
    expect(made(0.95, 0.5, { reference: reference(sap(1, 1000, 0.95)) })).toBeUndefined(); // only one reference kill had it
    expect(made(0.95, 0.5, wipe(sheet({ debuffs: [{ name: 'Faerie Fire', uptime: 0.5 }] }), 30))).toBeUndefined(); // a wipe of 30 s
  });
  it('lists boss debuffs by how far under the reference they are, counts the kills that had each, and skips a row of 0%', () => {
    const kills = [0.99, 0.95, 0.2].map((upTime, i) => refKill(i + 1, [], [{ name: 'Faerie Fire', uptime: upTime }, { name: 'Sunder Armor', uptime: i ? 0.9 : 0.8 }]));
    const v = view({
      sheet: sheet({ debuffs: [{ name: 'Insect Swarm', uptime: 0.6 }, { name: 'Faerie Fire', uptime: 0.66 }, { name: 'Sunder Armor', uptime: 0.2 }, { name: 'Thunder Clap', uptime: 0.9 }, { name: 'Tiny', uptime: 0.001 }] }),
      reference: reference(kills),
    });
    expect(v.debuffs.map((d) => [d.name, d.others])).toEqual([['Sunder Armor', 3], ['Faerie Fire', 3], ['Insect Swarm', 0], ['Thunder Clap', 0]]);
  });
  it('raises what the group brought when under half had it', () => {
    const made = (had: number) => lines({ sheet: sheet({ ranking: ranking(2), prep: prepOf(had), prepAsked: 20 }) }).filter((f) => / at the pull\.$/.test(f));
    expect(made(10)).toEqual([]);
    expect(made(9)).toEqual(['9 of 20 had a flask at the pull.', '9 of 20 had an elixir at the pull.', '9 of 20 had food at the pull.']);
  });
  it('states the tanks and healers in the standing and never as a finding, and no damage taken on its own', () => {
    const v = view({ reference: reference(sap()), sheet: sheet({ ranking: { ...ranking(2, 9), damageTaken: 5000 } }) });
    expect(v.words.findings.some((f) => /healer|tank/.test(f))).toBe(false);
    expect(v.words.standing).toContain('2 tanks and 9 healers; the median of those kills was 2 and 4.');
    expect(v.words.standing.some((l) => /Damage taken/.test(l))).toBe(false);
  });
  it('puts them in order after the headline in the chat bundle', () => {
    const v = view({ reference: reference(sap(3, 1000, 0.95)), sheet: sheet({ ranking: ranking(9, 6), deaths: Array.from({ length: 9 }, (_, i) => death(160_000 + i, i + 1)), debuffs: [{ name: 'Faerie Fire', uptime: 0.5 }], prep: prepOf(3), prepAsked: 20, taken: [row('Sap Charge', 3000)], totalTaken: 3000 }) });
    expect(v.words.findings.map((f) => f.split(' ')[0])).toEqual(['9', '9', 'Sap', 'Faerie', '3', '3', '3']);
    expect(v.words.bundle.split('\n').slice(1, 8)).toEqual(v.words.findings);
  });
});

describe('spell ranks and what a log can’t say', () => {
  // Some logs carry "(Rank N)" on a name and some don't: neither side of a comparison may read the other's as missing.
  const debuffed = (ours: RaidSheet['debuffs'], theirs: RefKill['debuffs']) =>
    view({ sheet: sheet({ debuffs: ours }), reference: reference([1, 2, 3].map((n) => refKill(n, [], theirs))) });

  it('joins debuffs, damage rows, dispels, casts and deaths without their rank, whichever side carries it', () => {
    for (const [mine, theirs] of [['Sunder Armor (Rank 5)', 'Sunder Armor'], ['Sunder Armor', 'Sunder Armor (Rank 5)']] as const) {
      const v = debuffed([{ name: mine, uptime: 0.93 }], [{ name: theirs, uptime: 0.99 }]);
      expect(v.debuffs).toEqual([{ name: 'Sunder Armor', uptime: 0.93, reference: 0.99, others: 3 }]);
      expect(v.words.findings.some((f) => f.startsWith('Sunder Armor'))).toBe(false);
    }
    // Two ranks in one sheet: only uptimes are kept, so the larger stands, never their sum.
    expect(debuffed([{ name: 'Sunder Armor (Rank 4)', uptime: 0.3 }, { name: 'Sunder Armor', uptime: 0.5 }], []).debuffs[0]!.uptime).toBe(0.5);
    const v = view({
      sheet: sheet({
        taken: [row('Flame Wave (Rank 2)', 1500), row('Flame Wave', 500)],
        handled: [{ type: 'dispel', ability: 'Sap Charge (Rank 1)', count: 2 }, { type: 'dispel', ability: 'Sap Charge', count: 1 }],
        casts: [{ ability: 'Flame Wave (Rank 2)', times: [9000] }, { ability: 'Flame Wave', times: [3000] }],
        deaths: [death(10_000, 1, 'Flame Wave (Rank 2)', [{ ability: 'Flame Wave (Rank 2)', amount: 5 }])],
      }),
      reference: reference([1, 2, 3].map((n) => ({ ...refKill(n, [row('Flame Wave (Rank 3)', 1000)]), handled: [{ type: 'dispel' as const, ability: 'Sap Charge (Rank 2)', count: 6 }] }))),
    });
    expect(v.mechanics.map((m) => [m.ability, m.perMinute, m.reference?.perMinute, m.note?.kind])).toEqual([['Flame Wave', 2000, 1000, 'avoidable']]);
    expect(v.handled.map((h) => [h.ability, h.count, h.reference])).toEqual([['Sap Charge', 3, 6]]);
    expect(v.bossCasts.map((c) => [c.ability, c.times])).toEqual([['Flame Wave', [3000, 9000]]]);
    expect(v.deaths[0]).toMatchObject({ by: 'Flame Wave', kind: 'avoidable', hits: [{ ability: 'Flame Wave', amount: 5 }] });
    expect(view({ reference: undefined, sheet: sheet({ debuffs: [{ name: 'Sunder Armor (Rank 5)', uptime: 0.4 }] }) }).debuffs).toEqual([{ name: 'Sunder Armor', uptime: 0.4, reference: null, others: 0 }]);
  });

  it('reads a target list of five as a floor', () => {
    const hit = (players: number) => view({ sheet: sheet({ taken: [{ ...row('Flame Wave', 2000), players }] }) }).words.bundle;
    expect(hit(4)).toContain(', 4 players hit,');
    expect(hit(5)).toContain(', 5 or more players hit,');
  });

  it('draws no health line of a few samples when the fight has several bosses, and says so', () => {
    const v = view({ sheet: sheet({ extraBosses: 4 }) });
    expect(v.health).toEqual([]);
    expect(v.unavailable).toContain('The fight has 4 more bosses, so no health line is drawn.');
    const drawn = view({ sheet: sheet({ extraBosses: 1, health: [[0, 100], [30_000, 50], [60_000, 0]] }) });
    expect(drawn.health).toHaveLength(3);
    expect(drawn.unavailable).toContain('The fight has another boss; only the first one’s health is drawn.');
  });
});

describe('the notes file', () => {
  it('keeps a source and a response with every note, and a name once; no guide’s avoidable is a splash that always lands', () => {
    expect(NOTED_ENCOUNTERS).toContain(3344);
    expect(NOTED_ENCOUNTERS).not.toContain(3349);
    for (const id of NOTED_ENCOUNTERS) {
      const n = encounterNotes(id)!;
      expect(n.sources.length, `${id} has a source`).toBeGreaterThan(0);
      for (const s of n.sources) expect(s.url).toMatch(/^https:\/\//);
      expect(new Set(n.mechanics.map((m) => m.ability)).size, `${id} names an ability once`).toBe(n.mechanics.length);
      for (const m of n.mechanics) {
        expect(['avoidable', 'unavoidable', 'tank', 'interrupt', 'dispel', 'adds', 'position', 'swap', 'enrage']).toContain(m.kind);
        expect(m.response.length).toBeGreaterThan(10);
      }
    }
    expect(encounterNotes(3344)!.mechanics.map((m) => [m.ability, m.kind])).toEqual(expect.arrayContaining([['Rotting Breath', 'swap'], ['Mycosis', 'dispel'], ['Spore Explosion', 'position']]));
    expect(encounterNotes(3348)!.mechanics.find((m) => m.ability === 'Crushing Brambles')!.kind).toBe('adds');
  });
});
