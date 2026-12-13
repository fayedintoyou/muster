// End-to-end run of the Discord bot against `wrangler dev`, with a stand-in for Discord: it signs
// interactions with its own Ed25519 key, the way Discord does, and records every post, edit and private
// message the bot sends. An organizer connects a channel with a code, raid nights post with sign-up buttons
// and pings, taps sign people up, the web and the card stay in step, and changes are announced. The
// organizer tab's Discord section is checked in Chrome. Screenshots go to e2e/shots/.

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const POLL_RAID = 'raid';
import { chromium } from 'playwright-core';
import { typeCheck, typeReport } from './type.mjs';

const CHROME =
  process.env.CHROME ??
  (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : '/usr/bin/google-chrome');
const SHOTS = new URL('./shots/', import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });

const GUILD = '900000000000000001';
const CHANNEL = '900000000000000002';
const ALT_CHANNEL = '900000000000000008';
const ROLE = '900000000000000003';
const ANA = '100000000000000001';
const BO = '100000000000000002';
const CY = '100000000000000003';
const STRANGER = '100000000000000009';
const NEWCOMER = '100000000000000010';
const QUEUE_CHANNEL = '900000000000000021';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const PUBLIC_HEX = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');

// ---- The stand-in for Discord ----
const sent = []; // { method, path, body, at, status, run }: every call the bot makes, with when it arrived, how it was answered, and which alarm run made it (the Worker's x-muster-run header)
// Answers set by a test, tried in order before the usual ones: { test(call), times, respond(call) }. A respond
// that returns nothing lets the usual answer through, after any wait of its own.
const rules = [];
let discordUser = null;
let nextMessage = 1;
const deleted = new Set(); // posts someone deleted in Discord: editing them is a 404
const fake = createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  let raw = '';
  req.on('data', (d) => (raw += d));
  req.on('end', () => {
    let call = null;
    const reply = (status, body, headers = {}) => {
      if (call) call.status = status;
      res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body));
    };
    const path = url.pathname.replace('/api/v10/', '');
    // OAuth2, for linking people the way the page does.
    if (url.pathname === '/oauth2/authorize') {
      const back = new URL(url.searchParams.get('redirect_uri'));
      back.searchParams.set('code', discordUser.id);
      back.searchParams.set('state', url.searchParams.get('state'));
      return res.writeHead(302, { location: back.toString() }).end();
    }
    if (path === 'oauth2/token') return reply(200, { access_token: `at-${new URLSearchParams(raw).get('code')}` });
    if (path === 'users/@me') return reply(200, { ...discordUser, id: req.headers.authorization.replace('Bearer at-', '') });
    // The bot's own calls.
    assert.equal(req.headers.authorization, 'Bot e2e-bot-token', `the bot uses its token for ${path}`);
    const body = raw ? JSON.parse(raw) : undefined;
    call = { method: req.method, path, body, at: Date.now(), status: 0, run: req.headers['x-muster-run'] };
    sent.push(call);
    const rule = rules.find((r) => r.times > 0 && r.test(call));
    if (rule) {
      rule.times -= 1;
      return Promise.resolve(rule.respond(call)).then((answer) => (answer ? reply(answer.status, answer.body, answer.headers) : answerUsually()));
    }
    return answerUsually();
    function answerUsually() {
    if (path === `guilds/${GUILD}`) return reply(200, { id: GUILD, name: 'Lamplight' });
    if (path === `channels/${CHANNEL}`) return reply(200, { id: CHANNEL, name: 'raids', guild_id: GUILD });
    if (path === `channels/${ALT_CHANNEL}`) return reply(200, { id: ALT_CHANNEL, name: 'alt-raids', guild_id: GUILD });
    if (path === `channels/${QUEUE_CHANNEL}`) return reply(200, { id: QUEUE_CHANNEL, name: 'queue-night', guild_id: GUILD });
    if (path === 'channels/900000000000000031') return reply(200, { id: '900000000000000031', name: 'panel-night', guild_id: GUILD });
    if (path === `guilds/${GUILD}/channels`) {
      return reply(200, [
        { id: CHANNEL, name: 'raids', type: 0, position: 1 },
        { id: ALT_CHANNEL, name: 'alt-raids', type: 0, position: 2 },
        { id: '900000000000000005', name: 'voice', type: 2, position: 3 },
      ]);
    }
    if (/^applications\/\d+\/emojis$/.test(path)) {
      return reply(200, {
        items: [
          { id: '800000000000000001', name: 'muster_tank' },
          { id: '800000000000000002', name: 'muster_warrior' },
        ],
      });
    }
    if (path === `guilds/${GUILD}/roles`) {
      return reply(200, [
        { id: GUILD, name: '@everyone', position: 0 },
        { id: ROLE, name: 'Thursday 10', position: 2 },
        { id: '900000000000000004', name: 'muster', managed: true, position: 1 },
      ]);
    }
    if (path === 'users/@me/channels') return reply(200, { id: `dm-${body.recipient_id}` });
    if (req.method === 'POST' && /^channels\/[\w-]+\/messages$/.test(path)) {
      call.id = `m${nextMessage++}`;
      return reply(200, { id: call.id });
    }
    if (req.method === 'DELETE' && /^channels\/[\w-]+\/messages\/[\w-]+$/.test(path)) {
      const id = path.split('/').pop();
      if (deleted.has(id)) return reply(404, { message: 'Unknown Message', code: 10008 });
      deleted.add(id);
      return res.writeHead(204).end();
    }
    if (req.method === 'PATCH' && deleted.has(path.split('/').pop())) return reply(404, { message: 'Unknown Message', code: 10008 });
    if (req.method === 'PATCH') return reply(200, { id: path.split('/').pop() });
    reply(404, { message: 'Unknown' });
    }
  });
});
await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve));

const store = mkdtempSync(join(tmpdir(), 'muster-bot-e2e-'));
const port = 9000 + Math.floor(Math.random() * 200);
const BASE = `http://127.0.0.1:${port}`;
const vars = {
  DISCORD_ORIGIN: `http://127.0.0.1:${fake.address().port}`,
  DISCORD_CLIENT_SECRET: 'e2e-secret',
  DISCORD_BOT_TOKEN: 'e2e-bot-token',
  DISCORD_PUBLIC_KEY: PUBLIC_HEX,
  SITE_ORIGIN: BASE,
  BOT_WAIT_SPEED: '100', // the bot's own retry and token-hold waits run 100 times faster, so giving up shows in seconds
};
const server = spawn(
  'npx',
  ['wrangler', 'dev', '--port', String(port), '--ip', '127.0.0.1', '--persist-to', store, ...Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`])],
  { env: { ...process.env, WRANGLER_SEND_METRICS: 'false' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true },
);
let logs = '';
await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('wrangler dev did not start')), 60_000);
  const onData = (d) => {
    logs += d;
    if (String(d).includes('Ready on')) {
      clearTimeout(timer);
      resolve();
    }
  };
  server.stdout.on('data', onData);
  server.stderr.on('data', onData);
});

// ---- Helpers ----
const api = async (method, path, body, headers = {}) => {
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  const json = text ? JSON.parse(text) : undefined;
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${text}`);
  return json;
};

/** An interaction, signed with the stand-in's key as Discord signs them. */
async function interact(payload, { badSignature = false, at = Date.now() } = {}) {
  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor(at / 1000));
  const signature = sign(null, Buffer.from(timestamp + body), privateKey).toString('hex');
  const r = await fetch(`${BASE}/discord/interactions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-signature-ed25519': badSignature ? signature.replace(/^./, (c) => (c === '0' ? '1' : '0')) : signature,
      'x-signature-timestamp': timestamp,
    },
    body,
  });
  return { status: r.status, body: r.status === 200 ? await r.json() : await r.text() };
}
const press = (user, customId, extra = {}) =>
  interact({
    type: 3,
    guild_id: GUILD,
    channel_id: CHANNEL,
    member: { nick: extra.nick, user: { id: user, username: extra.username ?? 'raider' } },
    data: { custom_id: customId, component_type: extra.values ? 3 : 2, ...(extra.values ? { values: extra.values } : {}) },
  });

/** Waits for the bot to send something matching, from `after` on in the record. */
async function waitFor(what, test, after = 0, ms = 15_000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const hit = sent.slice(after).find(test);
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`the bot never sent ${what}.\nSent: ${JSON.stringify(sent.map((s) => `${s.method} ${s.path}`))}\n${logs.slice(-3000)}`);
}
const embedText = (m) => JSON.stringify(m.body?.embeds ?? m.embeds ?? []);
const buttonsOf = (body) => body.components.flatMap((row) => row.components);

/** Links a new person to a Discord account the way the page does: sign in with Discord, then answer. */
async function joinLinked(pollId, user, who) {
  discordUser = { id: user, username: who.name.toLowerCase(), global_name: who.name };
  const start = await fetch(`${BASE}/api/polls/${pollId}/discord`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  const cookie = start.headers.get('set-cookie').split(';')[0];
  const { url } = await start.json();
  const toCallback = await fetch(url, { redirect: 'manual' });
  const back = await fetch(toCallback.headers.get('location'), { redirect: 'manual', headers: { cookie } });
  const hash = new URLSearchParams(new URL(back.headers.get('location')).hash.slice(1));
  assert.equal(hash.get('discord'), 'none', 'not in the poll yet');
  return api('POST', `/api/polls/${pollId}/people`, { ...who, discordTicket: hash.get('ticket') });
}

// Dates in the realm's time: a night tomorrow at 8pm, and one starting about an hour from now.
const TZ = 'America/Chicago';
const local = (instant) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(instant)
      .map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minute: Number(parts.hour) * 60 + Number(parts.minute) };
};
const now = Date.now();
const days = [0, 1, 2].map((d) => local(now + d * 86_400_000).date);
const tomorrow = days[1];
const soon = local(now + 75 * 60_000);
const soonSlot = `${soon.date}/${soon.minute - (soon.minute % 15)}`;

const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
try {
  // ---- A poll, three people linked to Discord and one who isn't ----
  const { id: pollId, admin } = await api('POST', '/api/polls', {
    title: 'Barrow Deeps',
    mode: 'dates',
    days,
    start: 0,
    end: 0,
    slot: 15,
    tz: TZ,
    realm: TZ,
    roles: ['tank', 'healer', 'dps'],
    classes: ['warrior', 'priest', 'mage', 'rogue'],
    size: 10,
    makeup: { tank: 2, healer: 3 },
  });
  const adminHeaders = { 'x-admin-token': admin };
  const ana = await joinLinked(pollId, ANA, { name: 'Ana', cls: 'warrior', specs: ['protection'] });
  const bo = await joinLinked(pollId, BO, { name: 'Bo', cls: 'priest', specs: ['holy'] });
  const cy = await joinLinked(pollId, CY, { name: 'Cy', cls: 'mage', specs: ['frost'] });
  const dee = await api('POST', `/api/polls/${pollId}/people`, { name: 'Dee', cls: 'rogue', specs: ['combat'] });
  const fay = await api('POST', `/api/polls/${pollId}/people`, { name: 'Fay', cls: 'rogue', specs: ['combat'] });

  // ---- Discord's checks: a bad signature is turned away, a PING answered ----
  assert.equal((await interact({ type: 1 }, { badSignature: true })).status, 401, 'a bad signature is refused');
  assert.equal((await interact({ type: 1 }, { at: Date.now() - 3_600_000 })).status, 401, 'an old one, replayed, is refused');
  assert.deepEqual((await interact({ type: 1 })).body, { type: 1 }, 'PING gets PONG');

  // ---- Connecting: the organizer gets a code, and /muster connect in the channel uses it ----
  const before = await api('GET', `/api/polls/${pollId}/bot`, undefined, adminHeaders);
  assert.equal(before.link, null, 'not connected yet');
  assert.match(before.invite, /scope=bot\+applications\.commands/, 'an invite to add the bot');
  await assert.rejects(api('GET', `/api/polls/${pollId}/bot`), /403/, 'only organizers see the settings');
  const { code } = await api('POST', `/api/polls/${pollId}/bot/code`, undefined, adminHeaders);
  const connect = (c) =>
    interact({
      type: 2,
      guild_id: GUILD,
      channel_id: CHANNEL,
      member: { user: { id: ANA } },
      data: { name: 'muster', options: [{ type: 1, name: 'connect', options: [{ type: 3, name: 'code', value: c }] }] },
    });
  const wrong = await connect(`${pollId}-xxxxxxxxxxxx`);
  assert.match(wrong.body.data.content, /expired or was already used/, 'a wrong code is refused');
  assert.equal(wrong.body.data.flags, 64, 'privately');
  const connected = await connect(code);
  assert.match(connected.body.data.content, /Connected: raid posts for \*\*Barrow Deeps\*\* go here/);
  assert.match((await connect(code)).body.data.content, /already used/, 'a code works once');
  const info = await api('GET', `/api/polls/${pollId}/bot`, undefined, adminHeaders);
  assert.equal(info.link.channelName, 'raids');
  assert.equal(info.link.guildName, 'Lamplight');
  assert.deepEqual(info.roles, [{ id: ROLE, name: 'Thursday 10' }], 'roles to ping, without @everyone or the bot’s own');

  // ---- A team that pings its role, and its raid tomorrow: posted at once, inside the 6-day lead ----
  let state = await api('POST', `/api/polls/${pollId}/teams`, { name: 'Thursday 10', members: [ana.person.id, bo.person.id], size: 10, makeup: { tank: 2, healer: 3 } }, adminHeaders);
  const team = state.teams[0];
  await api('PUT', `/api/polls/${pollId}/bot`, { pings: { [team.id]: ROLE } }, adminHeaders);
  let mark = sent.length;
  await api('PUT', `/api/polls/${pollId}/teams/${team.id}/raid`, { start: `${tomorrow}/1200`, minutes: 180 }, adminHeaders);
  const teamPost = await waitFor('the team’s raid post', (m) => m.method === 'POST' && m.path === `channels/${CHANNEL}/messages` && embedText(m).includes('Thursday 10'), mark);
  assert.equal(teamPost.body.content, `<@&${ROLE}>`, 'the new post pings the team’s role');
  assert.deepEqual(teamPost.body.allowed_mentions, { roles: [ROLE] }, 'and only that role');
  const teamButtons = buttonsOf(teamPost.body);
  assert.deepEqual(teamButtons.map((b) => b.label), ['in', 'late', 'maybe', 'out', 'muster', 'role / spec', 'on my alt', 'add note']);
  assert.equal(teamButtons[0].emoji.name, '✅', 'sign-up buttons carry clear emojis');
  assert.match(teamPost.body.embeds[0].url, new RegExp(`\\?raid=${team.id}&night=${tomorrow}$`), 'card links directly to the raid and night');
  assert.match(embedText(teamPost), /<:muster_tank:800000000000000001> Tanks 0\/2/, 'custom application emojis show in the embed');
  assert.match(embedText(teamPost), /<t:\d+:F>/, 'times as Discord timestamps');
  assert.match(embedText(teamPost), /8–11pm server time/, 'and in server time');
  const teamMessage = `m${nextMessage - 1}`;
  const button = (label) => teamButtons.find((b) => b.label === label).custom_id;

  // ---- The poll's own raid, which pings everyone here linked to Discord ----
  mark = sent.length;
  await api('PUT', `/api/polls/${pollId}/raid`, { start: `${tomorrow}/1140`, minutes: 120 }, adminHeaders);
  const pollPost = await waitFor('the poll raid’s post', (m) => m.method === 'POST' && embedText(m).includes('Barrow Deeps'), mark);
  assert.deepEqual(pollPost.body.allowed_mentions.users.sort(), [ANA, BO, CY], 'each linked person, by mention');
  assert.equal((await api('GET', `/api/polls/${pollId}`)).signups[`raid/${tomorrow}`], undefined, 'posting signs no one up');

  // ---- Taps: in, late with how late, someone muster doesn't know ----
  const anaIn = await press(ANA, button('in'));
  assert.equal(anaIn.body.type, 7, 'a tap edits the card in place');
  assert.match(embedText(anaIn.body.data), /Tanks 1\/2.*Ana · warrior/, 'Ana is seated as a tank');
  state = await api('GET', `/api/polls/${pollId}`);
  assert.equal(state.signups[`${team.id}/${tomorrow}`].people[ana.person.id].status, 'in', 'the page sees the tap');

  const boLate = await press(BO, button('late'));
  assert.equal(boLate.body.type, 4);
  assert.equal(boLate.body.data.flags, 64, 'how late is asked privately');
  const steps = buttonsOf(boLate.body.data);
  assert.deepEqual(steps.map((b) => b.label), ['15 min', '30 min', '45 min', '1 hour', '1.5 hours']);
  mark = sent.length;
  const boThirty = await press(BO, steps[1].custom_id);
  assert.equal(boThirty.body.type, 7, 'the private row is replaced');
  assert.match(boThirty.body.data.content, /30 minutes late/);
  const edited = await waitFor('the card edited for Bo', (m) => m.method === 'PATCH' && m.path === `channels/${CHANNEL}/messages/${teamMessage}` && embedText(m).includes('Bo'), mark);
  assert.match(embedText(edited), /Bo · priest \(30m late\)/, 'the card shows Bo, late');

  // Someone the organizer added, who has never opened the page, is there to claim too.
  const pim = await api('POST', `/api/polls/${pollId}/people`, { add: true, name: 'Pim', cls: 'mage', specs: ['frost'] }, adminHeaders);
  const stranger = await press(STRANGER, button('in'), { nick: 'Dee' });
  assert.equal(stranger.body.data.flags, 64);
  assert.match(stranger.body.data.content, /doesn’t know your Discord account/, 'someone not linked is offered claim or join');
  const strangerControls = buttonsOf(stranger.body.data);
  const claimMenu = strangerControls.find((c) => c.type === 3 && c.custom_id.startsWith('c:'));
  const joinMenu = strangerControls.find((c) => c.type === 3 && c.custom_id.startsWith('j:'));
  assert.ok(claimMenu && joinMenu, 'shows both claim-existing-name and pick-class menus');
  assert.ok(claimMenu.options.some((o) => o.value === pim.person.id), 'with the person the organizer added among the names');
  await api('DELETE', `/api/polls/${pollId}/people/${pim.person.id}`, undefined, adminHeaders);
  assert.equal(strangerControls.find((c) => c.url)?.url, `${BASE}/e/${pollId}?raid=${team.id}&night=${tomorrow}`);
  // Walk-up claim: someone already on the poll links their Discord account and signs up right in Discord.
  mark = sent.length;
  const claimed = await press(STRANGER, claimMenu.custom_id, { nick: 'Dee', values: [dee.person.id] });
  assert.equal(claimed.body.type, 7, 'claiming replaces the private prompt');
  assert.match(claimed.body.data.content, /Linked as \*\*Dee\*\* and signed you in/);
  await waitFor('the card edited for claimed Dee', (m) => m.method === 'PATCH' && m.path.endsWith(teamMessage) && embedText(m).includes('Dee · rogue'), mark);
  // Walk-up newcomer: someone not on the poll at all picks class + spec right in Discord.
  const newcomer = await press(NEWCOMER, button('in'), { nick: 'Erin' });
  const newcomerJoin = buttonsOf(newcomer.body.data).find((c) => c.type === 3 && c.custom_id.startsWith('j:'));
  const pickedClass = await press(NEWCOMER, newcomerJoin.custom_id, { nick: 'Erin', values: ['warrior'] });
  assert.equal(pickedClass.body.type, 7);
  assert.match(pickedClass.body.data.content, /Which spec on your warrior/);
  const furyBtn = buttonsOf(pickedClass.body.data).find((b) => b.label === 'fury');
  mark = sent.length;
  const joined = await press(NEWCOMER, furyBtn.custom_id, { nick: 'Erin' });
  assert.equal(joined.body.type, 7);
  assert.match(joined.body.data.content, /Added \*\*Erin\*\* \(fury warrior\) and signed you in/);
  await waitFor('the card edited for newcomer Erin', (m) => m.method === 'PATCH' && m.path.endsWith(teamMessage) && embedText(m).includes('Erin · warrior'), mark);

  // ---- The web and the card stay in step: Cy signs up on the page ----
  mark = sent.length;
  await api('PUT', `/api/polls/${pollId}/signups/${team.id}/${tomorrow}/${cy.person.id}`, { status: 'in' }, { authorization: `Bearer ${cy.token}` });
  await waitFor('the card edited for Cy', (m) => m.method === 'PATCH' && m.path.endsWith(teamMessage) && embedText(m).includes('Cy · mage'), mark);

  // ---- An organizer benches Cy: Cy hears privately ----
  mark = sent.length;
  await api('PUT', `/api/polls/${pollId}/moves/${team.id}/${tomorrow}/${cy.person.id}`, { move: 'bench' }, adminHeaders);
  const dm = await waitFor('a private message to Cy', (m) => m.path === `channels/dm-${CY}/messages`, mark);
  assert.match(dm.body.content, /on standby for \*\*Thursday 10/);
  await waitFor('the card showing Cy on standby', (m) => m.method === 'PATCH' && m.path.endsWith(teamMessage) && /Standby 1/.test(embedText(m)), mark);

  // ---- A raid within the hour: a reminder to those coming, a private nudge, and a per-team channel override ----
  state = await api('POST', `/api/polls/${pollId}/teams`, { name: 'Alt run', members: [ana.person.id, bo.person.id, cy.person.id, fay.person.id], size: 10, makeup: {} }, adminHeaders);
  // Cy is away these days, so isn't nudged.
  await api('PUT', `/api/polls/${pollId}/people/${cy.person.id}/absences`, { absences: [{ from: days[0], to: days[2], note: '' }] }, { authorization: `Bearer ${cy.token}` });
  const alt = state.teams.find((t) => t.name === 'Alt run');
  await api('PUT', `/api/polls/${pollId}/bot`, { pings: { [alt.id]: 'none' }, channels: { [alt.id]: ALT_CHANNEL } }, adminHeaders);
  // ---- The per-channel boards setting is kept and checked by the Worker; nothing reads it yet ----
  const botPath = `/api/polls/${pollId}/bot`;
  const settingsNow = async () => (await api('GET', botPath, undefined, adminHeaders)).link.settings;
  assert.equal((await settingsNow()).boards, undefined, 'no boards unless asked for');
  await assert.rejects(api('PUT', botPath, { boards: ['900000000000000777'] }, adminHeaders), /400/, 'a board only in a channel the poll uses');
  await assert.rejects(api('PUT', botPath, { boards: 'nope' }, adminHeaders), /400/, 'a board list is a list');
  await api('PUT', botPath, { boards: [CHANNEL, ALT_CHANNEL, CHANNEL] }, adminHeaders);
  assert.deepEqual((await settingsNow()).boards, [CHANNEL, ALT_CHANNEL], 'kept once each');
  // What the organizer page sends: another setting, never boards. The stored list stays.
  await api('PUT', botPath, { lead: (await settingsNow()).lead }, adminHeaders);
  assert.deepEqual((await settingsNow()).boards, [CHANNEL, ALT_CHANNEL], 'saving another setting keeps the boards');
  await api('PUT', botPath, { boards: [] }, adminHeaders);
  assert.equal((await settingsNow()).boards, undefined, 'an empty list clears it');
  mark = sent.length;
  await api('PUT', `/api/polls/${pollId}/teams/${alt.id}/raid`, { start: soonSlot, minutes: 60 }, adminHeaders);
  const altPost = await waitFor('the alt run’s post in its own channel', (m) => m.method === 'POST' && m.path === `channels/${ALT_CHANNEL}/messages` && embedText(m).includes('Alt run'), mark);
  assert.equal(altPost.body.content, undefined, 'a raid set to ping no one pings no one');
  assert.deepEqual(altPost.body.allowed_mentions, { parse: [] });
  await press(ANA, buttonsOf(altPost.body).find((b) => b.label === 'in').custom_id);
  mark = sent.length;
  await api('PUT', `/api/polls/${pollId}/bot`, { remind: 120, nudge: 12 }, adminHeaders);
  const reminder = await waitFor('the reminder', (m) => m.method === 'POST' && m.path === `channels/${ALT_CHANNEL}/messages` && /Alt run.*starts <t:\d+:R>/.test(m.body?.content ?? ''), mark);
  assert.deepEqual(reminder.body.allowed_mentions, { users: [ANA] }, 'the reminder pings only those coming');
  const nudge = await waitFor('a nudge to Bo', (m) => m.path === `channels/dm-${BO}/messages` && /Alt run/.test(m.body?.content ?? ''), mark);
  assert.match(nudge.body.content, /Coming\?/);
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(sent.slice(mark).filter((m) => /starts <t:/.test(m.body?.content ?? '')).length, 1, 'one reminder, not one per alarm');
  assert.equal(sent.slice(mark).filter((m) => m.path === `channels/dm-${ANA}/messages`).length, 0, 'no nudge for someone who answered');
  assert.equal(sent.slice(mark).filter((m) => m.path === `channels/dm-${CY}/messages`).length, 0, 'no nudge for someone away');
  assert.equal(sent.slice(mark).filter((m) => m.path.includes('dm-') && m.path.includes('Fay')).length, 0, 'Fay isn’t on Discord');

  // ---- Calling a night off, moving a raid, and unlocking one: cards change and people are told ----
  mark = sent.length;
  await api('PUT', `/api/polls/${pollId}/teams/${team.id}/raid`, { start: `${tomorrow}/1200`, minutes: 180, skips: [tomorrow] }, adminHeaders);
  await waitFor('the called-off card', (m) => m.method === 'PATCH' && m.path.endsWith(teamMessage) && /Called off/.test(embedText(m)), mark);
  const off = await waitFor('the called-off notice', (m) => m.method === 'POST' && /is called off/.test(m.body?.content ?? ''), mark);
  assert.deepEqual(off.body.allowed_mentions.users.sort(), [ANA, BO, CY, STRANGER, NEWCOMER], 'everyone signed up hears, standby and walk-ups too');

  await press(BO, pollPost.body.components[0].components[0].custom_id);
  mark = sent.length;
  await api('PUT', `/api/polls/${pollId}/raid`, { start: `${tomorrow}/1170`, minutes: 120 }, adminHeaders);
  const moved = await waitFor('the moved notice', (m) => m.method === 'POST' && /has moved/.test(m.body?.content ?? ''), mark);
  assert.deepEqual(moved.body.allowed_mentions, { users: [BO] });

  mark = sent.length;
  await api('DELETE', `/api/polls/${pollId}/teams/${alt.id}/raid`, undefined, adminHeaders);
  await waitFor('the unlocked card deleted', (m) => m.method === 'DELETE' && m.path.startsWith(`channels/${ALT_CHANNEL}/messages/`), mark);
  await waitFor('the unlocked notice', (m) => m.method === 'POST' && /Alt run.*no longer on/.test(m.body?.content ?? ''), mark);

  // Moving an event to another date deletes the old Discord post cleanly, carries signups over, and skips the "no longer on" notice.
  mark = sent.length;
  const moveStart = new Date(Date.now() + 2 * 86_400_000);
  moveStart.setUTCSeconds(0, 0);
  const movedEventRes = await api(
    'POST',
    `/api/polls/${pollId}/events`,
    { name: 'Flex Run', at: moveStart.getTime(), minutes: 120, size: 10, makeup: { tank: 2, healer: 3 }, team: team.id, note: '' },
    adminHeaders,
  );
  const flexId = movedEventRes.events.find((e) => e.name === 'Flex Run').id;
  const flexPost1 = await waitFor('initial Flex Run post', (m) => m.method === 'POST' && embedText(m).includes('Flex Run'), mark);
  const flexMsg1 = `m${nextMessage - 1}`;
  await press(BO, buttonsOf(flexPost1.body).find((b) => b.label === 'in').custom_id);
  mark = sent.length;
  await api(
    'PUT',
    `/api/polls/${pollId}/events/${flexId}`,
    { name: 'Flex Run', at: moveStart.getTime() + 2 * 86_400_000, minutes: 120, size: 10, makeup: { tank: 2, healer: 3 }, team: team.id, note: '' },
    adminHeaders,
  );
  const flexPost2 = await waitFor('moved Flex Run post', (m) => m.method === 'POST' && embedText(m).includes('Flex Run'), mark);
  await waitFor('old Flex Run post deleted', (m) => m.method === 'DELETE' && m.path.endsWith(`/${flexMsg1}`), mark);
  assert.match(embedText(flexPost2), /Bo/, 'Bo’s signup carried over to the new date');
  assert.equal(sent.slice(mark).filter((m) => /Flex Run.*no longer on/.test(m.body?.content ?? '')).length, 0, 'no redundant taken-down notice when moved');
  await api('DELETE', `/api/polls/${pollId}/events/${flexId}`, undefined, adminHeaders);

  // Weekly recurring multi-team event via /muster event.
  mark = sent.length;
  const weeklySlash = await interact({
    type: 2,
    guild_id: GUILD,
    channel_id: CHANNEL,
    member: { user: { id: ANA, username: 'ana' } },
    data: {
      name: 'muster',
      options: [
        {
          type: 1,
          name: 'event',
          options: [
            { name: 'name', value: 'Joint Hyjal' },
            { name: 'date', value: 'sun' },
            { name: 'time', value: '9pm ET' },
            { name: 'size', value: 20 },
            { name: 'repeat', value: 'weekly' },
            { name: 'team', value: 'Thursday 10, Alt run' },
          ],
        },
      ],
    },
  });
  assert.equal(weeklySlash.status, 200);
  assert.match(weeklySlash.body.data.content, /Joint Hyjal.*every week/, 'confirms weekly cadence');
  const jointPost = await waitFor('Joint Hyjal weekly card', (m) => m.method === 'POST' && embedText(m).includes('Joint Hyjal'), mark);
  assert.match(embedText(jointPost), /Every week · For Thursday 10 & Alt run/, 'shows weekly cadence and both teams');

  // A weekly event made for a date more than a week off starts on that date, not the same weekday before it.
  mark = sent.length;
  const laterDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(Date.now() + 10 * 86_400_000);
  const laterSlash = await interact({
    type: 2,
    guild_id: GUILD,
    channel_id: CHANNEL,
    member: { user: { id: ANA, username: 'ana' } },
    data: {
      name: 'muster',
      options: [
        {
          type: 1,
          name: 'event',
          options: [
            { name: 'name', value: 'Later Weekly' },
            { name: 'date', value: laterDate },
            { name: 'time', value: '8:30pm ET' },
            { name: 'size', value: 20 },
            { name: 'repeat', value: 'weekly' },
          ],
        },
      ],
    },
  });
  assert.equal(laterSlash.status, 200);
  const laterAt = Number(laterSlash.body.data.content.match(/<t:(\d+):F>/)[1]);
  const laterPost = await waitFor('Later Weekly card', (m) => m.method === 'POST' && embedText(m).includes('Later Weekly'), mark);
  assert.ok(embedText(laterPost).includes(`<t:${laterAt}:`), 'the first card is for the date that was asked for');
  assert.ok(!embedText(laterPost).includes(`<t:${laterAt - 7 * 86_400}:`), 'and not for a week before it');

  // ---- Change spec for a night: Bo, a holy priest, plays shadow ----
  const pollButton = (label) => buttonsOf(pollPost.body).find((b) => b.label === label).custom_id;
  const specs = await press(BO, pollButton('role / spec'));
  assert.equal(specs.body.data.flags, 64, 'which spec is asked privately');
  assert.deepEqual(
    buttonsOf(specs.body.data).map((b) => b.label),
    ['discipline (healer)', 'holy (healer)', 'shadow (dps)', 'my usual'],
    'the priest’s specs with their raid roles',
  );
  mark = sent.length;
  const shadow = await press(BO, buttonsOf(specs.body.data)[2].custom_id);
  assert.equal(shadow.body.type, 7, 'the private row is replaced');
  assert.match(shadow.body.data.content, /in on your main, shadow priest/);
  const shadowCard = await waitFor('the card with Bo as shadow', (m) => m.method === 'PATCH' && embedText(m).includes('Barrow Deeps') && embedText(m).includes('shadow'), mark);
  assert.match(embedText(shadowCard), /DPS 1\/5[^}]*Bo · shadow priest/, 'Bo is seated as dps for the night');

  // ---- Optional signup note via Discord modal ----
  const noRsvpNote = await press(CY, pollButton('add note'));
  assert.equal(noRsvpNote.body.type, 4, 'unanswered user is asked to RSVP before adding a note');
  assert.match(noRsvpNote.body.data.content, /Tap \*\*in\*\*/);
  const noteModalRes = await press(BO, pollButton('add note'));
  assert.equal(noteModalRes.body.type, 9, 'pressing add note opens a Discord modal');
  mark = sent.length;
  const noteSave = await interact({
    type: 5,
    guild_id: GUILD,
    channel_id: CHANNEL,
    member: { user: { id: BO, username: 'bo' } },
    data: {
      custom_id: noteModalRes.body.data.custom_id,
      components: [{ type: 1, components: [{ type: 4, custom_id: 'note', value: 'can flex heal' }] }],
    },
  });
  assert.equal(noteSave.status, 200);
  assert.match(noteSave.body.data.content, /can flex heal/, 'ephemeral confirmation echoes note');
  const noteCard = await waitFor('card edited with Bo’s note', (m) => m.method === 'PATCH' && embedText(m).includes('can flex heal'), mark);
  assert.match(embedText(noteCard), /Bo · shadow priest — \*can flex heal\*/);
  mark = sent.length;
  await interact({
    type: 5,
    guild_id: GUILD,
    channel_id: CHANNEL,
    member: { user: { id: BO, username: 'bo' } },
    data: {
      custom_id: noteModalRes.body.data.custom_id,
      components: [{ type: 1, components: [{ type: 4, custom_id: 'note', value: '' }] }],
    },
  });
  await waitFor('card edited with note cleared', (m) => m.method === 'PATCH' && embedText(m).includes('Barrow Deeps') && !embedText(m).includes('can flex heal'), mark);
  state = await api('GET', `/api/polls/${pollId}`);
  assert.deepEqual(state.signups[`raid/${tomorrow}`].people[bo.person.id].specs, ['shadow'], 'the page sees the spec');

  // ---- On an alt: Ana has none, adds one on the page, then picks it ----
  const noAlt = await press(ANA, pollButton('on my alt'));
  assert.match(noAlt.body.data.content, /haven’t added an alt/, 'no alts yet: told where to add one');
  const saved = await api('PUT', `/api/polls/${pollId}/people/${ana.person.id}`, { alts: [{ name: 'Anabel', cls: 'priest', specs: ['holy'] }] }, { authorization: `Bearer ${ana.token}` });
  const anabel = saved.person.alts[0];
  assert.match(anabel.id, /^[a-z0-9]{4}$/, 'the alt gets an id');
  assert.deepEqual(anabel.roles, ['healer'], 'and roles from its spec');
  const which = await press(ANA, pollButton('on my alt'));
  assert.deepEqual(buttonsOf(which.body.data).map((b) => b.label), ['Anabel · priest', 'Ana (main)']);
  mark = sent.length;
  const onAlt = await press(ANA, buttonsOf(which.body.data)[0].custom_id);
  assert.match(onAlt.body.data.content, /in on Anabel, holy priest/, 'picking an alt signs Ana in on it');
  const altCard = await waitFor('the card with Anabel', (m) => m.method === 'PATCH' && embedText(m).includes('Barrow Deeps') && embedText(m).includes('Anabel'), mark);
  assert.match(embedText(altCard), /Healers 1\/3[^}]*Anabel \(Ana\) · priest/, 'Anabel heals, and the card says whose she is');
  await assert.rejects(
    api('PUT', `/api/polls/${pollId}/signups/${POLL_RAID}/${tomorrow}/${cy.person.id}`, { status: 'in', as: 'zzzz' }, { authorization: `Bearer ${cy.token}` }),
    /400/,
    'an alt that isn’t yours is refused',
  );

  // Ana removes the alt: what she says next is on her main, and "out" still works.
  await api('PUT', `/api/polls/${pollId}/people/${ana.person.id}`, { alts: [] }, { authorization: `Bearer ${ana.token}` });
  const anaSpecs = await press(ANA, pollButton('role / spec'));
  const fury = buttonsOf(anaSpecs.body.data).find((b) => b.label === 'fury (dps)');
  assert.match((await press(ANA, fury.custom_id)).body.data.content, /on your main, fury warrior/, 'a spec, after the alt she was on is gone');
  assert.deepEqual((await api('GET', `/api/polls/${pollId}`)).signups[`raid/${tomorrow}`].people[ana.person.id].specs, ['fury']);
  assert.equal((await press(ANA, pollButton('out'))).body.type, 7, 'and out');
  state = await api('GET', `/api/polls/${pollId}`);
  assert.equal(state.signups[`raid/${tomorrow}`].people[ana.person.id].status, 'out');
  assert.equal(state.signups[`raid/${tomorrow}`].people[ana.person.id].as, undefined, 'and back on her main');

  // ---- Team only: a closed run turns away anyone not on it ----
  state = await api('POST', `/api/polls/${pollId}/teams`, { name: 'Closed run', members: [ana.person.id], size: 10, makeup: {}, closed: true }, adminHeaders);
  const closed = state.teams.find((t) => t.name === 'Closed run');
  assert.equal(closed.closed, true);
  mark = sent.length;
  await api('PUT', `/api/polls/${pollId}/teams/${closed.id}/raid`, { start: `${days[2]}/1200`, minutes: 120 }, adminHeaders);
  const closedPost = await waitFor('the closed run’s post', (m) => m.method === 'POST' && embedText(m).includes('Closed run'), mark);
  assert.deepEqual(closedPost.body.allowed_mentions, { users: [ANA] }, 'it pings only its own people');
  const boClosed = await press(BO, buttonsOf(closedPost.body).find((b) => b.label === 'in').custom_id);
  assert.equal(boClosed.body.data.flags, 64);
  assert.match(boClosed.body.data.content, /team only, and Bo isn’t on Closed run/, 'Bo is turned away');
  await assert.rejects(
    api('PUT', `/api/polls/${pollId}/signups/${closed.id}/${days[2]}/${bo.person.id}`, { status: 'in' }, { authorization: `Bearer ${bo.token}` }),
    /403/,
    'on the page too',
  );
  assert.equal((await press(ANA, buttonsOf(closedPost.body).find((b) => b.label === 'in').custom_id)).body.type, 7, 'its own people sign up');

  // ---- /muster event: a one-off pug night, made in the channel, posted at once ----
  const makeEvent = (options) =>
    interact({
      type: 2,
      guild_id: GUILD,
      channel_id: CHANNEL,
      member: { user: { id: ANA } },
      data: { name: 'muster', options: [{ type: 1, name: 'event', options: Object.entries(options).map(([name, value]) => ({ name, value })) }] },
    });
  assert.match((await makeEvent({ name: 'Pug night', date: 'someday', time: '9pm' })).body.data.content, /can’t read “someday” as a date/);
  assert.match((await makeEvent({ name: 'Pug night', date: 'saturn', time: '9pm' })).body.data.content, /can’t read “saturn” as a date/, 'only real day names');
  assert.match((await makeEvent({ name: 'Pug night', date: days[2], time: 'nine' })).body.data.content, /can’t read “nine” as a time/);
  assert.match((await makeEvent({ name: 'Pug night', date: days[2], time: '9pm', team: 'Nope' })).body.data.content, /no team called “Nope”/);
  mark = sent.length;
  const made = await makeEvent({ name: 'Pug night', date: days[2], time: '9pm', length: 120, size: 10, note: 'Bring fire resistance' });
  assert.equal(made.body.data.flags, 64, 'the maker hears privately');
  assert.match(made.body.data.content, /Made \*\*Pug night\*\* for <t:\d+:F>/);
  const eventPost = await waitFor('the event’s post', (m) => m.method === 'POST' && embedText(m).includes('Pug night'), mark);
  assert.match(embedText(eventPost), /9–11pm server time/, 'at 9pm server time, for two hours');
  assert.match(embedText(eventPost), /Open to the guild\\nBring fire resistance/, 'who it’s for, and the note');
  assert.deepEqual(eventPost.body.allowed_mentions.users.sort(), [ANA, BO, CY, STRANGER, NEWCOMER], 'a guild event pings every linked person');
  state = await api('GET', `/api/polls/${pollId}`);
  const pug = state.events.find((o) => o.name === 'Pug night');
  assert.equal(pug.size, 10);
  assert.equal(pug.note, 'Bring fire resistance');
  const cyIn = await press(CY, buttonsOf(eventPost.body).find((b) => b.label === 'in').custom_id);
  assert.match(embedText(cyIn.body.data), /Cy · mage/, 'a tap signs up for the event');
  // The organizer calls it off on the page: the post changes and Cy hears.
  mark = sent.length;
  await api('PUT', `/api/polls/${pollId}/events/${pug.id}`, { ...pug, off: true }, adminHeaders);
  await waitFor('the called-off event', (m) => m.method === 'PATCH' && /Called off: Pug night/.test(embedText(m)), mark);
  const pugOff = await waitFor('the event’s called-off notice', (m) => m.method === 'POST' && /Pug night.*is called off/.test(m.body?.content ?? ''), mark);
  assert.deepEqual(pugOff.body.allowed_mentions, { users: [CY] });

  // ---- An event for two teams pings each the way that team is set, and says itself who can sign up ----
  const bothAt = new Date(now + 2 * 86_400_000);
  bothAt.setUTCSeconds(0, 0);
  const both = { name: 'Both teams night', at: bothAt.getTime(), minutes: 120, size: 20, makeup: {}, teams: [team.id, closed.id], closed: true, note: '' };
  mark = sent.length;
  state = await api('POST', `/api/polls/${pollId}/events`, both, adminHeaders);
  const bothId = state.events.find((o) => o.name === 'Both teams night').id;
  const bothPost = await waitFor('the both-teams night’s post', (m) => m.method === 'POST' && embedText(m).includes('Both teams night'), mark);
  assert.equal(bothPost.body.content, `<@&${ROLE}> <@${ANA}>`, 'Thursday 10’s role and Closed run’s people, not just the first team’s');
  assert.deepEqual(bothPost.body.allowed_mentions, { roles: [ROLE], users: [ANA] });
  assert.match(embedText(bothPost), /For Thursday 10 & Closed run only/);
  const bothIn = buttonsOf(bothPost.body).find((b) => b.label === 'in').custom_id;
  assert.match((await press(CY, bothIn)).body.data.content, /team only/, 'only its teams, though Thursday 10 is open to anyone');
  assert.match((await press(CY, bothIn)).body.data.content, /isn’t on Thursday 10 or Closed run/, 'and both are named');
  // Opened up on the event alone, for a team that is team only: Closed run stays so for its own raid.
  await api('PUT', `/api/polls/${pollId}/events/${bothId}`, { ...both, teams: [closed.id] }, adminHeaders);
  assert.match((await press(CY, bothIn)).body.data.content, /team only/, 'Closed run’s own event is team only');
  await api('PUT', `/api/polls/${pollId}/events/${bothId}`, { ...both, teams: [closed.id], closed: false }, adminHeaders);
  assert.equal((await press(CY, bothIn)).body.type, 7, 'now anyone signs up');
  assert.equal((await api('GET', `/api/polls/${pollId}`)).teams.find((t) => t.id === closed.id).closed, true);
  await api('DELETE', `/api/polls/${pollId}/events/${bothId}`, undefined, adminHeaders);

  // ---- A night under way, or over, isn't "no longer on" when it leaves the coming nights ----
  state = await api('POST', `/api/polls/${pollId}/teams`, { name: 'Late run', members: [ana.person.id], size: 10, makeup: {} }, adminHeaders);
  const lateRun = state.teams.find((t) => t.name === 'Late run');
  const started = local(Date.now());
  mark = sent.length;
  await api('PUT', `/api/polls/${pollId}/teams/${lateRun.id}/raid`, { start: `${started.date}/${started.minute - (started.minute % 15)}`, minutes: 60 }, adminHeaders);
  const latePost = await waitFor('the late run’s post', (m) => m.method === 'POST' && embedText(m).includes('Late run'), mark);
  await press(ANA, buttonsOf(latePost.body).find((b) => b.label === 'in').custom_id);
  mark = sent.length;
  await api('DELETE', `/api/polls/${pollId}/teams/${lateRun.id}/raid`, undefined, adminHeaders);
  await new Promise((r) => setTimeout(r, 2500));
  assert.equal(sent.slice(mark).filter((m) => /Late run.*no longer on/.test(m.body?.content ?? '')).length, 0, 'no notice for a night already under way');

  // ---- One post deleted in Discord doesn't hold up the rest, and is left alone after ----
  deleted.add(teamMessage);
  mark = sent.length;
  state = await api('POST', `/api/polls/${pollId}/teams`, { name: 'Friday 10', members: [ana.person.id, cy.person.id], size: 10, makeup: {} }, adminHeaders);
  const friday = state.teams.find((t) => t.name === 'Friday 10');
  // A new team edits every card, the deleted one before Friday's is posted.
  await api('PUT', `/api/polls/${pollId}/teams/${friday.id}/raid`, { start: `${days[2]}/1200`, minutes: 120 }, adminHeaders);
  await waitFor('the Friday post, past the deleted card', (m) => m.method === 'POST' && embedText(m).includes('Friday 10'), mark);
  const fridayMessage = `m${nextMessage - 1}`;
  await waitFor('a try at the deleted card', (m) => m.method === 'PATCH' && m.path.endsWith(`/${teamMessage}`), mark);
  mark = sent.length;
  await api('POST', `/api/polls/${pollId}/teams`, { name: 'Spare', members: [], size: 10, makeup: {} }, adminHeaders);
  await waitFor('the other cards edited', (m) => m.method === 'PATCH' && m.path.endsWith(`/${fridayMessage}`), mark);
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(sent.slice(mark).filter((m) => m.path.endsWith(`/${teamMessage}`)).length, 0, 'the deleted post isn’t tried again');
  assert.equal((await api('GET', `/api/polls/${pollId}/bot`, undefined, adminHeaders)).problem, null, 'and the bot isn’t stuck on it');

  // ---- Private messages go through a queue that survives failures ----
  // A second poll with 45 people linked to Discord, in a channel of its own. What the bot sends is read
  // from the stand-in's record: `at` says when each call arrived, `status` how it was answered, and `run`
  // which alarm run made it: the Worker sends a run's name in an x-muster-run header on every call it makes
  // (Discord ignores it), so runs are told apart by what the Worker says, not by guessing from gaps in time.
  const BUDGET = { dmCalls: 30, allCalls: 44 }; // src/core/outbox.ts: DM_CALLS and SUBREQUEST_CAP, pinned by its unit tests
  const isDmCall = (m) => m.path === 'users/@me/channels' || m.path.startsWith('channels/dm-');
  const dmTo = (user, from, test = () => true) => sent.slice(from).filter((m) => m.path === `channels/dm-${user}/messages` && test(m));
  const arrived = (user, from, test) => dmTo(user, from, test).filter((m) => m.status === 200);
  const runsOf = (calls) => {
    const runs = new Map();
    for (const m of calls) if (m.run) runs.set(m.run, [...(runs.get(m.run) ?? []), m]);
    return [...runs.values()];
  };
  const until = async (what, test, ms = 30_000) => {
    const stop = Date.now() + ms;
    while (Date.now() < stop) {
      if (await test()) return;
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error(`gave up waiting for ${what}.\nSent: ${JSON.stringify(sent.slice(-40).map((s) => `${s.method} ${s.path} ${s.status}`))}\n${logs.slice(-2000)}`);
  };
  /** A call the stand-in holds until `release()`, so a test can change things while the bot waits on Discord. */
  const holdCall = (test) => {
    let release;
    const gate = new Promise((r) => (release = r));
    let seen;
    const arrivedAt = new Promise((r) => (seen = r));
    rules.push({
      test,
      times: 1,
      respond: async (call) => {
        seen(call);
        await gate;
      },
    });
    return { arrivedAt, release };
  };
  const failCalls = (user, status, body, { times = 1, headers } = {}) => {
    const rule = { test: (m) => m.method === 'POST' && m.path === `channels/dm-${user}/messages`, times, respond: () => ({ status, body, headers }) };
    rules.push(rule);
    return rule; // set its times to 0 to let the person's messages through again
  };
  const answerNudge = /Coming\?/;
  const connectIn = async (code) =>
    (
      await interact({
        type: 2,
        guild_id: GUILD,
        channel_id: QUEUE_CHANNEL,
        member: { user: { id: ANA } },
        data: { name: 'muster', options: [{ type: 1, name: 'connect', options: [{ type: 3, name: 'code', value: code }] }] },
      })
    ).body.data.content;

  const q = await api('POST', '/api/polls', {
    title: 'Queue night',
    mode: 'dates',
    days,
    start: 0,
    end: 0,
    slot: 15,
    tz: TZ,
    realm: TZ,
    roles: ['tank', 'healer', 'dps'],
    classes: ['warrior', 'priest', 'mage', 'rogue'],
    size: 10,
    makeup: {},
  });
  const qApi = `/api/polls/${q.id}`;
  const qAdmin = { 'x-admin-token': q.admin };
  const raiders = [];
  for (let i = 0; i < 45; i++) {
    const user = `2000000000000000${String(10 + i).padStart(2, '0')}`;
    const made = await joinLinked(q.id, user, { name: `Raider ${i}`, cls: 'warrior', specs: ['protection'] });
    raiders.push({ user, id: made.person.id, token: made.token });
  }
  assert.match(await connectIn((await api('POST', `${qApi}/bot/code`, undefined, qAdmin)).code), /Connected: raid posts for \*\*Queue night\*\*/);
  const qSettings = (change) => api('PUT', `${qApi}/bot`, change, qAdmin);
  const night = soon.date;
  const qIn = (who, owner = POLL_RAID, status = 'in') => api('PUT', `${qApi}/signups/${owner}/${night}/${who.id}`, { status }, { authorization: `Bearer ${who.token}` });
  // Makes the bot run its alarm once more and shows that it did: a changed answer edits the night's card.
  let flip = 0;
  const alarmOnce = async () => {
    const edits = sent.length;
    await qIn(raiders[0], POLL_RAID, ['tentative', 'in', 'out'][flip++ % 3]);
    await waitFor('the card edited by another alarm', (m) => m.method === 'PATCH' && m.path.startsWith(`channels/${QUEUE_CHANNEL}/messages/`), edits);
  };

  // Changes what the poll's own card shows, so the next alarm edits it.
  const poke = () => qIn(raiders[0], POLL_RAID, ['tentative', 'in', 'out'][flip++ % 3]);
  const cardEdit = (m) => m.method === 'PATCH' && m.path.startsWith(`channels/${QUEUE_CHANNEL}/messages/`);
  const isPollCard = (m) => m.method === 'POST' && m.path === `channels/${QUEUE_CHANNEL}/messages` && /Queue night/.test(embedText(m)) && !/Queue team/.test(embedText(m));
  const botInfo = () => api('GET', `${qApi}/bot`, undefined, qAdmin);
  const moveTo = (who, move) => api('PUT', `${qApi}/moves/${POLL_RAID}/${night}/${who.id}`, { move }, qAdmin);
  const still = (ms) => new Promise((r) => setTimeout(r, ms));
  // Connects the channel afresh (after a disconnect, settings are the defaults) and waits for the poll's card; returns its message id.
  const reconnect = async () => {
    const at = sent.length;
    assert.match(await connectIn((await api('POST', `${qApi}/bot/code`, undefined, qAdmin)).code), /Connected: raid posts for \*\*Queue night\*\*/);
    return (await waitFor('the poll’s raid post again', isPollCard, at)).id;
  };

  // The poll's own raid, soon: its card goes up, and nobody is nudged yet (nudging is off).
  mark = sent.length;
  await api('PUT', `${qApi}/raid`, { start: soonSlot, minutes: 60 }, qAdmin);
  await waitFor('the queue poll’s raid post', (m) => m.method === 'POST' && m.path === `channels/${QUEUE_CHANNEL}/messages`, mark);
  assert.equal(sent.slice(mark).filter(isDmCall).length, 0, 'no nudges with nudging off');

  // 45 people haven’t answered. Each hears once, over several alarm runs that each stay inside the budget.
  mark = sent.length;
  await qSettings({ nudge: 12 });
  await until('all 45 nudges', () => raiders.every((r) => arrived(r.user, mark, (m) => answerNudge.test(m.body.content)).length >= 1), 60_000);
  for (const r of raiders) assert.equal(arrived(r.user, mark).length, 1, 'each person is nudged exactly once');
  const nudgeRuns = runsOf(sent.slice(mark));
  assert.ok(nudgeRuns.length >= 3, `45 people with no DM channel yet take at least three runs (saw ${nudgeRuns.length})`);
  for (const run of nudgeRuns) {
    assert.ok(run.filter(isDmCall).length <= BUDGET.dmCalls, `a run makes at most ${BUDGET.dmCalls} DM calls (saw ${run.filter(isDmCall).length})`);
    assert.ok(run.length <= BUDGET.allCalls, `and at most ${BUDGET.allCalls} calls in all, the emojis and cards counted (saw ${run.length})`);
  }
  assert.equal(sent.slice(mark).filter((m) => m.path === 'users/@me/channels').length, 45, 'each person’s DM channel is opened once');
  assert.match(arrived(raiders[0].user, mark)[0].body.content, /^\*\*Queue night[^*]*\*\* is <t:\d+:R>\. Coming\? Tap a button on the raid post, or answer here: .*\/e\/\w+\?raid=raid&night=\d{4}-\d\d-\d\d$/, 'the nudge reads as before');
  assert.deepEqual(arrived(raiders[0].user, mark)[0].body.allowed_mentions, { parse: [] });
  // Two more alarms with nothing left to send.
  mark = sent.length;
  await alarmOnce();
  await alarmOnce();
  assert.equal(sent.slice(mark).filter(isDmCall).length, 0, 'later alarms send nothing more');

  // A second message to someone already messaged is one call, not two. (Seat and bench notices.)
  mark = sent.length;
  await qIn(raiders[2]);
  await api('PUT', `${qApi}/moves/${POLL_RAID}/${night}/${raiders[2].id}`, { move: 'bench' }, qAdmin);
  await until('the standby notice', () => arrived(raiders[2].user, mark).length === 1);
  assert.match(arrived(raiders[2].user, mark)[0].body.content, /^You’re on standby for \*\*Queue night.*\*\*\. You’ll hear if a seat opens up\.$/, 'the notice reads as before');
  await waitFor('the card edited', (m) => m.method === 'PATCH' && m.path.startsWith(`channels/${QUEUE_CHANNEL}/messages/`), mark);
  assert.equal(sent.slice(mark).filter(isDmCall).length, 1, 'one call, since the channel is known');
  // Seated again right away: the newer notice goes out as its own message.
  mark = sent.length;
  await api('PUT', `${qApi}/moves/${POLL_RAID}/${night}/${raiders[2].id}`, { move: 'seat' }, qAdmin);
  await until('the seat notice', () => arrived(raiders[2].user, mark).length === 1);
  assert.match(arrived(raiders[2].user, mark)[0].body.content, /^You’re seated for /);

  // Discord has forgotten a channel the bot kept: the bot opens a fresh one, once, and the message arrives once.
  mark = sent.length;
  failCalls(raiders[3].user, 404, { code: 10003, message: 'Unknown Channel' });
  await qIn(raiders[3]);
  await api('PUT', `${qApi}/moves/${POLL_RAID}/${night}/${raiders[3].id}`, { move: 'bench' }, qAdmin);
  await until('the notice after the channel was reopened', () => arrived(raiders[3].user, mark).length === 1);
  const recovered = sent.slice(mark).filter((m) => isDmCall(m) && (m.path === 'users/@me/channels' ? m.body.recipient_id === raiders[3].user : m.path === `channels/dm-${raiders[3].user}/messages`));
  assert.deepEqual(recovered.map((m) => `${m.method} ${m.path} ${m.status}`), [`POST channels/dm-${raiders[3].user}/messages 404`, 'POST users/@me/channels 200', `POST channels/dm-${raiders[3].user}/messages 200`]);

  // Teams of raiders, each with a raid soon: the night's card goes up, then the test says what goes wrong.
  let teamNo = 0;
  let nextMember = 10;
  const teamRaid = async (size) => {
    const members = raiders.slice(nextMember, nextMember + size);
    nextMember += size;
    const name = `Queue team ${++teamNo}`;
    const made = await api('POST', `${qApi}/teams`, { name, members: members.map((m) => m.id), size: 10, makeup: {} }, qAdmin);
    const team = made.teams.find((t) => t.name === name);
    const at = sent.length;
    await api('PUT', `${qApi}/teams/${team.id}/raid`, { start: soonSlot, minutes: 60 }, qAdmin);
    const post = await waitFor(`${name}’s post`, (m) => m.method === 'POST' && m.path === `channels/${QUEUE_CHANNEL}/messages` && embedText(m).includes(name), at);
    return { team, members, name, cardId: post.id };
  };
  const nudged = (who, from, name) => arrived(who.user, from, (m) => answerNudge.test(m.body.content) && m.body.content.includes(name));
  const nudgeAll = (from, { members, name }) => members.every((m) => nudged(m, from, name).length >= 1);

  // A person who doesn’t take messages from server members (50007) is skipped for good; the others still hear.
  {
    const run = await teamRaid(5);
    const blocked = run.members[2];
    failCalls(blocked.user, 403, { code: 50007, message: 'Cannot send messages to this user' }, { times: 99 });
    mark = sent.length;
    await qSettings({ nudge: 12 });
    await until('the others’ nudges', () => run.members.filter((m) => m !== blocked).every((m) => nudged(m, mark, run.name).length === 1));
    await alarmOnce();
    await alarmOnce();
    assert.equal(dmTo(blocked.user, mark, (m) => m.body.content.includes(run.name)).length, 1, 'tried once, never again');
    assert.equal((await api('GET', `${qApi}/bot`, undefined, qAdmin)).problem, null, 'and not a problem to show the organizer');
    for (const m of run.members.filter((x) => x !== blocked)) assert.equal(nudged(m, mark, run.name).length, 1, 'each of the others hears once');
  }

  // A 429 in the middle of a batch: those already sent aren’t sent again, the rest wait as long as Discord says.
  {
    const run = await teamRaid(6);
    const limited = run.members[3];
    failCalls(limited.user, 429, { message: 'You are being rate limited.', retry_after: 2.5, global: false }, { headers: { 'retry-after': '3' } });
    mark = sent.length;
    await qSettings({ nudge: 12 });
    await until('every nudge, after the wait', () => nudgeAll(mark, run), 40_000);
    for (const m of run.members) assert.equal(nudged(m, mark, run.name).length, 1, 'each hears exactly once');
    const limitedAt = dmTo(limited.user, mark, (m) => m.status === 429)[0].at;
    const after = sent.slice(mark).filter((m) => isDmCall(m) && m.at > limitedAt);
    assert.ok(after.length > 0 && after[0].at - limitedAt >= 2900, `nothing is sent for the 3 seconds Discord asked (the next call came ${after[0].at - limitedAt} ms later)`);
    assert.equal(dmTo(limited.user, mark).length, 2, 'the limited person was tried twice: the 429, then the message');
    for (const m of run.members.slice(0, 3)) assert.equal(dmTo(m.user, mark, (x) => x.body.content.includes(run.name)).length, 1, 'those sent before the 429 are not sent again');
  }

  // A 500 on one send: tried again after a short wait, and it arrives once.
  {
    const run = await teamRaid(5);
    const unlucky = run.members[1];
    failCalls(unlucky.user, 500, { message: 'Internal Server Error' });
    mark = sent.length;
    await qSettings({ nudge: 12 });
    await until('every nudge, the unlucky one after a retry', () => nudgeAll(mark, run), 40_000);
    await alarmOnce();
    assert.deepEqual(dmTo(unlucky.user, mark, (m) => m.body.content.includes(run.name)).map((m) => m.status), [500, 200], 'one failure, then delivered');
    for (const m of run.members) assert.equal(nudged(m, mark, run.name).length, 1, 'everyone hears exactly once');
    assert.equal((await api('GET', `${qApi}/bot`, undefined, qAdmin)).problem, null, 'a retry that works leaves no problem');
  }

  // Settings saved while a drain waits on Discord: the person being sent to hears once, the rest after, none twice.
  {
    const run = await teamRaid(5);
    const slow = run.members[1];
    const held = holdCall((m) => m.method === 'POST' && m.path === `channels/dm-${slow.user}/messages`);
    mark = sent.length;
    await qSettings({ nudge: 12 });
    await held.arrivedAt;
    await qSettings({ lead: 5 });
    held.release();
    await until('every nudge', () => nudgeAll(mark, run));
    await alarmOnce();
    for (const m of run.members) assert.equal(dmTo(m.user, mark, (x) => x.body.content.includes(run.name)).length, 1, 'each sent to once, the one in flight too');
    await qSettings({ lead: 6 });
  }

  // Nudging turned off while the alarm waits on a card edit: nobody is nudged, because the alarm that began
  // under the old settings does not carry on with them.
  {
    const run = await teamRaid(5);
    const held = holdCall((m) => m.method === 'PATCH' && m.path === `channels/${QUEUE_CHANNEL}/messages/${run.cardId}`);
    mark = sent.length;
    await qIn(run.members[0], run.team.id); // dirties the team's card; the alarm will edit it
    await qSettings({ nudge: 12 }); // wakes the alarm now, with nudging on
    await held.arrivedAt;
    await qSettings({ nudge: 0 }); // organizer changes their mind while the edit is out
    held.release();
    await alarmOnce();
    await alarmOnce();
    assert.equal(sent.slice(mark).filter((m) => isDmCall(m) && /Coming\?/.test(m.body?.content ?? '') && m.body.content.includes(run.name)).length, 0, 'nobody is nudged under settings that were taken back');
    await qSettings({ nudge: 12 }); // and nudging later still works, since nothing was marked done
    await until('the nudges once it is on again', () => nudgeAll(mark, { ...run, members: run.members.slice(1) })); // the first answered
    assert.equal(nudged(run.members[0], mark, run.name).length, 0, 'and not the one who answered');
  }

  // ---- Messages about a night that changed, a refused token, and giving up ----
  // Eight more people, for the teams and single messages below (the 45 were all nudged above).
  for (let i = 45; i < 53; i++) {
    const user = `2000000000000000${String(10 + i).padStart(2, '0')}`;
    const made = await joinLinked(q.id, user, { name: `Raider ${i}`, cls: 'warrior', specs: ['protection'] });
    raiders.push({ user, id: made.person.id, token: made.token });
  }

  // A seat or bench notice undone before it went out is taken back: nobody hears of a move that no longer stands.
  {
    const who = raiders[4];
    await qIn(who);
    const held = holdCall(cardEdit);
    mark = sent.length;
    await poke();
    await held.arrivedAt; // the alarm is out waiting on Discord, so nothing in the queue is sent meanwhile
    await moveTo(who, 'bench');
    await moveTo(who, null);
    held.release();
    await alarmOnce();
    await alarmOnce();
    await still(1500);
    assert.equal(dmTo(who.user, mark).length, 0, 'benched, then undone before the queue went out: nothing is sent');
  }

  // A night called off takes its queued nudges with it: only the one already on its way is sent.
  const holdNudge = (run) => holdCall((m) => m.method === 'POST' && /^channels\/dm-[^/]+\/messages$/.test(m.path) && (m.body?.content ?? '').includes(run.name));
  {
    const run = await teamRaid(4);
    const held = holdNudge(run);
    mark = sent.length;
    await qSettings({ nudge: 12 });
    await held.arrivedAt;
    await api('PUT', `${qApi}/teams/${run.team.id}/raid`, { start: soonSlot, minutes: 60, skips: [night] }, qAdmin);
    held.release();
    await until('the nudge already on its way', () => run.members.some((m) => nudged(m, mark, run.name).length === 1));
    await alarmOnce();
    await alarmOnce();
    await still(1500);
    assert.equal(run.members.filter((m) => nudged(m, mark, run.name).length > 0).length, 1, 'a night called off: only the nudge already sent went out');
    // Back on again for what follows.
    await api('PUT', `${qApi}/teams/${run.team.id}/raid`, { start: soonSlot, minutes: 60 }, qAdmin);
  }

  // Someone who answers while a nudge to them is queued isn't nudged.
  {
    const run = await teamRaid(4);
    const held = holdNudge(run);
    mark = sent.length;
    await qSettings({ nudge: 12 });
    const first = await held.arrivedAt;
    const inFlight = run.members.find((m) => first.path === `channels/dm-${m.user}/messages`);
    const answerer = run.members.find((m) => m !== inFlight);
    await qIn(answerer, run.team.id);
    held.release();
    await until('the others’ nudges', () => run.members.filter((m) => m !== answerer).every((m) => nudged(m, mark, run.name).length === 1));
    await alarmOnce();
    await alarmOnce();
    await still(1500);
    assert.equal(nudged(answerer, mark, run.name).length, 0, 'answered while the nudge was queued: not nudged');
  }

  // A refused token (401) keeps every row, stops the run after one call, and holds everything until the hold ends.
  {
    const people = [raiders[5], raiders[6], raiders[7]];
    for (const p of people) await qIn(p);
    const refuse = { test: (m) => isDmCall(m), times: 999, respond: () => ({ status: 401, body: { message: '401: Unauthorized', code: 0 } }) };
    rules.push(refuse);
    mark = sent.length;
    for (const p of people) await moveTo(p, 'bench');
    await until('the refusal', () => sent.slice(mark).some((m) => m.status === 401));
    await still(1500);
    assert.equal(sent.slice(mark).filter(isDmCall).length, 1, 'one refused call, and the run stopped: the other two were not tried');
    assert.match((await botInfo()).problem ?? '', /turned the bot away/, 'the organizer is told at once');
    refuse.times = 0; // the token works again
    await until('all three messages after the hold', () => people.every((p) => arrived(p.user, mark).length === 1), 30_000);
    for (const p of people) assert.equal(arrived(p.user, mark).length, 1, 'kept through the hold, each sent once');
    await alarmOnce();
    assert.equal((await botInfo()).problem, null, 'and the problem goes once calls get through');
  }

  // Given up after the most tries: the organizer keeps seeing why through later clean runs, until a message to that person goes through.
  {
    const who = raiders[8];
    await qIn(who);
    const broken = failCalls(who.user, 500, { message: 'Internal Server Error' }, { times: 999 });
    mark = sent.length;
    await moveTo(who, 'bench');
    await until('five failed tries', () => dmTo(who.user, mark).filter((m) => m.status === 500).length === 5, 40_000);
    await until('the note', async () => /given up/.test((await botInfo()).problem ?? ''));
    await alarmOnce();
    await alarmOnce();
    await still(1500);
    assert.match((await botInfo()).problem ?? '', /Raider 8.*given up on after 5 tries/, 'still there after clean runs');
    assert.equal(dmTo(who.user, mark).length, 5, 'and not tried a sixth time');
    broken.times = 0;
    await moveTo(who, 'seat');
    await until('a later message to them', () => arrived(who.user, mark).length === 1);
    assert.equal((await botInfo()).problem, null, 'a message that goes through clears it');
  }

  // Another refusal drops the row, and is noted for the organizer in the same way.
  {
    const who = raiders[9];
    await qIn(who);
    failCalls(who.user, 400, { message: 'Invalid Form Body', code: 50035 });
    mark = sent.length;
    await moveTo(who, 'bench');
    await until('the note', async () => /Raider 9/.test((await botInfo()).problem ?? ''));
    await alarmOnce();
    await alarmOnce();
    assert.match((await botInfo()).problem ?? '', /Raider 9.*couldn’t be sent/, 'still there after clean runs');
    assert.equal(dmTo(who.user, mark).length, 1, 'tried once, then dropped');
    await moveTo(who, 'seat');
    await until('a later message to them', () => arrived(who.user, mark).length === 1);
    assert.equal((await botInfo()).problem, null);
  }

  // Disconnected while a drain waits on Discord: the one being sent still arrives, the rest are dropped, nothing else is sent.
  {
    const run = await teamRaid(5);
    const slow = run.members[1];
    const held = holdCall((m) => m.method === 'POST' && m.path === `channels/dm-${slow.user}/messages`);
    mark = sent.length;
    await qSettings({ nudge: 12 });
    await held.arrivedAt;
    await api('DELETE', `${qApi}/bot`, undefined, qAdmin);
    held.release();
    await until('the message already on its way', () => nudged(slow, mark, run.name).length === 1);
    await new Promise((r) => setTimeout(r, 2500));
    for (const m of run.members) assert.ok(dmTo(m.user, mark, (x) => x.body.content.includes(run.name)).length <= 1, 'nobody is sent to twice');
    assert.deepEqual(
      run.members.filter((m) => nudged(m, mark, run.name).length > 0).map((m) => m.user),
      run.members.slice(0, 2).map((m) => m.user),
      'only those sent before the disconnect, and the one in flight, heard',
    );
    assert.equal((await api('GET', `${qApi}/bot`, undefined, qAdmin)).link, null);
  }

  // ---- Disconnecting and reconnecting while the alarm waits on Discord ----
  let cardId = await reconnect();

  // Called off while the card edit waits, then disconnected: the called-off notice isn't posted afterwards.
  {
    await qIn(raiders[1]);
    const held = holdCall((m) => m.method === 'PATCH' && m.path.endsWith(`/${cardId}`));
    mark = sent.length;
    await api('PUT', `${qApi}/raid`, { start: soonSlot, minutes: 60, skips: [night] }, qAdmin);
    await held.arrivedAt;
    await api('DELETE', `${qApi}/bot`, undefined, qAdmin);
    held.release();
    await still(2500);
    assert.equal(sent.slice(mark).filter((m) => /is called off/.test(m.body?.content ?? '')).length, 0, 'no notice once Discord is disconnected');
    await api('PUT', `${qApi}/raid`, { start: soonSlot, minutes: 60 }, qAdmin);
  }

  // Disconnected and connected again to the same channel while the card edit waits: the old run writes nothing back.
  cardId = await reconnect();
  {
    const held = holdCall((m) => m.method === 'PATCH' && m.path.endsWith(`/${cardId}`));
    await poke();
    await held.arrivedAt;
    await api('DELETE', `${qApi}/bot`, undefined, qAdmin);
    mark = sent.length;
    await connectIn((await api('POST', `${qApi}/bot/code`, undefined, qAdmin)).code);
    held.release();
    await waitFor('the poll’s card posted afresh, not taken for the old one', isPollCard, mark);
  }

  // Disconnected while the bot opens a person's channel: nothing is cached or sent from it.
  await still(1500);
  {
    const who = raiders[51];
    await qIn(who);
    const open = holdCall((m) => m.path === 'users/@me/channels' && m.body?.recipient_id === who.user);
    mark = sent.length;
    await moveTo(who, 'bench');
    await open.arrivedAt;
    await api('DELETE', `${qApi}/bot`, undefined, qAdmin);
    open.release();
    await still(2500);
    assert.equal(dmTo(who.user, mark).length, 0, 'nothing is sent once Discord is disconnected');
    await reconnect();
    mark = sent.length;
    await moveTo(who, 'seat');
    await until('the message after reconnecting', () => arrived(who.user, mark).length === 1);
    assert.equal(sent.slice(mark).filter((m) => m.path === 'users/@me/channels' && m.body.recipient_id === who.user).length, 1, 'the channel was not kept from the run that was disconnected, so it is opened again');
  }

  // Unlinking Discord from a person drops what is queued for them and the channel kept for them.
  {
    const who = raiders[50];
    await qIn(who);
    mark = sent.length;
    await moveTo(who, 'bench');
    await until('the first message', () => arrived(who.user, mark).length === 1);
    const held = holdCall(cardEdit);
    await poke();
    await held.arrivedAt;
    await moveTo(who, 'seat');
    await api('PUT', `/api/polls/${q.id}/people/${who.id}`, { discord: null }, { authorization: `Bearer ${who.token}` });
    held.release();
    await still(2500);
    assert.equal(arrived(who.user, mark).length, 1, 'what was queued for them when they unlinked is not sent');
    const again = await joinLinked(q.id, who.user, { name: 'Raider 50 again', cls: 'warrior', specs: ['protection'] });
    await qIn({ id: again.person.id, token: again.token });
    mark = sent.length;
    await moveTo({ id: again.person.id }, 'bench');
    await until('a message to the account linked afresh', () => arrived(who.user, mark).length === 1);
    assert.equal(sent.slice(mark).filter((m) => m.path === 'users/@me/channels' && m.body.recipient_id === who.user).length, 1, 'the old channel was forgotten, so a new one is opened');
  }

  // More cards than one run's calls: 30 events go up and are edited over several runs, none lost, none run over budget.
  {
    const first = new Date(Date.now() + 5 * 86_400_000);
    first.setUTCSeconds(0, 0);
    mark = sent.length;
    for (let i = 0; i < 30; i++) {
      await api('POST', `${qApi}/events`, { name: `Budget ${i}`, at: first.getTime() + i * 3_600_000, minutes: 60, size: 10, makeup: {}, note: '' }, qAdmin);
    }
    const posted = (i) => sent.slice(mark).filter((m) => m.method === 'POST' && m.path === `channels/${QUEUE_CHANNEL}/messages` && embedText(m).includes(`Budget ${i} `) ).length;
    await until('all 30 events posted', () => Array.from({ length: 30 }, (_, i) => posted(i)).every((n) => n >= 1), 60_000);
    await still(2500);
    for (let i = 0; i < 30; i++) assert.equal(posted(i), 1, `Budget ${i} is posted once`);
    const postRuns = runsOf(sent.slice(mark));
    assert.ok(postRuns.length >= 2, `more cards than one run can post take several runs (saw ${postRuns.length})`);
    for (const run of postRuns) assert.ok(run.length <= BUDGET.allCalls, `no run makes more than ${BUDGET.allCalls} calls (saw ${run.length})`);

    mark = sent.length;
    await api('PATCH', qApi, { title: 'Queue night' }, qAdmin);
    const edited = (i) => sent.slice(mark).filter((m) => cardEdit(m) && embedText(m).includes(`Budget ${i} `)).length;
    await until('every card edited', () => Array.from({ length: 30 }, (_, i) => edited(i)).every((n) => n >= 1), 60_000);
    await still(2500);
    const editRuns = runsOf(sent.slice(mark)).filter((run) => run.some(cardEdit));
    assert.ok(editRuns.length >= 2, `editing every card takes several runs (saw ${editRuns.length})`);
    for (const run of editRuns) assert.ok(run.length <= BUDGET.allCalls, `no run makes more than ${BUDGET.allCalls} calls (saw ${run.length})`);
    for (let i = 0; i < 30; i++) assert.equal(edited(i), 1, `Budget ${i} is edited once`);
    assert.equal((await botInfo()).problem, null);
  }

  // ---- The schedule board's private panel: opening a night, answering on it, and what it keeps private ----
  // Nothing posts a board yet, so these ids can't arrive from Discord; the interactions are sent the way
  // Discord would send them from a board (`bs:` ids) and from the panel it opens (`b:` ids). A poll of its own,
  // in a channel of its own, so the cards and sign-ups above are left as they are.
  {
    const PANEL_CHANNEL = '900000000000000031';
    const NOT_A_CHANNEL_OF_THE_POLL = '900000000000000032';
    const ELSEWHERE = '900000000000000099';
    const [PIA, QUIN, RUE, SOL, NEO, NEW, GHOST, NEO2] = [41, 42, 43, 44, 45, 46, 47, 48].map((n) => `1000000000000000${n}`);
    const quiet = () => new Promise((r) => setTimeout(r, 1800)); // longer than the 1.5s the alarm waits before editing

    const created = await api('POST', '/api/polls', {
      title: 'Panel night',
      mode: 'dates',
      days,
      start: 0,
      end: 0,
      slot: 15,
      tz: TZ,
      realm: TZ,
      roles: ['tank', 'healer', 'dps'],
      classes: ['warrior', 'priest', 'mage', 'rogue'],
      size: 10,
      makeup: { tank: 2, healer: 3 },
    });
    const pid = created.id;
    const pApi = `/api/polls/${pid}`;
    const pAdmin = { 'x-admin-token': created.admin };
    const pia = await joinLinked(pid, PIA, { name: 'Pia', cls: 'warrior', specs: ['protection'] });
    const quin = await joinLinked(pid, QUIN, { name: 'Quin', cls: 'priest', specs: ['holy'] });
    const rue = await joinLinked(pid, RUE, { name: 'Rue', cls: 'mage', specs: ['frost'] });
    const sol = await joinLinked(pid, SOL, { name: 'Sol', cls: 'rogue', specs: ['combat'] });
    const tam = await api('POST', `${pApi}/people`, { add: true, name: 'Tam', cls: 'mage', specs: ['frost'] }, pAdmin);
    const spare = await api('POST', `${pApi}/people`, { add: true, name: 'Una', cls: 'mage', specs: ['frost'] }, pAdmin);
    const bearer = (who) => ({ authorization: `Bearer ${who.token}` });
    const code = (await api('POST', `${pApi}/bot/code`, undefined, pAdmin)).code;
    const connected = await interact({
      type: 2,
      guild_id: GUILD,
      channel_id: PANEL_CHANNEL,
      member: { user: { id: PIA } },
      data: { name: 'muster', options: [{ type: 1, name: 'connect', options: [{ type: 3, name: 'code', value: code }] }] },
    });
    assert.match(connected.body.data.content, /Connected: raid posts for \*\*Panel night\*\*/);
    let from = sent.length;
    await api('PUT', `${pApi}/raid`, { start: `${tomorrow}/1140`, minutes: 120 }, pAdmin);
    const post = await waitFor('the panel poll’s card', (m) => m.method === 'POST' && m.path === `channels/${PANEL_CHANNEL}/messages` && embedText(m).includes('Panel night'), from);
    const cardPath = `channels/${PANEL_CHANNEL}/messages/${post.id}`;
    const cardEdited = (what, since) => waitFor(`the card edited with ${what}`, (m) => m.method === 'PATCH' && m.path === cardPath && what.test(embedText(m)), since);
    const cardEdits = (since) => sent.slice(since).filter((m) => m.method === 'PATCH' && m.path === cardPath);
    const signupOf = async (who) => (await api('GET', pApi)).signups[`raid/${tomorrow}`]?.people[who.person.id];
    const version = async () => (await api('GET', pApi)).version;

    /** An interaction as Discord sends it from a board or a panel. */
    const via = (user, customId, { values, guild = GUILD, channel = PANEL_CHANNEL, nick } = {}) =>
      interact({
        type: 3,
        guild_id: guild,
        channel_id: channel,
        member: { nick, user: { id: user, username: 'raider' } },
        data: { custom_id: customId, component_type: values ? 3 : 2, ...(values ? { values } : {}) },
      });
    const submit = (user, customId, value, { guild = GUILD } = {}) =>
      interact({
        type: 5,
        guild_id: guild,
        channel_id: PANEL_CHANNEL,
        member: { user: { id: user, username: 'raider' } },
        data: { custom_id: customId, components: [{ type: 1, components: [{ type: 4, custom_id: 'note', value }] }] },
      });
    const night = `${pid}:${POLL_RAID}:${tomorrow}`;
    const menu = `bs:${PANEL_CHANNEL}:0`;
    const openBy = (user, extra) => via(user, menu, { values: [night], ...extra });
    const panelId = (press) => `b:${pid}:${POLL_RAID}:${tomorrow}:${press}`;
    const words = (body) => JSON.stringify(body.data.embeds ?? []);
    const labels = (body) => (body.data.components ?? []).flatMap((row) => row.components).map((c) => c.label);
    const button = (body, label) => buttonsOf(body.data).find((b) => b.label === label)?.custom_id;
    /** A reply that updates the panel: no leftover text, one embed, and buttons that are the panel's own. */
    const assertPanel = (res, what) => {
      assert.equal(res.status, 200, what);
      assert.equal(res.body.type, 7, `${what}: updates the panel in place`);
      assert.equal(res.body.data.content, '', `${what}: no words left from an ask`);
      assert.equal(res.body.data.embeds.length, 1, `${what}: one embed`);
      assert.ok(buttonsOf(res.body.data).filter((b) => b.custom_id).every((b) => b.custom_id.startsWith('b:')), `${what}: buttons are the panel’s`);
    };
    /** An ask that takes the panel's place: its own words, and the roster embed cleared. */
    const assertAsk = (res, what) => {
      assert.equal(res.body.type, 7, `${what}: replaces the panel`);
      assert.deepEqual(res.body.data.embeds, [], `${what}: the old roster is cleared`);
      assert.ok(res.body.data.content, `${what}: it asks`);
      assert.ok(buttonsOf(res.body.data).every((b) => b.custom_id.startsWith('b:')), `${what}: the answers come back as panel presses`);
    };

    // The officer is picked by the maker; the card for the night is already up.
    await api('PUT', `${pApi}/officers/${rue.person.id}`, undefined, pAdmin);

    // (a) A press on the card is what it was: the card is edited in place, asks are new private messages, ids stay 'm:'.
    {
      const cardButtons = buttonsOf(post.body);
      const cardIn = await via(QUIN, cardButtons.find((b) => b.label === 'in').custom_id);
      assert.equal(cardIn.body.type, 7);
      assert.match(embedText(cardIn.body.data), /Quin · priest/);
      assert.equal(cardIn.body.data.content, undefined, 'the card carries no panel text');
      const cardLate = await via(QUIN, cardButtons.find((b) => b.label === 'late').custom_id);
      assert.equal(cardLate.body.type, 4, 'late is a new private message under the card');
      assert.equal(cardLate.body.data.embeds, undefined);
      assert.ok(buttonsOf(cardLate.body.data).every((b) => b.custom_id.startsWith('m:')), 'whose answers are still card presses');
      const cardNote = await via(QUIN, cardButtons.find((b) => b.label === 'add note').custom_id);
      assert.equal(cardNote.body.type, 9);
      assert.match(cardNote.body.data.custom_id, /^m:/);
      const cardStranger = await via(NEO, cardButtons.find((b) => b.label === 'in').custom_id, { nick: 'Neo' });
      assert.equal(cardStranger.body.type, 4, 'an unlinked account is asked in a new message');
      assert.ok(buttonsOf(cardStranger.body.data).filter((c) => c.type === 3).every((c) => /^[cj]:/.test(c.custom_id) && !c.custom_id.endsWith(':b')), 'with the ids it always had');
      assert.equal((await signupOf(quin)).status, 'in');
    }

    // (b) Opening a night, from the menu and from the one-night button, shows the panel and records nothing.
    const before = await version();
    const people = (await api('GET', pApi)).people.length;
    const opened = await openBy(PIA);
    assert.equal(opened.body.type, 4, 'a new private message');
    assert.equal(opened.body.data.flags, 64, 'only the opener sees it');
    assert.match(words(opened.body), /Panel night/);
    assert.match(words(opened.body), /You haven’t answered yet/);
    assert.deepEqual(labels(opened.body), ['in', 'late', 'maybe', 'out', 'role / spec', 'on my alt', 'add note', 'muster']);
    assert.ok(buttonsOf(opened.body.data).filter((b) => b.custom_id).every((b) => /^b:[a-z0-9]{8}:raid:\d{4}-\d{2}-\d{2}:/.test(b.custom_id)), 'whose buttons are panel presses');
    const oneNight = await via(PIA, `bs:${PANEL_CHANNEL}:${night}`);
    assert.equal(oneNight.body.type, 4);
    assert.equal(oneNight.body.data.flags, 64);
    assert.equal(words(oneNight.body), words(opened.body), 'the one-night button opens the same panel');
    assert.equal(await signupOf(pia), undefined, 'looking signs no one up');
    assert.equal(await version(), before, 'and changes nothing');

    // (c) In, maybe and out on the panel: the panel updates with the viewer's answer, it is stored, and the card follows.
    from = sent.length;
    let res = await via(PIA, panelId('in'));
    assertPanel(res, 'in');
    assert.match(words(res.body), /You’re in, with a seat/);
    assert.match(words(res.body), /Pia · warrior/);
    assert.equal((await signupOf(pia)).status, 'in', 'stored');
    await cardEdited(/Pia · warrior/, from);
    from = sent.length;
    res = await via(PIA, panelId('tentative'));
    assertPanel(res, 'maybe');
    assert.match(words(res.body), /You said maybe/);
    assert.equal((await signupOf(pia)).status, 'tentative');
    await cardEdited(/Maybe 1/, from);
    from = sent.length;
    res = await via(PIA, panelId('out'));
    assertPanel(res, 'out');
    assert.match(words(res.body), /You said you’re out/);
    assert.equal((await signupOf(pia)).status, 'out');
    await cardEdited(/Out 1/, from);
    res = await via(PIA, panelId('in'));
    assert.match(words(res.body), /You’re in, with a seat/);
    res = await via(PIA, panelId('refresh'));
    assertPanel(res, 'refresh');
    assert.match(words(res.body), /You’re in, with a seat/, 'refresh rebuilds from what is stored');

    // (d) Late, then a spec, then an alt: each ask takes the panel's place and its answer returns to the panel.
    from = sent.length;
    res = await via(PIA, panelId('late'));
    assertAsk(res, 'late');
    assert.deepEqual(labels(res.body), ['15 min', '30 min', '45 min', '1 hour', '1.5 hours']);
    res = await via(PIA, button(res.body, '30 min'));
    assertPanel(res, 'late30');
    assert.match(words(res.body), /Pia · warrior \(30m late\)/, 'the panel shows the lateness');
    assert.deepEqual(await signupOf(pia).then((s) => [s.status, s.late]), ['late', 30]);
    await cardEdited(/Pia · warrior \(30m late\)/, from);
    from = sent.length;
    res = await via(PIA, panelId('spec'));
    assertAsk(res, 'spec');
    assert.ok(labels(res.body).includes('fury (dps)'));
    res = await via(PIA, button(res.body, 'fury (dps)'));
    assertPanel(res, 'spec1');
    assert.match(words(res.body), /Pia · fury warrior/);
    assert.deepEqual((await signupOf(pia)).specs, ['fury']);
    await cardEdited(/Pia · fury warrior/, from);
    res = await via(PIA, panelId('spec'));
    res = await via(PIA, button(res.body, 'my usual'));
    assertPanel(res, 'usual');
    assert.doesNotMatch(words(res.body), /fury/);
    assert.ok(!(await signupOf(pia)).specs?.length, 'back to the usual spec');
    res = await via(PIA, panelId('alt'));
    assert.equal(res.body.type, 4, 'with no alt there is nothing to pick: a note says so');
    assert.match(res.body.data.content, /haven’t added an alt/);
    const savedAlts = await api('PUT', `${pApi}/people/${pia.person.id}`, { alts: [{ name: 'Piabel', cls: 'priest', specs: ['holy'] }] }, bearer(pia));
    assert.equal(savedAlts.person.alts.length, 1);
    res = await via(PIA, panelId('alt'));
    assertAsk(res, 'alt');
    assert.deepEqual(labels(res.body), ['Piabel · priest', 'Pia (main)']);
    from = sent.length;
    res = await via(PIA, button(res.body, 'Piabel · priest'));
    assertPanel(res, 'alt');
    assert.match(words(res.body), /Piabel \(Pia\)/);
    await cardEdited(/Piabel \(Pia\)/, from);
    res = await via(PIA, panelId('alt'));
    res = await via(PIA, button(res.body, 'Pia (main)'));
    assertPanel(res, 'main');
    assert.doesNotMatch(words(res.body), /Piabel/);
    res = await via(PIA, panelId('in'));
    assert.match(words(res.body), /You’re in, with a seat/);

    // (e) The note: a form with a panel id; submitting it answers by updating the panel with the viewer's own note.
    from = sent.length;
    res = await via(PIA, panelId('note'));
    assert.equal(res.body.type, 9, 'a form');
    assert.equal(res.body.data.custom_id, panelId('note'), 'with a panel id');
    res = await submit(PIA, res.body.data.custom_id, 'can tank');
    assertPanel(res, 'the note');
    assert.match(words(res.body), /can tank/, 'the viewer sees their own note');
    assert.equal((await signupOf(pia)).note, 'can tank');
    await cardEdited(/can tank/, from);
    assert.equal((await submit(QUIN, panelId('note'), 'x'.repeat(5))).body.type, 7);
    assert.equal((await signupOf(quin)).note, 'xxxxx');

    // (f) A member's panel keeps others' notes and who is out to themselves; an officer's shows them; standing the officer down shows on their next press.
    await api('PUT', `${pApi}/signups/${POLL_RAID}/${tomorrow}/${sol.person.id}`, { status: 'out', note: 'family thing' }, bearer(sol));
    const memberPanel = words((await openBy(QUIN)).body);
    assert.doesNotMatch(memberPanel, /family thing|Sol|can tank/, 'a member sees neither others’ notes nor who is out');
    assert.match(memberPanel, /1 can’t make it/, 'only how many');
    assert.match(memberPanel, /xxxxx/, 'but their own note');
    assert.match(memberPanel, /Pia · warrior/, 'names and classes of who is coming are shown');
    const officerPanel = words((await openBy(RUE)).body);
    assert.match(officerPanel, /Sol · rogue — \*family thing\*/, 'an officer sees who is out, with their note');
    assert.match(officerPanel, /can tank/, 'and the others’ notes');
    assert.match(words((await via(RUE, panelId('refresh'))).body), /family thing/, 'a panel already open stays an officer’s until their next press');
    await api('DELETE', `${pApi}/officers/${rue.person.id}`, undefined, pAdmin);
    res = await via(RUE, panelId('refresh'));
    assertPanel(res, 'refresh after standing down');
    assert.doesNotMatch(words(res.body), /family thing|Sol|can tank/, 'stood down: the next press shows the member’s panel');
    assert.doesNotMatch(words((await openBy(RUE)).body), /family thing/);
    assert.match(words((await via(SOL, panelId('refresh'))).body), /family thing/, 'someone’s own note is always theirs to see');

    // (h) An account muster doesn't know: opening just shows the night; pressing starts claim-or-join, and ends on the panel.
    const peopleBefore = (await api('GET', pApi)).people.length;
    const versionBefore = await version();
    from = sent.length;
    res = await openBy(NEO, { nick: 'Neo' });
    assert.equal(res.body.type, 4);
    assert.match(words(res.body), /You haven’t answered yet/, 'sees the night, with no answer of their own');
    assert.deepEqual(labels(res.body), ['in', 'late', 'maybe', 'out', 'role / spec', 'on my alt', 'add note', 'muster']);
    assert.doesNotMatch(words(res.body), /family thing|Sol/);
    assert.equal(await version(), versionBefore, 'looking changes nothing');
    assert.equal((await api('GET', pApi)).people.length, peopleBefore, 'and links no one');
    res = await via(NEO, panelId('in'), { nick: 'Neo' });
    assert.equal(res.body.type, 7, 'the panel becomes the question');
    assert.deepEqual(res.body.data.embeds, []);
    assert.match(res.body.data.content, /doesn’t know your Discord account/);
    const asks = buttonsOf(res.body.data).filter((c) => c.type === 3);
    const claim = asks.find((c) => c.custom_id.startsWith('c:'));
    const join = asks.find((c) => c.custom_id.startsWith('j:'));
    assert.ok(claim.custom_id.endsWith(':in:b') && join.custom_id.endsWith(':in:b') && claim.custom_id.length <= 100, 'both say they came from a panel');
    assert.ok(claim.options.some((o) => o.value === tam.person.id));
    assert.equal(await signupOf(tam), undefined, 'asking signs no one up');
    res = await via(NEO, claim.custom_id, { values: [tam.person.id], nick: 'Neo' });
    assert.equal(res.body.type, 7);
    assert.match(res.body.data.content, /Linked as \*\*Tam\*\* and signed you in/);
    assert.match(words(res.body), /You’re in/, 'back on the panel, signed in');
    assert.deepEqual(buttonsOf(res.body.data).filter((b) => b.custom_id).map((b) => b.custom_id.slice(0, 2)), ['b:', 'b:', 'b:', 'b:', 'b:', 'b:', 'b:']);
    assert.equal((await signupOf(tam)).status, 'in', 'recorded as the button they pressed');
    await cardEdited(/Tam · mage/, from);
    // Joining with a class, from a panel, as "maybe".
    res = await via(NEW, panelId('tentative'), { nick: 'Wren' });
    const joinAsk = buttonsOf(res.body.data).find((c) => c.type === 3 && c.custom_id.startsWith('j:'));
    assert.ok(joinAsk, 'a class to pick');
    assert.deepEqual(buttonsOf(res.body.data).find((c) => c.custom_id?.startsWith('c:')).options.map((o) => o.value), [spare.person.id], 'and the names still unclaimed: Tam, taken, is gone from the list');
    res = await via(NEW, joinAsk.custom_id, { values: ['warrior'], nick: 'Wren' });
    assert.equal(res.body.type, 7);
    assert.match(res.body.data.content, /Which spec on your warrior/);
    const spec = buttonsOf(res.body.data).find((b) => b.label === 'fury');
    assert.ok(spec.custom_id.endsWith(':b'), 'which spec still knows it came from a panel');
    res = await via(NEW, spec.custom_id, { nick: 'Wren' });
    assert.equal(res.body.type, 7);
    assert.match(res.body.data.content, /Added \*\*Wren\*\* \(fury warrior\) and signed you as a maybe/);
    assert.match(words(res.body), /You said maybe/);
    const wren = (await api('GET', pApi)).people.find((p) => p.name === 'Wren');
    assert.equal((await signupOf({ person: wren })).status, 'tentative');
    await cardEdited(/Wren · warrior/, from);
    // Late from an unlinked account: linked first, then asked how late on the panel's own message.
    res = await via(NEO, panelId('late'));
    assert.equal(res.body.type, 7, 'now linked: how late, on the panel');
    assertAsk(res, 'late after linking');

    // (i) Refused without a trace: the wrong server, a channel the poll doesn't post to, ids that aren't ours, and polls that aren't this one.
    const other = await api('POST', '/api/polls', { title: 'Not connected', mode: 'dates', days, start: 0, end: 0, slot: 15, tz: TZ, realm: TZ, roles: ['tank', 'healer', 'dps'], classes: ['warrior'], size: 10, makeup: {} });
    const otherState = await api('GET', `/api/polls/${other.id}`);
    const refusedState = async () => JSON.stringify([(await api('GET', pApi)).signups, await version()]);
    const stateBefore = await refusedState();
    from = sent.length;
    const refused = (res, what) => {
      assert.equal(res.status, 200, `${what}: answered, not a 500`);
      assert.equal(res.body.type, 4, `${what}: a new private message`);
      assert.equal(res.body.data.flags, 64, `${what}: only for them`);
      assert.equal(res.body.data.embeds, undefined, `${what}: no panel`);
    };
    refused(await openBy(PIA, { guild: ELSEWHERE }), 'a night opened from another server');
    refused(await via(PIA, panelId('out'), { guild: ELSEWHERE }), 'a panel pressed in another server');
    refused(await via(NEO, panelId('in'), { guild: ELSEWHERE }), 'an unlinked account in another server');
    refused(await submit(PIA, panelId('note'), 'elsewhere', { guild: ELSEWHERE }), 'a note from another server');
    refused(await via(PIA, `bs:${NOT_A_CHANNEL_OF_THE_POLL}:0`, { values: [night] }), 'a board in a channel the poll doesn’t post to');
    refused(await via(PIA, `bs:${NOT_A_CHANNEL_OF_THE_POLL}:${night}`), 'a one-night button in such a channel');
    refused(await via(PIA, `bs:${PANEL_CHANNEL}:${other.id}:${POLL_RAID}:${tomorrow}`), 'a night of a poll that is not connected');
    refused(await via(PIA, `b:${other.id}:${POLL_RAID}:${tomorrow}:in`), 'a panel press for a poll that is not connected');
    refused(await via(PIA, `bs:${PANEL_CHANNEL}:zzzzzzzz:${POLL_RAID}:${tomorrow}`), 'a poll that does not exist');
    // The poll the earlier sections connected, in this server but to another channel: its night can't be opened from this channel.
    refused(await via(PIA, `bs:${PANEL_CHANNEL}:${pollId}:${POLL_RAID}:${tomorrow}`), 'another connected poll’s night, from a channel it doesn’t post to');
    // A team's nights are posted in the team's own channel, so they can't be opened from the poll's main one.
    refused(await via(PIA, `bs:${CHANNEL}:${pollId}:${alt.id}:${tomorrow}`), 'a team’s night opened from a channel its nights aren’t posted in');
    // A claim begun on a panel and finished from another server links no one.
    const strayClaim = await via(NEO2, `c:${pid}:${POLL_RAID}:${tomorrow}:in:b`, { guild: ELSEWHERE, values: [spare.person.id] });
    assert.equal(strayClaim.body.type, 7, 'the question is replaced by the refusal');
    assert.match(strayClaim.body.data.content, /isn’t connected to this server/);
    assert.deepEqual(strayClaim.body.data.components, []);
    assert.equal(await refusedState(), stateBefore, 'none of it was recorded');
    assert.ok(!(await api('GET', pApi)).people.find((p) => p.id === spare.person.id).discord, 'and no name was claimed');
    assert.equal(JSON.stringify((await api('GET', `/api/polls/${other.id}`)).signups), JSON.stringify(otherState.signups), 'in the other poll either');
    for (const [id, values] of [
      ['bs:', undefined],
      ['bs:abc', ['x']],
      [`bs:${PANEL_CHANNEL}:0`, undefined],
      [`bs:${PANEL_CHANNEL}:0`, []],
      [`bs:${PANEL_CHANNEL}:0`, ['nonsense']],
      [`bs:${PANEL_CHANNEL}:0`, [`${pid}:${POLL_RAID}:2026-02-31`]],
      [`bs:${PANEL_CHANNEL}:0`, [5]],
      [`bs:${PANEL_CHANNEL}:0`, [`${night}:extra`]],
      [`bs:${PANEL_CHANNEL}:${'1'.repeat(300)}`, undefined],
      [`bs:${'1'.repeat(300)}:0`, [night]],
      [`bs:${PANEL_CHANNEL}:${pid}:${POLL_RAID}:${tomorrow};drop`, undefined],
      ['b:', undefined],
      [`b:${pid}:${POLL_RAID}:${tomorrow}`, undefined],
      [`b:${pid}:${POLL_RAID}:${tomorrow}:in:extra`, undefined],
      [`b:${pid}:${POLL_RAID}:${tomorrow}:late7`, undefined],
      [`b:${pid}:${POLL_RAID}:${tomorrow}:late99`, undefined],
      [`b:${pid}:${POLL_RAID}:${tomorrow}:IN`, undefined],
      [`b:${pid}:${POLL_RAID}:2026-02-31:in`, undefined],
      [`b:${pid}:${POLL_RAID}:2026-12-9:in`, undefined],
      [`b:${pid.toUpperCase()}:${POLL_RAID}:${tomorrow}:in`, undefined],
      [`b:${pid}:${'x'.repeat(40)}:${tomorrow}:in`, undefined],
      [`b:${'a'.repeat(500)}`, undefined],
      [`b:${pid}:${POLL_RAID}:${tomorrow}:in${':b'.repeat(80)}`, undefined],
      [`b:${pid}:${POLL_RAID}:${tomorrow}:in\n`, undefined],
      [`c:${pid}:${POLL_RAID}:${tomorrow}:in:b:b`, [tam.person.id]],
      [`s:${pid}:${POLL_RAID}:${tomorrow}:in:${'x'.repeat(30)}:1:b`, undefined],
    ]) {
      refused(await via(PIA, id, { values }), id.slice(0, 60));
    }
    for (const id of ['b:', `b:${pid}:${POLL_RAID}:${tomorrow}:in`, `b:${pid}:${POLL_RAID}:${tomorrow}:late30`, `b:${'a'.repeat(500)}`, `bs:${PANEL_CHANNEL}:0`]) {
      const form = await submit(PIA, id, 'sneaky');
      assert.equal(form.status, 200, `a form with ${id.slice(0, 40)}: not a 500`);
      assert.equal(form.body.type, 4);
      assert.match(form.body.data.content, /older muster/);
    }
    assert.equal(await refusedState(), stateBefore, 'and none of those recorded anything');
    await quiet();
    assert.equal(cardEdits(from).length, 0, 'nor marked the night to be drawn again');

    // (g) A night called off, then taken off the schedule, while a panel for it is open: nothing is recorded and the panel says so.
    const answerBefore = await signupOf(pia);
    from = sent.length;
    await api('PUT', `${pApi}/raid`, { start: `${tomorrow}/1140`, minutes: 120, skips: [tomorrow] }, pAdmin);
    await cardEdited(/Called off/, from);
    const calledOffVersion = await version();
    for (const press of ['out', 'tentative', 'late30', 'spec', 'alt', 'refresh']) {
      res = await via(PIA, panelId(press));
      assert.equal(res.body.type, 7, `${press} after the night was called off: updates the panel`);
      assert.match(words(res.body), /Called off: Panel night/, `${press}: the called-off view`);
      assert.deepEqual(buttonsOf(res.body.data).map((b) => b.label), ['open muster'], `${press}: only the way to muster`);
      assert.equal(await version(), calledOffVersion, `${press}: nothing recorded`);
    }
    assert.equal((await submit(PIA, panelId('note'), 'late news')).body.type, 7);
    res = await via(GHOST, panelId('in'));
    assert.match(words(res.body), /Called off/, 'an unlinked account is not asked to claim a name for a night that is off');
    assert.equal(await version(), calledOffVersion, 'nothing was recorded');
    assert.deepEqual(await signupOf(pia), answerBefore, 'Pia’s answer is as it was');
    from = sent.length;
    await api('DELETE', `${pApi}/raid`, undefined, pAdmin);
    for (const press of ['in', 'refresh']) {
      res = await via(PIA, panelId(press));
      assert.equal(res.body.type, 7, `${press} after the night was taken off the schedule`);
      assert.match(words(res.body), /This night isn’t coming up any more/);
      assert.deepEqual(buttonsOf(res.body.data).map((b) => b.label), ['open muster']);
    }
    assert.equal((await submit(PIA, panelId('note'), 'late news')).body.type, 7);
    assert.deepEqual(await signupOf(pia), answerBefore, 'still nothing recorded');
    assert.equal((await (await openBy(PIA)).body.data.embeds[0].title), 'This night isn’t coming up any more', 'opening it from an old board says the same');
  }

  // ---- The organizer tab, connected and not, on a phone and a desktop ----
  for (const [name, viewport] of [
    ['phone', { width: 390, height: 844 }],
    ['desktop', { width: 1280, height: 900 }],
  ]) {
    const context = await browser.newContext({ viewport, timezoneId: TZ, deviceScaleFactor: 2 });
    await context.addInitScript(() => localStorage.setItem('muster:tour', 'done'));
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${BASE}/e/${pollId}#admin=${admin}`);
    await page.click('.tabs button:text("organizer")');
    await page.waitForSelector('.org-discord .org-bot');
    assert.match(await page.locator('.org-discord').innerText(), /Raid posts go to #raids in Lamplight/);
    assert.match(await page.locator('.org-discord').innerText(), /Not linked yet \(1\): Fay/);
    const ping = page.locator('.org-discord label', { hasText: 'New posts for Thursday 10 ping' }).locator('select');
    assert.equal(await ping.inputValue(), ROLE, 'the team’s role is picked');
    const altCh = page.locator('.org-discord label', { hasText: 'Channel for Alt run' }).locator('select');
    assert.equal(await altCh.inputValue(), ALT_CHANNEL, 'the team’s channel override is shown');
    await page.locator('.org-discord').scrollIntoViewIfNeeded();
    await page.locator('.org-discord').screenshot({ path: `${SHOTS}bot-connected-${name}.png` });
    await typeCheck(page, `bot-connected-${name}`);

    const { id: freshId, admin: freshAdmin } = await api('POST', '/api/polls', { title: 'Onyxia', mode: 'weekly', days: ['w4'], start: 1200, end: 1380, slot: 30, tz: TZ });
    await page.goto(`${BASE}/e/${freshId}#admin=${freshAdmin}`);
    await page.click('.tabs button:text("organizer")');
    await page.click('.org-discord button:text("get a code to connect a channel")');
    const command = await page.locator('.org-command code').innerText();
    assert.match(command, new RegExp(`^/muster connect code:${freshId}-[\\w-]{12}$`), 'the command to send in Discord');
    await page.locator('.org-discord').screenshot({ path: `${SHOTS}bot-connect-${name}.png` });
    await typeCheck(page, `bot-connect-${name}`);
    if (name === 'phone') {
      // Sending it in Discord: the tab notices on its own.
      const fresh = await connect(command.replace('/muster connect code:', ''));
      assert.match(fresh.body.data.content, /Onyxia/);
      await page.waitForSelector('.org-discord .org-bot', { timeout: 10_000 });
    }
    assert.deepEqual(errors, [], `no page errors on the ${name}`);
    await context.close();
  }

  typeReport('bot');
  console.log('bot e2e: all checks passed');
} finally {
  await browser.close();
  fake.close();
  try {
    process.kill(-server.pid, 'SIGTERM');
  } catch {
    // Already gone.
  }
  rmSync(store, { recursive: true, force: true });
}
