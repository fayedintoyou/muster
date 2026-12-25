import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RAID_VERSION } from '../../src/core/logs/raid';
import { LogsObject } from './object';

// Someone who opens a fight nobody has read waits for one Warcraft Logs request after another, one an alarm run. These
// run the real object and its alarm over an in-memory SQLite against a made-up Warcraft Logs, and hold it to rules: how
// many requests, about how many players, within how many points, and a whole view at the end.

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(protected ctx: unknown, protected env: unknown) {}
  },
}));

const NIGHT = 'MadeUpNight00001';
type Fault = '502' | '429' | '400' | '413' | 'drop' | 'refused' | 'empty';
let now = 0;
let spent = 0;
/** One entry a request: how many players' buffs it asked about (0 for any other request). */
let asked: number[] = [];
/** What to do to the next requests about more than `over` players. */
let fault: { how: Fault; times: number; over: number } | undefined;
/** A player whose table Warcraft Logs won't give, beside everyone else's. */
let unreadable: number | undefined;

const tables = { taken: { data: { entries: [] } }, disp: { data: { entries: [] } }, ints: { data: { entries: [] } }, debuffs: { data: { auras: [] } } };

function answer(op: string, v: Record<string, unknown>, none: boolean) {
  if (op === 'RaidRef') {
    const rankings = [1, 2, 3].map((n) => ({ duration: 100_000, deaths: 0, tanks: 2, healers: 4, startTime: 1000, report: { code: `PublicRef000000${n}`, fightID: 1, startTime: 0 } }));
    return { data: { worldData: { encounter: { fightRankings: { rankings } } } } };
  }
  const players = Object.keys(v).filter((k) => /^a\d+$/.test(k));
  const gone = players.filter((k) => none || v[k] === unreadable);
  const report = players.length
    ? Object.fromEntries(players.map((k) => [`b${k.slice(1)}`, gone.includes(k) ? null : { data: { auras: [] } }]))
    : {
        ...tables, deaths: { data: { entries: [] } }, rankings: { data: [] },
        hp: { data: { series: [{ type: 'Boss', data: [[0, 100]] }] } }, casts: { data: [], nextPageTimestamp: null },
        enemies: { data: { entries: [{ type: 'Boss', id: 9, abilities: [] }] } },
      };
  return { data: { reportData: { report } }, ...(gone.length ? { errors: [{ message: 'This table is unavailable.' }] } : {}) };
}

beforeEach(() => {
  now = 1_800_000_000_000;
  spent = 0;
  asked = [];
  fault = undefined;
  unreadable = undefined;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/oauth/token')) return Response.json({ access_token: 't', expires_in: 31_000_000 });
    const { query, variables } = JSON.parse(String(init.body)) as { query: string; variables: Record<string, unknown> };
    const players = Object.keys(variables).filter((k) => /^a\d+$/.test(k)).length;
    asked.push(players);
    const how = fault && players > fault.over && fault.times-- > 0 ? fault.how : undefined;
    if (how === 'drop') throw new TypeError('connection reset');
    if (how === 'refused') return Response.json({ errors: [{ message: 'Query is too complex.' }] });
    if (how && how !== 'empty') return new Response('', { status: Number(how) });
    const body = answer(/query\s+(\w+)/.exec(query)![1]!, variables, how === 'empty');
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
  /** One alarm run, after any retry wait; the points its step needed room for. */
  const run = async (times = 1) => {
    let points = 0;
    for (let i = 0; i < times; i++) {
      const job = head();
      points += job ? costOf(job) : 0;
      now += 33_000;
      await object.alarm();
    }
    return points;
  };
  /** Runs until nothing is queued. */
  const drain = async () => {
    let points = 0;
    for (let i = 0; i < 60 && head(); i++) points += await run();
    return points;
  };
  /** Asserts that the view is ready and that every player's preparation is in it. */
  const whole = async () => {
    const view = await object.raid(1, NIGHT, 1);
    expect(view.status).toBe('ready');
    if (view.status !== 'ready' || !('prep' in view)) return;
    expect(view.prep.map((p) => p.of)).toEqual([size, size, size]);
    expect(view.unavailable.filter((u) => /Preparation|fastest/.test(u))).toEqual([]);
  };
  const save = (key: string, state: unknown) => db.prepare('INSERT INTO group_progress VALUES (?, ?)').run(key, JSON.stringify(state));
  return { open: () => object.raid(1, NIGHT, 1), run, drain, whole, save, queued: () => !!head() };
}

/** The requests about players, by how many each asked about. */
const buffs = () => asked.filter(Boolean);
/** Three reads of our own fight, the rankings, and two for each of three reference kills. */
const OTHERS = 10;

it('asks about ten players at a time on a first view, for a point a player as before', async () => {
  for (const size of [20, 40]) {
    asked = [];
    const r = raid(size);
    await r.open();
    // The fight's tables (2, 6 and 3), a point a player, the rankings (2) and each reference kill's two reads (2 and 3).
    expect(await r.drain()).toBe(2 + 6 + 3 + size + 2 + 3 * 5);
    expect(buffs()).toEqual(Array(size / 10).fill(10));
    expect(asked).toHaveLength(OTHERS + size / 10);
    await r.whole();
    expect(asked).toHaveLength(OTHERS + size / 10);
  }
});

it('asks ten only where there is room for ten', async () => {
  const r = raid(20);
  await r.open();
  await r.run(2);
  spent = 891; // the boss step (3) still fits under 900, and its answer brings this reading
  await r.run(3);
  expect(asked).toEqual([0, 0, 0]);
  spent = 0;
  now += 3_600_000; // the reading stands until its reset
  await r.drain();
  expect(buffs()).toEqual([10, 10]);
});

it('counts a lost ten as spent, so the retry can’t pass the limit', async () => {
  for (const how of ['502', 'drop', '400'] as const) {
    asked = [];
    const r = raid(20);
    await r.open();
    spent = 890; // room for exactly one ten
    await r.run(2);
    spent = 890;
    await r.run();
    fault = { how, times: 1, over: 3 };
    await r.run(5);
    expect(buffs(), how).toEqual([10]);
    spent = 0;
    now += 3_600_000;
    await r.drain();
    expect(buffs(), how).toEqual([10, 3, 3, 3, 3, 3, 3, 2]);
    await r.whole();
  }
});

it('goes on in threes to a whole view when a request for ten fails', async () => {
  for (const how of ['502', 'drop', '400', '413', 'refused', 'empty'] as const) {
    asked = [];
    fault = undefined;
    const r = raid(20);
    await r.open();
    await r.run(4); // three reads of the fight, then the first ten
    fault = { how, times: 1, over: 3 };
    await r.drain();
    expect(buffs(), how).toEqual([10, 10, 3, 3, 3, 1]);
    expect(asked, how).toHaveLength(OTHERS + 6);
    await r.whole();
  }
});

it('still asks ten after a refusal for points', async () => {
  const r = raid(20);
  await r.open();
  await r.run(3);
  fault = { how: '429', times: 1, over: 3 };
  await r.run();
  now += 3_600_000;
  await r.drain();
  expect(buffs()).toEqual([10, 10, 10]);
  await r.whole();
});

it('gives up as before when the small request is refused too', async () => {
  const r = raid(20);
  await r.open();
  fault = { how: 'refused', times: 9, over: 0 };
  await r.drain();
  expect(buffs()).toEqual([10, 3]);
  expect(r.queued()).toBe(false);
});

it('loses only the one player whose table can’t be read out of ten', async () => {
  unreadable = 7;
  const r = raid(20);
  await r.open();
  await r.drain();
  expect(buffs()).toEqual([10, 10]);
  const view = await r.open();
  expect(view.status === 'ready' && 'prep' in view && view.prep[0]!.of).toBe(19);
});

it('finishes a reading the version before left half done', async () => {
  const r = raid(20);
  await r.open();
  // As saved before a deploy: six players' buffs read, three at a time.
  const sheet = { version: RAID_VERSION, seconds: 100, kill: true, bossPercent: 0, roles: { tanks: 0, healers: 0, dps: 20 }, taken: [], totalTaken: 0, deaths: [], handled: [], debuffs: [], ranking: null, health: [[0, 100]], casts: [], prep: Array.from({ length: 6 }, (_, i) => ({ actor: i + 1, name: `Raider${i + 1}`, flask: false, elixir: false, food: false })), prepAsked: 20 };
  r.save(`raid/${NIGHT}/1`, { step: 4, sheet, asked: Array.from({ length: 20 }, (_, i) => ({ actor: i + 1, name: `Raider${i + 1}` })), done: 6 });
  await r.drain();
  expect(buffs()).toEqual([10, 4]);
  await r.whole();
});
