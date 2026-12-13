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

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const PUBLIC_HEX = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');

// ---- The stand-in for Discord ----
const sent = []; // { method, path, body }
let discordUser = null;
let nextMessage = 1;
const deleted = new Set(); // posts someone deleted in Discord: editing them is a 404
const fake = createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  let raw = '';
  req.on('data', (d) => (raw += d));
  req.on('end', () => {
    const reply = (status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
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
    sent.push({ method: req.method, path, body });
    if (path === `guilds/${GUILD}`) return reply(200, { id: GUILD, name: 'Lamplight' });
    if (path === `channels/${CHANNEL}`) return reply(200, { id: CHANNEL, name: 'raids', guild_id: GUILD });
    if (path === `channels/${ALT_CHANNEL}`) return reply(200, { id: ALT_CHANNEL, name: 'alt-raids', guild_id: GUILD });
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
    if (req.method === 'POST' && /^channels\/[\w-]+\/messages$/.test(path)) return reply(200, { id: `m${nextMessage++}` });
    if (req.method === 'DELETE' && /^channels\/[\w-]+\/messages\/[\w-]+$/.test(path)) {
      const id = path.split('/').pop();
      if (deleted.has(id)) return reply(404, { message: 'Unknown Message', code: 10008 });
      deleted.add(id);
      return res.writeHead(204).end();
    }
    if (req.method === 'PATCH' && deleted.has(path.split('/').pop())) return reply(404, { message: 'Unknown Message', code: 10008 });
    if (req.method === 'PATCH') return reply(200, { id: path.split('/').pop() });
    reply(404, { message: 'Unknown' });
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
