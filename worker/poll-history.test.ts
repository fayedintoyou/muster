import * as Result from 'effect/Result';
import { afterEach, expect, it, vi } from 'vitest';
import { validateSettings } from '../src/core/validate';
import { firstSettings } from '../src/core/bot';
import { sha256 } from './crypto';
import { PollObject } from './poll-object';

// A hub's past nights stay stored for good, so what a read costs has to depend on the nights to come, not on how
// old the hub is. Counted here on the real object, over storage that lists as workerd's synchronous KV does.

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(readonly ctx: unknown, readonly env: unknown) {}
  },
}));

afterEach(() => void vi.useRealTimers());

const ADMIN = 'an-invented-admin-token';
const ENV = { DISCORD_BOT_TOKEN: 't', DISCORD_ORIGIN: 'http://discord.invalid', DISCORD_CLIENT_ID: '1', BOT_WAIT_SPEED: '1' };

/** Keys in order, `prefix` and `start` as workerd takes them, and only the rows a caller steps to are counted. */
function storage() {
  const rows = new Map<string, unknown>();
  const read = { lists: 0, rows: 0 };
  const kv = {
    get: (key: string) => structuredClone(rows.get(key)),
    put: (key: string, value: unknown) => void rows.set(key, structuredClone(value)),
    delete: (key: string) => rows.delete(key),
    list({ prefix = '', start = prefix } = {}) {
      const nights = /^[sg]:/.test(prefix);
      if (nights) read.lists++;
      const keys = [...rows.keys()].filter((k) => k.startsWith(prefix) && k >= start).sort();
      return (function* () {
        for (const key of keys) {
          if (nights) read.rows++;
          yield [key, structuredClone(rows.get(key))] as const;
        }
      })();
    },
  };
  return { kv, rows, read };
}

async function hub(tz = 'America/Chicago') {
  const store = storage();
  const ctx = { storage: { kv: store.kv, setAlarm: async () => {} } };
  const object = new PollObject(ctx as never, ENV as never);
  const settings = validateSettings({ title: 'Invented Guild', mode: 'weekly', days: ['w4'], start: 1080, end: 0, slot: 30, tz, roles: ['tank', 'healer', 'dps'], classes: ['mage'], notes: '' });
  if (Result.isFailure(settings)) throw new Error(settings.failure);
  await object.create('abcd2345', settings.success, await sha256(ADMIN));
  /** What a read sends, and what it cost. */
  const state = async () => {
    Object.assign(store.read, { lists: 0, rows: 0 });
    const sent = await object.read();
    if (!sent || sent === 'unchanged') throw new Error('nothing read');
    return { signups: sent.signups, groups: sent.groups, ...store.read };
  };
  return { ...store, object, state };
}

/** `weeks` weekly nights before `before`, for each owner, in both kinds. */
function past(rows: Map<string, unknown>, owners: string[], weeks: number, before: string) {
  for (const owner of owners) {
    for (let week = 1; week <= weeks; week++) {
      const night = new Date(Date.parse(before) - week * 7 * 86_400_000).toISOString().slice(0, 10);
      rows.set(`s:${owner}/${night}`, { people: {}, moves: {} });
      rows.set(`g:${owner}/${night}`, [[]]);
    }
  }
}

type Hub = Awaited<ReturnType<typeof hub>>;

/** Teams with a raid every Thursday, made as an organizer makes them; their ids. */
async function teams(h: Hub, names: string[], members: string[] = []) {
  const ids: string[] = [];
  for (const name of names) {
    const team = await h.object.saveTeam(ADMIN, undefined, { name, members, size: 0, makeup: {}, closed: false });
    if (!team.ok) throw new Error(team.error);
    const id = team.state.teams.at(-1)!.id;
    const locked = await h.object.lockTeamRaid(ADMIN, id, { start: 'w4/1140', minutes: 180 });
    if (!locked.ok) throw new Error(locked.error);
    ids.push(id);
  }
  return ids;
}

/** 2026-12-10, a Thursday, at `time` UTC. */
const thursday = (time = '12:00') => vi.useFakeTimers({ now: Date.parse(`2026-12-10T${time}:00Z`), toFake: ['Date'] });

it('does not read a year of past nights to send the ones to come', async () => {
  thursday();
  const h = await hub();
  const joined = await h.object.join({ name: 'Invented', cls: 'mage', specs: ['frost'] });
  if (!joined.ok) throw new Error(joined.error);
  const ids = await teams(h, ['Ember', 'Ash'], [joined.person.id]);
  for (const id of ids) {
    const signed = await h.object.signUp({ admin: ADMIN }, id, '2026-12-10', joined.person.id, { status: 'in' });
    if (!signed.ok) throw new Error(signed.error);
    const grouped = await h.object.moveToGroup(ADMIN, id, '2026-12-10', joined.person.id, { group: 0 });
    if (!grouped.ok) throw new Error(grouped.error);
  }
  const before = await h.state();
  expect(Object.keys(before.signups)).toHaveLength(2);
  expect(Object.keys(before.groups)).toHaveLength(2);

  past(h.rows, ids, 52, '2026-12-10');
  // And what else piles up: a year of one-night events long gone.
  for (let i = 0; i < 200; i++) past(h.rows, [`gone${i}`], 1, `2026-${String(1 + (i % 11)).padStart(2, '0')}-20`);
  const after = await h.state();

  expect({ signups: after.signups, groups: after.groups }).toEqual({ signups: before.signups, groups: before.groups });
  // Per kind, with three raids (the hub's own and two teams): at most 13 past nights, then the two to come.
  expect(after.rows).toBeLessThanOrEqual(2 * (3 * 4 + 1 + 2));
  expect(after.lists).toBe(2 * (1 + 3));
});

it('reads a hub with little history in one list of each kind, as a new one', async () => {
  thursday();
  const h = await hub();
  expect(await h.state()).toMatchObject({ lists: 2, rows: 0 });
  const ids = await teams(h, ['Ember', 'Ash']);
  past(h.rows, [...ids, 'raid'], 4, '2026-12-10');
  expect(await h.state()).toMatchObject({ lists: 2, rows: 2 * 3 * 4 });
});

it('stops sending a deleted team’s nights to come, and keeps them stored', async () => {
  thursday();
  const h = await hub();
  const joined = await h.object.join({ name: 'Invented', cls: 'mage', specs: ['frost'] });
  if (!joined.ok) throw new Error(joined.error);
  const [id] = await teams(h, ['Ember'], [joined.person.id]);
  const signed = await h.object.signUp({ admin: ADMIN }, id, '2026-12-10', joined.person.id, { status: 'in' });
  if (!signed.ok) throw new Error(signed.error);
  const deleted = await h.object.deleteTeam(ADMIN, id);
  if (!deleted.ok) throw new Error(deleted.error);
  expect((await h.state()).signups).toEqual({});
  expect(h.rows.has(`s:${id}/2026-12-10`)).toBe(true);
});

// Already the 11th in Kiritimati (UTC+14), so yesterday is the 10th; still the 9th at UTC-12.
const zones = [['Pacific/Kiritimati', '2026-12-10'], ['Etc/GMT+12', '2026-12-08']] as const;
// Either side of the change from one list to a list per raid.
const histories = [['little', 1], ['long', 40]] as const;

it.each(zones.flatMap(([tz, yesterday]) => histories.map(([much, weeks]) => [tz, yesterday, much, weeks] as const)))(
  'in %s sends every night from yesterday (%s), in key order, after a %s history',
  async (tz, yesterday, _much, weeks) => {
    thursday('11:00');
    const h = await hub(tz);
    const owners = [...(await teams(h, ['Ember', 'Ash', 'Frost'])), 'raid'];
    const dayBefore = new Date(Date.parse(yesterday) - 86_400_000).toISOString().slice(0, 10);
    past(h.rows, owners, weeks, dayBefore);
    for (const owner of owners) {
      for (const night of [dayBefore, yesterday, '2027-06-01']) {
        h.rows.set(`s:${owner}/${night}`, { people: {}, moves: {} });
        h.rows.set(`g:${owner}/${night}`, [[]]);
      }
    }
    const sent = await h.state();
    const expected = [...owners].sort().flatMap((o) => [`${o}/${yesterday}`, `${o}/2027-06-01`]);
    expect(Object.keys(sent.signups)).toEqual(expected);
    expect(Object.keys(sent.groups)).toEqual(expected);
    expect(sent.lists).toBe(weeks === 1 ? 2 : 2 * (1 + owners.length));
  },
);

it('asks nobody whether they are coming to an event deleted while its card was being edited', async () => {
  thursday();
  const h = await hub();
  const people: string[] = [];
  for (const [i, name] of ['Answered', 'Unanswered'].entries()) {
    const joined = await h.object.join({ name, cls: 'mage', specs: ['frost'] }, { id: `10000000000000000${i}`, name });
    if (!joined.ok) throw new Error(joined.error);
    people.push(joined.person.id);
  }
  const event = await h.object.saveEvent(ADMIN, undefined, { name: 'Invented night', at: Date.parse('2026-12-10T14:00:00Z'), minutes: 180, size: 0, makeup: {}, team: null, teams: [] });
  if (!event.ok) throw new Error(event.error);
  const signed = await h.object.signUp({ admin: ADMIN }, event.id, '2026-12-10', people[0], { status: 'in' });
  if (!signed.ok) throw new Error(signed.error);

  const sent: string[] = [];
  let editing: (() => Promise<unknown>) | undefined;
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit = {}) => {
    if (init.method === 'PATCH') {
      const meanwhile = editing;
      editing = undefined;
      await meanwhile?.();
    }
    if (typeof init.body === 'string') sent.push(init.body);
    return new Response(JSON.stringify({ id: '200000000000000001', items: [] }));
  });
  try {
    const settings = { ...firstSettings('cards', '300000000000000002'), nudge: 0 };
    h.rows.set('bot', { guild: '300000000000000001', channel: '300000000000000002', settings });
    await h.object.alarm();
    expect(h.rows.has(`c:${event.id}/2026-12-10`)).toBe(true);
    h.rows.set('bot', { guild: '300000000000000001', channel: '300000000000000002', settings: { ...settings, nudge: 3 } });
    h.rows.set('bot-dirty', [`${event.id}/2026-12-10`]);
    let deleted = false;
    editing = async () => { deleted = (await h.object.deleteEvent(ADMIN, event.id)).ok; };
    sent.length = 0;
    await h.object.alarm();
    expect(deleted).toBe(true);
    expect(sent.filter((body) => body.includes('Coming?'))).toEqual([]);
    expect([...h.rows.keys()].filter((key) => key.startsWith('q:') && JSON.stringify(h.rows.get(key)).includes('Coming?'))).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('lets only an organizer change one night’s spec, from the current version, leaving the rest of the answer', async () => {
  thursday();
  const h = await hub();
  const joined = await h.object.join({ name: 'Invented', cls: 'mage', specs: ['frost'] });
  if (!joined.ok) throw new Error(joined.error);
  const person = joined.person.id;
  const [id] = await teams(h, ['Ember'], [person]);
  const key = `s:${id}/2026-12-10`;
  const set = (spec: unknown, version: unknown = h.rows.get('version'), admin = ADMIN) =>
    h.object.setSignupSpec(admin, id, '2026-12-10', person, version, spec);
  expect(await set('fire')).toMatchObject({ ok: false, status: 409 });
  const signed = await h.object.signUp({ admin: ADMIN }, id, '2026-12-10', person, { status: 'in' });
  if (!signed.ok) throw new Error(signed.error);
  const stale = h.rows.get('version') as number;
  // The player changes their answer, and an organizer benches them, after the organizer's page was read.
  const late = await h.object.signUp({ admin: ADMIN }, id, '2026-12-10', person, { status: 'late', late: 30, note: 'traffic' });
  if (!late.ok) throw new Error(late.error);
  await h.object.moveSignup(ADMIN, id, '2026-12-10', person, 'bench');
  const before = h.rows.get(key) as { people: Record<string, object>; moves: object };

  expect(await set('fire', stale)).toMatchObject({ ok: false, status: 409 });
  expect(await set('fire', undefined, 'not-the-admin')).toMatchObject({ ok: false, status: 403 });
  for (const bad of ['holy', ['fire'], undefined]) expect(await set(bad)).toMatchObject({ ok: false, status: 400 });
  expect(h.rows.get(key)).toEqual(before);

  const changed = await set('fire');
  if (!changed.ok) throw new Error(changed.error);
  expect(changed.state.version).toBe(h.rows.get('version'));
  expect(h.rows.get(key)).toEqual({ ...before, people: { [person]: { ...before.people[person], specs: ['fire'] } } });
  expect((await set(null)).ok).toBe(true);
  expect(h.rows.get(key)).toEqual(before);
});

it('takes the specs of the alt someone signed up on', async () => {
  thursday();
  const h = await hub();
  const joined = await h.object.join({ name: 'Invented', cls: 'mage', specs: ['frost'] });
  if (!joined.ok) throw new Error(joined.error);
  const person = joined.person.id;
  const [id] = await teams(h, ['Ember'], [person]);
  const stored = h.rows.get(`p:${person}`) as object;
  h.rows.set(`p:${person}`, { ...stored, alts: [{ id: 'altaltal', name: 'Other', cls: 'priest', specs: ['holy'], roles: ['healer'] }] });
  h.rows.set(`s:${id}/2026-12-10`, { people: { [person]: { status: 'in', as: 'altaltal', at: 1 } }, moves: {} });
  const set = (spec: string) => h.object.setSignupSpec(ADMIN, id, '2026-12-10', person, h.rows.get('version'), spec);
  expect(await set('fire')).toMatchObject({ ok: false, status: 400 });
  expect((await set('shadow')).ok).toBe(true);
  expect(h.rows.get(`s:${id}/2026-12-10`)).toEqual({ people: { [person]: { status: 'in', as: 'altaltal', at: 1, specs: ['shadow'] } }, moves: {} });
});
