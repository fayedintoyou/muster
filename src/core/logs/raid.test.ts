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
const refKill = (n: number, taken: TakenRow[]): RefKill => ({ guild: `Guild ${n}`, report: `Report${n}XXXXXXX`, fight: n, seconds: 60, taken, totalTaken: 10_000, handled: [], debuffs: [] });
const death = (at: number, actor = 1, by: string | null = 'Flame Wave', hits: Death['hits'] = []): Death => ({ at, actor, name: `P${actor}`, by, hits });
const sheet = (over: Partial<RaidSheet> = {}): RaidSheet => ({
  version: RAID_VERSION, seconds: 60, kill: true, bossPercent: 0, roles: { tanks: 2, healers: 4, dps: 14 },
  taken: [row('Flame Wave', 2000)], totalTaken: 10_000, deaths: [], handled: [], debuffs: [], ranking: null, health: [[0, 100], [60_000, 0]], casts: [],
  prep: [{ actor: 1, name: 'Ana', flask: true, elixir: false, food: true }, { actor: 2, name: 'Bo', flask: false, elixir: false, food: true }], prepAsked: 2,
  ...over,
});
const input = (over: Partial<RaidInput> & { sheet?: RaidSheet } = {}): RaidInput => ({
  night: { code: 'NightCode0001', start: 0 },
  fight: { id: 1, name: 'Test Boss', encounter: 9001, kill: true, seconds: 60, bossPercent: 0 },
  sheet: sheet(),
  reference: { version: RAID_VERSION, rows: [{ seconds: 90, deaths: 2, tanks: 2, healers: 4 }, { seconds: 120, deaths: 4, tanks: 2, healers: 5 }], kills: [1, 2, 3].map((n) => refKill(n, [row('Flame Wave', 1000)])) },
  pulls: [], notes: NOTES,
  ...over,
});
const view = (over: Partial<RaidInput> & { sheet?: RaidSheet } = {}) => buildRaidView(input(over));
const flame = (v: ReturnType<typeof view>) => v.mechanics.find((m) => m.ability === 'Flame Wave')!;
const wipeOf = (s: RaidSheet) => ({ fight: { id: 1, name: 'Test Boss', encounter: 9001, kill: false, seconds: 60, bossPercent: 31 }, sheet: { ...s, kill: false } });

describe('the avoidable-mechanic finding', () => {
  // The raid took 2000 a minute; the other kills a median of 1000. Needs twice that, two kills that took any, and 1% of all taken.
  it.each([
    ['below twice the median', 1999, [1000, 1000, 1000], 10_000, false],
    ['at twice the median', 2000, [1000, 1000, 1000], 10_000, true],
    ['two of three reference kills took any', 2000, [1000, 1000, 0], 10_000, true],
    ['only one reference kill took any', 5000, [1000, 0, 0], 10_000, false],
    ['under 1% of everything taken', 2000, [1000, 1000, 1000], 200_001, false],
    ['at 1% of everything taken', 2000, [1000, 1000, 1000], 200_000, true],
  ])('%s', (_name, ours, theirs, totalTaken, finding) => {
    const v = view({ sheet: sheet({ taken: [row('Flame Wave', ours)], totalTaken }), reference: { version: RAID_VERSION, rows: [], kills: theirs.map((t, i) => refKill(i + 1, [row('Flame Wave', t)])) } });
    expect(flame(v).finding).toBe(finding);
    expect(v.words.findings.some((f) => f.startsWith('Flame Wave: the raid took'))).toBe(finding);
  });
  it('is not made with no reference, on a wipe, or for a mechanic no guide calls avoidable; a kind comes only from the notes', () => {
    expect(flame(view({ reference: undefined })).finding).toBe(false);
    expect(flame(view({ ...wipeOf(sheet({ taken: [row('Flame Wave', 9000)] })) })).finding).toBe(false);
    const v = view({ sheet: sheet({ taken: [row('Sap Charge', 9000), row('Unwritten Slam', 500)] }), reference: { version: RAID_VERSION, rows: [], kills: [1, 2].map((n) => refKill(n, [row('Sap Charge', 1)])) } });
    expect(v.mechanics.map((m) => [m.ability, m.finding, m.note?.kind])).toEqual([['Sap Charge', false, 'unavoidable'], ['Unwritten Slam', false, undefined]]);
  });
});

describe('what is left out, merged, and absent', () => {
  it('reads who a damage row is from, and merges rows of one name: players hit are the union of targets', () => {
    const target = (name: string, type = 'Mage') => ({ name, type });
    const taken = reduceTaken({ data: { entries: [
      { name: 'Slam', guid: 5, total: 90, hitCount: 3, actorType: 'Boss', targets: [target('A'), target('B'), target('Pet', 'Pet')] },
      { name: 'Slam', guid: 5, total: 10, hitCount: 1, actorType: 'Boss', targets: [target('B'), target('C')] },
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
    // A sheet kept with two rows of one name still gives one mechanic; a player-sourced row is out unless a guide names it.
    const v = view({ sheet: sheet({ taken: [row('Flame Wave', 1500), row('Flame Wave', 500, 'player'), row('Demonic Rune', 700, 'player'), row('Sap Charge', 300, 'player')] }) });
    expect(v.mechanics.map((m) => [m.ability, m.perMinute])).toEqual([['Flame Wave', 2000], ['Sap Charge', 300]]);
  });
  it('names a part that was not read and shows it absent, never as a zero', () => {
    const v = view({ sheet: sheet({ taken: undefined, deaths: undefined, health: undefined, casts: undefined, castsWhy: 'incomplete', prep: undefined, ranking: undefined }) });
    expect([v.mechanics, v.deaths, v.health, v.prep]).toEqual([[], [], [], []]);
    expect(v.standing.ours.deaths).toBeNull();
    expect(v.words.standing.some((l) => /death/.test(l))).toBe(false);
    for (const part of ['hit the raid', 'Deaths', 'health', 'more than one page', 'Preparation', 'own ranking']) expect(v.unavailable.join(' ')).toContain(part);
    expect(sheetComplete(sheet())).toBe(true);
    expect(sheetComplete(sheet({ health: undefined }))).toBe(false); // kept an hour, not for good
    const more = view({ sheet: sheet({ extraBosses: 1 }) });
    expect(more.unavailable).toContain('The fight has another boss; only the first one’s health is drawn.');
  });
  it('says how many players’ preparation was read, and how many reference kills', () => {
    const v = view({ sheet: sheet({ prepAsked: 5 }), reference: { version: RAID_VERSION, rows: [], kills: [refKill(1, [])] } });
    expect(v.unavailable).toContain('Preparation couldn’t be read for 3 of 5 players.');
    expect(v.unavailable).toContain('Only 1 of the fastest kills could be read in detail.');
    expect(view({ reference: undefined }).unavailable).toContain('Other guilds’ kills of this boss couldn’t be read.');
  });
  it('gives an encounter with no notes the whole view, and a fight with no length no infinite rate', () => {
    const v = view({ notes: undefined, sheet: sheet({ deaths: [death(5000)] }) });
    expect([v.sources, v.deaths[0]!.kind, v.standing.fastest?.count, encounterNotes(1)]).toEqual([[], undefined, 2, undefined]);
    expect(v.mechanics.every((m) => m.note === undefined && !m.finding)).toBe(true);
    const flat = view({ sheet: sheet({ seconds: 0, handled: [{ type: 'dispel', ability: 'X', count: 3 }] }) });
    expect(flat.mechanics[0]!.perMinute).toBe(0);
    expect(flat.handled[0]!.perMinute).toBe(0);
  });
  it('gives a wipe its length and the boss’s health, beside nothing', () => {
    const v = view({ ...wipeOf(sheet({ seconds: 100, ranking: { speed: { percent: 50, of: 9 }, deaths: 1, damageTaken: 5, tanks: null, healers: null } })), fight: { id: 2, name: 'Test Boss', encounter: 9001, kill: false, seconds: 100, bossPercent: 31 } });
    expect([v.standing.speed, v.standing.fastest, v.standing.ours.damageTaken, v.words.standing]).toEqual([null, null, null, []]);
    expect(v.words.headline).toBe('A wipe after 1:40, with the boss at 31%.');
  });
  it('stands a kill beside the fastest kills, drops the fraction of a second as the comparison page does, and leaves who lacked a flask out of the bundle', () => {
    const v = view({ sheet: sheet({ ranking: { speed: { percent: 27, of: 3788 }, deaths: 3, damageTaken: 1234, tanks: null, healers: null } }) });
    expect(v.words.headline).toBe('Killed in 1:00, faster than 27% of 3,788 logged kills.');
    expect(v.words.standing.slice(0, 2)).toEqual(['Kill time 1:00; the 2 fastest logged kills ran 1:30 to 2:00, median 1:45.', '3 deaths; the median of those kills was 3.']);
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
  it.each([
    ['up at the pull', [aura('Flask of the Titans', 0, 9000)], { flask: true, elixir: false, food: false }],
    ['a band that starts a millisecond after the pull (as Warcraft Logs gives one up before it)', [aura('Greater Arcane Elixir', pull + 1, end)], { flask: false, elixir: true, food: false }],
    ['drunk two seconds in', [aura('Flask of the Titans', pull + 2000, end)], { flask: false, elixir: false, food: false }],
    ['gone before the first second is over (died early)', [aura('Well Fed', 0, pull + 500)], { flask: false, elixir: false, food: false }],
    ['some other buff', [aura('Arcane Brilliance', 0, 9000)], { flask: false, elixir: false, food: false }],
  ])('prep %s', (_name, auras, expected) => {
    expect(reduceBuffs({ data: { auras } }, pull, end)).toEqual(expected);
  });
  it('counts a fight shorter than a second, and is undefined for another shape', () => {
    expect(reduceBuffs({ data: { auras: [aura('Well Fed', 0, pull + 400)] } }, pull, pull + 400)).toEqual({ flask: false, elixir: false, food: true });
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
    const aura = (guid: number, bands: [number, number][]) => ({ name: 'Faerie Fire', guid, totalUptime: 0, bands: bands.map(([startTime, endTime]) => ({ startTime, endTime })) });
    const out = reduceDebuffs({ data: { auras: [aura(9907, [[0, 30_000], [20_000, 40_000]]), aura(9908, [[60_000, 80_000]]), { name: 'Sunder Armor', guid: 11597, totalUptime: 0, bands: [] }] } }, 100);
    expect(out).toEqual([{ name: 'Faerie Fire', uptime: 0.6 }]);
    expect(reduceRefRows({ rankings: [] })).toEqual({ rows: [], candidates: [] });
    expect(reduceRefRows({ rankings: [{ nothing: true }] })).toBeUndefined();
  });
});

describe('the findings a raid leader would raise', () => {
  // A kill beside fast kills that ran up to 150 s, with a median of 2 deaths and 2 tanks and 4 healers. Ours is 60 s.
  const fast = Array.from({ length: 3 }, () => ({ seconds: 100, deaths: 2, tanks: 2, healers: 4 })).concat([{ seconds: 150, deaths: 2, tanks: 2, healers: 4 }]);
  const ranking = (deaths: number | null, healers = 4) => ({ speed: null, deaths, damageTaken: null, tanks: 2, healers });
  const prepOf = (had: number, of = 20) => Array.from({ length: of }, (_, i) => ({ actor: i, name: `P${i}`, flask: i < had, elixir: i < had, food: i < had }));
  const seen = (over: Partial<RaidInput> & { sheet?: RaidSheet } = {}) =>
    view({ reference: { version: RAID_VERSION, rows: fast, kills: [1, 2, 3].map((n) => refKill(n, [row('Sap Charge', 1000)])) }, ...over, sheet: over.sheet ?? sheet({ ranking: ranking(2) }) }).words.findings;
  const refs = (debuff: number) => ({ version: RAID_VERSION, rows: fast, kills: [1, 2, 3].map((i) => ({ ...refKill(i, [row('Sap Charge', 1000)]), debuffs: [{ name: 'Faerie Fire', uptime: debuff }] })) });

  it.each([
    ['just under the median plus three', 4, false],
    ['at the median plus three', 5, true],
  ])('deaths against the fastest kills: %s', (_n, deaths, found) => {
    const s = sheet({ ranking: ranking(deaths), deaths: [death(20_000)] });
    const line = seen({ sheet: s }).find((f) => /^\d+ deaths;/.test(f));
    expect(line).toBe(found ? `${deaths} deaths; the 4 fastest kills’ median was 2. The first was at 0:20, to Flame Wave.` : undefined);
    // The finding replaces the plain standing line.
    expect(view({ reference: { version: RAID_VERSION, rows: fast, kills: [] }, sheet: s }).words.standing.some((l) => /^\d+ deaths;/.test(l))).toBe(!found);
  });
  it('leaves a second, causeless entry for a player just after their death out of the count', () => {
    // Five entries by Warcraft Logs' count, one an echo (a priest's Spirit of Redemption ending): four deaths, under the finding's bar.
    const echo = [death(20_000, 1), death(30_000, 2), death(31_000, 3), death(32_000, 4), death(33_000, 1, null)];
    const v = view({ reference: { version: RAID_VERSION, rows: fast, kills: [] }, sheet: sheet({ ranking: ranking(5), deaths: echo }) });
    expect(v.deaths.map((d) => d.echo)).toEqual([undefined, undefined, undefined, undefined, true]);
    expect(v.words.findings.some((f) => /^\d+ deaths;/.test(f))).toBe(false);
    expect(v.words.standing[1]).toBe('5 deaths; the median of those kills was 2.'); // the standing line keeps Warcraft Logs’ own count
    const late = view({ sheet: sheet({ deaths: [death(20_000, 1), death(50_000, 1, null)] }) });
    expect(late.deaths[1]!.echo).toBeUndefined(); // more than 20 s later: a second death
    const caused = view({ sheet: sheet({ deaths: [death(20_000, 1), death(30_000, 1, 'Flame Wave')] }) });
    expect(caused.deaths[1]!.echo).toBeUndefined(); // soon after, but with a killing blow: a second death
  });
  it.each([
    ['at the slowest kill’s end', 150_000, false],
    ['after it', 150_001, true],
  ])('deaths after the fastest kills were over: %s', (_n, at, found) => {
    const lines = seen({ sheet: sheet({ ranking: ranking(2), deaths: [death(at, 1, null)] }) });
    expect(lines.includes('Every death came after 2:30, by when the 4 fastest kills had ended.')).toBe(found);
  });
  it('writes the avoidable-deaths line in the singular and the plural', () => {
    const avoid = (n: number) => view({ sheet: sheet({ deaths: Array.from({ length: n }, (_, i) => death(1000 * (i + 1), i + 1)) }) }).words.findings.find((f) => /avoidable\.$/.test(f));
    expect(avoid(1)).toBe('The death came from an ability a guide calls avoidable.');
    expect(avoid(3)).toBe('3 of the 3 deaths came from abilities a guide calls avoidable.');
  });
  it.each([
    ['below 1.5 times', 1499, 3000, 1000, 3, false],
    ['at 1.5 times', 1500, 3000, 1000, 3, true],
    ['under a tenth of what was taken', 1500, 15_001, 1000, 3, false],
    ['at a tenth of what was taken', 1500, 15_000, 1000, 3, true],
    ['only one reference kill took any', 1500, 15_000, 1000, 1, false],
    ['two of them took any', 1500, 15_000, 1000, 2, true],
  ])('a costly mechanic no guide calls avoidable: %s', (_n, ours, taken, theirs, had, found) => {
    const kills = [1, 2, 3].map((n) => refKill(n, n <= had ? [row('Sap Charge', theirs)] : []));
    const v = view({ sheet: sheet({ taken: [row('Sap Charge', ours)], totalTaken: taken }), reference: { version: RAID_VERSION, rows: [], kills } });
    const line = v.words.findings.find((f) => f.startsWith('Sap Charge did'));
    expect(line).toBe(found ? `Sap Charge did ${ours.toLocaleString('en-US')} damage a minute; 1,000 on the three fastest kills.` : undefined);
  });
  it('leaves an avoidable mechanic to its own finding, and raises a costly one on a wipe too', () => {
    expect(view({ sheet: sheet({ taken: [row('Flame Wave', 5000)], totalTaken: 5000 }) }).words.findings.some((f) => f.startsWith('Flame Wave did'))).toBe(false);
    const wipe = view({ ...wipeOf(sheet({ taken: [row('Sap Charge', 3000)], totalTaken: 3000 })), reference: refs(0.5) });
    expect(wipe.words.findings.some((f) => f.startsWith('Sap Charge did 3,000 damage a minute; 1,000 on the three'))).toBe(true);
  });
  it.each([
    ['the reference just under 90%', 0.89, 0.5, false],
    ['the reference at 90%, ours 20 points under', 0.9, 0.7, true],
    ['ours 19 points under', 0.9, 0.71, false],
    ['ours not on the boss', 0.95, 0, true],
  ])('a boss debuff: %s', (_n, theirs, ours, found) => {
    const v = view({ sheet: sheet({ debuffs: ours ? [{ name: 'Faerie Fire', uptime: ours }] : [] }), reference: refs(theirs) });
    const line = v.words.findings.find((f) => f.startsWith('Faerie Fire'));
    const there = `${Math.round(theirs * 100)}% on the fastest kills`;
    expect(line).toBe(found ? (ours ? `Faerie Fire was on the boss ${Math.round(ours * 100)}% of the fight; ${there}.` : `Faerie Fire was not on the boss; ${there}.`) : undefined);
  });
  it('lists boss debuffs by how far under the reference they are, counts the kills that had each, and skips a row of 0%', () => {
    const kills = [0.99, 0.95, 0.2].map((up, i) => ({ ...refKill(i + 1, []), debuffs: [{ name: 'Faerie Fire', uptime: up }, { name: 'Sunder Armor', uptime: i ? 0.9 : 0.8 }] }));
    const v = view({
      sheet: sheet({ debuffs: [{ name: 'Insect Swarm', uptime: 0.6 }, { name: 'Faerie Fire', uptime: 0.66 }, { name: 'Sunder Armor', uptime: 0.2 }, { name: 'Thunder Clap', uptime: 0.9 }, { name: 'Tiny', uptime: 0.001 }] }),
      reference: { version: RAID_VERSION, rows: [], kills },
    });
    expect(v.debuffs.map((d) => [d.name, d.others])).toEqual([['Sunder Armor', 3], ['Faerie Fire', 3], ['Insect Swarm', 0], ['Thunder Clap', 0]]);
  });
  it.each([
    ['under half', 9, true],
    ['half', 10, false],
  ])('what the group brought: %s of 20 had it', (_n, had, found) => {
    const lines = seen({ sheet: sheet({ ranking: ranking(2), prep: prepOf(had), prepAsked: 20 }) }).filter((f) => / at the pull\.$/.test(f));
    expect(lines).toEqual(found ? [`${had} of 20 had a flask at the pull.`, `${had} of 20 had an elixir at the pull.`, `${had} of 20 had food at the pull.`] : []);
  });
  it.each([
    ['the same healers', 4, null],
    ['one more', 5, 'One more healer than the fastest kills’ median (5 against 4).'],
    ['one fewer', 3, 'One fewer healer than the fastest kills’ median (3 against 4).'],
  ])('composition: %s', (_n, healers, line) => {
    const lines = seen({ sheet: sheet({ ranking: ranking(2, healers) }) }).filter((f) => /fastest kills’ median/.test(f) && /healer/.test(f));
    expect(lines).toEqual(line ? [line] : []);
  });
  it('gives a median that is not whole as it is, and no composition for a wipe', () => {
    const rows = [5, 5, 4, 4].map((healers) => ({ seconds: 100, deaths: 2, tanks: 2, healers })); // median 4.5
    expect(seen({ reference: { version: RAID_VERSION, rows, kills: [] }, sheet: sheet({ ranking: ranking(2, 6) }) })).toContain('6 healers against the fastest kills’ median of 4.5.');
    expect(seen({ ...wipeOf(sheet({ ranking: ranking(2, 6) })) }).some((f) => /fastest kills’ median/.test(f))).toBe(false);
  });
  it('puts them in order after the headline in the chat bundle', () => {
    const v = view({
      reference: refs(0.95), sheet: sheet({ ranking: ranking(9, 6), deaths: [death(160_000, 1, 'Flame Wave')], debuffs: [], prep: prepOf(3), prepAsked: 20, taken: [row('Sap Charge', 3000)], totalTaken: 3000 }),
    });
    expect(v.words.findings.map((f) => f.split(' ')[0])).toEqual(['9', 'Every', 'The', 'Sap', 'Faerie', '3', '3', '3', '2']);
    expect(v.words.bundle.split('\n').slice(1, 10)).toEqual(v.words.findings);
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
