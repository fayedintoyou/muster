import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RAID_VERSION } from '../../src/core/logs/raid';
import { LogsObject } from './object';

// Someone who opens a fight nobody has read waits for one Warcraft Logs request after another, one an alarm run. These
// run the real object and its alarm over an in-memory SQLite against a made-up Warcraft Logs, and count the requests
// and the points each step asks the hour's budget for.

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(protected ctx: unknown, protected env: unknown) {}
  },
}));

const NIGHT = 'MadeUpNight00001';
const PRIVATE = 'PrivateRef000001';
let now = 0;
let spent = 0;
/** The requests made: the query's name and, for players' buffs, how many it asked about. */
let asked: string[] = [];
/** What to do to the next requests of one name. */
let fault: { op: string; times: number; how: '502' | '429' | 'drop' | 'refused' } | undefined;
/** A player whose table Warcraft Logs won't give, beside everyone else's. */
let unreadable: number | undefined;

const taken = { data: { entries: [{ name: 'Slam', guid: 5, total: 100, hitCount: 2, actorType: 'Boss', targets: [] }] } };
const handled = { disp: { data: { entries: [] } }, ints: { data: { entries: [] } }, debuffs: { data: { auras: [] } } };

function answer(op: string, v: Record<string, unknown>) {
  if (op === 'RaidRef') {
    const rankings = [PRIVATE, 'PublicRef0000001', 'PublicRef0000002', 'PublicRef0000003', 'PublicRef0000004'].map((code) => ({
      duration: 100_000, deaths: 0, tanks: 2, healers: 4, startTime: 1000, report: { code, fightID: 1, startTime: 0 },
    }));
    return { data: { worldData: { encounter: { fightRankings: { rankings } } } } };
  }
  const report =
    op === 'RaidTaken' ? { taken, deaths: { data: { entries: [] } } }
    : op === 'RaidHandled' ? { ...handled, rankings: { data: [] } }
    : op === 'RaidRefKill' ? (v.code === PRIVATE ? null : { taken, ...handled })
    : op === 'RaidBoss' ? { hp: { data: { series: [{ type: 'Boss', data: [[0, 100]] }] } }, casts: { data: [], nextPageTimestamp: null }, enemies: { data: { entries: [{ type: 'Boss', id: 9, abilities: [] }] } } }
    : Object.fromEntries(Object.keys(v).filter((k) => /^a\d+$/.test(k)).map((k) => [`b${k.slice(1)}`, v[k] === unreadable ? null : { data: { auras: [] } }]));
  const failed = report === null || (op === 'RaidBuffs' && unreadable !== undefined && Object.values(v).includes(unreadable));
  return { data: { reportData: { report } }, ...(failed ? { errors: [{ message: 'This report is private.' }] } : {}) };
}

beforeEach(() => {
  now = 1_800_000_000_000;
  spent = 0;
  asked = [];
  fault = undefined;
  unreadable = undefined;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/oauth/token')) return Response.json({ access_token: 't', expires_in: 31_000_000 });
    const { query, variables } = JSON.parse(String(init.body)) as { query: string; variables: Record<string, unknown> };
    const op = /query\s+(\w+)/.exec(query)![1]!;
    const players = Object.keys(variables).filter((k) => /^a\d+$/.test(k)).length;
    asked.push(players ? `${op} ${players}` : op);
    if (fault && fault.op === op && fault.times-- > 0) {
      if (fault.how === 'drop') throw new TypeError('connection reset');
      if (fault.how === 'refused') return Response.json({ errors: [{ message: 'Query is too complex.' }] });
      return new Response('', { status: Number(fault.how) });
    }
    const body = answer(op, variables);
    return Response.json({ ...body, data: { ...body.data, rateLimitData: { limitPerHour: 1000, pointsSpentThisHour: spent, pointsResetIn: 3000 } } });
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The object with one kept night whose first fight had `size` players. */
function raid(size: number) {
  const db = new DatabaseSync(':memory:');
  const sql = {
    exec(query: string, ...args: SQLInputValue[]) {
      if (!args.length && query.trim().replace(/;$/, '').includes(';')) {
        db.exec(query);
        return { toArray: () => [] };
      }
      const statement = db.prepare(query);
      const found = statement.columns().length ? statement.all(...args) : (statement.run(...args), []);
      return { toArray: () => found };
    },
  };
  const storage = { sql, getAlarm: async () => null, setAlarm: async () => {}, deleteAlarm: async () => {}, transactionSync: (work: () => void) => work() };
  const env = { WCL_CLIENT_ID: 'id', WCL_CLIENT_SECRET: 's', WCL_ORIGIN: 'http://wcl' };
  const object = new LogsObject({ storage } as unknown as DurableObjectState, env as unknown as Env);
  const players = Array.from({ length: size }, (_, i) => ({ id: i + 1, name: `Raider${i + 1}`, class: 'Mage', spec: 'Fire', role: 'dps' }));
  const fight = { id: 1, name: 'Made-up Boss', encounterID: 9001, kill: true, start: 0, end: 100_000, bossPercentage: 0, players: players.map((p) => p.id) };
  const night = [NIGHT, 'a night', 0, 1, 1, 'a zone'] as const;
  sql.exec("INSERT INTO settings VALUES ('list_at', ?)", String(now));
  sql.exec('INSERT INTO report_list VALUES (?, 0, ?, ?, ?, ?, ?)', ...night);
  sql.exec('INSERT INTO reports VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)', ...night, JSON.stringify([fight]), JSON.stringify(players), now);

  const costOf = (object as unknown as { costOf(job: unknown): number }).costOf.bind(object);
  const head = () => db.prepare('SELECT * FROM jobs ORDER BY id LIMIT 1').get();
  const view = () => object.raid(1, NIGHT, 1);
  /** One alarm run, after any retry wait; the points its step needed room for. */
  const run = async () => {
    const job = head();
    const points = job ? costOf(job) : 0;
    now += 11 * 60_000 / 20;
    await object.alarm();
    return points;
  };
  /** Runs until nothing is queued. */
  const drain = async () => {
    const points: number[] = [];
    while (head() && points.length < 60) points.push(await run());
    return points;
  };
  const kept = (key: string) => {
    const row = db.prepare('SELECT value FROM kept WHERE key = ?').get(key);
    return row && JSON.parse(String(row.value));
  };
  return { db, view, run, drain, kept, progress: (key: string) => db.prepare('SELECT state FROM group_progress WHERE key = ?').get(key) };
}

const RAID = `raid/${NIGHT}/1`;
const OWN = ['RaidTaken', 'RaidHandled', 'RaidBoss'];
// The private report is the first of the fastest kills: asked, skipped, and three more read.
const REFERENCE = ['RaidRef', 'RaidRefKill', 'RaidRefKill', 'RaidRefKill', 'RaidRefKill'];
const sum = (n: number[]) => n.reduce((a, b) => a + b, 0);

it('reads a first raid view in a request for ten players’ buffs and one for each reference kill, for the same points', async () => {
  for (const [size, buffs] of [[20, ['RaidBuffs 10', 'RaidBuffs 10']], [40, Array(4).fill('RaidBuffs 10')]] as const) {
    asked = [];
    const r = raid(size);
    await r.view();
    const points = await r.drain();
    expect(asked).toEqual([...OWN, ...buffs, ...REFERENCE]);
    // Tables (2), handled (6), boss (3), a point a player; the rankings (2) and five points a kill asked about.
    expect(sum(points)).toBe(2 + 6 + 3 + size + 2 + 5 * 4);
    expect(r.kept(RAID).prep).toHaveLength(size);
    expect(r.kept('raidref/9001').kills.map((k: { report: string }) => k.report)).toEqual(['PublicRef0000001', 'PublicRef0000002', 'PublicRef0000003']);
    expect((await r.view()).status).toBe('ready');
    expect(asked).toHaveLength(OWN.length + buffs.length + REFERENCE.length);
  }
});

it('checks a whole step’s points before asking, so ten players wait where nine points are left', async () => {
  const r = raid(20);
  await r.view();
  await r.run();
  await r.run();
  spent = 891; // the boss step (3) still fits under 900, and its answer brings this reading
  await r.run();
  await r.run();
  expect(asked).toEqual(OWN);
  r.db.prepare("UPDATE settings SET value = '890' WHERE name = 'rate_spent'").run();
  await r.run();
  expect(asked).toEqual([...OWN, 'RaidBuffs 10']);
});

it('goes on in threes after a full batch gets no answer, asking nothing already read again', async () => {
  for (const how of ['502', 'drop', 'refused'] as const) {
    asked = [];
    const r = raid(20);
    await r.view();
    for (let i = 0; i < 3; i++) await r.run();
    await r.run(); // the first ten
    fault = { op: 'RaidBuffs', times: 1, how };
    await r.drain();
    expect(asked, how).toEqual([...OWN, 'RaidBuffs 10', 'RaidBuffs 10', 'RaidBuffs 3', 'RaidBuffs 3', 'RaidBuffs 3', 'RaidBuffs 1', ...REFERENCE]);
    expect(r.kept(RAID).prep.map((p: { actor: number }) => p.actor), how).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  }
});

it('keeps the full batch when the refusal is for points, and drops the job when the small one is refused too', async () => {
  const points = raid(20);
  await points.view();
  for (let i = 0; i < 3; i++) await points.run();
  fault = { op: 'RaidBuffs', times: 1, how: '429' };
  await points.run();
  now += 3_600_000;
  await points.run();
  expect(asked.slice(3)).toEqual(['RaidBuffs 10', 'RaidBuffs 10']);

  asked = [];
  const refused = raid(20);
  await refused.view();
  fault = { op: 'RaidBuffs', times: 9, how: 'refused' };
  await refused.drain();
  expect(asked).toEqual([...OWN, 'RaidBuffs 10', 'RaidBuffs 3', ...REFERENCE]);
  expect(refused.kept(RAID)).toBeUndefined();
  expect(refused.progress(RAID)).toBeUndefined();
});

it('loses only the one player whose table can’t be read out of ten', async () => {
  unreadable = 7;
  const r = raid(20);
  await r.view();
  await r.drain();
  expect(asked.filter((a) => a.startsWith('RaidBuffs'))).toEqual(['RaidBuffs 10', 'RaidBuffs 10']);
  expect(r.kept(RAID).prep).toHaveLength(19);
  expect(r.kept(RAID).prepAsked).toBe(20);
});

it('asks for one kill again, and only it, when its request fails', async () => {
  const r = raid(20);
  await r.view();
  for (let i = 0; i < 8; i++) await r.run(); // our fight, the rankings, the private kill and one read
  fault = { op: 'RaidRefKill', times: 1, how: '502' };
  await r.drain();
  expect(asked.filter((a) => a === 'RaidRefKill')).toHaveLength(5);
  expect(r.kept('raidref/9001').kills).toHaveLength(3);
});

it('finishes a reading the version before left half done', async () => {
  const r = raid(20);
  await r.view();
  // As saved before a deploy: six players' buffs read in threes; one reference kill half read.
  const sheet = { version: RAID_VERSION, seconds: 100, kill: true, bossPercent: 0, roles: { tanks: 0, healers: 0, dps: 20 }, prep: Array.from({ length: 6 }, (_, i) => ({ actor: i + 1, name: `Raider${i + 1}`, flask: false, elixir: false, food: false })), prepAsked: 20 };
  const players = Array.from({ length: 20 }, (_, i) => ({ actor: i + 1, name: `Raider${i + 1}` }));
  const candidates = ['PublicRef0000001', 'PublicRef0000002', 'PublicRef0000003'].map((code) => ({ guild: '', code, fight: 1, start: 0, seconds: 100 }));
  const save = r.db.prepare('INSERT INTO group_progress VALUES (?, ?)');
  save.run(RAID, JSON.stringify({ step: 4, sheet, asked: players, done: 6 }));
  save.run('raidref/9001', JSON.stringify({ version: RAID_VERSION, rows: [], candidates, cursor: 0, stage: 1, part: { taken: [], totalTaken: 0 }, kills: [] }));
  await r.drain();
  expect(asked).toEqual(['RaidBuffs 10', 'RaidBuffs 4', 'RaidRefKill', 'RaidRefKill', 'RaidRefKill']);
  expect(r.kept(RAID).prep).toHaveLength(20);
  expect(r.kept('raidref/9001').kills.map((k: { totalTaken: number }) => k.totalTaken)).toEqual([100, 100, 100]);
});
