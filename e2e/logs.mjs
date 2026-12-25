// End-to-end run of the raid-logs comparison against `wrangler dev`, over the API only. Warcraft Logs is played by
// this script: a small server that answers the real API's operations (matched on the GraphQL operation's name and its
// variables) with made-up fights in the real answers' shape, and counts what it is asked. Nothing here is from a real
// log: the names, report codes and numbers are invented.
//
// Three Workers start together: one with the stand-in's client secret, one without it (for "not set up"), and a third
// that has read nothing, for the page in Chrome (needs a built UI: npm run build).
// WCL_WAIT_SPEED makes the retry wait after a failed request 100 times shorter. Waits are for states, never for times.

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createServer as createPortProbe } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { typeCheck, typeReport } from './type.mjs';
import { takeTurn } from '../scripts/turn.mjs';

await takeTurn();

const CHROME =
  process.env.CHROME ??
  (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : '/usr/bin/google-chrome');
const SHOTS = new URL('./shots/', import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });

const GUILD = '777001';
const KEY = 'k7m2q9x4w8bz';
const OTHER_KEY = 'a1b2c3d4e5f6';
const NIGHT_ONE = 'NightOneReport01'; // the night with Ana's kill
const NIGHT_TWO = 'NightTwoReport02'; // the night with Bo's kill (a healer: a group nobody has fetched)
const MIXED = 'MixedRaidNight01';
const TRASH = 'TrashOnlyNight01';
const OLDER = 'OlderKillNight01'; // the same kill as NIGHT_TWO's, weeks before
const UNLISTED = 'NotInTheList0001';
const BARRIERS = ['BarrierNight0001', 'BarrierNight0002', 'BarrierNight0003', 'BarrierNight0004']; // listed nights with nothing in them: asking for one makes the Worker fetch once, in order
const BOSS = 3486; // exercise the Totemic Resurgence split
const ANA = 1;
const CAI = 2; // on the first night, but sat out the kill
const BO = 3;
const DEV = 4; // on the first night's kill, with the page's list of players in mind
const FEN = 6; // too, but Warcraft Logs recorded no spec for him

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitUntil(test, what, timeout = 30_000) {
  for (let waited = 0; waited < timeout; waited += 50) {
    if (await test()) return;
    await sleep(50);
  }
  assert.fail(`timed out waiting: ${what}`);
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createPortProbe();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

// ---------- Warcraft Logs, played by this script ----------

const REPORT_START = Date.now() - 30 * 3_600_000; // both nights ended a day ago: what is read from them is kept for good
const REPORT_END = Date.now() - 28 * 3_600_000;
const FIGHT_START = 60_000; // on the report's clock
const FIGHT_LENGTH = 200_000;
const RANKED_LENGTH = 180_000;

const ranked = (healer, i) => ({
  name: `Rival ${String.fromCharCode(65 + i)}${healer ? 'healer' : 'caster'}`,
  code: `${healer ? 'HealReport' : 'RankReport'}${String(i).padStart(6, '0')}`,
});

/**
 * A player's three tables on a fight: the same casts for everyone, and an elixir up for `elixir` of the fight. Ours
 * (`ours`) also has a blessing from someone else up less than the ranked players' (a finding that isn't theirs alone),
 * and a buff none of the ranked players had (a row that isn't compared).
 */
function tables(length, elixir, healer, ours = false) {
  const casts = [{ name: 'Fireball', guid: 100, total: (length / 60_000) * 18 }];
  if (healer) casts.push(
    { name: "Light's Vigil (Rank " + (ours ? 2 : 3) + ")", guid: 1311593, total: 5 },
    { name: 'Holy Shock (Rank 4)', guid: 25914, total: ours ? 1 : 10 },
    ...(ours ? [{ name: 'Holy Shock (Rank 3)', guid: 20930, total: 8 }] : []),
  );
  const aura = (name, guid, share) => ({ name, guid, bands: [{ startTime: FIGHT_START, endTime: FIGHT_START + length * share }] });
  return {
    casts: { data: { entries: casts } },
    // Ours does less Pyroblast and Fireball than the ranked players, and none of the totem (someone else's source).
    [healer ? 'healing' : 'damage']: {
      data: {
        entries: (ours
          ? [['Fireball', 100, 80], ['Pyroblast', 101, 20], ['Ignite', 102, 28]]
          : [['Fireball', 100, 90], ['Pyroblast', 101, 40], ['Ignite', 102, 30], ['Windfury Totem', 103, 10]]
        ).map(([name, guid, perSecond]) => ({ name, guid, total: perSecond * (length / 1000), hitCount: 20, tickCount: 0, critHitCount: 4, critTickCount: 0, missCount: 1, tickMissCount: 0 })),
      },
    },
    buffs: {
      data: {
        auras: [
          aura('Well Fed', 1249520, 1),
          aura('Greater Arcane Elixir', 17539, elixir),
          aura('Arcane Brilliance', 23028, 1),
          aura('Blessing of Kings', 20217, ours ? 0.3 : 1),
          ...(ours ? [aura('Sample Banquet', 99001, 0.5)] : []),
        ],
      },
    },
  };
}
const asSheet = (t, healer) => ({ casts: t.casts, output: t[healer ? 'healing' : 'damage'], buffs: t.buffs });

// ---------- the raid's view: made-up tables for it (docs/logs-deeper.md) ----------
// Our kill (fight 1 of the first night) and the other guilds' kills it is read beside. The second of those reports is
// private. Boss damage is "Chain Lightning" and "Flame Nova", abilities the encounter notes for BOSS name.

const FIGHT_STARTS = { 1: FIGHT_START, 2: 400_000, 5: 500_000 }; // the two wipes are 100 s each
const refIndex = (code) => Number(/^RefReport(\d{4})/.exec(code)?.[1] ?? -1);
const refCode = (i) => `RefReport${String(i).padStart(4, '0')}XX`;
const raidTaken = (code, fight) => {
  const ref = refIndex(code) >= 0;
  const scale = ref ? 0.3 : 1;
  const targets = Array.from({ length: 5 }, () => ({ name: 'Someone', total: 1, type: 'Mage' }));
  const boss = (name, guid, total, hits) => ({ name, guid, actor: 300, actorName: 'Test Boss', actorType: 'Boss', total: Math.round(total * scale), hitCount: hits, tickCount: 0, missCount: 0, targets, sources: [{ name: 'Test Boss', total, type: 'Boss' }] });
  const rows = [
    boss('Chain Lightning', 777001, 40_000, 20),
    boss('Flame Nova', 777002, 9_000, 5),
    boss('Melee', 1, 20_000, 30),
    { name: 'Demonic Rune', guid: 16666, actor: ANA, actorName: 'Ana Brightwell', actorType: 'Mage', total: 700, hitCount: 1, tickCount: 0, missCount: 0, targets: [targets[0]], sources: [{ name: 'Ana Brightwell', total: 700, type: 'Mage' }] },
  ];
  const start = FIGHT_STARTS[fight] ?? FIGHT_START;
  const died = (id, name, type, at, by) => ({ id, name, type, timestamp: start + at, killingBlow: { name: by }, events: [{ type: 'damage', timestamp: start + at - 400, amount: 900, ability: { name: by } }, { type: 'damage', timestamp: start + at - 3000, amount: 300, ability: { name: 'Flame Nova' } }, { type: 'damage', timestamp: start + at - 9000, amount: 5000, ability: { name: 'Too Early' } }] });
  const deaths = fight !== 1 && !ref ? [died(CAI, 'Cai Stonemere', 'Warrior', 30_000, 'Flame Nova')] : ref ? [] : [died(DEV, 'Dev Hollowmere', 'Rogue', 50_000, 'Chain Lightning')];
  return { taken: { data: { entries: rows } }, deaths: { data: { entries: deaths } } };
};
const raidHandled = (code, fight, withRankings) => {
  const ref = refIndex(code) >= 0;
  const length = fight === 1 || ref ? FIGHT_LENGTH : 100_000;
  const out = {
    disp: { data: { entries: [{ entries: [{ name: 'Crushing Waters', details: [{ name: 'Ana Brightwell', total: ref ? 3 : 6 }, { name: 'Fen Ashgrove', total: 2 }] }] }] } },
    ints: { data: { entries: [{ entries: [] }] } },
    debuffs: { data: { auras: [{ name: 'Sunder Armor', guid: 11597, totalUptime: length * (ref ? 0.95 : 0.5) }, { name: 'Fireball', guid: 143, totalUptime: 5000 }] } },
  };
  if (withRankings) {
    out.rankings = fight !== 1 ? { data: [] } : { data: [{ fightID: fight, kill: 1, duration: length, deaths: 1, damageTakenExcludingTanks: 5000, roles: { tanks: { characters: [{}, {}] }, healers: { characters: [{}, {}, {}] }, dps: { characters: [] } }, speed: { rank: '~10', best: '~1', totalParses: 3788, rankPercent: 27 } }] };
  }
  return out;
};
const raidBoss = (fight) => {
  const start = FIGHT_STARTS[fight] ?? FIGHT_START;
  const cast = (t, id, source = 300) => ({ type: 'cast', sourceID: source, abilityGameID: id, timestamp: start + t, fight });
  return {
    hp: { data: { series: [{ name: 'Test Boss', id: 300, guid: 1, type: 'Boss', data: fight === 1 ? [[start, 100], [start + 60_000, 60], [start + 130_000, 31], [start + 130_400, 31], [start + 200_000, 0]] : [[start, 100], [start + 50_000, 60], [start + 99_000, 31]] }, { name: 'Water Totem', id: 301, guid: 2, type: 'NPC', data: [[start, 100], [start + 1000, 100]] }] } },
    casts: { data: (fight === 1 ? [10_000, 40_000, 70_000, 100_000] : [10_000, 40_000, 70_000]).map((t) => cast(t, 777001)).concat([cast(fight === 1 ? 120_000 : 90_000, 1302496), cast(50_000, 5, 301)]), nextPageTimestamp: null },
    enemies: { data: { entries: [{ name: 'Test Boss', id: 300, guid: 1, type: 'Boss', total: 5, abilities: [{ guid: 777001, name: 'Chain Lightning', total: 4 }, { guid: 1302496, name: 'Totemic Resurgence', total: 1 }] }, { name: 'Water Totem', id: 301, guid: 2, type: 'NPC', total: 1, abilities: [{ guid: 5, name: 'Totem Pulse', total: 1 }] }] } },
  };
};
const raidBuffs = (code, fight, v) => {
  const start = FIGHT_STARTS[fight] ?? FIGHT_START;
  const up = (name, guid) => ({ name, guid, bands: [{ startTime: start, endTime: start + FIGHT_LENGTH }] });
  const by = { [ANA]: [up('Flask of the Titans', 17626), up('Greater Arcane Elixir', 0), up('Well Fed', 1249520)], [DEV]: [up('Well Fed', 1249520)], [CAI]: [], [FEN]: [up('Flask of the Titans', 17626)] };
  return Object.fromEntries(Object.keys(v).filter((k) => /^a\d+$/.test(k)).map((k) => [`b${k.slice(1)}`, { data: { auras: by[v[k]] ?? [] } }]));
};
const raidRankings = () => ({
  page: 1, hasMorePages: true, count: 12,
  rankings: Array.from({ length: 12 }, (_, i) => ({
    duration: 150_000 + i * 5000, startTime: REPORT_START + 10_000, deaths: i % 4, tanks: 2, healers: 4 + (i % 2), size: 20,
    report: { code: refCode(i), fightID: 1, startTime: REPORT_START }, guild: { name: `Rival Guild ${i}` },
  })),
});
/** The answers to the raid view's queries; undefined for any other. `private` stands for a report Warcraft Logs won't read. */
function raidAnswer(op, v, state, out) {
  const ref = refIndex(v.code ?? '') >= 0;
  const readable = ref ? refIndex(v.code) !== 1 : Boolean(v.code && /^NightOneReport01$/.test(v.code));
  const unreadable = () => ({ reportData: { report: null }, ...out, private: true });
  switch (op) {
    case 'Replay': {
      const fight = v.fights[0];
      const start = fight === 3 ? 600_000 : fight === 4 ? 900_000 : FIGHT_STARTS[fight];
      const data = [];
      for (let i = v.first ? 0 : 50; i < (v.first ? 50 : 100); i++) {
        const timestamp = start + i * 1000;
        const sample = { type: 'cast', timestamp, mapID: fight === 3 && i === 1 ? 4 : 0, resourceActor: 1, maxHitPoints: 100, hitPoints: 80 };
        data.push({ ...sample, sourceID: ANA, x: 6000 + Math.round(1400*Math.cos(i/5)), y: 3000 + Math.round(1400*Math.sin(i/5)) });
        data.push({ ...sample, type: 'damage', resourceActor: 2, sourceID: 300, targetID: FEN, x: 7200, y: 3900, hitPoints: i === 13 ? 8 : 80 });
        data.push({ ...sample, sourceID: 300, x: 6000, y: 3000 });
        if (i < 50) data.push({ ...sample, sourceID: DEV, x: 5100, y: 4100 });

      }
      return { reportData: { report: { ...raidBoss(fight),
        deaths: { data: [{ type:'death', timestamp:start+50000, targetID:DEV }], nextPageTimestamp:null },
        revives: { data: [{ type:'resurrect', timestamp:start+61000, targetID:DEV }], nextPageTimestamp:null },
        incoming: { data: fight === 5 ? [] : data.filter(e => e.type === 'damage'), nextPageTimestamp:null },
        events: { data: fight === 5 ? [] : data.filter(e => e.type === 'cast'), nextPageTimestamp: v.first ? start + 50000 : null } } }, ...out };
    }
    case 'RaidTaken':
    case 'RaidRefTaken':
      state.points += 2;
      return readable ? { reportData: { report: raidTaken(v.code, v.fights[0]) }, ...out } : unreadable();
    case 'RaidHandled':
    case 'RaidRefHandled':
      state.points += 3;
      return readable ? { reportData: { report: raidHandled(v.code, v.fights[0], op === 'RaidHandled') }, ...out } : unreadable();
    case 'RaidBoss':
      state.points += 3;
      return { reportData: { report: raidBoss(v.fights[0]) }, ...out };
    case 'RaidBuffs':
      state.points += 3;
      return { reportData: { report: raidBuffs(v.code, v.fights[0], v) }, ...out };
    case 'RaidRef':
      state.points += 2;
      return { worldData: { encounter: { fightRankings: raidRankings() } }, ...out };
  }
  return undefined;
}

async function fakeWcl() {
  const requests = []; // { op, variables }
  const state = { failNext: 0, spent: null, tokens: 0, points: 0 };
  const rate = () => ({ limitPerHour: 1000, pointsSpentThisHour: state.spent ?? state.points, pointsResetIn: 3500 });
  // Each night a week before the last, so the page's list has different days to show.
  const WEEK = 7 * 86_400_000;
  const weeksAgo = { [MIXED]: 6, [NIGHT_ONE]: 0, [NIGHT_TWO]: 1, [BARRIERS[0]]: 2, [BARRIERS[1]]: 3, [BARRIERS[2]]: 4, [BARRIERS[3]]: 5, [OLDER]: 7 };
  const night = (code, title) => ({
    code, title, startTime: REPORT_START - (weeksAgo[code] ?? 0) * WEEK, endTime: REPORT_END - (weeksAgo[code] ?? 0) * WEEK, zone: code === MIXED || code === TRASH ? null : { id: 3002, name: 'Test Summit' },
  });
  const fights = (code) =>
    code === MIXED ? [
      { id: 2, name: 'Onyxia', encounterID: 251084, kill: true, startTime: 1, endTime: 120000, friendlyPlayers: [BO] },
      { id: 8, name: 'Bandalar', encounterID: 3337, kill: true, startTime: 150000, endTime: 250000, friendlyPlayers: [BO] },
    ] : BARRIERS.includes(code)
      ? []
      : [
          { id: 1, name: 'Test Boss', encounterID: BOSS, kill: true, startTime: FIGHT_START, endTime: FIGHT_START + FIGHT_LENGTH, bossPercentage: 0, friendlyPlayers: code === NIGHT_ONE ? [ANA, DEV, FEN] : [BO] },
          ...(code === NIGHT_ONE ? [{ id: 2, name: 'Other Boss', encounterID: 9002, kill: false, startTime: 400_000, endTime: 500_000, bossPercentage: 31, friendlyPlayers: [ANA, CAI] }, { id: 5, name: 'Other Boss', encounterID: 9002, kill: false, startTime: 500_000, endTime: 600_000, bossPercentage: 20, friendlyPlayers: [ANA, CAI] }] : []),
          ...(code === NIGHT_ONE ? [
            { id: 3, name: 'Next Boss', encounterID: 9003, kill: true, startTime: 600_000, endTime: 800_000, bossPercentage: 0, friendlyPlayers: [ANA] },
            { id: 4, name: 'Last Boss', encounterID: 9004, kill: true, startTime: 900_000, endTime: 1_100_000, bossPercentage: 0, friendlyPlayers: [DEV] },
          ] : []),
        ];
  const players = {
    [MIXED]: [{ id: BO, name: 'Bo Tideford', subType: 'Paladin', server: 'Madeupvale' }],
    [NIGHT_ONE]: [
      { id: ANA, name: 'Ana Brightwell', subType: 'Mage', server: 'Madeupvale' },
      { id: CAI, name: 'Cai Stonemere', subType: 'Warrior', server: 'Madeupvale' },
      { id: DEV, name: 'Dev Hollowmere', subType: 'Rogue', server: 'Madeupvale' },
      { id: FEN, name: 'Fen Ashgrove', subType: 'Druid', server: 'Madeupvale' },
    ],
    ...Object.fromEntries(BARRIERS.map((b) => [b, []])),
    [OLDER]: [{ id: BO, name: 'Bo Tideford', subType: 'Paladin', server: 'Madeupvale' }],
    [NIGHT_TWO]: [{ id: BO, name: 'Bo Tideford', subType: 'Paladin', server: 'Madeupvale' }],
  };
  const details = {
    [NIGHT_ONE]: {
      dps: [
        { id: ANA, name: 'Ana Brightwell', type: 'Mage', specs: [{ spec: 'Fire', count: 1 }] },
        { id: CAI, name: 'Cai Stonemere', type: 'Warrior', specs: [{ spec: 'Arms', count: 1 }] },
        { id: DEV, name: 'Dev Hollowmere', type: 'Rogue', specs: [{ spec: 'Combat', count: 1 }] },
        { id: FEN, name: 'Fen Ashgrove', type: 'Druid', specs: [] },
      ],
      healers: [],
      tanks: [],
    },
    [NIGHT_TWO]: { dps: [], healers: [{ id: BO, name: 'Bo Tideford', type: 'Paladin', specs: [{ spec: 'Holy', count: 1 }] }], tanks: [] },
  };
  const rankedActors = (code) => {
    const m = /^(RankReport|HealReport)(\d{6})$/.exec(code);
    if (!m) return undefined;
    const i = Number(m[2]);
    const healer = m[1] === 'HealReport';
    // Ranked player 2 is in no actor list: they can't be matched, and the next ranked player takes their place.
    return i === 2 ? [] : [{ id: 5, name: ranked(healer, i).name, subType: healer ? 'Paladin' : 'Mage', server: 'Madeupvale' }];
  };
  const rankedTables = (code) => {
    const healer = code.startsWith('HealReport');
    const sheet = asSheet(tables(RANKED_LENGTH, 1, healer), healer);
    // A ranking labeled Fire whose rotation instead matches the Frost guide.
    if (code === ranked(false, 4).code) {
      sheet.casts.data.entries.push({ name: 'Frostbolt', guid: 116, total: 15 }, { name: 'Icy Veins', guid: 124, total: 1 });
    }
    return sheet;
  };

  const answer = (op, v) => {
    const out = { rateLimitData: rate() };
    switch (op) {
      case 'Reports':
        state.points += 1;
        return { guildData: { guild: { name: 'Brightwell Company' } }, reportData: { reports: { data: [night(NIGHT_ONE, 'First night'), night(NIGHT_TWO, 'Second night'), ...BARRIERS.map((b) => night(b, 'Quiet night')), night(MIXED, 'Onyxia'), night(OLDER, 'Older night'), night(TRASH, 'Onyxia')] } }, ...out };
      case 'ReportZones': {
        const codes = Object.values(v);
        state.points += codes.length;
        const reportData = {};
        codes.forEach((code, i) => {
          const encounters = code === MIXED || code === BARRIERS[0] ? fights(MIXED) : [];
          reportData['r' + i] = { fights: encounters.map(({ encounterID }) => ({ encounterID })) };
        });
        const worldData = { z3001: { encounters: [{ id: 251084 }] }, z3002: { encounters: [{ id: 3337 }] }, z3003: { encounters: [{ id: 3486 }] } };
        return { reportData, worldData, ...out };
      }
      case 'Report':
        state.points += 1;
        return { reportData: { report: players[v.code] ? { ...night(v.code, 'A night'), fights: fights(v.code), masterData: { actors: players[v.code] } } : null }, ...out };
      case 'Players':
        state.points += 1;
        // The report leans Frost, but Ana played Fire on the selected kill.
        if (v.code === NIGHT_ONE && v.fights.length > 1) {
          const roster = structuredClone(details[v.code]);
          roster.dps[0].specs = [{ spec: 'Frost', count: 2 }, { spec: 'Fire', count: 1 }];
          return { reportData: { report: { playerDetails: { data: { playerDetails: roster } } } }, ...out };
        }
        return { reportData: { report: { playerDetails: { data: { playerDetails: details[v.code === MIXED || v.code === OLDER ? NIGHT_TWO : v.code] } } } }, ...out };
      case 'Sheet': {
        state.points += 3;
        const healer = v.code === NIGHT_TWO || v.code === OLDER;
        const report = asSheet(tables(FIGHT_LENGTH, 0.2, healer, true), healer);
        // Back then Bo had no elixir.
        if (v.code === OLDER) report.buffs.data.auras = report.buffs.data.auras.filter((a) => !/Elixir/.test(a.name));
        if (healer) {
          const page = data => ({ data, nextPageTimestamp: null });
          const hit = t => ({ timestamp: FIGHT_START + t, sourceID: 300, targetID: BO, abilityGameID: 50, type: 'damage', amount: 2000, hitPoints: 2100, maxHitPoints: 6000, resourceActor: 2 });
          report.incoming = page([hit(12000), hit(35000), hit(58000)]);
          report.taken = { data: { entries: [{ guid: 50, name: 'Flame Nova' }] } };
          report.restored = page([
            { type: 'heal', sourceID: BO, targetID: ANA, timestamp: FIGHT_START + 12500, amount: 800 },
            { type: 'heal', sourceID: ANA, targetID: BO, timestamp: FIGHT_START + 35500, amount: 1700 },
            { type: 'heal', sourceID: BO, targetID: BO, timestamp: FIGHT_START + 59000, amount: 1100 },
          ]);
          report.deaths = page([]);
          report.totems = page([]);
          report.actions = page([{ type: 'cast', sourceID: BO, timestamp: FIGHT_START + 12600, abilityGameID: 20930, resourceActor: 1, classResources: [{ type: 0, amount: 65, max: 100 }] }]);
        } else {
          const hit = (offset, sourceID) => ({ type: 'damage', timestamp: FIGHT_START + offset, sourceID, amount: 100 });
          report.actions = { data: [1000, 7000, 30000, 51000, 71000, 91000, 111000].map(t=>({type:'cast', sourceID:ANA, timestamp:FIGHT_START+t, abilityGameID:100, resourceActor:1, mapID:0,x:t/10,y:100,classResources:[{type:0,amount:45,max:100}]})), nextPageTimestamp:null };
          report.deaths = {data:[{type:'death',targetID:DEV,timestamp:FIGHT_START+50000}],nextPageTimestamp:null};
          report.totems = {data:[],nextPageTimestamp:null};
          report.pre = { data: [{ type: 'cast', timestamp: FIGHT_START - 15000, sourceID: DEV }], nextPageTimestamp: null };
          report.wind = { data: [hit(2000, DEV), hit(65000, ANA), { type: 'cast', timestamp: FIGHT_START + 90000 }], nextPageTimestamp: null };
          report.melee = { data: [31000, 35000, 39000].map(t => hit(t, ANA)), nextPageTimestamp: null };
        }
        return { reportData: { report }, ...out };
      }
      case 'BossCasts':
        return {
          reportData: {
            report: {
              masterData: { actors: [{ id: 300, name: 'Test Boss' }] },
              events: {
                data: [
                  {
                    type: 'cast',
                    sourceID: 300,
                    abilityGameID: 1302496,
                    timestamp: FIGHT_START + 120000,
                  },
                ],
                nextPageTimestamp: null,
              },
            },
          },
          ...out,
        };
      case 'Targets': {
        const table = (boss, add) => ({
          data: {
            entries: [
              { name: 'Test Boss', total: boss },
              { name: 'Water Totem', total: add },
            ],
          },
        });
        return {
          reportData: {
            report: {
              player0: table(800, 200),
              raid0: table(9000, 1000),
              player1: table(600, 0),
              raid1: table(6000, 0),
              player2: table(200, 200),
              raid2: table(3000, 1000),
            },
          },
          ...out,
        };
      }
      case 'GearRankings': {
        const gear = Array.from({ length: 18 }, (_, slot) =>
          slot === 12 || slot === 13
            ? { id: slot, name: (slot === 12) === (v.page === 1) ? 'Amber' : 'Ruby' }
            : slot === 15
              ? { id: 42, name: 'Dawn', temporaryEnchant: v.page === 1 ? '25' : '26' }
              : { id: 0 },
        );
        const rankings = Array.from({ length: 100 }, () => ({ class: v.class, spec: v.spec, gear }));
        return { worldData: { encounter: { characterRankings: { page: v.page, hasMorePages: true, rankings } } }, ...out };
      }
      case 'GearSummary':
        return {
          reportData: {
            report: {
              table: {
                data: {
                  playerDetails: {
                    dps: [
                      {
                        id: ANA,
                        combatantInfo: {
                          gear: [
                            { slot: 12, id: 12, name: 'Amber' },
                            { slot: 13, id: 13, name: 'Pearl' },
                            { slot: 15, id: 42, name: 'Dawn', temporaryEnchant: 2506 },
                          ],
                        },
                      },
                    ],
                  },
                },
              },
            },
          },
          ...out,
        };
      case 'Rankings': {
        state.points += 1;
        const healer = v.class === 'Paladin';
        const rankings = Array.from({ length: 20 }, (_, i) => ({
          name: ranked(healer, i).name,
          class: v.class,
          spec: i === 3 ? 'Frost' : v.spec,
          amount: 1000 + i,
          duration: RANKED_LENGTH,
          startTime: REPORT_START + FIGHT_START,
          report: { code: ranked(healer, i).code, fightID: 1, startTime: REPORT_START },
          server: { name: 'Madeupvale' },
        }));
        return { worldData: { encounter: { name: 'Test Boss', characterRankings: { page: 1, hasMorePages: false, count: 20, rankings } } }, ...out };
      }
      case 'Actors': {
        const codes = Object.keys(v).filter((k) => /^c\d+$/.test(k)).map((k) => v[k]);
        state.points += codes.length;
        const reportData = {};
        codes.forEach((code, i) => (reportData[`r${i}`] = { masterData: { actors: rankedActors(code) } }));
        return { reportData, ...out };
      }
      case 'GroupSheets': {
        const codes = Object.keys(v).filter((k) => /^c\d+$/.test(k)).map((k) => v[k]);
        state.points += 3 * codes.length;
        const reportData = {};
        codes.forEach((code, i) => (reportData[`s${i}`] = rankedTables(code)));
        return { reportData, ...out };
      }
      case 'PressEvents': {
        // Press order: each ranked player's casts, a Fireball every eight seconds. One of them (a page that isn't the
        // whole fight) can't be read.
        const asked = Object.keys(v).filter((k) => /^c\d+$/.test(k)).map((k) => [k.slice(1), v[k]]);
        state.points += asked.length;
        const reportData = {};
        for (const [i, code] of asked)
          reportData[`p${i}`] = {
            fights: [{ startTime: FIGHT_START, endTime: FIGHT_START + RANKED_LENGTH }],
            events: {
              data: [
                { type: 'begincast', sourceID: 5, timestamp: FIGHT_START + 500, abilityGameID: 100 },
                ...Array.from({ length: 22 }, (_, n) => ({ type: 'cast', sourceID: 5, timestamp: FIGHT_START + 1000 + n * 8000, abilityGameID: 100 })),
              ],
              nextPageTimestamp: code === ranked(false, 7).code ? FIGHT_START + 100_000 : null,
            },
          };
        return { reportData, ...out };
      }
    }
    return raidAnswer(op, v, state, out);
  };

  const http = createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.url === '/oauth/token') {
      state.tokens++;
      return send(200, { access_token: 'stand-in-token', expires_in: 31_104_000 });
    }
    if (req.url !== '/api/v2/client' || req.headers.authorization !== 'Bearer stand-in-token') return send(401, {});
    const { query, variables } = JSON.parse(text);
    const op = /query\s+(\w+)/.exec(query)?.[1];
    if (op === 'Replay') {
      assert.match(query, /events\(fightIDs:\$fights, dataType:Casts, [^)]*includeResources:true/);
      assert.equal(query.includes('startTime:$from'), !variables.first);
      assert.equal(query.includes('endTime:$end'), !variables.first);
      assert.match(query, /deaths: events\(fightIDs:\$fights, dataType:Deaths/);
    }
    if (op === 'ReportZones') {
      assert.match(query, /fights\(killType: Encounters\) \{ encounterID \}/);
      assert.ok(!Object.values(variables).includes(UNLISTED));
      assert.ok(Object.values(variables).includes(MIXED));
    }
    requests.push({ op, variables });
    if (state.failNext > 0) {
      state.failNext--;
      return send(503, {});
    }
    const data = answer(op, variables);
    if (data?.private) return send(200, { data: { ...data, private: undefined }, errors: [{ message: 'This report is private.' }] });
    return data ? send(200, { data }) : send(400, { errors: [{ message: 'unknown operation' }] });
  });
  http.keepAliveTimeout = 120_000;
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
  return {
    state,
    requests,
    url: `http://127.0.0.1:${http.address().port}`,
    close: () => http.close(),
    count: (op, match = () => true) => requests.filter((r) => (op === undefined || r.op === op) && match(r.variables)).length,
  };
}

// ---------- wrangler dev ----------

async function startWrangler(wcl, vars) {
  const store = mkdtempSync(join(tmpdir(), 'muster-logs-e2e-'));
  for (let attempt = 1; ; attempt++) {
    const port = await freePort();
    const all = [`WCL_ORIGIN:${wcl.url}`, `LOGS_GUILDS:${GUILD}:${KEY}`, 'WCL_WAIT_SPEED:100', `SITE_ORIGIN:http://127.0.0.1:${port}`, ...vars];
    const proc = spawn(
      'npx',
      ['wrangler', 'dev', '--port', String(port), '--ip', '127.0.0.1', '--inspector-port', '0', '--persist-to', store, ...all.flatMap((v) => ['--var', v])],
      { env: { ...process.env, WRANGLER_SEND_METRICS: 'false' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true },
    );
    const log = [];
    const keep = (d) => log.push(...String(d).split('\n').filter(Boolean)) && log.splice(0, Math.max(0, log.length - 80));
    proc.stdout.on('data', keep);
    proc.stderr.on('data', keep);
    const stop = () => {
      try {
        process.kill(-proc.pid, 'SIGTERM');
      } catch {
        proc.kill('SIGTERM');
      }
    };
    const started = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve('did not start in 60 seconds'), 60_000);
      const onData = (d) => {
        if (String(d).includes('Ready on')) resolve('');
        else if (/Address already in use/.test(log.join('\n'))) resolve('address already in use');
        else return;
        clearTimeout(timer);
      };
      proc.stdout.on('data', onData);
      proc.stderr.on('data', onData);
    });
    if (!started) {
      return {
        base: `http://127.0.0.1:${port}`,
        log,
        stop() {
          stop();
          proc.stdout.destroy();
          proc.stderr.destroy();
          proc.unref();
          rmSync(store, { recursive: true, force: true });
        },
      };
    }
    stop();
    if (attempt === 4 || started !== 'address already in use') throw new Error(`wrangler dev ${started}\n${log.slice(-40).join('\n')}`);
  }
}

const wcl = await fakeWcl();
// The same page keys as `--var` secrets: the real ones are Worker secrets and never in a file.
const servers = await Promise.all([startWrangler(wcl, ['WCL_CLIENT_SECRET:stand-in-secret']), startWrangler(wcl, []), startWrangler(wcl, ['WCL_CLIENT_SECRET:stand-in-secret'])]);
const [main, bare, shown] = servers;
process.on('SIGTERM', () => (servers.forEach((s) => s.stop()), process.exit(1)));

const get = async (base, path) => {
  const r = await fetch(`${base}${path}`);
  return { status: r.status, body: await r.json() };
};
const api = (path) => get(main.base, `/api/logs/${GUILD}/${KEY}${path}`);
const comparison = (report, actor, query = '') => api(`/${report}/1/${actor}${query}`);
// Jobs run in the order they were asked for, one an alarm. So once a night nobody has read is ready, whatever was asked
// before it that should have fetched has been fetched, and what was counted before it is all there will be.
const isBarrier = (r) => BARRIERS.includes(r.variables?.code);
const apart = () => wcl.requests.filter((r) => !isBarrier(r)).length;
let barriers = 0;
async function barrier() {
  const code = BARRIERS[barriers++];
  await waitUntil(async () => (await api(`/${code}`)).body.status === 'ready', `the quiet night ${code} to be read`);
}

try {
  // 1. A guild id or key that isn't in LOGS_GUILDS is refused, whatever else is asked.
  for (const path of [`/api/logs/${GUILD}/${OTHER_KEY}`, `/api/logs/999999/${KEY}`, `/api/logs/${GUILD}/${OTHER_KEY}/${NIGHT_ONE}/1/${ANA}`, `/api/logs/${GUILD}/short`]) {
    const refused = await get(main.base, path);
    assert.equal(refused.status, 404, `${path} is refused`);
    assert.match(refused.body.error, /doesn’t exist/);
  }
  assert.equal(wcl.requests.length, 0, 'a refused address fetches nothing');

  // 2. A comparison is waiting, then ready, with the expected first finding.
  const first = await comparison(NIGHT_ONE, ANA);
  assert.equal(first.status, 202, 'the first ask waits');
  assert.equal(first.body.status, 'waiting');
  assert.ok(first.body.waiting.length > 0 && first.body.message, 'it says what is being fetched');
  let ready;
  await waitUntil(async () => ((ready = await comparison(NIGHT_ONE, ANA)).body.status === 'ready'), 'the comparison to be ready');
  assert.equal(ready.status, 200);
  assert.equal(ready.body.comparison.findings[0].name, 'Greater Arcane Elixir');
  assert.match(ready.body.words.findings[0], /^Greater Arcane Elixir was active for 20%; all 10 had it\.$/);
  assert.equal(ready.body.group.length, 10, 'a ranked player who could not be matched was replaced by the next');
  assert.equal(ready.body.player.name, 'Ana Brightwell', 'the answer carries the player’s name, for the page to show');
  assert.equal(ready.body.player.spec, 'Fire');
  assert.equal(ready.body.resources.kind, 'mana');
  assert.deepEqual(ready.body.evidence.power.mana[0], [1000, 45]);
  const practice = await comparison(NIGHT_ONE, ANA, '?practice=1');
  assert.equal(practice.body.ranked, true);
  assert.ok(practice.body.topics.includes('Greater Arcane Elixir · partial coverage'));
  assert.match(ready.body.specNote, /Frost.*Fire/);
  assert.equal(wcl.count('Rankings', v => v.spec === 'Fire'), 1);
  assert.ok(!ready.body.group.some(m => m.report === ranked(false, 3).code), 'skip a wrong-spec ranking');
  assert.ok(!ready.body.group.some(m => m.report === ranked(false, 4).code), 'skip a conflicting WoWSims rotation');
  assert.equal(wcl.count('Rankings'), 1, 'the page polled many times, and the rankings were asked for once');
  assert.equal(wcl.count('Sheet', (v) => v.code === NIGHT_ONE && v.actor === ANA), 1, 'and so was our player’s sheet');

  // 3. Asking again makes no upstream request.
  const before = apart();
  const again = await comparison(NIGHT_ONE, ANA);
  assert.equal(again.body.status, 'ready');
  assert.deepEqual(again.body.comparison, ready.body.comparison);
  await barrier();
  assert.equal(apart(), before, 'a kept comparison fetches nothing');

  let unknown;
  await waitUntil(async () => (unknown = await comparison(NIGHT_ONE, FEN)).status === 422, 'no single spec found');
  assert.match(unknown.body.message, /confirm.*spec/);
  assert.ok(!ready.body.group.some(m => m.report === ranked(false, 4).code), 'skip a conflicting WoWSims rotation');
  assert.equal(wcl.count('Rankings'), 1, 'no rankings for an unconfirmed spec');
  assert.equal(wcl.count('Players', v => v.code === NIGHT_ONE && v.fights.length === 1), 1, 'one roster read per kill');

  // 4. A failed request is tried again, and the job succeeds.
  wcl.state.failNext = 1;
  const reportAsks = () => wcl.count('Report', (v) => v.code === NIGHT_TWO);
  const night = await api(`/${NIGHT_TWO}`);
  assert.equal(night.body.status, 'waiting');
  let nightTwo;
  await waitUntil(async () => ((nightTwo = await api(`/${NIGHT_TWO}`)).body.status === 'ready'), 'the second night to be read after one failure');
  assert.equal(reportAsks(), 2, 'the failed request was tried again, once');
  assert.deepEqual(nightTwo.body.night.fights[0].players.map((p) => [p.name, p.class, p.spec, p.role]), [['Bo Tideford', 'Paladin', 'Holy', 'healer']]);
  const nightOne = await api(`/${NIGHT_ONE}`);
  assert.deepEqual(nightOne.body.night.fights.map((f) => f.players.map((p) => p.name)), [['Ana Brightwell', 'Dev Hollowmere', 'Fen Ashgrove'], [], [], ['Ana Brightwell'], ['Dev Hollowmere']], 'a kill lists who was in it (Cai sat out), a wipe lists no one');

  const guildNights = (await api('')).body.nights;
  assert.equal(guildNights.find(n => n.code === MIXED)?.zoneName, 'Onyxia · Hyjal Summit', 'recognize both raids without a report zone');
  assert.equal(guildNights.find(n => n.code === BARRIERS[0])?.zoneName, 'Onyxia · Hyjal Summit', 'a single report zone can hide a second raid');
  assert.equal((await api('/' + TRASH)).status, 404, 'a raid title alone cannot admit trash');
  let mixed;
  await waitUntil(async () => (mixed = (await api('/' + MIXED)).body.night), 'mixed raid to load');
  assert.equal(mixed.zoneName, 'Onyxia · Hyjal Summit');
  assert.deepEqual(mixed.fights.map(f => [f.id, f.name]), [[2, 'Onyxia'], [8, 'Bandalar']]);

  // 6. A report that is not in the guild's list is refused, and the list is not fetched again.
  // A player who sat the fight out is refused too. Neither spends a request.
  const lists = wcl.count('Reports');
  const beforeRefusals = apart();
  const unlisted = await api(`/${UNLISTED}`);
  assert.equal(unlisted.status, 404);
  assert.equal((await comparison(UNLISTED, ANA)).status, 404);
  const satOut = await comparison(NIGHT_ONE, CAI);
  assert.equal(satOut.status, 404);
  assert.match(satOut.body.message, /wasn’t in that fight/);
  await barrier();
  assert.equal(wcl.count('Reports'), lists, 'an unknown report does not refresh the list');
  assert.equal(apart(), beforeRefusals, 'a refusal fetches nothing');

  // 6b. Press order: the ranked kills' casts are fetched only when asked for, once, and kept. One whose page isn't the
  // whole fight is left out and counted.
  const castReads = () => wcl.count('PressEvents');
  assert.equal(castReads(), 0, 'nothing reads casts until they are asked for');
  const castsAsked = await comparison(NIGHT_ONE, ANA, '?presses=1');
  assert.equal(castsAsked.status, 202, 'the first ask waits');
  assert.deepEqual(castsAsked.body.waiting, ['presses']);
  let casts;
  await waitUntil(async () => ((casts = await comparison(NIGHT_ONE, ANA, '?presses=1')).body.status === 'ready'), 'the ranked casts to be read');
  assert.deepEqual([casts.body.members.length, casts.body.unread], [9, 1], 'the unreadable page is left out and counted');
  assert.equal(castReads(), 5, 'two members a request, ten members');
  assert.equal(casts.body.findings, true);
  assert.deepEqual(casts.body.words.cadence, ['Fireball came round every 20.0 s; ranked kills, every 8.0 s.']);
  const castsAfter = castReads();
  assert.equal((await comparison(NIGHT_ONE, ANA, '?presses=1&pick=0')).body.status, 'ready', 'one picked member is answered from what is kept');
  await barrier();
  assert.equal(castReads(), castsAfter, 'asking again, or for one member, reads nothing more');
  // 9. The raid's view of a fight: queued, then ready, then no second fetch. A wipe is read the same way and has no standing; one
  // of the reference kills is private and is skipped without failing anything; a fight that isn't in the report is refused.
  const raidAt = (fight) => api(`/${NIGHT_ONE}/${fight}`);
  const queuedRaid = await raidAt(1);
  assert.equal(queuedRaid.status, 202, 'the first ask for a raid view waits');
  assert.ok(queuedRaid.body.waiting.includes('raid'), 'and says what is being read');
  let raidKill;
  await waitUntil(async () => (raidKill = await raidAt(1)).body.status === 'ready', 'the raid view of the kill to be ready');
  const k = raidKill.body;
  assert.equal(k.words.headline, 'Killed in 3:20, faster than 27% of 3,788 logged kills.');
  assert.deepEqual(k.standing.speed, { percent: 27, of: 3788 });
  assert.equal(k.standing.fastest.count, 12);
  assert.deepEqual(k.standing.fastest.seconds.map(Math.round), [150, 178, 205]);
  assert.deepEqual(k.reference.map((r) => r.report), [refCode(0), refCode(2), refCode(3)], 'the private report was skipped, the next three read');
  assert.equal(wcl.count('RaidRefTaken', (v) => v.code === refCode(1)), 1, 'and asked about once');
  assert.equal(wcl.count('RaidTaken', (v) => v.code === refCode(0)), 0, 'a reference kill is asked for its damage taken and not its deaths');
  assert.deepEqual(k.mechanics.map((m) => m.ability), ['Chain Lightning', 'Melee', 'Flame Nova'], 'boss damage, largest first, without the player’s rune');
  assert.equal(Math.round(k.mechanics[0].perMinute), 12_000);
  assert.equal(k.mechanics[0].note.kind, 'position', 'a kind comes from the notes');
  assert.equal(k.mechanics[1].note, undefined, 'and only where the notes have the ability');
  assert.equal(k.mechanics[0].reference.of, 3);
  assert.deepEqual(k.deaths.map((d) => [d.at, d.name, d.by, d.hits.map((h) => h.ability)]), [[50_000, 'Dev Hollowmere', 'Chain Lightning', ['Chain Lightning', 'Flame Nova']]]);
  assert.deepEqual(k.health, [[0, 100], [60_000, 60], [130_000, 31], [200_000, 0]], 'health thinned to a sample a percent');
  assert.deepEqual(k.bossCasts.map((c) => [c.ability, c.times.length]), [['Chain Lightning', 4], ['Totemic Resurgence', 1]], 'the boss’s casts, not its adds’');
  assert.deepEqual(k.prep.map((p) => [p.slot, p.had, p.of]), [['flask', 2, 3], ['elixir', 1, 3], ['food', 2, 3]]);
  assert.deepEqual(k.prep[0].without.map((p) => p.name), ['Dev Hollowmere']);
  assert.deepEqual(k.debuffs.map((d) => d.name), ['Sunder Armor'], 'only debuffs the simulator’s raid list names');
  assert.deepEqual(k.handled.map((h) => [h.type, h.ability, h.count]), [['dispel', 'Crushing Waters', 8]]);
  assert.equal(k.sources.length, 2);
  assert.equal(k.unavailable.length, 0);
  assert.doesNotMatch(k.words.bundle, /Fen Ashgrove|Ana Brightwell/, 'the chat bundle names no one who only lacked a consumable');
  assert.equal(k.words.bundle.match(/Dev Hollowmere/g).length, 1, 'and names the one who died, once');
  let raidWipe;
  await waitUntil(async () => (raidWipe = await raidAt(2)).body.status === 'ready', 'the raid view of the wipe to be ready');
  const w = raidWipe.body;
  assert.equal(w.fight.kill, false);
  assert.equal(w.standing.fastest, null, 'a wipe has no standing');
  assert.equal(w.standing.speed, null);
  assert.deepEqual(w.words.standing, []);
  assert.match(w.words.headline, /^A wipe after 1:40, with the boss at 31%\.$/);
  assert.deepEqual(w.deaths.map((d) => d.name), ['Cai Stonemere']);
  let raidWipeTwo;
  await waitUntil(async () => (raidWipeTwo = await raidAt(5)).body.status === 'ready', 'the raid view of the second wipe to be ready');
  assert.match(raidWipeTwo.body.words.headline, /^A wipe after 1:40, with the boss at 20%\.$/);
  const afterRaid = apart();
  assert.equal((await raidAt(1)).body.status, 'ready');
  const refused = await raidAt(99);
  assert.equal(refused.status, 404);
  assert.match(refused.body.message, /isn’t in this report/);
  await waitUntil(async () => (await api(`/${BARRIERS[3]}`)).body.status === 'ready', 'the last quiet night to be read');
  assert.equal(apart(), afterRaid, 'a kept raid view, and a fight that is not in the report, fetch nothing');
  assert.equal(wcl.count('RaidRef'), 2, 'one reference a boss, not a fight: two wipes of one boss and a kill of another asked for two');
  assert.equal(wcl.count('RaidBuffs', (v) => v.fights[0] === 1), 1, 'three players’ buffs to a request');

  const replayAt = fight => api(`/${NIGHT_ONE}/${fight}?replay=1`);
  assert.equal((await replayAt(99)).status, 404);
  assert.equal((await api('/UnknownReport01/1?replay=1')).status, 404);
  assert.equal(wcl.count('Replay'), 0, 'opening summaries and invalid requests never fetch movement');
  assert.equal((await replayAt(1)).status, 202);
  let replay;
  await waitUntil(async () => (replay = await replayAt(1)).body.status === 'ready', 'queued replay pages');
  assert.deepEqual(replay.body.replay.tracks.find(t=>t.id===DEV).life, [[50000,false],[61000,true]]);
  assert.deepEqual(replay.body.replay.tracks.find(t=>t.id===FEN).points[0], [0,-390,-720,80]);
  assert.equal((await replayAt(1)).status, 200);
  assert.equal(wcl.count('Replay'), 2, 'one read per page and no refetch');

  // 5. With 950 points spent, a kept comparison is still served and a new one waits with a reset time.
  wcl.state.spent = 950;
  assert.equal((await comparison(NIGHT_ONE, ANA)).body.status, 'ready', 'a kept comparison is served');
  let blocked;
  await waitUntil(async () => ((blocked = await comparison(NIGHT_TWO, BO)).body.why === 'budget'), 'the new comparison to wait on the budget');
  assert.equal(blocked.status, 202);
  assert.ok(blocked.body.resetAt > Date.now(), 'it says when the points reset');
  // No barrier here: the spent budget holds the queue, so a night asked for now would wait behind the group. The state
  // above is the proof: the sheet has been read, and the group's turn is held until the reset.
  assert.equal(wcl.count('Rankings', (v) => v.class === 'Paladin'), 0, 'the group was not fetched while the budget was spent');
  assert.equal((await comparison(NIGHT_ONE, ANA)).body.status, 'ready', 'and the kept one is still served');
  assert.equal(wcl.count('Rankings', (v) => v.class === 'Paladin'), 0, 'still not fetched');

  // 7. A Worker with no client secret says logs are not set up.
  const bareAsk = await get(bare.base, `/api/logs/${GUILD}/${KEY}`);
  assert.equal(bareAsk.status, 503);
  assert.equal(bareAsk.body.status, 'not-set-up');
  const bareWrong = await get(bare.base, `/api/logs/${GUILD}/${OTHER_KEY}`);
  assert.equal(bareWrong.status, 404, 'a wrong key is "doesn’t exist" even where nothing is set up');
  assert.match(bareWrong.body.error, /doesn’t exist/);

  // 8. The page, in Chrome, on a Worker that has read nothing: the guild's nights, a night, a kill, a player, the wait
  // for ten ranked kills, the first finding, one of the ten alone, all ten again, and the bundle on the clipboard.
  wcl.state.spent = null;
  const base = `/logs/${GUILD}/${KEY}`;
  const askShown = (path) => get(shown.base, `/api/logs/${GUILD}/${KEY}${path}`);
  // The nights and the night are read first (over the API), so the page only waits for the comparison.
  await waitUntil(async () => (await askShown('')).body.status === 'ready', 'the shown Worker to read the guild’s nights');
  await waitUntil(async () => (await askShown(`/${NIGHT_ONE}`)).body.status === 'ready', 'the shown Worker to read the night');

  const browser = await chromium.launch({ executablePath: CHROME });
  const errors = [];
  const open = async (context) => {
    const page = await context.newPage();
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(e.message));
    return page;
  };
  const shot = async (page, name) => {
    // Capture the whole page at its origin. After a click the sticky menu can be
    // pinned over scrolled-away text, which the full-page audit still measures.
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 0, `${name}: nothing runs off the screen (${overflow}px)`);
    await page.screenshot({ path: `${SHOTS}${name}.png`, fullPage: true });
    await typeCheck(page, name);
  };
  const firstRow = (page) => page.locator('.logs-main .logs-states li').first(); // before the pull
  const tab = (page,name) => page.locator('.review-nav').getByRole('button',{name,exact:true}).click();
  const openRanked = (page) => page.click('.review-player button');
  const phone = await browser.newContext({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await open(phone);
  await page.goto(`${shown.base}${base}`);
  await page.waitForSelector('.logs-list a');
  assert.equal(await page.locator('.logs-list a').count(), 4 + BARRIERS.length, 'the guild’s nights');
  assert.match(await page.locator('.logs-list a').first().getAttribute('href'), new RegExp(NIGHT_ONE), 'the most recent night first');
  await shot(page, 'logs-01-nights-phone');
  // The night read as a whole: a row a boss, filled in by jobs that give way to anything asked for meanwhile.
  const asked = (op, fight) => wcl.count(op, (v) => v.code === NIGHT_ONE && v.fights?.[0] === fight);
  const firstReads = { taken: asked('RaidTaken', 2), buffs: asked('RaidBuffs', 2) };
  await page.click(`a[href*="${NIGHT_ONE}"]`);
  await page.waitForSelector('.night-boss:has-text("2 wipes")');
  assert.deepEqual(
    await page.locator('.night-boss a.logs-row').evaluateAll((links) => links.map((a) => a.getAttribute('href').split('/').pop())),
    ['1?replay=1', '5?replay=1', '3?replay=1', '4?replay=1'],
    'a row a boss, opening its kill, or the last of its wipes',
  );
  await waitUntil(async () => (await askShown(`/${NIGHT_ONE}?review=1`)).body.refreshing === false, 'the whole night to be read');
  await page.waitForSelector('.night-boss:has-text("One death, at 0:50 to Chain Lightning.")');
  await page.getByText(/fights read/).waitFor({ state: 'detached' });
  await shot(page, 'logs-night-phone');
  await page.getByRole('button', { name: 'copy a summary for Discord' }).click();
  await page.getByRole('button', { name: 'copied' }).waitFor();
  assert.doesNotMatch(await page.evaluate(() => navigator.clipboard.readText()), /Hollowmere|Stonemere|Brightwell|Ashgrove/, 'the words for Discord name nobody');
  assert.deepEqual([asked('RaidTaken', 2) - firstReads.taken, asked('RaidBuffs', 2) - firstReads.buffs], [1, 0], 'a wipe is read without the players’ buffs');
  let whole;
  await waitUntil(async () => (whole = await askShown(`/${NIGHT_ONE}/2`)).body.status === 'ready', 'the wipe’s own raid view');
  assert.ok(whole.body.prep.length, 'and asking for the wipe itself reads them');
  assert.deepEqual([asked('RaidTaken', 2) - firstReads.taken, asked('RaidBuffs', 2) - firstReads.buffs], [1, 1], 'from where the short read stopped');
  const settled = wcl.requests.length;
  assert.equal((await askShown(`/${NIGHT_ONE}?review=1`)).body.refreshing, false);
  assert.equal(wcl.requests.length, settled, 'a night that is read asks for nothing more');
  assert.equal((await askShown(`/${NIGHT_ONE}?raider=99`)).status, 404);
  await page.getByRole('link', { name: 'Dev Hollowmere' }).click();
  await page.getByText('Died at 0:50 to Chain Lightning.').waitFor();
  await shot(page, 'logs-raider-phone');
  await page.goBack();
  await page.locator('.night-mine').getByText('Dev Hollowmere').waitFor();
  await page.click('.logs-list a:has-text("Test Boss")');
  assert.match(page.url(), /\/1\?replay=1$/, 'the fight opens its replay before choosing a player');
  await page.locator('.replay-field').waitFor();
  await page.waitForSelector('.logs-list a:has-text("Ana Brightwell")');
  const listed = await page.locator('.logs-list li').allInnerTexts();
  assert.deepEqual(listed.map((t) => t.split('\n')[0]), ['Ana Brightwell', 'Dev Hollowmere', 'Fen Ashgrove'], 'who was in the kill, in the report’s order');
  assert.ok(!/\d/.test(listed.join(' ')), 'the list of players has no numbers');
  await page.getByRole('button', { name: 'pause', exact: true }).click();
  await shot(page, 'logs-02-kill-phone');
  await page.getByRole('button',{name:'Ana Brightwell', exact:true}).click();
  await page.getByRole('link',{name:'open comparison'}).click();
  await page.waitForURL(`**/${NIGHT_ONE}/1/${ANA}`);
  await page.waitForSelector('.logs-wait'); // fetching ten ranked kills to compare with
  await page.waitForSelector('.review-score');
  assert.equal(await page.locator('.logs-advice details[open]').count(),0);
  await shot(page,'logs-summary-phone');
  const beforeNight = wcl.count('Rankings');
  await page.getByRole('button', { name: 'review this night' }).click();
  await page.locator('.practice-kill').nth(1).waitFor();
  assert.match(await page.locator('.night-practice').innerText(), /Next Boss/);
  assert.doesNotMatch(await page.locator('.night-practice').innerText(), /Last Boss|Other Boss/);
  assert.equal(wcl.count('Rankings'), beforeNight);
  await page.getByRole('button', { name: 'load ranked comparisons for 1 more kill' }).click();
  await page.locator('.practice-kill').nth(1).getByText(/Pyroblast/).waitFor();
  assert.equal(wcl.count('Rankings'), beforeNight + 1);
  assert.match(await page.locator('.night-practice').innerText(), /Repeated as Fire/);
  await shot(page, 'logs-practice-phone');
  assert.match(await page.locator('.logs-main').innerText(),/Greater Arcane Elixir covered 20%/);
  await page.locator('.review-tasks button').first().click();
  assert.match(page.url(),/#consumables$/);
  await firstRow(page).waitFor();
  const elixir = await firstRow(page).innerText();
  assert.ok(elixir.includes('Greater Arcane Elixir') && elixir.includes('Last seen at 0:40 with 2:40 left.') && elixir.includes('all 10 had it'), 'the first row before the pull is the elixir');
  assert.match(await page.locator('.logs-prep').innerText(), /Well Fed[\s\S]*full fight/);
  await shot(page, 'logs-consumables-phone');
  await page.getByRole('button', { name: 'see timeline →' }).click();
  await page.locator('.logs-events select').first().waitFor();
  assert.ok(await page.locator('select').evaluateAll(nodes => nodes.some(n => n.value === 'Greater Arcane Elixir')));
  await page.goBack();
  await page.getByRole('button', { name: 'coverage gaps · 1' }).click();
  assert.match(await page.locator('.logs-prep').innerText(), /Greater Arcane Elixir/);
  assert.doesNotMatch(await page.locator('.logs-prep').innerText(), /Well Fed/);
  await page.goBack();
  await firstRow(page).waitFor();
  await openRanked(page);
  await page.click('.logs-verdict summary:has-text("compare damage per second")');
  assert.equal(await page.locator('.logs-headline').innerText(), '128 damage a second; the 10 top-ranked kills’ median was 170.');
  assert.equal(wcl.count('GearRankings'),0);
  await tab(page,'Gear');
  await page.waitForSelector('.gear-group');
  assert.match(await page.locator('.logs-gear').innerText(), /100\/200 · 50%/);
  assert.match(await page.locator('.logs-gear').innerText(), /Critical \+2%/);
  await page.getByRole('button',{name:'Trinket combinations',exact:true}).click();
  assert.match(page.url(),/#gear\/pairs$/);
  await page.reload();
  const pairs = page.locator('.gear-group').filter({ hasText: 'Trinket combinations' });
  assert.match(await pairs.innerText(), /Amber \+ Ruby\s+200\/200 · 100%/);
  assert.match(await pairs.innerText(), /Amber \+ Pearl · Ana\s+0\/200 · 0%/);
  await shot(page, 'logs-gear-phone');

  assert.equal(wcl.count('Targets'), 0);
  await tab(page,'Raid');
  await page.getByRole('button', { name: /From Totemic Resurgence/ }).click();
  assert.equal(
    wcl.count('Targets', (v) => v.start2 === FIGHT_START + 120000 && v.end1 === v.start2),
    1,
  );
  assert.match(await page.locator('.logs-targets').innerText(), /Ana 50% · raid 25%/);
  await shot(page, 'logs-phases-phone');
  await tab(page,'Overview');
  await page.locator('.review-chart button').filter({hasText:'Pyroblast'}).click();
  const review = page.getByRole('region', { name: 'Class review' });
  await review.waitFor();
  assert.match(await review.locator('details[open]').innerText(), /Pyroblast[\s\S]*damage per hit/);
  await shot(page, 'logs-coaching-phone');
  const source = page.locator('.logs-main .logs-advice').filter({hasText:'Pyroblast'}).first();
  assert.match(await source.innerText(), /Pyroblast/);
  await source.locator('summary').click();
  assert.match(await source.locator('table').innerText(), /damage\/sec/);
  assert.match(await source.locator('table').innerText(), /damage per hit/);
  await page.getByRole('searchbox').fill('Well Fed');
  assert.equal(await review.count(), 0);
  await page.locator('.review-skills table').getByText('Well Fed').waitFor();
  assert.equal(await page.locator('.review-skills select').count(), 0);
  await page.getByRole('searchbox').fill('fireb');
  assert.equal(await page.locator('.review-skills select').inputValue(),'Fireball');
  await page.click('button:has-text("see Fireball on the timeline")');
  assert.equal(await page.locator('.logs-filters select').first().inputValue(),'Fireball');
  await page.locator('.logs-filters select').last().selectOption('Greater Arcane Elixir');
  const timeline = await page.locator('.logs-events').innerText();
  assert.match(timeline, /2 Fireball · 100% buff uptime/);
  assert.match(timeline, /6 yd moved · lowest sampled mana 45%/);
  assert.match(timeline, /Cast at 0:01, 0:07/);
  await tab(page,'Raid');
  await page.getByRole('button',{name:'Deaths',exact:true}).click();
  await page.click('button:has-text("see the first death on the timeline")');
  assert.equal(await page.locator('.logs-chart button').nth(1).getAttribute('aria-pressed'),'true');
  assert.match(await page.locator('.logs-events').innerText(), /Dev Hollowmere died/);
  await shot(page, 'logs-evidence-phone');
  await page.goBack();
  await page.getByRole('button',{name:'Windfury',exact:true}).click();
  await page.click('.logs-proof summary');
  assert.match(await page.locator('.logs-wind').innerText(), /0:30–1:00 had 3 melee events/);
  assert.match(await page.locator('.logs-wind').innerText(), /1:30/);
  assert.match(await page.locator('.logs-wind').innerText(), /−0:15/);
  await page.click('.logs-peers summary');
  await page.click('.logs-wind button:has-text("Dev Hollowmere")');
  assert.match(await page.locator('.logs-wind table').last().innerText(), /0 \/ 1/);
  await shot(page, 'logs-review-phone');
  await page.click('.logs-wind button:has-text("show all other raiders")');
  assert.equal(await page.locator('.logs-wait').count(), 0, 'the cue goes when the answer comes');
  assert.match(await page.locator('.logs-roster .encounter-trigger').innerText(), /^Ana Brightwell, Fire Mage$/, 'the player’s name is shown');
  await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }));
  const menu = page.locator('.review-nav');
  assert.equal((await menu.boundingBox()).y, 0, 'the review menu stays in reach while scrolling');
  await tab(page, 'Rotation');
  await page.locator('.review-search').waitFor();
  assert.match(await page.locator('.rot-summary').innerText(), /WoWSims Forever/);
  await page.waitForFunction(() => {
    const search = document.querySelector('.review-search').getBoundingClientRect();
    return search.top >= document.querySelector('.review-nav').getBoundingClientRect().bottom && search.bottom <= innerHeight;
  });
  await page.click('button:has-text("only in this fight")');

  await openRanked(page);
  await shot(page, 'logs-03-comparison-phone');
  const link = await page.locator('.logs-ranked a').first().getAttribute('href');
  assert.match(link, /^https:\/\/forever\.warcraftlogs\.com\/reports\/RankReport\d{6}#fight=1$/, 'each ranked player links to their report');
  assert.equal(await page.locator('.logs-ranked').count(), 10);

  await page.click('button:has-text("compare the closest kill by duration")');
  await page.waitForURL(/\?pick=0#compare$/);
  await page.click('button:has-text("compare all 10")');
  await page.waitForSelector('button:has-text("compare the closest kill by duration")');
  await page.click('.logs-ranked:nth-child(2) button');
  await page.waitForSelector('.logs-ranked button[aria-pressed=true]');
  assert.match(page.url(), /\?pick=1#compare$/);
  assert.equal(await page.locator('.logs-ranked button[aria-pressed="true"]').count(), 1);
  await page.click('button:has-text("compare all 10")');
  await page.waitForSelector('button:has-text("compare the closest kill by duration")');
  await tab(page,'Consumables');
  assert.ok((await firstRow(page).innerText()).includes('all 10 had it'), 'all ten again');
  await page.click('button:has-text("copy for chat")');
  await page.waitForSelector('[role=status]:has-text("copied")');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(copied, /First death at 0:50/);
  assert.equal(copied.split('\n')[0], 'Ana Brightwell, Fire Mage (dps) on Test Boss, compared with 10 top-ranked players by damage per second.');
  await page.goBack();
  await page.waitForSelector('.logs-ranked');
  await page.goBack();
  await page.waitForSelector('.logs-ranked button[aria-pressed=true]');
  await tab(page,'Consumables');
  await page.waitForFunction(() => document.body.innerText.includes('Rival · full fight'));

  const encounters = page.getByRole('button', { name: 'Test Boss, change encounter' });
  const encounterMenu = page.getByRole('group', { name: 'Encounters', exact: true });
  await encounters.click();
  assert.equal(await encounterMenu.getByRole('button').count(), 3);
  assert.match(await encounterMenu.locator('[aria-current]').innerText(), /Test Boss/);
  assert.match(await encounterMenu.innerText(), /open replay/);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  assert.match(await page.locator(':focus').innerText(), /Next Boss/);
  await page.keyboard.press('Escape');
  assert.equal(await encounterMenu.isVisible(), false);
  assert.ok(await encounters.evaluate(el => el === document.activeElement));
  await encounters.click();
  await encounterMenu.getByRole('button', { name: /Next Boss/ }).click();
  await page.waitForURL(`**/${NIGHT_ONE}/3/${ANA}#consumables`);
  await page.getByRole('heading', { name: /Next Boss/ }).waitFor();
  await page.goBack();
  await firstRow(page).waitFor();
  assert.match(page.url(), /\?pick=1#consumables$/);
  await encounters.click();
  await encounterMenu.getByRole('button', { name: /Last Boss/ }).click();
  await page.locator('.logs-list a:has-text("Dev Hollowmere")').waitFor();
  assert.match(page.url(), /\/4\?replay=1$/);

  await page.getByRole('button', { name: /change raid date/ }).click();
  await page.getByRole('group', { name: 'Raid dates' }).getByRole('button').nth(1).click();
  assert.ok(page.url().endsWith('?night=' + NIGHT_TWO));

  const healPath = `/${NIGHT_TWO}/1/${BO}`;
  let reviewed;
  await waitUntil(async () => (reviewed = (await askShown(healPath)).body).status === 'ready', 'holy paladin review');
  const healerReview = reviewed.evidence.healing;
  assert.deepEqual(healerReview.windows.map(w => [w.own, w.others, w.low?.percent]), [[0,0,35], [0,1700,undefined], [1100,0,undefined]]);
  assert.match(healerReview.windows[0].response, /Fire Totem/);
  assert.match(reviewed.words.bundle, /Holy Shock · 8 at rank 3, 1 at rank 4/);
  await page.goto(shown.base + base + healPath);
  await page.getByText(/No effective healing was recorded/).waitFor();
  await shot(page, 'logs-healing-phone');
  await page.getByRole('button', { name: /review on timeline/ }).click();
  await page.waitForURL('**#timeline');

  // Press order, on a phone: the casts view opened cold from its own address. Until now (the windows view and every
  // jump to it) nothing asked for the ranked kills' casts.
  assert.equal(castReads(), castsAfter, 'the windows view reads no casts');
  const lanes = await open(phone);
  await lanes.goto(`${shown.base}${base}/${NIGHT_ONE}/1/${ANA}#timeline/casts`);
  await lanes.waitForSelector('.logs-lane-scroll svg');
  assert.ok(castReads() > castsAfter, 'the casts view asks for them');
  assert.match(await lanes.locator('.logs-casts').innerText(), /shown where it finished/);
  assert.match(await lanes.locator('.logs-lane-names').innerText(), /Fireball/);
  assert.ok((await lanes.locator('.logs-tick.you').first().getAttribute('d')).startsWith('M'), 'the player’s casts are drawn');
  assert.ok(await lanes.locator('.logs-lane-scroll').evaluate((el) => el.scrollWidth > el.clientWidth), 'on a phone even the whole fight scrolls inside its own box (1.5 px a second at least)');
  assert.ok(await lanes.locator('.logs-lane-wrap.more-right').count(), 'and a fade shows that there is more to the right');
  assert.equal(await lanes.locator('.logs-death.raid').count(), 1, 'only the raid’s first death is drawn');
  assert.doesNotMatch(await lanes.locator('.logs-casts').innerText(), /dashed line/, 'and no line explains the drawing');
  assert.equal(await lanes.locator('.logs-found').first().innerText(), 'Fireball came round every 20.0 s; ranked kills, every 8.0 s.');
  const stepped = await lanes.locator('.logs-stepper-name strong').innerText();
  await lanes.getByRole('button', { name: 'next', exact: true }).click();
  assert.notEqual(await lanes.locator('.logs-stepper-name strong').innerText(), stepped, 'the stepper moves to the next member');
  await shot(lanes, 'logs-05-casts-phone');
  await lanes.click('button:has-text("copy for chat")');
  await lanes.waitForSelector('[role=status]:has-text("copied")');
  assert.match(await lanes.evaluate(() => navigator.clipboard.readText()), /Cast order · casts are shown where they finished[\s\S]*Cadence · ability[\s\S]*Fireball came round every 20\.0 s/, 'copy for chat carries the casts tables once fetched');
  await lanes.getByRole('radio', { name: 'windows', exact: true }).click();
  await lanes.waitForSelector('.logs-chart');
  await lanes.close();

  // A comparison's address opened cold, at desktop size.
  const desk = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const wide = await open(desk);
  await wide.goto(`${shown.base}${base}/${NIGHT_ONE}/1/${ANA}`);
  await wide.waitForSelector('.review-score');
  await wide.getByRole('button', { name: 'Test Boss, change encounter' }).click();
  await wide.getByRole('group', { name: 'Encounters', exact: true }).waitFor();
  await wide.locator('.topbar').click({ position: { x: 5, y: 5 } });
  assert.equal(await wide.getByRole('group', { name: 'Encounters', exact: true }).isVisible(), false);
  await shot(wide,'logs-summary-desk');
  await tab(wide,'Consumables');
  await firstRow(wide).waitFor();
  assert.ok((await firstRow(wide).innerText()).includes('Greater Arcane Elixir'), 'a comparison opened cold');
  await shot(wide, 'logs-consumables-desk');
  await tab(wide,'Gear');
  await wide.waitForSelector('.gear-group');
  assert.equal(wcl.count('GearRankings'),2);
  assert.equal(wcl.count('GearRankings', v => v.spec !== 'Fire'), 0);
  assert.equal(wcl.count('GearSummary'),1);
  await tab(wide,'Raid');
  await wide.waitForSelector('.logs-phases');
  assert.equal(wcl.count('Targets'), 1);
  await shot(wide, 'logs-03-comparison-desk');
  await tab(wide,'Rotation');
  await shot(wide, 'logs-coaching-desk');
  await wide.click('button:has-text("only in this fight")');


  await shot(wide, 'logs-04-comparison-open-desk');
  await tab(wide, 'Timeline');
  await wide.getByRole('radio', { name: 'casts', exact: true }).click();
  await wide.waitForSelector('.logs-lane-scroll svg');
  assert.match(wide.url(), /#timeline\/casts$/);
  assert.equal(await wide.locator('.logs-found').count(), 1, 'one finding: the rhythm');
  assert.ok(await wide.locator('.logs-lane-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth), 'on a desktop the whole fight fits its box');
  await shot(wide, 'logs-05-casts-whole-desk');
  await wide.getByRole('radio', { name: 'close up', exact: true }).click();
  assert.ok(await wide.locator('.logs-lane-scroll').evaluate((el) => el.scrollWidth > el.clientWidth), 'close up scrolls');
  assert.ok(await wide.locator('.logs-lane-wrap.more-right').count(), 'with a fade at the edge that has more');
  await shot(wide, 'logs-05-casts-desk');
  // The raid's view, opened cold at phone and desktop size.
  const raidUrl = `${shown.base}${base}/${NIGHT_ONE}/1`;
  await page.goto(raidUrl);
  await page.waitForSelector('.raid-standing');
  assert.equal(await page.locator('.logs-headline').innerText(), 'Killed in 3:20, faster than 27% of 3,788 logged kills.');
  assert.match(await page.locator('.logs-findings').innerText(), /Chain Lightning did 12,000 damage a minute; median 4,500 on 3 of the fastest kills\./, 'a mechanic that cost much more than on the reference kills is raised');
  assert.match(await page.locator('#deaths').innerText(), /0:50\s+Dev Hollowmere · to Chain Lightning/);
  assert.match(await page.locator('#deaths a').first().getAttribute('href'), new RegExp(`/${NIGHT_ONE}/1/${DEV}$`), 'a name links to that player’s comparison');
  assert.match(await page.locator('#mechanics').innerText(), /Chain Lightning[\s\S]*positioning/);
  assert.equal(await page.locator('.raid-chart svg').count(), 1);
  await shot(page, 'logs-raid-phone');
  await wide.goto(raidUrl);
  await wide.waitForSelector('.raid-standing');
  await shot(wide, 'logs-raid-desk');
  for (const device of [page, wide]) {
    await device.getByRole('link', { name: 'replay', exact:true }).click();
    const at = () => device.locator('.replay-seek input').evaluate((el) => Number(el.value));
    const pause = () => device.getByRole('button', { name: 'pause', exact: true }).click();
    const marker = (name) => device.getByRole('button', { name, exact: true });
    const names = () => device.locator('.replay-name').evaluateAll((els) => els.filter((el) => getComputedStyle(el).visibility === 'visible').map((el) => el.textContent));
    await marker('Ana Brightwell').waitFor();
    await pause();
    assert.deepEqual(await device.locator('.replay-moments li').allInnerTexts().then((all) => all.map((t) => t.replace(/\s+/g, ' '))),
      ['0:13 Fen Ashgrove seen at 8% after Chain Lightning', '0:50 Dev Hollowmere died']);
    await device.getByRole('button', { name: /Fen Ashgrove seen at 8%/ }).click();
    await waitUntil(async () => (await names()).includes('Fen Ashgrove'), 'a name for low health');
    await pause();
    const heard = await at();
    assert.ok(heard > 12_500 && heard < 18_000, 'a moment plays from six seconds before it');
    assert.match(await device.locator('.replay-caption .on').innerText(), /^Chain Lightning Bounces to five players/);
    await device.getByRole('button', { name: 'next moment' }).click();
    await waitUntil(async () => (await names()).includes('Dev Hollowmere'), 'a name for who is dying');
    await pause();
    assert.ok((await at()) >= 50_000);
    assert.ok(await device.getByRole('button', { name: 'next moment' }).isDisabled());
    await marker('Dev Hollowmere').focus();
    await device.keyboard.press('Enter');
    const followed = device.locator('.replay-follow');
    assert.match(await followed.innerText(), /Dev Hollowmere[\s\S]*died at 0:50/);
    assert.ok((await followed.getByRole('link', { name: 'open comparison' }).getAttribute('href')).endsWith('/1/' + DEV));
    await device.getByText('−10s', { exact: true }).click();
    assert.doesNotMatch(await followed.innerText(), /died/, 'going back while following');
    assert.deepEqual(await names(), ['Dev Hollowmere']);
    await shot(device, device === page ? 'logs-replay-phone' : 'logs-replay-desk');
    await marker('Dev Hollowmere').click();
    await followed.getByText('Tap a marker').waitFor();
    assert.deepEqual(await names(), []);
    const stopped = await at();
    await device.getByRole('button', { name: 'play', exact: true }).click();
    await waitUntil(async () => (await at()) > stopped + 300, 'playing on');
  }
  // A wipe-sized pull made from the same answer: 27 players on one spot or near it, fifteen dying together, one never seen.
  const crowd = (url) => url.searchParams.get('replay') === '1' && url.pathname.startsWith('/api/logs/');
  for (const [device, width] of [[page, 320], [page, 390], [wide, 0]]) {
    await device.route(crowd, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      const like = body.players[0];
      body.players = Array.from({ length: 27 }, (_, i) => ({ ...like, id: 1000 + i, name: `Longname Raider${String.fromCharCode(65 + i)}`, class: ['Mage', 'Priest', 'Druid', 'Shaman'][i % 4] }));
      const boss = body.replay.tracks.find((t) => t.id === 300);
      body.replay.tracks = [boss, ...body.players.map((p, i) => ({
        id: p.id, power: [], life: i < 15 ? [[60_000 + i * 100, false]] : [],
        points: i === 26 ? [] : Array.from({ length: 95 }, (_, n) => [n * 1000, boss.points[0][1] + (i % 9) * 45 - 180, boss.points[0][2] + Math.floor(i / 9) * 14 + n, i === 20 && n === 30 ? 9 : 90]),
      }))];
      await route.fulfill({ response, json: body });
    });
    const before = device.viewportSize();
    if (width) await device.setViewportSize({ width, height: 740 });
    await device.goto(`${raidUrl}?replay=1&t=61.6&who=1016`);
    await device.getByRole('button', { name: 'pause', exact: true }).click();
    assert.match(await device.locator('.replay-moments').innerText(), /15 died/);
    assert.match(await device.locator('.replay-call').innerText(), /15 died/);
    const boxes = await device.locator('.replay-field').evaluate((field) => {
      const box = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, name: el.textContent }; };
      return [box(field), ...[...field.querySelectorAll('.replay-name')].filter((el) => getComputedStyle(el).visibility === 'visible').map(box)];
    });
    const [inside, ...shown] = boxes;
    assert.ok(shown.some((n) => n.name === 'Longname RaiderQ'), 'who the address follows is named');
    assert.ok(shown.length > 1);
    for (const [i, n] of shown.entries()) {
      assert.ok(n.l >= inside.l && n.r <= inside.r && n.t >= inside.t && n.b <= inside.b, `${n.name} stays in the field`);
      for (const o of shown.slice(i + 1)) assert.ok(n.r <= o.l || o.r <= n.l || n.b <= o.t || o.b <= n.t, `${n.name} and ${o.name} don’t overlap`);
    }
    const tall = () => device.locator('.replay-stage').evaluate((el) => el.offsetHeight);
    const height = await tall();
    await shot(device, `logs-replay-crowd-${width || 'desk'}`);
    await device.getByRole('button', { name: 'follow Longname Raider[', exact: true }).click();
    await device.getByText('no positions in this pull').waitFor();
    assert.equal(await tall(), height, 'following someone moves nothing');
    await device.goto(`${raidUrl}?replay=1&t=9999&who=77`);
    await device.getByRole('button', { name: 'pause', exact: true }).click();
    assert.ok(await device.locator('.replay-seek input').evaluate((el) => Number(el.value) < 20_000), 'a time past the end is ignored');
    await device.getByText('Tap a marker').waitFor();
    await device.unroute(crowd);
    if (width) await device.setViewportSize(before);
  }
  await page.goto(shown.base + base + '?night=' + NIGHT_ONE + '&kill=1');
  await page.locator('.replay-field').waitFor();
  const views = page.getByRole('navigation', {name:'Fight views'});
  await views.getByText('all players').click();
  await page.locator('.logs-list a:has-text("Ana Brightwell")').click();
  await views.getByText('raid view').click();
  await page.locator('.raid-standing').waitFor();
  await page.goto(raidUrl.slice(0,-1)+'2?replay=1');
  await page.getByRole('button', { name: 'pause', exact: true }).click();
  await page.getByRole('button', {name:'Ana Brightwell', exact:true}).click();
  await page.getByText('stop following').waitFor();
  assert.equal(await page.locator('.replay-follow a, .replay-players a').count(),0,'wipes do not link to comparisons');
  await page.getByRole('link',{name:/pull 2/}).click();
  await page.getByText('This pull has no recorded player positions.').waitFor();
  await page.goto(raidUrl.slice(0,-1)+'3?replay=1');
  await page.getByText('This pull spans multiple maps and can’t be replayed.').waitFor();
  assert.equal(await page.locator('.replay-field').count(), 0);
  await wide.goto(`${shown.base}${base}/${NIGHT_ONE}/1/${ANA}?pick=1#consumables`);
  await wide.getByRole('button', { name: /Ana Brightwell.*change character/ }).click();
  await wide.getByRole('group', { name: 'Characters', exact: true }).getByRole('button', { name: /Dev Hollowmere/ }).click();
  assert.ok(wide.url().endsWith(`/${NIGHT_ONE}/1/${DEV}#consumables`));
  await wide.getByRole('link', { name: 'all nights' }).click();
  await wide.locator('.logs-list a').first().waitFor();
  assert.ok(wide.url().endsWith(base));
  await shot(wide, 'logs-nights-desk');
  await wide.click(`a[href*="${NIGHT_ONE}"]`);
  await wide.waitForSelector('.night-raiders a');
  await shot(wide, 'logs-night-desk');
  await wide.goBack();
  await wide.click(`a[href*="${MIXED}"]`);
  await wide.locator('.logs-sub').filter({ hasText: 'Onyxia · Hyjal Summit' }).waitFor();
  assert.match(await wide.getByRole('link', { name: /^Onyxia/ }).first().getAttribute('href'), /\/2\?replay=1$/);
  await wide.locator('.logs-list a:has-text("Bandalar")').waitFor();
  // A raider's own last kill of the boss, read only when asked for.
  const sheets = wcl.count('Sheet', (v) => v.code === OLDER);
  await page.goto(`${shown.base}${base}?night=${NIGHT_TWO}&raider=${BO}`);
  await page.getByRole('button', { name: 'what changed' }).waitFor();
  assert.equal(wcl.count('Sheet', (v) => v.code === OLDER), sheets);
  await page.getByRole('button', { name: 'what changed' }).click();
  await page.locator('.night-changes tr:has-text("Greater Arcane Elixir")').waitFor();
  assert.deepEqual(await page.locator('.night-changes tr:has-text("Greater Arcane Elixir") td').allInnerTexts(), ['not seen', 'on']);
  assert.equal(wcl.count('Sheet', (v) => v.code === OLDER), sheets + 1);
  await shot(page, 'logs-since-phone');
  await wide.goto(shown.base + base + healPath);
  await wide.getByText(/No effective healing was recorded/).waitFor();
  await wide.getByText('more damage windows').click();
  await shot(wide, 'logs-healing-desk');
  assert.deepEqual(errors, [], 'no errors in the browser');
  await browser.close();
  typeReport('logs');

  console.log(`ok: ${wcl.requests.length} stand-in requests`);
} catch (e) {
  for (const [n, s] of servers.entries()) console.error(`\n--- wrangler dev ${n + 1}, last lines ---\n${s.log.join('\n')}`);
  console.error('stand-in saw:', wcl.requests.map((r) => r.op).join(' '));
  throw e;
} finally {
  wcl.close();
  for (const s of servers) s.stop();
}
process.exit(0);
