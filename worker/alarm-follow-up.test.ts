// When the alarm comes straight back for cards it had no room for, and when the wait after an error stands. The real
// PollObject, over storage and a Discord that live in memory, with the date held by the test: each run is the alarm the
// last one set. What is counted is runs and calls; the timelines say what was sent, and how soon.
import * as Result from 'effect/Result';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { validateSettings } from '../src/core/validate';
import { sha256 } from './crypto';
import { PollObject } from './poll-object';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
  },
}));

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const ADMIN = 'admin';
const GUILD = '555555555555555555';
const MAIN = '666666666666666666';
const START = Date.parse('2026-12-07T15:00:00Z');

type Failure = number | 'drop' | undefined;
interface Call {
  method: string;
  path: string;
  body: string;
  status: number | 'drop';
  at: number;
}
const discord = {
  fail: (_method: string, _path: string): Failure => undefined,
  /** Run as a call reaches Discord, before it answers: a change that lands while a run waits. */
  during: undefined as undefined | (() => Promise<void>),
  retryAfter: 0.2,
  calls: [] as Call[],
};

let sent = 0;
async function fetched(url: URL, init: RequestInit = {}): Promise<Response> {
  const method = init.method ?? 'GET';
  const path = url.pathname.replace('/api/v10/', '');
  if (method === 'GET') return Response.json({ items: [] });
  const status = discord.fail(method, path) ?? 200;
  discord.calls.push({ method, path, body: typeof init.body === 'string' ? init.body : '', status, at: Date.now() });
  const during = discord.during;
  discord.during = undefined;
  await during?.();
  if (status === 'drop') throw new TypeError('fetch failed');
  if (status === 429) return Response.json({ message: 'You are being rate limited.', retry_after: discord.retryAfter }, { status });
  if (status !== 200) return Response.json({ message: 'Missing Permissions', code: 50013 }, { status });
  return Response.json({ id: method === 'PATCH' ? path.split('/').at(-1) : String(700000000000000000n + BigInt(++sent)) });
}

function storage() {
  const rows = new Map<string, unknown>();
  let alarm: number | null = null;
  return {
    rows,
    kv: {
      get: (key: string) => structuredClone(rows.get(key)),
      put: (key: string, value: unknown) => void rows.set(key, structuredClone(value)),
      delete: (key: string) => rows.delete(key),
      list: ({ prefix = '' } = {}) => [...rows.keys()].filter((k) => k.startsWith(prefix)).sort().map((k) => [k, structuredClone(rows.get(k))]),
    },
    setAlarm: async (at: number) => void (alarm = at),
    deleteAll: async () => rows.clear(),
    peek: () => alarm,
    take: () => void (alarm = null),
  };
}

/** A night an event has, `at` as its start. */
const event = (name: string, at: number, changes: object = {}) => ({ name, at, minutes: 60, size: 20, makeup: { tank: 2, healer: 4 }, team: null, teams: [], note: '', ...changes });

/** A hub with cards: by default 36 of them, more than one run's calls reach. */
async function hub({ events = 30, teams = 6, connect = true } = {}) {
  const store = storage();
  const env = { DISCORD_BOT_TOKEN: 't', DISCORD_ORIGIN: 'http://discord.test', DISCORD_CLIENT_ID: '1234567890' };
  const object = new PollObject({ storage: store, blockConcurrencyWhile: (f: () => unknown) => f() } as never, env as never);
  const made = validateSettings({ title: 'Invented Guild', mode: 'weekly', days: ['w0', 'w1', 'w2', 'w3', 'w4', 'w5', 'w6'], start: 1080, end: 0, slot: 30, tz: 'America/Chicago', roles: ['tank', 'healer', 'dps'], classes: ['warrior', 'priest'], notes: '' });
  if (Result.isFailure(made)) throw new Error(made.failure);
  await object.create('abcd2345', made.success, await sha256(ADMIN));
  const people: { id: string; token: string; discord: string }[] = [];
  for (let i = 0; i < 6; i++) {
    const user = String(100000000000000000n + BigInt(i));
    const joined = await object.join({ name: `Raider${i}`, cls: 'warrior', specs: ['fury'], marks: {}, note: '' }, { id: user, name: `user${i}` });
    if (!joined.ok) throw new Error(joined.error);
    people.push({ id: joined.person.id, token: joined.token, discord: user });
  }
  const teamIds: string[] = [];
  for (let t = 0; t < teams; t++) {
    const saved = await object.saveTeam(ADMIN, undefined, { name: `Team ${t}`, members: [people[t % 6].id], size: 20, makeup: { tank: 2, healer: 4 }, closed: false });
    if (!saved.ok) throw new Error(saved.error);
    teamIds.push(saved.state.teams.at(-1)!.id);
    const locked = await object.lockTeamRaid(ADMIN, teamIds[t], { start: `w${t % 7}/1140`, minutes: 180 });
    if (!locked.ok) throw new Error(locked.error);
  }
  const add = async (input: object) => {
    const saved = await object.saveEvent(ADMIN, undefined, input);
    if (!saved.ok) throw new Error(saved.error);
    return saved.id;
  };
  for (let i = 0; i < events; i++) await add(event(`Event ${i}`, Date.parse('2026-12-09T20:00:00Z') + i * HOUR));

  /** Runs every alarm due in the next `ms`, and leaves the date there. Stops short rather than follow a loop for ever. */
  async function pass(ms: number, most = 100): Promise<number> {
    const end = Date.now() + ms;
    let runs = 0;
    while (store.peek() !== null && store.peek()! <= end && runs < most) {
      vi.setSystemTime(Math.max(Date.now(), store.peek()!));
      store.take();
      await object.alarm();
      runs++;
    }
    vi.setSystemTime(end);
    return runs;
  }
  async function join() {
    const code = await object.botCode(ADMIN, { layout: 'cards' });
    if (!code.ok) throw new Error(code.error);
    const connected = await object.botConnect(code.code.split('-').slice(1).join('-'), { guild: GUILD, guildName: 'G', channel: MAIN, channelName: 'raids', by: '100000000000000000' }, 'https://muster.test');
    if (!connected.ok) throw new Error(connected.error);
    await pass(MINUTE);
  }
  if (connect) await join();
  discord.calls = [];
  let edit = 0;
  /** A change that redraws every card. */
  const change = async () => {
    const saved = await object.save(people[0].id, { token: people[0].token }, { note: `${++edit}` });
    if (!saved.ok) throw new Error(saved.error);
  };
  const cards = () => [...store.rows.keys()].filter((k) => k.startsWith('c:')).length;
  /** The message of an event's card. */
  const message = (id: string) => ([...store.rows].find(([k]) => k.startsWith(`c:${id}/`))![1] as { message: string }).message;
  /** Someone is coming, and asked to be told privately. */
  const coming = async (id: string, ...alerts: string[]) => {
    const night = [...store.rows.keys()].find((k) => k.startsWith(`c:${id}/`))!.split('/')[1];
    const signed = await object.signUp({ admin: ADMIN }, id, night, people[1].id, { status: 'in' });
    if (!signed.ok) throw new Error(signed.error);
    for (const kind of alerts) await object.raiderMenu({ id: people[1].discord, name: 'user1' }, GUILD, `alerts:${kind}:on`);
    await pass(MINUTE);
  };
  return { object, store, teamIds, add, pass, join, change, cards, message, coming };
}

/** What a run leaves behind when something in it failed, `ago` before now. */
const failedEarlier = (h: Awaited<ReturnType<typeof hub>>, ago = 0) => h.store.rows.set('bot-error', { message: 'Missing Permissions', at: Date.now() - ago });

const edits = (from = 0) => discord.calls.filter((c) => c.method === 'PATCH' && c.at >= from);
const got = (calls: Call[]) => new Set(calls.filter((c) => c.status === 200).map((c) => c.path));
const posts = (text: string) => discord.calls.filter((c) => c.method === 'POST' && c.status === 200 && c.body.includes(text));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START);
  vi.stubGlobal('fetch', fetched);
  // The wait after a 429 passes on the held date, without being waited out.
  const timeout = setTimeout;
  vi.stubGlobal('setTimeout', (f: () => void, ms = 0) => {
    if (ms > 0) vi.setSystemTime(Date.now() + ms);
    return timeout(f, 0);
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  Object.assign(discord, { fail: () => undefined, during: undefined, retryAfter: 0.2, calls: [] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ---- The repeat ----

it.each([
  ['a refused permission', 403],
  ['a rate limit', 429],
  ['a dropped connection', 'drop'],
] as const)('waits after %s when no card got through, instead of coming straight back', async (_name, failure) => {
  const h = await hub();
  expect(h.cards()).toBeGreaterThan(31);
  discord.fail = (method) => (method === 'PATCH' ? failure : undefined);
  await h.change();
  // At once, once more, then every 5 minutes.
  expect(await h.pass(HOUR)).toBeLessThanOrEqual(14);
  discord.fail = () => undefined;
  const restored = Date.now();
  await h.pass(5 * MINUTE);
  expect(got(edits(restored)).size).toBe(h.cards());
});

it('edits a healthy backlog as fast as before: two runs, a second and a half apart', async () => {
  const h = await hub();
  await h.change();
  expect(await h.pass(4 * SECOND)).toBe(2);
  expect(got(edits()).size).toBe(h.cards());
  expect(edits()).toHaveLength(h.cards());
});

// ---- What still comes straight back ----

it.each([
  ['one card is refused', 403, 1],
  // Deleted in Discord: left be from then on, so what is behind them can be reached.
  ['a run finds only deleted cards', 404, 31],
])('goes on to the rest at once when %s', async (_name, status, broken) => {
  const h = await hub();
  const bad = new Set<string>();
  discord.fail = (method, path) => {
    if (method !== 'PATCH') return undefined;
    if (bad.size < broken) bad.add(path);
    return bad.has(path) ? status : undefined;
  };
  failedEarlier(h);
  await h.change();
  await h.pass(4 * SECOND);
  expect(got(edits()).size).toBe(h.cards() - broken);
});

it('goes on at once with messages there was no room for, though one of them failed', async () => {
  const h = await hub({ events: 0, teams: 8 });
  const channels = h.teamIds.map((_, i) => String(770000000000000000n + BigInt(i)));
  const info = await h.object.botInfo(ADMIN);
  if (!info.ok || !info.link) throw new Error('not connected');
  const saved = await h.object.botSettings(ADMIN, { ...info.link.settings, channels: Object.fromEntries(h.teamIds.map((id, i) => [id, channels[i]])) });
  expect(saved.ok).toBe(true);
  await h.pass(MINUTE);
  for (const channel of channels)
    for (let i = 0; i < 5; i++) expect((await h.object.botAnnounce(ADMIN, { words: `word ${i}`, channel }, { guild: GUILD })).ok).toBe(true);
  discord.fail = (_method, path) => (path === `channels/${channels[0]}/messages` ? 403 : undefined);
  failedEarlier(h);
  await h.pass(4 * SECOND);
  expect(posts('word ')).toHaveLength(35);
});

it('keeps a post-now quick through a run in which every card call failed', async () => {
  const h = await hub({ events: 29, connect: false });
  // Weekly, and further off than cards go up ahead: only a post-now puts it up.
  await h.add(event('Far', Date.parse('2026-12-20T20:00:00Z'), { repeat: 'weekly' }));
  await h.join();
  discord.calls = [];
  expect(posts('Far')).toHaveLength(0);
  let dropped = 0;
  // Every call of the first run: an edit or a post, up to what one run may make.
  discord.fail = () => (dropped++ < 31 ? 'drop' : undefined);
  failedEarlier(h);
  await h.change();
  expect((await h.object.botPostNow(ADMIN, { words: 'Sign up above' })).ok).toBe(true);
  await h.pass(10 * SECOND);
  expect(posts('Far')).toHaveLength(1);
  expect(posts('Sign up above')).toHaveLength(1);
});

it('comes straight back for a change made while a failing run waited on Discord', async () => {
  const h = await hub();
  discord.fail = (method) => (method === 'PATCH' ? 403 : undefined);
  discord.during = () => h.change();
  failedEarlier(h);
  await h.change();
  expect(await h.pass(4 * SECOND)).toBeGreaterThanOrEqual(2);
});

// ---- Notices that must be no later for it ----

it.each([
  // [what fails, how many of the first run's calls, how long before it the last failure was]
  ['a failure on another card', 503, 1, undefined],
  ['a dropped connection', 'drop', 31, undefined],
  ['Discord down', 503, 31, undefined],
  ['a dropped connection, with an error left from days ago', 'drop', 31, 72 * HOUR],
] as const)('takes down a raid deleted just before its start, and says so, despite %s', async (_name, failure, calls, stale) => {
  const h = await hub({ events: 29 });
  const at = Date.now() + 10 * MINUTE;
  const soon = await h.add(event('Soon', at));
  await h.pass(MINUTE);
  await h.coming(soon, 'updates');
  const card = h.message(soon);
  await h.pass(at - 20 * SECOND - Date.now());
  discord.calls = [];
  let failed = 0;
  discord.fail = (method) => (method === 'PATCH' && failed++ < calls ? failure : undefined);
  if (stale) failedEarlier(h, stale);
  expect((await h.object.deleteEvent(ADMIN, soon)).ok).toBe(true);
  await h.pass(5 * SECOND);
  expect(discord.calls.filter((c) => c.method === 'DELETE' && c.path.endsWith(card))).toHaveLength(1);
  // The channel's post and the private message.
  expect(posts('no longer on')).toHaveLength(2);
});

it.each([
  // [what is due, how long before the raid's start, what goes out, how many]
  ['the hour message and the reminder', HOUR, 'starts <t:', 2],
  ['the start message', 0, 'is starting now', 1],
  ['the nudges', 12 * HOUR, 'Coming?', 5],
])('sends %s on time while another raid’s card is rate limited for six minutes', async (_name, before, text, count) => {
  const h = await hub({ events: 0, teams: 0 });
  const info = await h.object.botInfo(ADMIN);
  if (!info.ok || !info.link) throw new Error('not connected');
  await h.object.botSettings(ADMIN, { ...info.link.settings, remind: 60, nudge: 12 });
  const at = Date.parse('2026-12-08T09:30:00Z');
  const other = await h.add(event('Earlier', at - HOUR));
  const raid = await h.add(event('Raid', at));
  await h.pass(MINUTE);
  await h.coming(raid, 'hour', 'start');
  const limited = h.message(other);
  const due = at - before;
  await h.pass(due - 1.5 * SECOND - Date.now());
  discord.calls = [];
  let refused = 0;
  // Twice: the call, and the client's one try again.
  discord.fail = (method, path) => (method === 'PATCH' && path.endsWith(limited) && refused++ < 2 ? 429 : undefined);
  discord.retryAfter = 360;
  await h.change();
  await h.pass(10 * SECOND);
  expect(refused).toBeGreaterThanOrEqual(2);
  expect(posts(text)).toHaveLength(count);
});

it('posts the night and the words of a post-now made during a two-minute rate limit', async () => {
  const h = await hub({ events: 0, teams: 0, connect: false });
  const near = await h.add(event('Near', Date.parse('2026-12-07T19:00:00Z')));
  await h.add(event('Far', Date.parse('2026-12-15T19:00:00Z'), { repeat: 'weekly' }));
  await h.join();
  const limited = h.message(near);
  discord.calls = [];
  let refused = 0;
  discord.fail = (method, path) => (method === 'PATCH' && path.endsWith(limited) && refused++ < 2 ? 429 : undefined);
  discord.retryAfter = 120;
  await h.change();
  expect((await h.object.botPostNow(ADMIN, { words: 'Sign up above' })).ok).toBe(true);
  await h.pass(10 * SECOND);
  expect(posts('Far')).toHaveLength(1);
  expect(posts('Sign up above')).toHaveLength(1);
});
