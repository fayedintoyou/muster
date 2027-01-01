// End-to-end run of the Discord bot against `wrangler dev`, with a stand-in for Discord: it signs
// interactions with its own Ed25519 key, the way Discord does, and records every post, edit and private
// message the bot sends. An organizer connects a channel with a code, raid nights post with sign-up buttons
// and pings, taps sign people up, the web and the card stay in step, and changes are announced. The
// guild tab's Discord section is checked in Chrome. Screenshots go to e2e/shots/.

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createServer as createPortProbe } from 'node:net';
import { fileURLToPath } from 'node:url';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

let startedAt = Date.now();
const POLL_RAID = 'raid';

// Each part has its own Worker and Discord stand-in. Board and notices use the local
// clock entry to cross raid boundaries. E2E_ONLY=<part> runs one part in isolation.
const PARTS = {
  cards: 'cards, taps and notices for the poll’s raids, then the guild tab in Chrome (it reads what they left)',
  queue: 'private messages, retries and the schedule board’s private panel',
  board: 'the schedule board from switching it on to switching it off',
  boards: 'a team’s board, what Discord says about a board, changes while one is posted, and many nights',
  notices: 'reminders, the weekly heads-up, the officer’s ask, and taking boards down',
  manage: 'Details on a raid post, and an organizer’s Manage signups',
};
const ONLY = process.env.E2E_ONLY;
if (ONLY !== undefined && !(ONLY in PARTS)) throw new Error(`E2E_ONLY is one of ${Object.keys(PARTS).join(', ')}`);
/** Whether this process runs the part. */
const inPart = (part) => ONLY === part;

// One turn for the whole run: the parts it starts are inside it.
await takeTurn();
startedAt = Date.now();

if (!ONLY) {
  // The driver: one process per part, output of each shown as the part ends, and the rest stopped at the first failure.
  const children = Object.keys(PARTS).map((part) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, E2E_ONLY: part }, stdio: ['ignore', 'pipe', 'pipe'] });
    const mine = { part, child, out: '', started: Date.now() };
    child.stdout.on('data', (d) => (mine.out += d));
    child.stderr.on('data', (d) => (mine.out += d));
    mine.done = new Promise((resolve) => child.on('close', (code, signal) => resolve({ ...mine, code: signal ? 1 : code, seconds: (Date.now() - mine.started) / 1000 })));
    return mine;
  });
  const stopAll = () =>
    children.forEach((c) => {
      if (c.child.exitCode !== null || c.child.signalCode !== null) return;
      c.stopped = true;
      c.child.kill('SIGTERM');
    });
  process.on('SIGINT', () => (stopAll(), process.exit(130)));
  process.on('SIGTERM', () => (stopAll(), process.exit(143)));
  let failed = false;
  const results = [];
  await Promise.all(
    children.map(async (c) => {
      const r = await c.done;
      const verdict = r.code === 0 ? 'passed' : c.stopped ? 'stopped, another part failed' : 'FAILED';
      if (r.code !== 0 && !c.stopped) {
        failed = true;
        stopAll();
      }
      results.push({ ...r, verdict });
      console.log(`\n===== ${r.part}: ${verdict} in ${r.seconds.toFixed(1)}s =====\n${r.out.trimEnd()}`);
    }),
  );
  console.log(`\n${results.map((r) => `${r.seconds.toFixed(1).padStart(7)}s  ${r.part}${r.code === 0 ? '' : ` (${r.verdict})`}`).join('\n')}`);
  console.log(`${((Date.now() - startedAt) / 1000).toFixed(1).padStart(7)}s  total, the parts at once`);
  console.log(failed ? 'bot e2e: FAILED' : 'bot e2e: all checks passed');
  process.exit(failed ? 1 : 0);
}
import { chromium } from 'playwright-core';
import { typeCheck, typeReport } from './type.mjs';
import { takeTurn } from '../scripts/turn.mjs';

const CHROME =
  process.env.CHROME ??
  (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : '/usr/bin/google-chrome');
const SHOTS = new URL('./shots/', import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });

// The Worker runs the bot's waits on a faster clock here (BOT_WAIT_SPEED and BOT_QUICK_SPEED in worker/poll-object.ts),
// so what a test waits for shows in seconds. The long ones (retry backoffs, the token hold, how long Discord remembers a
// nonce) run WAIT_SPEED times faster. The short ones (the 1.5 seconds it gathers changes for, the 5 between edits of one
// board) only QUICK_SPEED times: several presses must still land inside one, and a hundredfold would leave 15 ms.
const WAIT_SPEED = 100;
const QUICK_SPEED = 5;
const DEBOUNCE = 1500 / QUICK_SPEED; // how long the alarm waits after a change before it acts on it
const EDIT_GAP = 5000 / QUICK_SPEED; // how long after an edit of a board message the next may go
const NONCE_MS = (5 * 60_000) / WAIT_SPEED; // how long the bot trusts a post's nonce to find it again in Discord
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** A test's own pacing, scaled as the bot's short waits are: presses that were 2 s apart against its 1.5 s wait. */
const pace = (ms) => ms / QUICK_SPEED;
/**
 * A wait to see that nothing more happens: the bot's own short wait, shortened as the Worker shortens it, plus a
 * fixed margin for the bot's calls to the stand-in and a busy machine.
 */
const nap = (ms) => sleep(pace(ms) + 400);

const GUILD = '900000000000000001';
const CHANNEL = '900000000000000002';
const CHAT = '900000000000000088';
const ALT_CHANNEL = '900000000000000008';
const ROLE = '900000000000000003';
const ANA = '100000000000000001';
const BO = '100000000000000002';
const CY = '100000000000000003';
const STRANGER = '100000000000000009';
const NEWCOMER = '100000000000000010';
const DRUID = '100000000000000011';
const APPLICATION = '1575719104306880626'; // DISCORD_CLIENT_ID in wrangler.jsonc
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
const nonces = new Map(); // `${channel}:${nonce}` -> message id: a second post with the same nonce and enforce_nonce gets the first message back, as Discord does
const pinned = new Set(); // `${channel}/${message}`
const dismissed = []; // { method, path, authorization, at }: private replies removed through their interaction's token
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
    // A private reply is removed with its interaction's token, not the bot's.
    if (req.method === 'DELETE' && path.startsWith('webhooks/')) {
      dismissed.push({ method: req.method, path, authorization: req.headers.authorization, at: Date.now() });
      return res.writeHead(204).end();
    }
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
    // The channels the schedule board tests use.
    const boardChannel = path.match(/^channels\/(9000000000001\d\d)$/);
    if (req.method === 'GET' && boardChannel) return reply(200, { id: boardChannel[1], name: `board-${boardChannel[1].slice(-3)}`, guild_id: GUILD });
    if (path === `guilds/${GUILD}/channels`) {
      return reply(200, [
        { id: CHANNEL, name: 'raids', type: 0, position: 1 },
        { id: CHAT, name: 'team-chat', type: 0, position: 4 },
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
      // One bot posts everywhere, so a nonce is remembered across channels, as Discord remembers it per author.
      const nonceKey = body?.nonce && body.enforce_nonce ? String(body.nonce) : null;
      if (nonceKey && nonces.has(nonceKey)) {
        call.id = nonces.get(nonceKey);
        call.deduped = true;
        return reply(200, { id: call.id });
      }
      call.id = `m${nextMessage++}`;
      if (nonceKey) nonces.set(nonceKey, call.id);
      // A rule can lose the answer: Discord has made the message and the bot never hears.
      if (call.dropAnswer) return res.socket.destroy();
      return reply(200, { id: call.id });
    }
    if (req.method === 'PUT' && /^channels\/[\w-]+\/messages\/pins\/[\w-]+$/.test(path)) {
      const [, channel, , , message] = path.split('/');
      pinned.add(`${channel}/${message}`);
      return res.writeHead(204).end();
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
/** A port nothing is listening on. */
const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createPortProbe();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address();
      probe.close(() => resolve(free));
    });
  });
let BASE;
let server;
let logs = '';
// When the driver stops this part (another failed), the Worker goes with it.
const stopWorker = () => {
  try {
    process.kill(-server.pid, 'SIGTERM');
  } catch {
    // Already gone.
  }
};
process.on('SIGTERM', () => (stopWorker(), rmSync(store, { recursive: true, force: true }), process.exit(1)));
// The parts of a run each start a Worker at the same moment, and so can another checkout's suite on this machine. Of
// everything wrangler listens on, only two sockets have a port of ours to choose: the Worker's, taken from the OS just
// before it starts, and the inspector's, which is 9229 unless told otherwise (then the next free one it finds, which two
// starting together both find: "Address already in use (socket "direct:1:default")"). Nothing here uses the inspector,
// so it is given port 0 and the OS picks one when workerd binds it. A port handed out and then taken before wrangler
// binds it still says so at once, and starts again on others.
for (let attempt = 1; ; attempt++) {
  const port = await freePort();
  BASE = `http://127.0.0.1:${port}`;
  const vars = {
    DISCORD_ORIGIN: `http://127.0.0.1:${fake.address().port}`,
    DISCORD_CLIENT_SECRET: 'e2e-secret',
    DISCORD_BOT_TOKEN: 'e2e-bot-token',
    DISCORD_PUBLIC_KEY: PUBLIC_HEX,
    SITE_ORIGIN: BASE,
    BOT_WAIT_SPEED: String(WAIT_SPEED), // the bot's own retry and token-hold waits run 100 times faster, so giving up shows in seconds
    BOT_QUICK_SPEED: String(QUICK_SPEED), // and its short ones five times
    BOT_TEST_CLOCK: '1', // lets a test set the clock the weekly heads-up goes by (settings `digestClock`, in milliseconds): the date can't be moved here
  };
  logs = '';
  const entry = inPart('board') || inPart('boards') || inPart('notices') || inPart('manage') ? ['e2e/clock-worker.ts'] : [];
  server = spawn(
    'npx',
    ['wrangler', 'dev', ...entry, '--port', String(port), '--ip', '127.0.0.1', '--inspector-port', '0', '--persist-to', store, ...Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`])],
    { env: { ...process.env, WRANGLER_SEND_METRICS: 'false' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true },
  );
  const started = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve('did not start in 60 seconds'), 60_000);
    const onData = (d) => {
      logs += d;
      if (String(d).includes('Ready on')) resolve('');
      else if (/Address already in use/.test(logs)) resolve('address already in use');
      else return;
      clearTimeout(timer);
    };
    server.stdout.on('data', onData);
    server.stderr.on('data', onData);
  });
  if (!started) break;
  stopWorker();
  if (attempt === 4 || started !== 'address already in use') throw new Error(`wrangler dev ${started}\n${logs.slice(-3000)}`);
}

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
    channel_id: extra.channel ?? CHANNEL,
    member: { nick: extra.nick, user: { id: user, username: extra.username ?? 'raider' } },
    data: { custom_id: customId, component_type: extra.values ? 3 : 2, ...(extra.values ? { values: extra.values } : {}) },
  });

/** Waits for the bot to send something matching, from `after` on in the record. */
async function waitFor(what, test, after = 0, ms = 15_000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const hit = sent.slice(after).find(test);
    if (hit) return hit;
    await sleep(50);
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

// Seconds each section takes, one line per section as it ends and a table at the end, so what is slow shows.
const laps = [];
let lapName = 'start';
let lapAt = Date.now();
function lap(next) {
  const seconds = (Date.now() - lapAt) / 1000;
  if (lapName !== 'start') {
    laps.push([lapName, seconds]);
    console.log(`${seconds.toFixed(1).padStart(7)}s  ${lapName}`);
  }
  lapName = next;
  lapAt = Date.now();
}

const browser = inPart('cards') ? await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] }) : null;
try {
  // ---- A poll, three people linked to Discord and one who isn't ----
  lap('A poll, three people linked to Discord and one who isn\'t');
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
    classes: ['warrior', 'priest', 'mage', 'rogue', 'druid'],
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
  lap('Discord\'s checks: a bad signature is turned away, a PING answered');
  assert.equal((await interact({ type: 1 }, { badSignature: true })).status, 401, 'a bad signature is refused');
  assert.equal((await interact({ type: 1 }, { at: Date.now() - 3_600_000 })).status, 401, 'an old one, replayed, is refused');
  assert.deepEqual((await interact({ type: 1 })).body, { type: 1 }, 'PING gets PONG');

  // ---- Connecting: the organizer gets a code, and /muster connect in the channel uses it ----
  lap('Connecting: the organizer gets a code, and /muster connect in the channel uses it');
  const before = await api('GET', `/api/polls/${pollId}/bot`, undefined, adminHeaders);
  assert.equal(before.link, null, 'not connected yet');
  assert.match(before.invite, /scope=bot\+applications\.commands/, 'an invite to add the bot');
  await assert.rejects(api('GET', `/api/polls/${pollId}/bot`), /403/, 'only organizers see the settings');
  const { code } = await api('POST', `/api/polls/${pollId}/bot/code`, { layout: 'cards' }, adminHeaders);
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

  // Kept outside the skipped sections, since the ones after them use them.
  let mark;
  let alt;
  skipped1: {
  if (!inPart('cards')) break skipped1;
  // ---- A team that pings its role, and its raid tomorrow: posted at once, inside the 6-day lead ----
  lap('A team that pings its role, and its raid tomorrow: posted at once, inside the 6-day lead');
  let state = await api('POST', `/api/polls/${pollId}/teams`, { name: 'Thursday 10', members: [ana.person.id, bo.person.id], size: 10, makeup: { tank: 2, healer: 3 } }, adminHeaders);
  const team = state.teams[0];
  await api('PUT', `/api/polls/${pollId}/bot`, { pings: { [team.id]: ROLE } }, adminHeaders);
  mark = sent.length;
  await api('PUT', `/api/polls/${pollId}/teams/${team.id}/raid`, { start: `${tomorrow}/1200`, minutes: 180 }, adminHeaders);
  const teamPost = await waitFor('the team’s raid post', (m) => m.method === 'POST' && m.path === `channels/${CHANNEL}/messages` && embedText(m).includes('Thursday 10'), mark);
  assert.equal(teamPost.body.content, `<@&${ROLE}>`, 'the new post pings the team’s role');
  assert.deepEqual(teamPost.body.allowed_mentions, { roles: [ROLE] }, 'and only that role');
  // A new player can do this before ever opening a site or answering a raid.
  const posted = await interact({
    type: 2, guild_id: GUILD, channel_id: CHANNEL, member: { user: { id: ANA } }, data: { name: 'raider-menu' },
  });
  assert.deepEqual(buttonsOf(posted.body.data).map(b => b.custom_id), ['raider', 'raider-help']);
  assert.ok(posted.body.data.content.includes(
    'Everything you need works directly in Discord. No external website, downloads or separate account required.',
  ));
  assert.doesNotMatch(JSON.stringify(posted.body.data), /Ana|https?:/);
  const rookie = '100000000000000078';
  const submit = async (custom_id, fields) =>
    interact({
      type: 5,
      guild_id: GUILD,
      channel_id: CHANNEL,
      member: { user: { id: rookie, username: 'Discord alias' } },
      data: {
        custom_id,
        components: Object.entries(fields).map(([id, value]) => ({ type: 1, components: [{ type: 4, custom_id: id, value }] })),
      },
    });
  const welcome = await interact({
    type: 2,
    guild_id: GUILD,
    channel_id: CHANNEL,
    member: { user: { id: rookie } },
    data: { name: 'raider' },
  });
  const guide = await interact({
    type: 2, guild_id: GUILD, channel_id: CHANNEL, member: { user: { id: rookie } }, data: { name: 'raider-help' },
  });
  assert.equal(guide.body.type, 4);
  assert.equal(guide.body.data.flags, 64);
  assert.deepEqual((await press(rookie, 'raider-help')).body, guide.body);
  assert.match(guide.body.data.content, /Claim my character/);
  assert.match(guide.body.data.content, /away first:fri/);
  assert.equal((await press(rookie, 'r:help')).body.type, 7);
  const unrelated = await interact({
    type: 2,
    guild_id: GUILD,
    channel_id: '100000000000000096',
    member: { user: { id: rookie } },
    data: { name: 'raider' },
  });
  assert.match(unrelated.body.data.content, /connected raid channel/);
  assert.equal(welcome.body.type, 4);
  assert.equal(welcome.body.data.flags, 64);
  assert.deepEqual((await press(rookie, 'raider')).body, welcome.body);
  assert.equal((await press(rookie, 'r:join')).body.type, 9);
  assert.match((await submit('r:claim', { name: 'Ana' })).body.data.content, /protected/);
  assert.match((await submit('r:join', { name: 'Sage', cls: 'priest', specs: 'holy, shadow' })).body.data.content, /Welcome/);
  const character = async () => (await api('GET', `/api/polls/${pollId}`)).people.find((p) => p.name === 'Sage');
  assert.match((await press(rookie, 'raider-help')).body.data.content, /linked as \*\*Sage/);
  assert.deepEqual((await character()).specs, ['holy', 'shadow']);
  await submit('r:alt', { name: 'Thorn', cls: 'mage', specs: 'frost' });
  const other = (await character()).alts[0];
  assert.equal(other.name, 'Thorn');
  await submit('r:alt:' + other.id, { name: 'Thorn', cls: 'mage', specs: 'fire' });
  assert.deepEqual((await character()).alts[0].specs, ['fire']);
  await press(rookie, 'r:delete:' + other.id);
  assert.equal((await character()).alts.length, 0);
  assert.equal((await press(rookie, 'r:away')).body.data.flags, 64);
  const range = `r:range:${tomorrow}:`;
  assert.equal((await press(rookie, range + '2')).body.type, 9);
  const dayView = (await press(rookie, 'r:day', { values: [tomorrow] })).body.data;
  const hoursForm = async (view, status) => {
    const choices = (await press(rookie, buttonsOf(view).find(b => b.label === status).custom_id)).body.data;
    const modal = (await press(rookie, buttonsOf(choices).find(b => b.label === 'Choose hours').custom_id)).body;
    assert.equal(modal.type, 9);
    assert.deepEqual(buttonsOf(modal.data).map(input => input.custom_id), ['from', 'to']);
    return modal.data.custom_id;
  };
  const available = await hoursForm(dayView, 'Available');
  assert.deepEqual((await character()).marks, {});
  const savedHours = (await submit(available, { from: '8pm', to: '9pm' })).body.data;
  assert.match(savedHours.content, /8pm – 9pm · Available/);
  const mixed = (await submit(await hoursForm(savedHours, 'If needed'), { from: '20:15', to: '20:30' })).body.data;
  await submit(await hoursForm(mixed, 'Unavailable'), { from: '20:30', to: '21:00' });
  assert.deepEqual((await character()).marks, { [tomorrow + '/1200']: 2, [tomorrow + '/1215']: 1 });
  const webLink = view => buttonsOf(view).find(b => b.label === 'View on Muster')?.url;
  assert.equal(webLink(dayView), `${BASE}/e/${pollId}?view=availability`);
  const group = (await press(rookie, 'r:group', { values: [tomorrow] })).body.data;
  assert.match(group.content, /Sage/);
  assert.equal(webLink(group), `${BASE}/e/${pollId}?view=availability&chart=group`);
  const roster = (await press(rookie, 'r:team:0', { values: [team.id] })).body.data;
  assert.match(roster.content, /Thursday 10/);
  assert.equal(webLink(roster), `${BASE}/e/${pollId}?view=teams&team=${team.id}`);
  const agenda = (await press(rookie, 'r:raids')).body.data;
  assert.match(agenda.content, /unanswered/);
  const night = buttonsOf(agenda)[0].options[0].value;
  const panel = (await press(rookie, 'r:night', { values: [night] })).body.data;
  assert.equal(panel.flags, 64);
  await press(rookie, buttonsOf(panel).find((b) => b.label === 'in').custom_id);
  assert.match((await press(rookie, 'r:mine')).body.data.content, /seated|standby/);
  await api('DELETE', `/api/polls/${pollId}/people/${(await character()).id}`, undefined, adminHeaders);

  const teamButtons = buttonsOf(teamPost.body);
  assert.deepEqual(teamButtons.map((b) => b.label), ['in', 'late', 'maybe', 'out', 'Raider menu', 'role / spec', 'on my alt', 'add note', 'Getting started', 'View on Muster', 'Details']);
  assert.equal(teamButtons[0].emoji.name, '✅', 'sign-up buttons carry clear emojis');
  assert.equal(teamPost.body.embeds[0].url, undefined);
  assert.match(embedText(teamPost), /<:muster_tank:800000000000000001> Tanks 0\/2/, 'custom application emojis show in the embed');
  assert.match(embedText(teamPost), /<t:\d+:F>/, 'times as Discord timestamps');
  assert.match(embedText(teamPost), /8–11pm server time/, 'and in server time');
  const teamMessage = `m${nextMessage - 1}`;
  const button = (label) => teamButtons.find((b) => b.label === label).custom_id;

  // ---- The poll's own raid, which pings everyone here linked to Discord ----
  lap('The poll\'s own raid, which pings everyone here linked to Discord');
  mark = sent.length;
  await api('PUT', `/api/polls/${pollId}/raid`, { start: `${tomorrow}/1140`, minutes: 120 }, adminHeaders);
  const pollPost = await waitFor('the poll raid’s post', (m) => m.method === 'POST' && embedText(m).includes('Barrow Deeps'), mark);
  assert.deepEqual(pollPost.body.allowed_mentions.users.sort(), [ANA, BO, CY], 'each linked person, by mention');
  assert.equal((await api('GET', `/api/polls/${pollId}`)).signups[`raid/${tomorrow}`], undefined, 'posting signs no one up');

  // ---- Taps: in, late with how late, someone muster doesn't know ----
  lap('Taps: in, late with how late, someone muster doesn\'t know');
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
  assert.ok(strangerControls.some(c => c.custom_id === 'raider-help'));
  assert.equal((await press(STRANGER, 'raider-help')).body.type, 4);
  const claimMenu = strangerControls.find((c) => c.type === 3 && c.custom_id.startsWith('c:'));
  const joinMenu = strangerControls.find((c) => c.type === 3 && c.custom_id.startsWith('j:'));
  assert.ok(claimMenu && joinMenu, 'shows both claim-existing-name and pick-class menus');
  assert.ok(claimMenu.options.some((o) => o.value === pim.person.id), 'with the person the organizer added among the names');
  await api('DELETE', `/api/polls/${pollId}/people/${pim.person.id}`, undefined, adminHeaders);
  assert.ok(strangerControls.some(c => c.custom_id === 'raider'));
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
  // A feral druid says which feral: one that deals damage is listed as dps, not as a tank.
  const druidJoin = buttonsOf((await press(DRUID, button('in'), { nick: 'Wren' })).body.data).find((c) => c.type === 3 && c.custom_id.startsWith('j:'));
  const druidSpecs = await press(DRUID, druidJoin.custom_id, { nick: 'Wren', values: ['druid'] });
  assert.deepEqual(buttonsOf(druidSpecs.body.data).map((b) => b.label), ['balance', 'feral tank', 'feral dps', 'restoration'], 'feral comes as tank or dps');
  mark = sent.length;
  await press(DRUID, buttonsOf(druidSpecs.body.data).find((b) => b.label === 'feral dps').custom_id, { nick: 'Wren' });
  const wrenCard = await waitFor('the card edited for Wren', (m) => m.method === 'PATCH' && m.path.endsWith(teamMessage) && embedText(m).includes('Wren · druid'), mark);
  assert.doesNotMatch(embedText(wrenCard), /Tanks[^}]*Wren/, 'a feral dps druid isn’t listed as a tank');
  assert.match(embedText(wrenCard), /DPS[^}]*Wren · druid/, 'but under dps');

  // ---- The web and the card stay in step: Cy signs up on the page ----
  lap('The web and the card stay in step: Cy signs up on the page');
  mark = sent.length;
  await api('PUT', `/api/polls/${pollId}/signups/${team.id}/${tomorrow}/${cy.person.id}`, { status: 'in' }, { authorization: `Bearer ${cy.token}` });
  await waitFor('the card edited for Cy', (m) => m.method === 'PATCH' && m.path.endsWith(teamMessage) && embedText(m).includes('Cy · mage'), mark);

  // ---- Signing up over a night already taken: both saved, and said privately ----
  lap('Signing up over a night already taken');
  {
    const answerOn = async (who) => (await api('GET', `/api/polls/${pollId}`)).signups[`raid/${tomorrow}`]?.people[who];
    const clear = (who) => api('PUT', `/api/polls/${pollId}/signups/${POLL_RAID}/${tomorrow}/${who.person.id}`, { status: null }, { authorization: `Bearer ${who.token}` });
    const cardIn = `m:${pollId}:${POLL_RAID}:${tomorrow}:in`;
    const both = /overlaps another raid[^]*Thursday 10[^]*Both sign-ups are saved/;
    // The public card: a private reply, and the alarm redraws the card.
    mark = sent.length;
    const warned = await press(ANA, cardIn);
    assert.equal(warned.body.type, 4);
    assert.equal(warned.body.data.flags, 64);
    assert.deepEqual(warned.body.data.allowed_mentions, { parse: [] });
    assert.match(warned.body.data.content, both);
    assert.equal((await answerOn(ana.person.id)).status, 'in', 'saved all the same');
    await waitFor('the poll raid’s card redrawn', (m) => m.method === 'PATCH' && embedText(m).includes('Barrow Deeps') && embedText(m).includes('Ana · warrior'), mark);
    assert.equal((await press(ANA, cardIn)).body.type, 7, 'already coming: not warned again');
    await clear(ana);
    assert.equal((await press(ANA, `m:${pollId}:${POLL_RAID}:${tomorrow}:tentative`)).body.type, 7, 'a maybe is not warned');
    await clear(ana);
    // A private panel says it above itself; a late row beside its answer.
    assert.match((await press(ANA, `b:${pollId}:${POLL_RAID}:${tomorrow}:in`)).body.data.content, both);
    await clear(ana);
    assert.match((await press(ANA, `m:${pollId}:${POLL_RAID}:${tomorrow}:late30`)).body.data.content, both);
    await clear(ana);
    // Claiming a character keeps its words and adds the warning.
    const zed = await api('POST', `/api/polls/${pollId}/people`, { add: true, name: 'Zed', cls: 'mage', specs: ['frost'] }, adminHeaders);
    await api('PUT', `/api/polls/${pollId}/signups/${team.id}/${tomorrow}/${zed.person.id}`, { status: 'in' }, adminHeaders);
    const ZED = '900000000000000999';
    const offered = await press(ZED, cardIn, { nick: 'Zed' });
    const claim = buttonsOf(offered.body.data).find((c) => c.custom_id.startsWith('c:'));
    const claimed = await press(ZED, claim.custom_id, { nick: 'Zed', values: [zed.person.id] });
    assert.match(claimed.body.data.content, /Linked as \*\*Zed\*\* and signed you in/);
    assert.match(claimed.body.data.content, both);
    await api('DELETE', `/api/polls/${pollId}/people/${zed.person.id}`, undefined, adminHeaders);
  }

  // ---- An organizer benches Cy: Cy hears privately ----
  lap('An organizer benches Cy: Cy hears privately');
  mark = sent.length;
  await api('PUT', `/api/polls/${pollId}/moves/${team.id}/${tomorrow}/${cy.person.id}`, { move: 'bench' }, adminHeaders);
  const dm = await waitFor('a private message to Cy', (m) => m.path === `channels/dm-${CY}/messages`, mark);
  assert.match(dm.body.content, /on standby for \*\*Thursday 10/);
  await waitFor('the card showing Cy on standby', (m) => m.method === 'PATCH' && m.path.endsWith(teamMessage) && /Standby 1/.test(embedText(m)), mark);

  // ---- A raid within the hour: a reminder to those coming, a private nudge, and a per-team channel override ----
  lap('A raid within the hour: a reminder to those coming, a private nudge, and a per-team channel override');
  state = await api('POST', `/api/polls/${pollId}/teams`, { name: 'Alt run', members: [ana.person.id, bo.person.id, cy.person.id, fay.person.id], size: 10, makeup: {} }, adminHeaders);
  // Cy is away these days, so isn't nudged.
  await api('PUT', `/api/polls/${pollId}/people/${cy.person.id}/absences`, { absences: [{ from: days[0], to: days[2], note: '' }] }, { authorization: `Bearer ${cy.token}` });
  alt = state.teams.find((t) => t.name === 'Alt run');
  await api('PUT', `/api/polls/${pollId}/bot`, { pings: { [alt.id]: 'none' }, channels: { [alt.id]: ALT_CHANNEL } }, adminHeaders);
  // ---- The per-channel boards setting is kept and checked by the Worker; nothing reads it yet ----
  lap('The per-channel boards setting is kept and checked by the Worker; nothing reads it yet');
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
  await nap(1500);
  assert.equal(sent.slice(mark).filter((m) => /starts <t:/.test(m.body?.content ?? '')).length, 1, 'one reminder, not one per alarm');
  assert.equal(sent.slice(mark).filter((m) => m.path === `channels/dm-${ANA}/messages`).length, 0, 'no nudge for someone who answered');
  assert.equal(sent.slice(mark).filter((m) => m.path === `channels/dm-${CY}/messages`).length, 0, 'no nudge for someone away');
  assert.equal(sent.slice(mark).filter((m) => m.path.includes('dm-') && m.path.includes('Fay')).length, 0, 'Fay isn’t on Discord');

  // ---- Calling a night off, moving a raid, and unlocking one: cards change and people are told ----
  lap('Calling a night off, moving a raid, and unlocking one: cards change and people are told');
  mark = sent.length;
  await api('PUT', `/api/polls/${pollId}/teams/${team.id}/raid`, { start: `${tomorrow}/1200`, minutes: 180, skips: [tomorrow] }, adminHeaders);
  await waitFor('the called-off card', (m) => m.method === 'PATCH' && m.path.endsWith(teamMessage) && /Called off/.test(embedText(m)), mark);
  const off = await waitFor('the called-off notice', (m) => m.method === 'POST' && /is called off/.test(m.body?.content ?? ''), mark);
  assert.deepEqual(off.body.allowed_mentions.users.sort(), [ANA, BO, CY, STRANGER, NEWCOMER, DRUID], 'everyone signed up hears, standby and walk-ups too');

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
  assert.match(laterSlash.body.data.content, /seven days before it starts/);
  await nap(2500);
  assert.equal(sent.slice(mark).filter((m) => embedText(m).includes('Later Weekly')).length, 0, 'ten days off: nothing yet (the post itself is checked with the clock moved, in the notices part)');
  assert.ok(laterAt > 0);

  // ---- Change spec for a night: Bo, a holy priest, plays shadow ----
  lap('Change spec for a night: Bo, a holy priest, plays shadow');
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
  lap('Optional signup note via Discord modal');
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
  lap('On an alt: Ana has none, adds one on the page, then picks it');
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
  lap('Team only: a closed run turns away anyone not on it');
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

  // A button in the private refusal requests permission. Only an organizer can grant it.
  const askGuest = buttonsOf(boClosed.body.data).find(b => b.label === 'Request a spot').custom_id;
  const guestRoot = `/api/polls/${pollId}/requests`;
  const guestKey = `${closed.id}/${days[2]}`;
  const guestPath = `${guestRoot}/${guestKey}/${bo.person.id}`;
  const asBoGuest = { authorization: `Bearer ${bo.token}` };
  assert.match(embedText((await press(BO, askGuest)).body.data), /Waiting for an organizer/);
  assert.deepEqual(await api('GET', guestRoot, undefined, { authorization: `Bearer ${ana.token}` }), {});
  const requestId = (await api('GET', guestRoot, undefined, adminHeaders))[guestKey][bo.person.id].id;
  assert.equal(JSON.stringify(await api('GET', `/api/polls/${pollId}`)).includes(requestId), false);
  await assert.rejects(api('PUT', guestPath, { action: 'approve', requestId }, asBoGuest), /403/);
  await assert.rejects(api('PUT', guestPath, { action: 'request' }, adminHeaders), /403/);
  await api('PUT', guestPath, { action: 'withdraw', requestId }, asBoGuest);
  await press(BO, askGuest);
  await assert.rejects(api('PUT', guestPath, { action: 'approve', requestId }, adminHeaders), /409/);
  const currentGuest = (await api('GET', guestRoot, undefined, asBoGuest))[guestKey][bo.person.id];
  const approved = await api('PUT', guestPath, { action: 'approve', requestId: currentGuest.id }, adminHeaders);
  assert.equal(approved.signups[guestKey].people[bo.person.id], undefined);
  assert.equal((await press(BO, buttonsOf(closedPost.body).find(b => b.label === 'in').custom_id)).body.type, 7);
  assert.equal((await api('GET', `/api/polls/${pollId}`)).signups[guestKey].people[bo.person.id].status, 'in');

  // ---- Organizers answer guest requests in the private Raider menu, without leaving Discord ----
  lap('Organizers answer guest requests in the private Raider menu');
  const guestEvent = async (name, inDays) => {
    const at = new Date(now + inDays * 86_400_000);
    at.setUTCSeconds(0, 0);
    const body = { name, at: at.getTime(), minutes: 120, size: 10, makeup: {}, teams: [closed.id], closed: true, note: '' };
    const from = sent.length;
    const added = await api('POST', `/api/polls/${pollId}/events`, body, adminHeaders);
    const post = await waitFor(`${name}’s post`, (m) => m.method === 'POST' && embedText(m).includes(name.split(' ')[0]), from);
    const id = added.events.find((o) => o.name === name).id;
    return { id, body, post };
  };
  const first = await guestEvent('Firstguest *night* @everyone', 3);
  const second = await guestEvent('Secondguest night', 4);
  const requests = async () => api('GET', guestRoot, undefined, adminHeaders);
  const rowOf = async (eventId, personId) => Object.entries(await requests()).find(([key]) => key.startsWith(eventId + '/'))?.[1][personId];
  // Bo asks from the post, and keeps the panel that answered. Cy asks on the page.
  const refused = await press(BO, buttonsOf(first.post.body).find((b) => b.label === 'in').custom_id);
  const waiting = (await press(BO, buttonsOf(refused.body.data).find((b) => b.label === 'Request a spot').custom_id)).body.data;
  const cyKey = (at) => `${second.id}/${local(at).date}/${cy.person.id}`;
  const asCy = { authorization: `Bearer ${cy.token}` };
  await api('PUT', `${guestRoot}/${cyKey(second.body.at)}`, { action: 'request' }, asCy);
  await nap(1500);
  const quiet = sent.length;

  const menu = async (user, id = 'raider') => (await press(user, id)).body.data;
  const labels = (data) => buttonsOf(data).map((b) => b.label);
  const idOf = (data, label) => buttonsOf(data).find((b) => b.label === label).custom_id;
  assert.equal(labels(await menu(ANA)).some((l) => l.startsWith('Guest requests')), false, 'no officer, no button');
  assert.match((await menu(ANA, 'r:guests')).content, /Only organizers/);
  await api('PUT', `/api/polls/${pollId}/officers/${ana.person.id}`, undefined, adminHeaders);
  const home = await menu(ANA);
  assert.ok(labels(home).includes('Guest requests (2)'), labels(home).join(', '));
  const page1 = await menu(ANA, idOf(home, 'Guest requests (2)'));
  assert.equal(page1.flags, 64);
  assert.deepEqual(page1.allowed_mentions, { parse: [] });
  assert.match(page1.content, /1 of 2\n\*\*Bo\*\*\nFirstguest night everyone · Closed run\n<t:\d+:F>/);
  assert.doesNotMatch(page1.content, /@everyone|\*night\*/);
  assert.deepEqual(labels(page1), ['Approve', 'Decline', 'Next', 'Raider menu']);
  assert.ok(buttonsOf(page1).every((b) => b.custom_id.length <= 100));
  const page2 = await menu(ANA, idOf(page1, 'Next'));
  assert.match(page2.content, /2 of 2\n\*\*Cy\*\*\nSecondguest night/);
  assert.deepEqual(labels(page2), ['Approve', 'Decline', 'Previous', 'Raider menu']);
  for (const id of ['r:guests', idOf(page1, 'Approve'), idOf(page1, 'Decline'), idOf(page1, 'Decline').replace('gdecline', 'gconfirm')]) {
    const denied = await menu(CY, id);
    assert.match(denied.content, /Only organizers/);
    assert.doesNotMatch(JSON.stringify(denied), /Bo|guest night/);
  }
  assert.ok(await rowOf(first.id, bo.person.id), 'a member’s forged presses change nothing');

  // Withdrawn and asked again: the old button names the old request.
  const staleCy = idOf(page2, 'Approve');
  const old = await rowOf(second.id, cy.person.id);
  await api('PUT', `${guestRoot}/${cyKey(second.body.at)}`, { action: 'withdraw', requestId: old.id }, asCy);
  await api('PUT', `${guestRoot}/${cyKey(second.body.at)}`, { action: 'request' }, asCy);
  assert.match((await menu(ANA, staleCy)).content, /no longer pending/);
  assert.match((await menu(ANA, idOf(page2, 'Decline'))).content, /no longer pending/, 'nor is a confirmation offered for it');
  // Moved to another date, the request goes along under the same id. The button was for the old night.
  const oldPage = await menu(ANA, 'r:guests:1');
  const beforeMove = idOf(oldPage, 'Approve');
  const beforeConfirm = idOf(await menu(ANA, idOf(oldPage, 'Decline')), 'Confirm decline');
  const kept = await rowOf(second.id, cy.person.id);
  const movedAt = second.body.at + 86_400_000;
  await api('PUT', `/api/polls/${pollId}/events/${second.id}`, { ...second.body, at: movedAt }, adminHeaders);
  assert.equal((await requests())[`${second.id}/${local(movedAt).date}`][cy.person.id].id, kept.id);
  assert.match((await menu(ANA, beforeMove)).content, /no longer pending/);
  // Back on the original date, even the same request must be reviewed on the updated schedule.
  await api('PUT', `/api/polls/${pollId}/events/${second.id}`, second.body, adminHeaders);
  for (const button of [beforeMove, beforeConfirm]) {
    assert.match((await menu(ANA, button)).content, /raid has changed/);
    assert.deepEqual(await rowOf(second.id, cy.person.id), kept, 'still waiting after a stale decision');
  }
  await nap(2500);
  const beforeAnswers = sent.length;

  const approve = idOf(page1, 'Approve');
  const after = await menu(ANA, approve);
  assert.match(after.content, /Approved \*\*Bo\*\*.*\*\*Refresh\*\*, then \*\*In\*\*/);
  assert.match(after.content, /1 of 1\n\*\*Cy\*\*/);
  const firstKey = `${first.id}/${local(first.body.at).date}`;
  assert.equal((await api('GET', `/api/polls/${pollId}`)).signups[firstKey].people[bo.person.id], undefined, 'not signed up');
  assert.equal((await api('GET', `/api/polls/${pollId}`)).teams.find((t) => t.id === closed.id).members.includes(bo.person.id), false);
  assert.match((await menu(ANA, approve)).content, /no longer pending/, 'approved once');
  const refreshed = (await press(BO, idOf(waiting, 'Refresh'))).body.data;
  await press(BO, idOf(refreshed, 'in'));
  assert.equal((await api('GET', `/api/polls/${pollId}`)).signups[firstKey].people[bo.person.id].status, 'in');

  // An officer stood down keeps no power and sees no more of the list.
  const last = await menu(ANA, 'r:guests');
  await api('DELETE', `/api/polls/${pollId}/officers/${ana.person.id}`, undefined, adminHeaders);
  for (const id of [idOf(last, 'Approve'), idOf(last, 'Decline'), 'r:guests:0']) {
    const denied = await menu(ANA, id);
    assert.match(denied.content, /Only organizers/);
    assert.doesNotMatch(JSON.stringify(denied), /Cy|guest night/);
  }
  assert.equal((await rowOf(second.id, cy.person.id)).declined, undefined);
  await api('PUT', `/api/polls/${pollId}/officers/${ana.person.id}`, undefined, adminHeaders);
  const confirm = await menu(ANA, idOf(last, 'Decline'));
  assert.match(confirm.content, /final/);
  assert.equal((await rowOf(second.id, cy.person.id)).declined, undefined, 'not until confirmed');
  const declined = await menu(ANA, idOf(confirm, 'Confirm decline'));
  assert.match(declined.content, /Declined \*\*Cy\*\*[\s\S]*No requests are waiting/);
  assert.equal((await rowOf(second.id, cy.person.id)).declined, true);
  assert.match((await menu(ANA, idOf(confirm, 'Confirm decline'))).content, /no longer pending/);
  assert.ok(labels(await menu(ANA)).includes('Guest requests (0)'));
  assert.deepEqual(sent.slice(beforeAnswers).filter((m) => m.method === 'POST'), [], 'no posts and no DMs');

  // Unlocking a team's own raid used to reset its version on the next lock.
  const teamRaid = `/api/polls/${pollId}/teams/${closed.id}/raid`;
  await api('PUT', `${guestRoot}/${guestKey}/${cy.person.id}`, { action: 'request' }, asCy);
  const beforeUnlock = idOf(await menu(ANA, 'r:guests'), 'Approve');
  await api('DELETE', teamRaid, undefined, adminHeaders);
  await api('PUT', teamRaid, { start: `${days[2]}/1215`, minutes: 120 }, adminHeaders);
  const relocked = await menu(ANA, beforeUnlock);
  assert.match(relocked.content, /raid has changed/);
  assert.match((await menu(ANA, idOf(relocked, 'Approve'))).content, /Approved \*\*Cy\*\*/);

  await api('DELETE', `/api/polls/${pollId}/officers/${ana.person.id}`, undefined, adminHeaders);
  for (const { id } of [first, second]) await api('DELETE', `/api/polls/${pollId}/events/${id}`, undefined, adminHeaders);

  // ---- /muster event: a one-off pug night, made in the channel, posted at once ----
  lap('/muster event: a one-off pug night, made in the channel, posted at once');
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
  assert.deepEqual(eventPost.body.allowed_mentions.users.sort(), [ANA, BO, CY, STRANGER, NEWCOMER, DRUID], 'a guild event pings every linked person');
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

  // /away: a linked person adds dates and takes them off by button; nobody else's press changes them.
  const away = (user, options) =>
    interact({
      type: 2,
      guild_id: GUILD,
      channel_id: CHANNEL,
      member: { user: { id: user } },
      data: { name: 'away', options: Object.entries(options).map(([name, value]) => ({ name, value })) },
    });
  const absencesOf = async () => (await api('GET', `/api/polls/${pollId}/absences`, undefined, adminHeaders)).absences[bo.person.id] ?? [];
  const weekdayOfDate = (date) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  const awayLast = local(now + 8 * 86_400_000).date;
  // "last" is read from "first": tomorrow's weekday name, said with a first night the day after, is six days on.
  const away1 = await away(BO, { first: days[2], last: weekdayOfDate(days[1]), note: 'family' });
  assert.equal(away1.body.data.flags, 64, 'only Bo sees the reply');
  assert.deepEqual(away1.body.data.allowed_mentions, { parse: [] });
  assert.match(away1.body.data.content, /Saved\./);
  assert.deepEqual(await absencesOf(), [{ from: days[2], to: awayLast, note: 'family' }], 'the dates are saved, with the weekday read from the first night');
  const awayButton = buttonsOf(away1.body.data)[0];
  assert.match(awayButton.label, /^remove /);
  assert.ok(awayButton.custom_id.length <= 100);
  // Someone else's press removes nothing of Bo's.
  assert.equal((await press(CY, awayButton.custom_id)).body.type, 7);
  assert.equal((await absencesOf()).length, 1, 'Cy pressing Bo’s button leaves it');
  const removed = await press(BO, awayButton.custom_id);
  assert.equal(removed.body.type, 7, 'Bo’s own press updates the message');
  assert.deepEqual(buttonsOf(removed.body.data).map(b=>b.label), ['Add absence','Raider menu']);
  assert.deepEqual(await absencesOf(), [], 'and takes it off');
  const peopleBefore = (await api('GET', `/api/polls/${pollId}`)).people.length;
  assert.match((await away('100000000000000077', { first: days[2] })).body.data.content, /raider/, 'someone not on the hub gets the way in');
  assert.equal((await api('GET', `/api/polls/${pollId}`)).people.length, peopleBefore, 'and is not added');

  // /who: the teams of yourself, a member or a character, told only to whoever asked.
  const who = (options = {}, extra = {}) =>
    interact({
      type: 2,
      guild_id: extra.guild ?? GUILD,
      channel_id: CHANNEL,
      member: { user: { id: extra.user ?? BO } },
      data: { name: 'who', options: Object.entries(options).map(([name, value]) => ({ name, value })) },
    });
  const own = await who();
  assert.equal(own.body.type, 4);
  assert.equal(own.body.data.flags, 64, 'only the asker sees it');
  assert.deepEqual(own.body.data.allowed_mentions, { parse: [] });
  assert.match(own.body.data.content, /^\*\*Bo\*\* is on:\n(.*\n)*- Thursday 10/);
  assert.doesNotMatch(own.body.data.content, /Closed run/, 'not a team Bo isn’t on');
  assert.match((await who({ member: ANA })).body.data.content, /^\*\*Ana\*\* is on:[\s\S]*Closed run/);
  assert.match((await who({ name: 'an' })).body.data.content, /^\*\*Ana\*\*/);
  assert.match((await who({ name: 'Ana', member: ANA })).body.data.content, /not both/);
  assert.match((await who({}, { guild: '900000000000000099' })).body.data.content, /connected raid channel/);

  // ---- An event for two teams pings each the way that team is set, and says itself who can sign up ----
  lap('An event for two teams pings each the way that team is set, and says itself who can sign up');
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
  const ordered = [...both.teams].sort().reverse();
  const reorderedEvent = await api('PUT', `/api/polls/${pollId}/events/${bothId}`, { ...both, teams: ordered }, adminHeaders);
  assert.deepEqual(reorderedEvent.events.find(o => o.id === bothId).teams, ordered, 'checking guest access preserves the primary team');
  // Opened up on the event alone, for a team that is team only: Closed run stays so for its own raid.
  await api('PUT', `/api/polls/${pollId}/events/${bothId}`, { ...both, teams: [closed.id] }, adminHeaders);
  assert.match((await press(CY, bothIn)).body.data.content, /team only/, 'Closed run’s own event is team only');
  await api('PUT', `/api/polls/${pollId}/events/${bothId}`, { ...both, teams: [closed.id], closed: false }, adminHeaders);
  assert.equal((await press(CY, bothIn)).body.type, 7, 'now anyone signs up');
  assert.equal((await api('GET', `/api/polls/${pollId}`)).teams.find((t) => t.id === closed.id).closed, true);
  const myNights = async action => (await press(CY, 'raider-' + action)).body.data.content;
  assert.match(await myNights('signups'), /Both teams night/);
  await api('PUT', `/api/polls/${pollId}/events/${bothId}`, { ...both, teams: [closed.id], closed: true }, adminHeaders);
  for (const action of ['mine', 'signups']) assert.doesNotMatch(await myNights(action), /Both teams night/, 'an old answer is hidden when no longer eligible');
  await api('DELETE', `/api/polls/${pollId}/events/${bothId}`, undefined, adminHeaders);

  // ---- A night under way, or over, isn't "no longer on" when it leaves the coming nights ----
  lap('A night under way, or over, isn\'t "no longer on" when it leaves the coming nights');
  state = await api('POST', `/api/polls/${pollId}/teams`, { name: 'Late run', members: [ana.person.id], size: 10, makeup: {} }, adminHeaders);
  const lateRun = state.teams.find((t) => t.name === 'Late run');
  const started = local(Date.now());
  mark = sent.length;
  await api('PUT', `/api/polls/${pollId}/teams/${lateRun.id}/raid`, { start: `${started.date}/${started.minute - (started.minute % 15)}`, minutes: 60 }, adminHeaders);
  const latePost = await waitFor('the late run’s post', (m) => m.method === 'POST' && embedText(m).includes('Late run'), mark);
  await press(ANA, buttonsOf(latePost.body).find((b) => b.label === 'in').custom_id);
  mark = sent.length;
  await api('DELETE', `/api/polls/${pollId}/teams/${lateRun.id}/raid`, undefined, adminHeaders);
  await nap(2500);
  assert.equal(sent.slice(mark).filter((m) => /Late run.*no longer on/.test(m.body?.content ?? '')).length, 0, 'no notice for a night already under way');

  // ---- One post deleted in Discord doesn't hold up the rest, and is left alone after ----
  lap('One post deleted in Discord doesn\'t hold up the rest, and is left alone after');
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
  await nap(1000);
  assert.equal(sent.slice(mark).filter((m) => m.path.endsWith(`/${teamMessage}`)).length, 0, 'the deleted post isn’t tried again');
  assert.equal((await api('GET', `/api/polls/${pollId}/bot`, undefined, adminHeaders)).problem, null, 'and the bot isn’t stuck on it');

  } // end of the part

  // ---- Private messages go through a queue that survives failures ----
  lap('Private messages go through a queue that survives failures');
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
      await sleep(50);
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

  skipped2: {
  if (!inPart('queue')) break skipped2;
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
    makeup: { tank: 10 }, // The queue fixture signs up protection warriors and exercises real seat notices.
  });
  const qApi = `/api/polls/${q.id}`;
  const qAdmin = { 'x-admin-token': q.admin };
  const raiders = [];
  for (let i = 0; i < 45; i++) {
    const user = `2000000000000000${String(10 + i).padStart(2, '0')}`;
    const made = await joinLinked(q.id, user, { name: `Raider ${i}`, cls: 'warrior', specs: ['protection'] });
    raiders.push({ user, id: made.person.id, token: made.token });
  }
  assert.match(await connectIn((await api('POST', `${qApi}/bot/code`, { layout: 'cards' }, qAdmin)).code), /Connected: raid posts for \*\*Queue night\*\*/);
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
  const still = nap;
  // Connects the channel afresh (after a disconnect, settings are the defaults) and waits for the poll's card; returns its message id.
  const reconnect = async () => {
    const at = sent.length;
    assert.match(await connectIn((await api('POST', `${qApi}/bot/code`, { layout: 'cards' }, qAdmin)).code), /Connected: raid posts for \*\*Queue night\*\*/);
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
  assert.match(arrived(raiders[0].user, mark)[0].body.content, /^\*\*Queue night[^*]*\*\* is <t:\d+:R>\. Coming\? Tap a button on the raid post or use \/raider\.$/, 'the nudge reads as before');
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
  lap('Messages about a night that changed, a refused token, and giving up');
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
    await nap(2500);
    for (const m of run.members) assert.ok(dmTo(m.user, mark, (x) => x.body.content.includes(run.name)).length <= 1, 'nobody is sent to twice');
    assert.deepEqual(
      run.members.filter((m) => nudged(m, mark, run.name).length > 0).map((m) => m.user),
      run.members.slice(0, 2).map((m) => m.user),
      'only those sent before the disconnect, and the one in flight, heard',
    );
    assert.equal((await api('GET', `${qApi}/bot`, undefined, qAdmin)).link, null);
  }

  // ---- Disconnecting and reconnecting while the alarm waits on Discord ----
  lap('Disconnecting and reconnecting while the alarm waits on Discord');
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
    await connectIn((await api('POST', `${qApi}/bot/code`, { layout: 'cards' }, qAdmin)).code);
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

  } // end of the part

  // The panel opens nights of the first poll's teams, so it runs where those are made.
  skipped2b: {
  if (!inPart('cards')) break skipped2b;
  // ---- The schedule board's private panel: opening a night, answering on it, and what it keeps private ----
  lap('The schedule board\'s private panel: opening a night, answering on it, and what it keeps private');
  // Nothing posts a board yet, so these ids can't arrive from Discord; the interactions are sent the way
  // Discord would send them from a board (`bs:` ids) and from the panel it opens (`b:` ids). A poll of its own,
  // in a channel of its own, so the cards and sign-ups above are left as they are.
  {
    const PANEL_CHANNEL = '900000000000000031';
    const NOT_A_CHANNEL_OF_THE_POLL = '900000000000000032';
    const ELSEWHERE = '900000000000000099';
    const [PIA, QUIN, RUE, SOL, NEO, NEW, GHOST, NEO2] = [41, 42, 43, 44, 45, 46, 47, 48].map((n) => `1000000000000000${n}`);
    const quiet = () => nap(1800); // longer than the 1.5s the alarm waits before editing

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
    const code = (await api('POST', `${pApi}/bot/code`, { layout: 'cards' }, pAdmin)).code;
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
      assert.ok(buttonsOf(res.body.data).filter((b) => b.custom_id && b.custom_id !== 'raider').every((b) => b.custom_id.startsWith('b:')), `${what}: buttons are the panel’s`);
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
    assert.deepEqual(labels(opened.body), ['in', 'late', 'maybe', 'out', 'Refresh roster', 'role / spec', 'on my alt', 'add note', 'Raider menu', 'View on Muster']);
    assert.ok(buttonsOf(opened.body.data).filter((b) => b.custom_id && b.custom_id !== 'raider').every((b) => /^b:[a-z0-9]{8}:raid:\d{4}-\d{2}-\d{2}:/.test(b.custom_id)), 'whose buttons are panel presses');
    assert.deepEqual(buttonsOf(opened.body.data).at(-1), {
      type: 2, style: 5, label: 'View on Muster', url: `${BASE}/e/${pid}?raid=${POLL_RAID}&night=${tomorrow}`,
    });
    const oneNight = await via(PIA, `bs:${PANEL_CHANNEL}:${night}`);
    assert.equal(oneNight.body.type, 4);
    assert.equal(oneNight.body.data.flags, 64);
    const withoutAge = body => words(body).replace(/Roster as of <t:\d+:R>/, '');
    assert.equal(withoutAge(oneNight.body), withoutAge(opened.body), 'the one-night button opens the same panel');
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
    const beforeRefresh = await version();
    res = await via(PIA, button(opened.body, 'Refresh roster'));
    assert.equal(await version(), beforeRefresh, 'refreshing an old panel does not change signups');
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
    // Times alone show on no post: the page's version moves, and Discord hears nothing.
    await quiet();
    const [timesAt, timesFrom] = [await version(), sent.length];
    await api('PUT', `${pApi}/people/${pia.person.id}`, { marks: { [`${tomorrow}/1200`]: 2 } }, bearer(pia));
    await quiet();
    assert.ok((await version()) > timesAt && sent.length === timesFrom, 'saving only times moves the version and sends nothing to Discord');

    // (f) A member's panel names who is out but keeps others' notes to themselves; an officer's shows the notes; standing the officer down shows on their next press.
    await api('PUT', `${pApi}/signups/${POLL_RAID}/${tomorrow}/${sol.person.id}`, { status: 'out', note: 'family thing' }, bearer(sol));
    const memberPanel = words((await openBy(QUIN)).body);
    assert.doesNotMatch(memberPanel, /family thing|can tank/, 'a member doesn’t see others’ notes');
    assert.match(memberPanel, /Out 1/);
    assert.match(memberPanel, /Sol · rogue(?! —)/, 'but does see who is out, by name');
    assert.match(memberPanel, /xxxxx/, 'but their own note');
    assert.match(memberPanel, /Pia · warrior/, 'names and classes of who is coming are shown');
    const officerPanel = words((await openBy(RUE)).body);
    assert.match(officerPanel, /Sol · rogue — \*family thing\*/, 'an officer sees who is out, with their note');
    assert.match(officerPanel, /can tank/, 'and the others’ notes');
    assert.match(words((await via(RUE, panelId('refresh'))).body), /family thing/, 'a panel already open stays an officer’s until their next press');
    await api('DELETE', `${pApi}/officers/${rue.person.id}`, undefined, pAdmin);
    res = await via(RUE, panelId('refresh'));
    assertPanel(res, 'refresh after standing down');
    assert.doesNotMatch(words(res.body), /family thing|can tank/, 'stood down: the next press shows the member’s panel');
    assert.doesNotMatch(words((await openBy(RUE)).body), /family thing/);
    assert.match(words((await via(SOL, panelId('refresh'))).body), /family thing/, 'someone’s own note is always theirs to see');

    // (h) An account muster doesn't know: opening just shows the night; pressing starts claim-or-join, and ends on the panel.
    const peopleBefore = (await api('GET', pApi)).people.length;
    const versionBefore = await version();
    from = sent.length;
    res = await openBy(NEO, { nick: 'Neo' });
    assert.equal(res.body.type, 4);
    assert.match(words(res.body), /You haven’t answered yet/, 'sees the night, with no answer of their own');
    assert.deepEqual(labels(res.body), ['in', 'late', 'maybe', 'out', 'Refresh roster', 'role / spec', 'on my alt', 'add note', 'Raider menu', 'View on Muster']);
    assert.doesNotMatch(words(res.body), /family thing/);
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
    assert.deepEqual(buttonsOf(res.body.data).filter((b) => b.style !== 5 && b.custom_id !== 'raider').map((b) => b.custom_id),
      ['in', 'late', 'tentative', 'out', 'refresh', 'spec', 'alt', 'note'].map(panelId));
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

    // (h2) A press that isn't an answer (add note, role / spec, a late step) from an account muster doesn't know: they link, and land
    // on the panel with nothing recorded. A tap on "in" still signs them in. The card's own buttons keep what they do.
    {
      const names = {};
      for (const name of ['Vic', 'Win', 'Xan', 'Yeo']) names[name] = await api('POST', `${pApi}/people`, { add: true, name, cls: 'mage', specs: ['frost'] }, pAdmin);
      const [V, W, X, Y] = ['41', '51', '52', '53'].map((n) => `10000000000000${n}`);
      const unlinkedTap = async (user, press, nick) => {
        const asked = await via(user, panelId(press), { nick });
        assert.equal(asked.body.type, 7, `${press}: the panel becomes the question`);
        const claimSelect = buttonsOf(asked.body.data).find((c) => c.custom_id?.startsWith('c:'));
        return { asked, claimSelect };
      };
      for (const [user, nick, who, press, intent] of [
        [V, 'Vic', 'Vic', 'note', 'none'],
        [W, 'Win', 'Win', 'spec', 'none'],
        [X, 'Xan', 'Xan', 'late30', 'none'],
        [Y, 'Yeo', 'Yeo', 'in', 'in'],
      ]) {
        const { claimSelect } = await unlinkedTap(user, press, nick);
        assert.ok(claimSelect.custom_id.endsWith(`:${intent}:b`), `${press}: the claim carries ${intent}, from a panel (${claimSelect.custom_id})`);
        assert.ok(claimSelect.custom_id.length <= 100);
        const claimed = await via(user, claimSelect.custom_id, { values: [names[who].person.id], nick });
        assert.equal(claimed.body.type, 7, `${press}: back on the panel`);
        assert.match(claimed.body.data.content, new RegExp(`Linked as \\*\\*${who}\\*\\*`));
        assert.equal(buttonsOf(claimed.body.data).filter((b) => b.custom_id && b.custom_id !== 'raider').every((b) => b.custom_id.startsWith('b:')), true, `${press}: the panel’s own buttons`);
        const mine = await signupOf(names[who]);
        if (intent === 'none') {
          assert.equal(mine, undefined, `${press}: nothing recorded for ${who}`);
          assert.match(claimed.body.data.content, /Tap \*\*in\*\*, \*\*late\*\*, \*\*maybe\*\* or \*\*out\*\* to answer\./, `${press}: told to answer`);
          assert.match(words(claimed.body), /You haven’t answered yet/, `${press}: the panel says so`);
        } else {
          assert.equal(mine.status, 'in', 'a tap on in signs them in');
          assert.match(words(claimed.body), /You’re in/);
        }
      }
      // The same buttons on a card are what they were: the claim says "in", and no panel mark.
      const cardSpec = await via(NEO2, buttonsOf(post.body).find((b) => b.label === 'role / spec').custom_id, { nick: 'Zan' });
      assert.equal(cardSpec.body.type, 4, 'a card’s ask is a new private message');
      assert.deepEqual(buttonsOf(cardSpec.body.data).map(c => c.custom_id), ['raider'], 'profile access cannot RSVP');
    
      // The links above marked the night: let the alarm draw the card again before the next part counts edits.
      await cardEdited(/Yeo/, from);
      await quiet();
    }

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
      assert.deepEqual(buttonsOf(res.body.data).map((b) => b.label), ['Raider menu'], `${press}: only the way to muster`);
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
      assert.deepEqual(buttonsOf(res.body.data).map((b) => b.label), ['Raider menu']);
    }
    assert.equal((await submit(PIA, panelId('note'), 'late news')).body.type, 7);
    assert.deepEqual(await signupOf(pia), answerBefore, 'still nothing recorded');
    assert.equal((await (await openBy(PIA)).body.data.embeds[0].title), 'This night isn’t coming up any more', 'opening it from an old board says the same');
  }

  } // end of the part

  skipped2c: {
  if (!inPart('manage')) break skipped2c;
  // ---- Details on a raid post, and an organizer's Manage signups ----
  lap('Details on a raid post, and an organizer’s Manage signups');
  const channel = '900000000000199';
  const made = await api('POST', '/api/polls', {
    title: 'Manage night', mode: 'dates', days, start: 0, end: 0, slot: 15, tz: TZ, realm: TZ,
    roles: ['tank', 'healer', 'dps'], classes: ['warrior', 'priest', 'mage'], size: 10, makeup: {},
  });
  const mApi = `/api/polls/${made.id}`;
  const maker = { 'x-admin-token': made.admin };
  const [ORI, AL, BEA, HAL, MEG] = [1, 2, 3, 4, 5].map((n) => `30000000000000000${n}`);
  const ori = await joinLinked(made.id, ORI, { name: 'Ori', cls: 'mage', specs: ['frost'] });
  const al = await joinLinked(made.id, AL, { name: 'Al', cls: 'warrior', specs: ['protection'] });
  const bea = await joinLinked(made.id, BEA, { name: 'Bea', cls: 'warrior', specs: ['protection'] });
  const hal = await joinLinked(made.id, HAL, { name: 'Hal', cls: 'priest', specs: ['holy'] });
  const meg = await joinLinked(made.id, MEG, { name: 'Meg', cls: 'mage', specs: ['frost'] });
  const bearer = (who) => ({ authorization: `Bearer ${who.token}` });
  const alt = (await api('PUT', `${mApi}/people/${bea.person.id}`, { alts: [{ name: 'Beabear', cls: 'warrior', specs: ['protection'] }] }, bearer(bea))).person.alts[0];
  await api('PUT', `${mApi}/officers/${ori.person.id}`, undefined, maker);
  const code = (await api('POST', `${mApi}/bot/code`, { layout: 'cards' }, maker)).code;
  const connected = await interact({
    type: 2, guild_id: GUILD, channel_id: channel, member: { user: { id: ORI } },
    data: { name: 'muster', options: [{ type: 1, name: 'connect', options: [{ type: 3, name: 'code', value: code }] }] },
  });
  assert.match(connected.body.data.content, /Connected: raid posts for/);
  // One tank seat, nine healer seats, none for dps.
  const addNight = async (name, inDays, size = 10, makeup = { tank: 1, healer: 9 }) => {
    const at = new Date(now + inDays * 86_400_000);
    at.setUTCSeconds(0, 0);
    const from = sent.length;
    const state = await api('POST', `${mApi}/events`, { name, at: at.getTime(), minutes: 120, size, makeup, team: null, note: '' }, maker);
    const post = await waitFor(`${name}’s post`, (m) => m.method === 'POST' && m.path === `channels/${channel}/messages` && embedText(m).includes(name), from);
    const owner = state.events.find((o) => o.name === name).id;
    return { owner, date: local(at).date, at: at.getTime(), post, key: `${owner}/${local(at).date}` };
  };
  const raid = await addNight('Keep night', 2);
  const other = await addNight('Other night', 3);
  const signUp = (night, who, body = { status: 'in' }) => api('PUT', `${mApi}/signups/${night.key}/${who.person.id}`, body, bearer(who));
  for (const who of [al, hal, meg]) await signUp(raid, who);
  await signUp(raid, bea, { status: 'in', as: alt.id });
  for (const who of [al, hal, bea]) await signUp(other, who);
  const state = () => api('GET', mApi);
  const nightState = async (night = raid) => (await state()).signups[night.key];
  const version = async () => (await state()).version;
  const click = async (user, id, { values, guild = GUILD, extra } = {}) =>
    (await interact({
      ...extra,
      type: 3, guild_id: guild, channel_id: channel, member: { user: { id: user, username: 'raider' } },
      data: { custom_id: id, component_type: values ? 3 : 2, ...(values ? { values } : {}) },
    })).body;
  const idOf = (body, label) => {
    const found = buttonsOf(body.data).find((b) => b.label === label);
    assert.ok(found, `no “${label}” among ${buttonsOf(body.data).map((b) => b.label)}: ${body.data.content}`);
    return found.custom_id;
  };
  const labels = (body) => buttonsOf(body.data).map((b) => b.label);
  const picker = (body) => buttonsOf(body.data).find((b) => b.type === 3);
  const pick = (body, who) => click(ORI, picker(body).custom_id, { values: [who.person.id] });
  const dmsTo = (user, from) => sent.slice(from).filter((m) => m.method === 'POST' && m.path === `channels/dm-${user}/messages`).map((m) => m.body.content);
  const dmTo = (user, text, from) => waitFor(`a DM saying ${text}`, (m) => m.method === 'POST' && m.path === `channels/dm-${user}/messages` && text.test(m.body.content), from);

  // The post's own Details opens the private panel, and records nothing. Only an organizer's has Manage signups.
  assert.equal(raid.post.body.components.length, 3);
  const details = raid.post.body.components[2].components[0];
  assert.deepEqual([details.label, details.custom_id], ['Details', `f:${made.id}:${raid.owner}:${raid.date}:refresh`]);
  const unchanged = await version();
  const memberPanel = await click(HAL, details.custom_id);
  assert.deepEqual([memberPanel.type, memberPanel.data.flags], [4, 64], 'a new private message, the post left as it was');
  assert.ok(!labels(memberPanel).includes('Manage signups'));
  // Its private reply is removed ten minutes later, on the Worker's faster clock.
  const reply = { id: '700000000000000001', application_id: APPLICATION, token: 'e2e-details-token' };
  const pressedAt = Date.now();
  const panel = await click(ORI, details.custom_id, { extra: reply });
  // Refresh on the private panel edits it in place and schedules no removal of its own.
  const refreshed = await click(ORI, idOf(panel, 'Refresh roster'), {
    extra: { id: '700000000000000002', application_id: APPLICATION, token: 'e2e-refresh-token', message: { id: '700000000000000003', flags: 64 } },
  });
  assert.equal(refreshed.type, 7);
  const open = idOf(panel, 'Manage signups');
  assert.ok(!labels(panel).includes('ask for people'), 'offered without there being anyone to ask');
  assert.equal(await version(), unchanged);

  // A member who has the id gets nothing, and nor does another server.
  let res = await click(HAL, open);
  assert.match(res.data.content, /Only organizers can manage signups/);
  assert.equal(picker(res), undefined);
  assert.match((await click(ORI, open, { guild: '900000000000000999' })).data.content, /isn’t connected to this server/);

  res = await click(ORI, open);
  assert.equal(res.type, 7);
  assert.deepEqual(picker(res).options.map((o) => [o.label, o.description.split(' · ')[0]]), [['Al', 'Seated'], ['Hal', 'Seated'], ['Meg', 'Standby'], ['Beabear (Bea)', 'Standby']]);

  // A seat that doesn't exist is never claimed.
  res = await pick(res, meg);
  assert.deepEqual(labels(res), ['Seat', 'Remove signup', 'Back to list', 'Back to night']);
  res = await click(ORI, idOf(res, 'Seat'));
  assert.match(res.data.content, /There’s no seat Meg can take, so nothing changed/);
  assert.equal(await version(), unchanged);

  // Seating Bea would push Al off the one tank seat: both are named, and nothing happens until confirmed.
  res = await click(ORI, idOf(res, 'Back to list'));
  res = await pick(res, bea);
  const ask = await click(ORI, idOf(res, 'Seat'));
  assert.match(ask.data.content, /Seat Beabear \(Bea\) and move Al to standby\?/);
  assert.equal(await version(), unchanged);
  const cancelled = await click(ORI, idOf(ask, 'Cancel'));
  assert.ok(labels(cancelled).includes('Seat'));
  let from = sent.length;
  const swap = idOf(ask, 'Confirm swap');
  res = await click(ORI, swap);
  assert.match(res.data.content, /Seated Beabear \(Bea\)\. Al moved to standby\./);
  assert.deepEqual((await nightState()).moves, { [bea.person.id]: 'seat' });
  await dmTo(BEA, /You’re seated for/, from);
  await dmTo(AL, /You’re on standby for/, from);
  // The same button again changes nothing.
  const swapped = await version();
  assert.match((await click(ORI, swap)).data.content, /nothing was done/);
  assert.equal(await version(), swapped);

  // Bench: the freed seat goes to the next on standby, and the organizer is told who.
  from = sent.length;
  res = await click(ORI, idOf(res, 'Bench'));
  assert.match(res.data.content, /Benched Beabear \(Bea\)\. Al now has a seat\./);
  assert.equal((await nightState()).moves[bea.person.id], 'bench');
  await dmTo(BEA, /You’re on standby for/, from);
  await dmTo(AL, /You’re seated for/, from);

  // A view drawn before someone else's change does nothing, neither the choice nor the confirmation.
  const oldList = await click(ORI, open);
  const oldRemove = await click(ORI, idOf(await pick(oldList, hal), 'Remove signup'));
  assert.match(oldRemove.data.content, /Remove Hal’s signup\?\*\*\nKeep night · <t:\d+:F>/);
  await signUp(raid, meg, { status: 'tentative' });
  const moved = await version();
  assert.match((await click(ORI, idOf(oldRemove, 'Confirm removal'))).data.content, /nothing was done/);
  assert.match((await pick(oldList, hal)).data.content, /nothing was done/);
  assert.equal(await version(), moved);
  assert.ok((await nightState()).people[hal.person.id]);

  // Standing is looked up on every press: stood down, an open confirmation is dead.
  const live = await click(ORI, idOf(await pick(await click(ORI, open), hal), 'Remove signup'));
  await api('DELETE', `${mApi}/officers/${ori.person.id}`, undefined, maker);
  const demoted = await version();
  for (const id of [idOf(live, 'Confirm removal'), idOf(live, 'Cancel'), open]) assert.match((await click(ORI, id)).data.content, /Only organizers/);
  assert.equal(await version(), demoted);
  await api('PUT', `${mApi}/officers/${ori.person.id}`, undefined, maker);

  // Queued notices are held back by Discord. One made untrue before it goes, or about a player since removed, never does.
  const slow = { test: (c) => c.method === 'POST' && c.path.startsWith('channels/dm-'), times: 1000, respond: () => ({ status: 429, body: { retry_after: 4 } }) };
  rules.push(slow);
  from = sent.length;
  // Al is seated. Swapping Bea back in queues "standby" for Al and "seated" for Bea.
  res = await click(ORI, idOf(await pick(await click(ORI, open), bea), 'Seat'));
  res = await click(ORI, idOf(res, 'Confirm swap'));
  assert.match(res.data.content, /Al moved to standby/);
  await waitFor('a held DM', (m) => m.method === 'POST' && m.path.startsWith('channels/dm-'), from);
  // A player going Out while their move waits should never hear that they’re on standby.
  const halView = await pick(await click(ORI, open), hal);
  assert.match((await click(ORI, idOf(halView, 'Bench'))).data.content, /Benched Hal/);
  await signUp(raid, hal, { status: 'out' });
  // Removing Bea gives Al the seat again: only his new seat notice should go through.
  res = await click(ORI, idOf(await pick(await click(ORI, open), bea), 'Remove signup'));
  res = await click(ORI, idOf(res, 'Confirm removal'));
  assert.match(res.data.content, /Removed Beabear \(Bea\) from this night’s signups\. Al now has a seat\./);
  rules.splice(rules.indexOf(slow), 1);
  const released = sent.length;
  for (let i = 0; i < 100 && (await api('GET', `/api/test-clock/${made.id}`)) > 0; i++) await sleep(100);
  assert.equal(await api('GET', `/api/test-clock/${made.id}`), 0, 'the queue drained');
  assert.deepEqual([...dmsTo(BEA, released), ...dmsTo(HAL, released)], []);
  assert.equal(dmsTo(AL, released).length, 1);
  assert.match(dmsTo(AL, released)[0], /You’re seated for/);

  // Removal is that night's list and nothing else.
  const after = await state();
  assert.equal(after.signups[raid.key].people[bea.person.id], undefined);
  assert.equal(after.signups[raid.key].moves[bea.person.id], undefined);
  assert.ok(after.people.some((p) => p.id === bea.person.id), 'still in the guild');
  assert.deepEqual(Object.keys(after.signups[other.key].people).sort(), [al.person.id, hal.person.id, bea.person.id].sort());
  // A maybe can be removed too, and Discord's post follows.
  res = await click(ORI, idOf(await pick(await click(ORI, open), meg), 'Remove signup'));
  from = sent.length;
  await click(ORI, idOf(res, 'Confirm removal'));
  await waitFor('the post without Meg', (m) => m.method === 'PATCH' && m.path === `channels/${channel}/messages/${raid.post.id}` && !embedText(m).includes('Meg'), from);

  // A post from before Details gets it on the next run: one quiet edit, no repost.
  await nap(1500);
  from = sent.length;
  await api('PUT', `/api/test-clock/${made.id}`, true);
  for (const night of [raid, other]) {
    const edit = await waitFor('the old post redrawn', (m) => m.method === 'PATCH' && m.path === `channels/${channel}/messages/${night.post.id}`, from);
    assert.equal(edit.body.components[2].components[0].label, 'Details');
    assert.deepEqual([edit.body.content, edit.body.allowed_mentions], [undefined, { parse: [] }]);
  }
  await nap(1500);
  const redrawn = sent.length;
  await api('PUT', `/api/test-clock/${made.id}`, false);
  await nap(2500);
  assert.equal(sent.slice(redrawn).filter((m) => m.method === 'PATCH').length, 0, 'once only');
  assert.equal(sent.slice(from).filter((m) => m.method === 'POST').length, 0);

  // More than a menu holds: 25 to a page, everyone on one of them.
  const big = await addNight('Big night', 4, 40, { tank: 4, healer: 10 });
  const crowd = [];
  for (let i = 0; i < 41; i++) {
    const added = await api('POST', `${mApi}/people`, { add: true, name: `Crowd ${i}`, cls: 'mage', specs: ['frost'] }, maker);
    await api('PUT', `${mApi}/signups/${big.key}/${added.person.id}`, { status: 'in' }, maker);
    crowd.push(added.person.id);
  }
  const bigPanel = await click(ORI, big.post.body.components[2].components[0].custom_id);
  const first = await click(ORI, idOf(bigPanel, 'Manage signups'));
  assert.match(first.data.content, /41 signed up · page 1 of 2/);
  assert.deepEqual(labels(first).slice(1), ['Next', 'Back to night']);
  const second = await click(ORI, idOf(first, 'Next'));
  assert.deepEqual(labels(second).slice(1), ['Previous', 'Back to night']);
  assert.equal(picker(first).options.length, 25);
  assert.deepEqual([...picker(first).options, ...picker(second).options].map((o) => o.value), crowd);
  for (const page of [first, second]) assert.ok(buttonsOf(page.data).every((b) => b.custom_id.length <= 100));
  const back = await click(ORI, idOf(second, 'Back to night'));
  assert.deepEqual([back.type, back.data.embeds.length], [7, 1]);

  // Called off: the views open on it change nothing.
  const dropping = await click(ORI, idOf(await click(ORI, picker(first).custom_id, { values: [crowd[0]] }), 'Remove signup'));
  await api('DELETE', `${mApi}/events/${big.owner}`, undefined, maker);
  res = await click(ORI, idOf(dropping, 'Confirm removal'));
  assert.equal(picker(res), undefined);
  assert.deepEqual(labels(res), ['Raider menu']);

  // Only the Details reply was removed, once and not early, with no bot token; the raid post stays.
  for (let i = 0; i < 200 && !dismissed.length; i++) await sleep(50);
  await sleep(Math.max(0, pressedAt + 8_000 - Date.now()));
  assert.deepEqual(dismissed.map((d) => [d.method, d.path, d.authorization]), [['DELETE', `webhooks/${APPLICATION}/${reply.token}/messages/@original`, undefined]]);
  // The signed timestamp is in whole seconds, so the six seconds can start up to one early.
  assert.ok(dismissed[0].at - pressedAt >= 600_000 / WAIT_SPEED - 1_000, `removed after ${dismissed[0].at - pressedAt} ms`);
  assert.ok(!deleted.has(raid.post.id));
  }

  // BOARD-SECTION-START
  // ---- The schedule board: one living message per channel, kept up to date by the alarm ----
  lap('The schedule board: one living message per channel, kept up to date by the alarm');
  // Each part has a poll and channels of its own, so the cards and sign-ups above are left as they are. What
  // the bot sends is read from the stand-in's record (`sent`); `x-muster-run` says which alarm run made a call.
  {
    const MIN = 60_000;
    const HOUR = 60 * MIN;
    const chan = (n) => `9000000000001${String(n).padStart(2, '0')}`;
    const WES = '100000000000000101';
    const XIA = '100000000000000102';
    const YUL = '100000000000000103';
    const moveClock = (poll, at) => api('POST', '/api/test-clock/' + poll.id, at);
    const wait = nap;
    const until = async (what, test, ms = 30_000) => {
      const stop = Date.now() + ms;
      while (Date.now() < stop) {
        if (await test()) return;
        await sleep(50);
      }
      throw new Error(`gave up waiting for ${what}.\nSent: ${JSON.stringify(sent.slice(-40).map((s) => `${s.method} ${s.path} ${s.status}`))}\n${logs.slice(-2000)}`);
    };
    /** A call the stand-in holds until `release()`, so a test can change things while the bot waits on Discord. */
    const hold = (test) => {
      let release;
      const gate = new Promise((r) => (release = r));
      let seen;
      const arrivedAt = new Promise((r) => (seen = r));
      rules.push({ test, times: 1, respond: async (call) => (seen(call), await gate) });
      return { arrivedAt, release };
    };
    /** Answers every call that matches with `answer` until the returned `lift()` is called. */
    const answerWith = (test, answer) => {
      const rule = { test, times: 1_000_000, respond: () => answer };
      rules.push(rule);
      return () => (rule.times = 0);
    };
    const bearer = (who) => ({ authorization: `Bearer ${who.token}` });
    const floorMinute = (t) => Math.floor(t / MIN) * MIN;

    const isBoardBody = (m) => (m.body?.embeds?.[0]?.title ?? '').endsWith('· schedule');
    const boardPosts = (ch, from = 0) => sent.slice(from).filter((m) => m.method === 'POST' && m.path === `channels/${ch}/messages` && !m.deduped && isBoardBody(m));
    const boardEdits = (ch, id, from = 0) => sent.slice(from).filter((m) => m.method === 'PATCH' && m.path === `channels/${ch}/messages/${id}` && isBoardBody(m));
    const pinsOf = (ch, from = 0) => sent.slice(from).filter((m) => m.method === 'PUT' && m.path.startsWith(`channels/${ch}/messages/pins/`));
    const deletes = (ch, from = 0) => sent.slice(from).filter((m) => m.method === 'DELETE' && m.path.startsWith(`channels/${ch}/messages/`));
    const boardText = (m) => JSON.stringify(m.body.embeds[0].fields ?? []);
    const titleOf = (m) => m.body.embeds[0].title;
    const firstBoard = (ch, from = 0) => waitFor(`the board in ${ch}`, (m) => m.method === 'POST' && m.path === `channels/${ch}/messages` && !m.deduped && isBoardBody(m) && m.id, from);
    const isMoved = (m) => /signing up has moved/.test(embedText(m));
    const cardPosts = (ch, name, from = 0) => sent.slice(from).filter((m) => m.method === 'POST' && m.path === `channels/${ch}/messages` && !isBoardBody(m) && embedText(m).includes(name));
    const cardPost = (ch, name, from = 0) => waitFor(`${name}’s card in ${ch}`, (m) => m.method === 'POST' && m.path === `channels/${ch}/messages` && !isBoardBody(m) && embedText(m).includes(name) && m.id, from);
    const editsTo = (ch, id, from = 0) => sent.slice(from).filter((m) => m.method === 'PATCH' && m.path === `channels/${ch}/messages/${id}`);
    const lampUsers = [WES, XIA, YUL];
    const dmsAfter = (from) => sent.slice(from).filter((m) => m.method === 'POST' && lampUsers.some((u) => m.path === `channels/dm-${u}/messages`));
    const reminders = (ch, from = 0) => sent.slice(from).filter((m) => m.method === 'POST' && m.path === `channels/${ch}/messages` && /starts <t:\d+:R>/.test(m.body?.content ?? ''));
    /** Reminders sent as private messages to the poll's people. */
    const dmReminders = (from = 0) => dmsAfter(from).filter((m) => /starts <t:\d+:R>/.test(m.body?.content ?? ''));
    const boardCall = (ids) => (m) => (m.method === 'POST' && isBoardBody(m)) || (m.method === 'PATCH' && isBoardBody(m)) || (m.method === 'PUT' && /\/pins\//.test(m.path)) || (m.method === 'DELETE' && ids.has(m.path.split('/').pop()));

    const makePoll = async (title, channel, tz = TZ) => {
      const made = await api('POST', '/api/polls', {
        title,
        mode: 'dates',
        days,
        start: 0,
        end: 0,
        slot: 15,
        tz,
        realm: TZ,
        roles: ['tank', 'healer', 'dps'],
        classes: ['warrior', 'priest', 'mage', 'rogue'],
        size: 10,
        makeup: { tank: 2, healer: 3 },
      });
      const p = { id: made.id, api: `/api/polls/${made.id}`, admin: { 'x-admin-token': made.admin }, channel };
      const connect = await interact({
        type: 2,
        guild_id: GUILD,
        channel_id: channel,
        member: { user: { id: ANA } },
        data: { name: 'muster', options: [{ type: 1, name: 'connect', options: [{ type: 3, name: 'code', value: (await api('POST', `${p.api}/bot/code`, { layout: 'cards' }, p.admin)).code }] }] },
      });
      assert.match(connect.body.data.content, /Connected: raid posts for/);
      return p;
    };
    const settings = (p, change) => api('PUT', `${p.api}/bot`, change, p.admin);
    const problemOf = async (p) => (await api('GET', `${p.api}/bot`, undefined, p.admin)).problem;
    const addEvent = async (p, name, at, extra = {}) => {
      const state = await api('POST', `${p.api}/events`, { name, at, minutes: 120, size: 10, makeup: { tank: 2, healer: 3 }, team: null, note: '', ...extra }, p.admin);
      return state.events.find((e) => e.name === name).id;
    };
    const nightOf = (at) => local(at).date;
    const signup = (p, owner, night, who, status) => api('PUT', `${p.api}/signups/${owner}/${night}/${who.person.id}`, { status }, bearer(who));
    const answerOf = async (p, owner, night, who) => (await api('GET', p.api)).signups[`${owner}/${night}`]?.people[who.person.id];

    skipped3: {
    if (!inPart('board')) break skipped3;
    // ---- (b) to (e), (i) and (k): a channel is switched on, used, and switched off ----
    lap('(b) to (e), (i) and (k): a channel is switched on, used, and switched off');
    // Four nights with cards: one that is over by the time of the switch, one still under way that ends soon
    // after, and two coming ones. Advance only this poll once the cards are up.
    const lamp = await makePoll('Lamplight board', chan(1));
    const wes = await joinLinked(lamp.id, WES, { name: 'Wes', cls: 'warrior', specs: ['protection'] });
    const xia = await joinLinked(lamp.id, XIA, { name: 'Xia', cls: 'priest', specs: ['holy'] });
    const yul = await joinLinked(lamp.id, YUL, { name: 'Yul', cls: 'mage', specs: ['frost'] });
    await api('POST', `${lamp.api}/people`, { name: 'Zed', cls: 'rogue', specs: ['combat'] });
    const pastAt = floorMinute(Date.now()) - 13 * MIN;
    const pastEnd = pastAt + 15 * MIN;
    const endingAt = pastAt + MIN;
    const endingEnd = endingAt + 15 * MIN;
    const flo = floorMinute(Date.now());
    let mark = sent.length;
    const evPast = await addEvent(lamp, 'Past night', pastAt, { minutes: 15 });
    const evEnding = await addEvent(lamp, 'Ending night', endingAt, { minutes: 15 });
    const evUp1 = await addEvent(lamp, 'Ember Hall', flo + 26 * HOUR);
    const evUp2 = await addEvent(lamp, 'Barrow Deeps', flo + 50 * HOUR);
    const cards = {};
    for (const name of ['Past night', 'Ending night', 'Ember Hall', 'Barrow Deeps']) cards[name] = await cardPost(lamp.channel, name, mark);
    const up1Night = nightOf(flo + 26 * HOUR);
    const up2Night = nightOf(flo + 50 * HOUR);
    const buttonOf = (call, label) => buttonsOf(call.body).find((b) => b.label === label).custom_id;
    assert.equal((await press(WES, buttonOf(cards['Ember Hall'], 'in'))).body.type, 7, 'Wes is in for Ember Hall, from its card');
    await until('Wes’s answer on the page', async () => (await answerOf(lamp, evUp1, up1Night, wes))?.status === 'in');
    // Saving the settings is what makes the alarm look at the nights again, now that the cards are up.
    await settings(lamp, { remind: 120, nudge: 48 });
    await until('the nudges for the nights nobody has answered', () => dmsAfter(mark).length >= 2);
    await wait(2500);
    // Ending the night removes only its buttons, even if the board is switched on at the same time.
    const beforeEnd = sent.length;
    await moveClock(lamp, pastEnd + 1000);

    // (a) With no board on, the channel has cards, as before: nothing above is a board.
    assert.equal(boardPosts(lamp.channel, mark).length, 0, 'no board until a channel is switched on');

    // (b) Switching the channel on posts one board, edits the coming cards into a line pointing at it, and pins it.
    mark = sent.length;
    await settings(lamp, { boards: [lamp.channel] });
    const board = await firstBoard(lamp.channel, mark);
    assert.equal(titleOf(board), 'Lamplight board · schedule', 'the main channel’s board is named for the poll');
    assert.match(board.body.embeds[0].description, /Everything you need works directly in Discord/);
    const boardActions = board.body.components.at(-1).components;
    assert.deepEqual(boardActions.map(b => b.label), ['Raider menu', 'Getting started', 'Open website (optional)']);
    assert.equal(boardActions[2].url, `${BASE}/e/${lamp.id}`);
    assert.deepEqual(board.body.allowed_mentions, { parse: [] }, 'the board mentions no one');
    assert.equal(board.body.content, undefined, 'and carries no text to ping from');
    assert.match(boardText(board), /Ember Hall/);
    assert.match(boardText(board), /Barrow Deeps/);
    assert.match(boardText(board), /Ending night/, 'a night under way is on it');
    assert.doesNotMatch(boardText(board), /Past night/, 'one that is over is not');
    assert.match(JSON.stringify(board.body.components), /bs:/, 'with the menu that opens a night');
    const boardId = board.id;
    const jump = `https://discord.com/channels/${GUILD}/${lamp.channel}/${boardId}`;
    for (const name of ['Ember Hall', 'Barrow Deeps', 'Ending night']) {
      const edit = await waitFor(`${name}’s card turned into a pointer`, (m) => m.method === 'PATCH' && m.path === `channels/${lamp.channel}/messages/${cards[name].id}` && isMoved(m), mark);
      assert.ok(embedText(edit).includes(`(${jump})`), `${name}: it links to the board message`);
      assert.equal(edit.body.content, '', `${name}: its ping text is cleared`);
      assert.deepEqual(edit.body.allowed_mentions, { parse: [] });
      const buttons = buttonsOf(edit.body);
      assert.deepEqual(buttons.map((b) => b.label), ['Raider menu'], `${name}: only the Raider menu is left`);
      assert.ok(buttons.every((b) => b.custom_id === 'raider'), `${name}: no sign-up buttons`);
      assert.ok(!embedText(edit).includes('\\n'), `${name}: one line`);
    }
    await until('the pin', () => pinsOf(lamp.channel, mark).length >= 1);
    await wait(2500);
    const retired = editsTo(lamp.channel, cards['Past night'].id, beforeEnd);
    assert.equal(retired.length, 1, 'the ended card is retired once and never turned into a pointer');
    assert.deepEqual(retired[0].body, { components: [], allowed_mentions: { parse: [] } }, 'keep the final roster and ping nobody');
    assert.equal(boardPosts(lamp.channel, mark).length, 1, 'exactly one board');
    assert.equal(pinsOf(lamp.channel, mark).length, 1, 'pinned once');
    assert.equal(pinned.has(`${lamp.channel}/${boardId}`), true);
    assert.equal(sent.slice(mark).filter((m) => m.method === 'POST' && m.path === `channels/${lamp.channel}/messages` && !isBoardBody(m)).length, 0, 'no card or notice was posted for it');
    assert.equal(dmsAfter(mark).length, 0, 'and nobody was nudged again');
    assert.equal(await problemOf(lamp), null);

    // (e) A night ending drops it off the board without anyone pressing anything.
    mark = sent.length;
    const { offset, deadline } = await moveClock(lamp, endingEnd - 2000);
    assert.ok(deadline !== null && deadline <= endingEnd + 20_000, 'an automatic refresh was scheduled');
    const dropped = await waitFor('the board without the night that ended', (m) => m.method === 'PATCH' && m.path === `channels/${lamp.channel}/messages/${boardId}` && !/Ending night/.test(boardText(m)), mark);
    assert.ok(dropped.at + offset >= endingEnd - 500, 'the refresh waits for the night to end');
    assert.ok(dropped.at + offset < endingEnd + 20_000, `and comes within seconds of it (took ${dropped.at + offset - endingEnd} ms)`);
    assert.match(boardText(dropped), /Ember Hall/);
    assert.equal(sent.slice(mark).filter((m) => m.method === 'POST' && m.path === `channels/${lamp.channel}/messages`).length, 0, 'it is an edit, not a second board');
    await wait(1500);

    // (c) A sign-up from a panel, and one from the page, each lead to one edit with the new count.
    const lineFor = (m, name) => boardText(m).match(new RegExp(`\\*\\*${name}\\*\\*[^\\n"]*`))?.[0] ?? '';
    mark = sent.length;
    assert.equal((await press(XIA, `b:${lamp.id}:${evUp1}:${up1Night}:in`)).body.type, 7, 'Xia answers on the panel');
    const afterPanel = await waitFor('the board with Xia counted', (m) => m.method === 'PATCH' && m.path === `channels/${lamp.channel}/messages/${boardId}` && /Ember Hall\*\*[^"]*· 2\/10/.test(boardText(m)), mark);
    assert.equal(titleOf(afterPanel), 'Lamplight board · schedule');
    await wait(2000);
    assert.equal(boardEdits(lamp.channel, boardId, mark).length, 1, 'one edit for a panel answer');
    mark = sent.length;
    await signup(lamp, evUp1, up1Night, yul, 'in');
    await waitFor('the board with Yul counted', (m) => m.method === 'PATCH' && m.path === `channels/${lamp.channel}/messages/${boardId}` && /Ember Hall\*\*[^"]*· 3\/10/.test(boardText(m)), mark);
    await wait(2000);
    assert.equal(boardEdits(lamp.channel, boardId, mark).length, 1, 'one edit for an answer on the page');
    // Ten quick answers from the page are gathered: a few edits, not ten, and none closer together than the gap.
    mark = sent.length;
    const flurry = ['tentative', 'in', 'tentative', 'in', 'tentative', 'in', 'tentative', 'in', 'tentative', 'out'];
    for (const status of flurry) await signup(lamp, evUp1, up1Night, yul, status);
    await waitFor('the board with the last answer', (m) => m.method === 'PATCH' && m.path === `channels/${lamp.channel}/messages/${boardId}` && /Ember Hall\*\*[^"]*· 2\/10/.test(boardText(m)), mark);
    await wait(7000);
    const flurryEdits = boardEdits(lamp.channel, boardId, mark);
    assert.ok(flurryEdits.length >= 1 && flurryEdits.length <= 3, `ten answers lead to few edits (saw ${flurryEdits.length})`);
    for (let i = 1; i < flurryEdits.length; i++) assert.ok(flurryEdits[i].at - flurryEdits[i - 1].at >= EDIT_GAP * 0.9, 'edits to one message are at least the gap apart');
    assert.match(lineFor(flurryEdits.at(-1), 'Ember Hall'), /· 2\/10/, 'the last edit shows where it ended');

    // Answers spread over twelve seconds (at the real clock), each one alarm's wait apart, are gathered by the gap between edits as well.
    mark = sent.length;
    for (const status of ['in', 'tentative', 'in', 'tentative', 'in', 'out']) {
      await signup(lamp, evUp1, up1Night, yul, status);
      await sleep(pace(2000));
    }
    await wait(6500);
    const spread = boardEdits(lamp.channel, boardId, mark);
    assert.ok(spread.length >= 2 && spread.length <= 4, `six answers over twelve seconds lead to a few edits, not six (saw ${spread.length})`);
    for (let i = 1; i < spread.length; i++) assert.ok(spread[i].at - spread[i - 1].at >= EDIT_GAP * 0.9, 'at least the gap apart');
    assert.match(lineFor(spread.at(-1), 'Ember Hall'), /· 2\/10/);

    // (d) Alarms that find nothing changed make no edit.
    mark = sent.length;
    for (let i = 0; i < 3; i++) {
      await settings(lamp, { lead: (await api('GET', `${lamp.api}/bot`, undefined, lamp.admin)).link.settings.lead });
      await wait(1800);
    }
    assert.equal(sent.slice(mark).filter((m) => m.path.includes(`/${boardId}`)).length, 0, 'three alarms with nothing changed touch the board not at all');
    assert.equal(sent.slice(mark).filter((m) => m.method !== 'GET').length, 0, 'and send nothing else');

    // (k) A press on an old card in card mode still counts on the board, and doesn't bring the buttons back.
    mark = sent.length;
    const stale = await press(WES, buttonOf(cards['Barrow Deeps'], 'in'));
    assert.equal(stale.body.type, 7);
    assert.match(JSON.stringify(stale.body.data.embeds), /signing up has moved/, 'the old card answers with the pointer');
    assert.ok(buttonsOf(stale.body.data).every((b) => b.custom_id === 'raider'), 'not with its buttons');
    await waitFor('the board with Wes counted for Barrow Deeps', (m) => m.method === 'PATCH' && m.path === `channels/${lamp.channel}/messages/${boardId}` && /Barrow Deeps\*\*[^"]*· 1\/10/.test(boardText(m)), mark);
    assert.equal((await answerOf(lamp, evUp2, up2Night, wes)).status, 'in', 'and the answer is kept');

    // A night made while the board is on has no card; the reminder is a private message to those coming, once.
    mark = sent.length;
    const soonAt = floorMinute(Date.now()) + 100 * MIN;
    const evSoon = await addEvent(lamp, 'Soon night', soonAt);
    const soonNight = nightOf(soonAt);
    // Wes answers before the alarm looks at the night (it waits a moment), so the reminder has someone to name.
    await signup(lamp, evSoon, soonNight, wes, 'in');
    await waitFor('the board with the new night', (m) => m.method === 'PATCH' && m.path === `channels/${lamp.channel}/messages/${boardId}` && /Soon night/.test(boardText(m)), mark);
    assert.equal(cardPosts(lamp.channel, 'Soon night', mark).length, 0, 'a new night in a channel with a board gets no card');
    const reminder = await waitFor('the reminder for Soon night', (m) => m.method === 'POST' && m.path === `channels/dm-${WES}/messages` && /starts <t:\d+:R>/.test(m.body?.content ?? ''), mark);
    assert.deepEqual(reminder.body.allowed_mentions, { parse: [] }, 'the reminder is a private message to Wes');
    await until('the nudges for Soon night', () => dmsAfter(mark).filter((m) => m.body.content.includes('Soon night') && m.body.content.includes('Coming?') && m.body.content.includes('/raider')).length >= 2);
    await wait(2500);
    assert.equal(dmReminders(mark).length, 1, 'one reminder');
    assert.equal(reminders(lamp.channel, mark).length, 0, 'and nothing in the channel naming anyone');

    // (i) Switching the channel off takes the board down and brings the cards back, with every answer kept and
    // nothing said twice.
    await wait(1500);
    const dmsBefore = dmsAfter(0).length;
    const remindersBefore = dmReminders().length;
    mark = sent.length;
    await settings(lamp, { boards: [] });
    await waitFor('the board taken down', (m) => m.method === 'DELETE' && m.path === `channels/${lamp.channel}/messages/${boardId}`, mark);
    // The pointer of the night that ended while the board was up has nothing to be edited back to: it comes down with the board, not left linking to nothing.
    await waitFor('the pointer of the night that ended taken down', (m) => m.method === 'DELETE' && m.path === `channels/${lamp.channel}/messages/${cards['Ending night'].id}`, mark);
    assert.equal(deletes(lamp.channel, mark).filter((m) => [cards['Ember Hall'].id, cards['Barrow Deeps'].id].some((id) => m.path.endsWith(`/${id}`))).length, 0, 'while the coming nights’ cards are brought back, not deleted');
    for (const name of ['Ember Hall', 'Barrow Deeps']) {
      const back = await waitFor(`${name}’s card back`, (m) => m.method === 'PATCH' && m.path === `channels/${lamp.channel}/messages/${cards[name].id}` && !isMoved(m), mark);
      assert.ok(buttonsOf(back.body).some((b) => b.custom_id?.startsWith('m:')), `${name}: its sign-up buttons are back`);
      assert.equal(back.body.content, '', `${name}: and no ping`);
      assert.deepEqual(back.body.allowed_mentions, { parse: [] });
    }
    const soonCard = await waitFor('Soon night’s card, now there is no board', (m) => m.method === 'POST' && m.path === `channels/${lamp.channel}/messages` && embedText(m).includes('Soon night'), mark);
    assert.equal(soonCard.body.content, undefined, 'a card brought back pings no one');
    assert.deepEqual(soonCard.body.allowed_mentions, { parse: [] });
    assert.ok(buttonsOf(soonCard.body).some((b) => b.custom_id?.startsWith('m:')));
    // Another alarm, since what a card brought back does next is looked at by the next one.
    await settings(lamp, { lead: (await api('GET', `${lamp.api}/bot`, undefined, lamp.admin)).link.settings.lead });
    await wait(3000);
    assert.equal(editsTo(lamp.channel, cards['Past night'].id, mark).length, 0, 'the card of a night that is over is still left alone');
    assert.equal(editsTo(lamp.channel, cards['Ending night'].id, mark).length, 0, 'and so is the one that ended while the board was up');
    assert.equal(dmReminders().length, remindersBefore, 'no second reminder');
    assert.equal(dmsAfter(0).length, dmsBefore, 'no second nudge');
    assert.equal(boardPosts(lamp.channel, mark).length, 0);
    assert.equal(cardPosts(lamp.channel, 'Soon night', mark).length, 1, 'one card for it, not one per alarm');
    assert.equal((await answerOf(lamp, evUp1, up1Night, wes)).status, 'in', 'every answer is kept (Wes)');
    assert.equal((await answerOf(lamp, evUp1, up1Night, xia)).status, 'in', '(Xia, who answered on the panel)');
    assert.equal((await answerOf(lamp, evUp2, up2Night, wes)).status, 'in', '(Wes, from the old card)');
    assert.equal((await answerOf(lamp, evSoon, soonNight, wes)).status, 'in', '(and on the night that never had a card)');
    assert.match(embedText(await waitFor('Ember Hall’s card with its answers', (m) => m.method === 'PATCH' && m.path === `channels/${lamp.channel}/messages/${cards['Ember Hall'].id}` && !isMoved(m), mark)), /Wes/);
    assert.equal(await problemOf(lamp), null);

    // On again later: one new board, and the cards turned into pointers again.
    mark = sent.length;
    await settings(lamp, { boards: [lamp.channel] });
    const again = await firstBoard(lamp.channel, mark);
    assert.notEqual(again.id, boardId, 'a new board message');
    await until('the cards turned into pointers again', () => ['Ember Hall', 'Barrow Deeps'].every((name) => editsTo(lamp.channel, cards[name].id, mark).some(isMoved)));
    await wait(2500);
    assert.equal(boardPosts(lamp.channel, mark).length, 1);
    assert.equal(dmReminders().length, remindersBefore, 'still no second reminder');
    assert.equal(dmsAfter(0).length, dmsBefore, 'and no second nudge');
    await settings(lamp, { boards: [] });
    await waitFor('the second board taken down', (m) => m.method === 'DELETE' && m.path === `channels/${lamp.channel}/messages/${again.id}`, mark);

    } // end of the part

    skipped3b: {
    if (!inPart('boards')) break skipped3b;
    const flo = floorMinute(Date.now());
    let mark = sent.length;
    // ---- (f) A team's own channel gets its own board; removing the override, or deleting the team, takes it away ----
    lap('(f) A team\'s own channel gets its own board; removing the override, or deleting the team, takes it away');
    const guild2 = await makePoll('Lamplight teams', chan(2));
    const ash = await joinLinked(guild2.id, '100000000000000111', { name: 'Ash', cls: 'warrior', specs: ['protection'] });
    const teamState = await api('POST', `${guild2.api}/teams`, { name: 'Ember Hall', members: [ash.person.id], size: 10, makeup: {} }, guild2.admin);
    const team = teamState.teams.find((t) => t.name === 'Ember Hall');
    const teamEv = await addEvent(guild2, 'Ember pug', flo + 30 * HOUR, { team: team.id });
    const mainEv = await addEvent(guild2, 'Guild night', flo + 52 * HOUR);
    const teamNight = nightOf(flo + 30 * HOUR);
    mark = sent.length;
    await settings(guild2, { channels: { [team.id]: chan(3) }, boards: [chan(2), chan(3)] });
    const mainBoard = await firstBoard(chan(2), mark);
    const teamBoard = await firstBoard(chan(3), mark);
    assert.equal(titleOf(mainBoard), 'Lamplight teams · schedule', 'the main board is named for the poll');
    assert.equal(titleOf(teamBoard), 'Ember Hall · schedule', 'the team’s for the team');
    assert.match(boardText(teamBoard), /Ember pug/);
    assert.doesNotMatch(boardText(teamBoard), /Guild night/);
    assert.match(boardText(mainBoard), /Guild night/);
    // The connected channel's board is the full register: it lists the team's night too, and each board lists a night once.
    assert.match(boardText(mainBoard), /Ember pug/, 'the main board lists the team’s night');
    assert.equal(boardText(mainBoard).match(/Ember pug/g).length, 1, 'once');
    // Opening that night from the main board gives its private panel, not the "not here" reply; from a channel with no board it still doesn't.
    const fromMain = await press('100000000000000111', `bs:${chan(2)}:0`, { values: [`${guild2.id}:${teamEv}:${teamNight}`] });
    assert.equal(fromMain.body.data.flags, 64);
    assert.match(JSON.stringify(fromMain.body.data.embeds ?? []), /Ember pug/, 'the team’s night opens from the main board');
    const fromNowhere = await press('100000000000000111', `bs:${chan(4)}:0`, { values: [`${guild2.id}:${teamEv}:${teamNight}`] });
    assert.equal(fromNowhere.body.data.embeds, undefined, 'and not from a channel the poll doesn’t post to');
    // Signing up on that panel redraws both boards, and posts nothing in the main channel.
    mark = sent.length;
    assert.equal((await press('100000000000000111', `b:${guild2.id}:${teamEv}:${teamNight}:in`)).body.type, 7);
    await waitFor('the team’s board with Ash counted', (m) => m.method === 'PATCH' && m.path === `channels/${chan(3)}/messages/${teamBoard.id}` && /Ember pug\*\*[^"]*· 1\/10/.test(boardText(m)), mark);
    await waitFor('the main board with Ash counted', (m) => m.method === 'PATCH' && m.path === `channels/${chan(2)}/messages/${mainBoard.id}` && /Ember pug\*\*[^"]*· 1\/10/.test(boardText(m)), mark);
    await wait(1500);
    assert.equal(sent.slice(mark).filter((m) => m.method === 'POST' && m.path === `channels/${chan(2)}/messages`).length, 0, 'nothing is posted in the main channel for it');
    assert.equal(boardEdits(chan(2), mainBoard.id, mark).length, 1, 'one edit of the main board');
    // Featured cards only appear after opt-in.
    assert.equal(cardPosts(chan(2), 'Guild night').length, 0, 'no guild-wide card before opt-in');
    mark = sent.length;
    const featuredMark = mark;
    /** The main channel's cards as they are now, top of the channel first. */
    const mainCards = () => cardPosts(chan(2), '', featuredMark)
      .filter((m) => m.id && !m.deduped && !deletes(chan(2), featuredMark).some((d) => d.path.endsWith('/' + m.id)))
      .map((m) => ({ id: m.id, body: editsTo(chan(2), m.id, featuredMark).at(-1)?.body ?? m.body }));
    const mainTitles = () => mainCards().map((c) => c.body.embeds[0].title);
    await settings(guild2, { featured: true });
    const shared = await cardPost(chan(2), 'Ember pug', mark);
    const local = await cardPost(chan(3), 'Ember pug', mark);
    assert.match(embedText(shared), /Ash/);
    assert.equal(shared.body.flags, undefined);
    assert.equal(shared.body.components.length, 1);
    assert.equal(shared.body.components[0].components.length, 5);
    await until("both schedules updated", () => boardEdits(chan(3), teamBoard.id, mark).length > 0 && boardEdits(chan(2), mainBoard.id, mark).length > 0);
    const pinned = boardEdits(chan(3), teamBoard.id, mark).at(-1).body;
    assert.equal(pinned.content, '');
    assert.equal(pinned.embeds[1].title, 'Regular roster');
    assert.match(pinned.embeds[1].description, /Ash/);
    const combined = boardEdits(chan(2), mainBoard.id, mark).at(-1);
    assert.match(boardText(combined), /Ember pug/);
    assert.match(JSON.stringify(combined.body.components), /raider-signups/);
    for (const action of ['mine', 'signups']) {
      const view = await interact({ type: 3, guild_id: GUILD, channel_id: chan(2), member: { user: { id: '100000000000000111' } },
        data: { component_type: 2, custom_id: 'raider-' + action } });
      assert.equal(view.body.type, 4);
      assert.equal(view.body.data.flags, 64);
      assert.match(view.body.data.content, /Ember pug/);
      assert.equal(view.body.data.content.includes('Guild night'), action === 'mine');
    }
    const details = await press('100000000000000111', shared.body.components[0].components[4].custom_id);
    assert.equal(details.body.type, 4);
    assert.equal(details.body.data.flags, 64);
    assert.match(JSON.stringify(details.body.data), /Your answer/);
    mark = sent.length;
    const changed = await press('100000000000000111', shared.body.components[0].components[2].custom_id);
    assert.equal(changed.body.type, 4);
    assert.equal(changed.body.data.flags, 64);
    for (const card of [shared, local]) {
      const updated = await waitFor('both cards follow one signup', m => m.method === 'PATCH' && m.path.endsWith('/' + card.id) && /Maybe 1/.test(embedText(m)), mark);
      assert.doesNotMatch(JSON.stringify(updated.body), /Your answer|Ash/);
    }
    // Every guild-wide night in the week has its own main-channel card, beside the team's next one.
    await until('a card for the guild-wide night', () => mainTitles().join() === 'Guild night,Ember Hall · Ember pug');
    mark = sent.length;
    const social = await addEvent(guild2, 'Guild social', flo + 40 * HOUR);
    await addEvent(guild2, 'Guild called off', flo + 41 * HOUR, { off: true });
    await addEvent(guild2, 'Guild far off', flo + 9 * 24 * HOUR);
    await until('two guild-wide cards, nearest at the bottom', () => mainTitles().join() === 'Guild night,Guild social,Ember Hall · Ember pug');
    const guildCard = mainCards()[0];
    const guildButton = guildCard.body.components[0].components[0].custom_id;
    assert.equal(guildButton, `f:${guild2.id}:${mainEv}:${nightOf(flo + 52 * HOUR)}:in`);
    mark = sent.length;
    await api('PUT', `${guild2.api}/signups/${mainEv}/${nightOf(flo + 52 * HOUR)}/${ash.person.id}`, { status: 'tentative', note: 'private guild note' }, bearer(ash));
    await until('the guild-wide card with the answer', () => /Maybe 1/.test(JSON.stringify(mainCards()[0].body)));
    assert.equal((await press('100000000000000111', guildButton)).body.data.flags, 64);
    await until('the guild-wide card with Ash in', () => /Ash/.test(JSON.stringify(mainCards()[0].body)));
    assert.equal((await answerOf(guild2, mainEv, nightOf(flo + 52 * HOUR), ash)).status, 'in', 'the card and the schedule share one signup');
    await wait(1500);
    assert.deepEqual(mainTitles(), ['Guild night', 'Guild social', 'Ember Hall · Ember pug'], 'nothing called off or over a week away');
    for (const card of mainCards()) {
      assert.ok(!card.body.content, 'no ping');
      assert.deepEqual(card.body.allowed_mentions, { parse: [] });
      assert.doesNotMatch(JSON.stringify(card.body), /private guild note/);
    }
    assert.equal(cardPosts(chan(3), 'Guild ', featuredMark).length, 0, 'no guild-wide card in a team’s channel');
    // Calling one off takes its card away.
    await api('PUT', `${guild2.api}/events/${social}`, { name: 'Guild social', at: flo + 40 * HOUR, minutes: 120, size: 10, makeup: { tank: 2, healer: 3 }, team: null, note: '', off: true }, guild2.admin);
    await until('the called-off card gone', () => mainTitles().join() === 'Guild night,Ember Hall · Ember pug');
    await addEvent(guild2, 'Earlier run', flo + 6 * HOUR, { team: team.id });
    const earlier = await cardPost(chan(3), 'Earlier run', mark);
    assert.notEqual(earlier.id, local.id);
    assert.doesNotMatch(titleOf(earlier), /Next up/);
    assert.doesNotMatch(titleOf(local), /Next up/);
    await waitFor('earlier raid takes the shared slot', m => m.method === 'PATCH' && m.path.endsWith('/' + shared.id) && /Earlier run/.test(titleOf(m)), mark);
    assert.equal(cardPosts(chan(2), 'Earlier run', mark).length, 0);
    assert.equal(deletes(chan(3), mark).some(m => m.path.endsWith('/' + local.id)), false);
    mark = sent.length;
    await moveClock(guild2, flo + 9 * HOUR);
    await waitFor('roll over the main card in place', m => m.method === 'PATCH' && m.path.endsWith('/' + shared.id) && /Ember pug/.test(titleOf(m)), mark);
    await waitFor('remove the expired team card', m => m.method === 'DELETE' && m.path.endsWith('/' + earlier.id), mark);
    assert.equal(cardPosts(chan(3), 'Ember pug', mark).length, 0);
    // Appending a later raid keeps the nearest at the bottom, with its own controls.
    mark = sent.length;
    const childState = await api('POST', `${guild2.api}/teams`, { name: 'Ember Hall Sparks', parent: team.id, members: [ash.person.id], size: 10, makeup: {} }, guild2.admin);
    const child = childState.teams.find(t => t.name === 'Ember Hall Sparks');
    const later = await addEvent(guild2, 'Later run', flo + 76 * HOUR, { teams: [team.id, child.id] });
    const bottom = await cardPost(chan(3), 'Ember pug', mark);
    const top = await waitFor('older position becomes the later raid', m => m.method === 'PATCH' && m.path.endsWith('/' + local.id) && /Later run/.test(titleOf(m)), mark);
    assert.equal(bottom.body.components[0].components[0].custom_id, `f:${guild2.id}:${teamEv}:${teamNight}:in`);
    assert.equal(top.body.components[0].components[0].custom_id, `f:${guild2.id}:${later}:${nightOf(flo + 76 * HOUR)}:in`);
    mark = sent.length;
    // Removing the parent from eligibility must keep the subgroup in its inherited channel.
    const updated = await api('PUT', `${guild2.api}/events/${later}`, {
      name: 'Ember Hall Sparks (late)', at: flo + 76 * HOUR, minutes: 120, size: 10,
      makeup: { tank: 2, healer: 3 }, teams: [child.id], note: '',
    }, guild2.admin);
    const edited = updated.events.find(e => e.id === later);
    assert.deepEqual(edited.teams ?? [edited.team], [child.id]);
    await waitFor('subgroup keeps its parent channel and short title', m => m.method === 'PATCH' &&
      m.path === `channels/${chan(3)}/messages/${local.id}` && titleOf(m) === 'Sparks', mark);
    mark = sent.length;
    assert.ok(mainTitles().includes('Guild night'));
    const remaining = mainCards();
    await settings(guild2, { featured: false });
    for (const card of [...remaining, local, bottom]) {
      await waitFor('retire featured night', m => m.method === 'DELETE' && m.path.endsWith('/' + card.id), mark);
    }
    await waitFor('restore compact schedule', m => m.method === 'PATCH' && m.path.endsWith('/' + mainBoard.id) && !JSON.stringify(m.body.components).includes('raider-signups'), mark);
    // Removing the override removes that channel’s board; its night moves to the main board.
    mark = sent.length;
    await settings(guild2, { channels: { [team.id]: 'default' } });
    await waitFor('the team’s board taken down', (m) => m.method === 'DELETE' && m.path === `channels/${chan(3)}/messages/${teamBoard.id}`, mark);
    await wait(1500);
    assert.equal(boardEdits(chan(2), mainBoard.id, mark).length, 0, 'the main board already listed the night, so it is not edited');
    assert.equal((await api('GET', `${guild2.api}/bot`, undefined, guild2.admin)).link.settings.boards.join(), chan(2), 'and only the main channel is a board now');
    // Back it goes, and then the team is deleted: its channel leaves the settings, and its board comes down.
    mark = sent.length;
    await settings(guild2, { channels: { [team.id]: chan(3) }, boards: [chan(2), chan(3)] });
    const teamBoard2 = await firstBoard(chan(3), mark);
    assert.notEqual(teamBoard2.id, teamBoard.id);
    mark = sent.length;
    await api('DELETE', `${guild2.api}/teams/${team.id}`, undefined, guild2.admin);
    await waitFor('the deleted team’s board taken down', (m) => m.method === 'DELETE' && m.path === `channels/${chan(3)}/messages/${teamBoard2.id}`, mark);
    const afterDelete = (await api('GET', `${guild2.api}/bot`, undefined, guild2.admin)).link.settings;
    assert.deepEqual(afterDelete.boards, [chan(2)], 'deleting a team prunes its channel from the boards');
    assert.equal(afterDelete.channels?.[team.id], undefined, 'and drops its channel');
    await wait(2000);
    assert.equal(await problemOf(guild2), null);

    // ---- (g) What Discord says about a board, by its code ----
    lap('(g) What Discord says about a board, by its code');
    const oops = await makePoll('Lamplight oops', chan(4));
    const ola = await joinLinked(oops.id, '100000000000000121', { name: 'Ola', cls: 'warrior', specs: ['protection'] });
    const oev = await addEvent(oops, 'Oops night', flo + 30 * HOUR);
    const oNight = nightOf(flo + 30 * HOUR);
    const olaPress = (status) => signup(oops, oev, oNight, ola, status);
    // Changes Ola's answer, so the board has something new to show.
    let olaNow = 'in';
    const olaFlip = () => signup(oops, oev, oNight, ola, (olaNow = olaNow === 'in' ? 'tentative' : 'in'));
    // A pin Discord refuses is tried once and never again, however the board changes after.
    const liftPin = answerWith((m) => m.method === 'PUT' && m.path.startsWith(`channels/${chan(4)}/messages/pins/`), { status: 403, body: { code: 50013, message: 'Missing Permissions' } });
    mark = sent.length;
    await settings(oops, { boards: [chan(4)] });
    const oBoard = await firstBoard(chan(4), mark);
    await until('the pin to be tried', () => pinsOf(chan(4), mark).length === 1);
    await wait(2000);
    assert.equal(await problemOf(oops), null, 'a refused pin is not a problem');
    mark = sent.length;
    await olaPress('in');
    await waitFor('the board edited', (m) => m.method === 'PATCH' && m.path === `channels/${chan(4)}/messages/${oBoard.id}`, mark);
    await wait(1500);
    assert.equal(pinsOf(chan(4), mark).length, 0, 'no second try at pinning');
    // "Unknown message": the board was deleted; one new one is posted, and the edits go to it.
    mark = sent.length;
    deleted.add(oBoard.id);
    await olaPress('tentative');
    const oBoard2 = await firstBoard(chan(4), mark);
    assert.notEqual(oBoard2.id, oBoard.id);
    await wait(2500);
    assert.equal(boardPosts(chan(4), mark).length, 1, 'posted again once');
    assert.equal(pinsOf(chan(4), mark).length, 0, 'the refusal to pin is remembered for the channel’s board, not tried again on the new message');
    assert.equal(await problemOf(oops), null);
    mark = sent.length;
    await olaPress('in');
    await waitFor('the new board edited', (m) => m.method === 'PATCH' && m.path === `channels/${chan(4)}/messages/${oBoard2.id}` && /Oops night\*\*[^"]*· 1\/10/.test(boardText(m)), mark);
    assert.equal(boardPosts(chan(4), mark).length, 0);
    liftPin();
    // Missing access (403) and an unknown channel (10003): the record is kept, the organizer sees it, there is no second
    // board, and when access returns the board that is there is edited.
    for (const [what, answer] of [
      ['a refused permission', { status: 403, body: { code: 50013, message: 'Missing Permissions' } }],
      ['a channel Discord no longer knows', { status: 404, body: { code: 10003, message: 'Unknown Channel' } }],
    ]) {
      mark = sent.length;
      const lift = answerWith((m) => (m.method === 'PATCH' || m.method === 'POST') && m.path.startsWith(`channels/${chan(4)}/messages`), answer);
      await olaFlip();
      await until(`${what} to be noted`, async () => /schedule/.test((await problemOf(oops)) ?? ''), 15_000);
      assert.equal(boardPosts(chan(4), mark).length, 0, `${what}: no second board`);
      assert.equal(deletes(chan(4), mark).length, 0, `${what}: and the one there is is not deleted`);
      mark = sent.length;
      lift();
      await waitFor(`the board edited once ${what} is over`, (m) => m.method === 'PATCH' && m.path === `channels/${chan(4)}/messages/${oBoard2.id}` && m.status === 200, mark, 20_000);
      assert.equal(boardPosts(chan(4), mark).length, 0, `${what}: the old board is edited, not replaced`);
      await until('the note to clear', async () => (await problemOf(oops)) === null);
    }
    // 30046, too many edits to an old message: backs off and edits later; the board isn't lost and nobody is told.
    mark = sent.length;
    const liftOld = answerWith((m) => m.method === 'PATCH' && m.path === `channels/${chan(4)}/messages/${oBoard2.id}`, { status: 400, body: { code: 30046, message: 'Maximum number of edits to messages older than 1 hour reached. Try again later' } });
    await olaFlip();
    await until('the edit to be refused for age', () => boardEdits(chan(4), oBoard2.id, mark).length >= 1);
    assert.equal(await problemOf(oops), null, 'a limit that clears is not a problem to show');
    await until('a second try', () => boardEdits(chan(4), oBoard2.id, mark).length >= 2);
    const [first, second] = boardEdits(chan(4), oBoard2.id, mark);
    assert.ok(second.at - first.at >= 250, `it backs off before trying again (waited ${second.at - first.at} ms)`);
    liftOld();
    await until('the edit to go through later', () => boardEdits(chan(4), oBoard2.id, mark).some((m) => m.status === 200));
    assert.equal(boardPosts(chan(4), mark).length, 0, 'never a second board for that');
    // 429: the boards stop until Discord says go on, then carry on.
    mark = sent.length;
    const lift429 = answerWith((m) => m.method === 'PATCH' && m.path === `channels/${chan(4)}/messages/${oBoard2.id}`, { status: 429, body: { retry_after: 0.6, message: 'rate limited' }, headers: { 'retry-after': '1' } });
    await olaFlip();
    await until('a 429 to be seen', () => sent.slice(mark).some((m) => m.status === 429));
    lift429();
    await until('the edit after the wait', () => boardEdits(chan(4), oBoard2.id, mark).some((m) => m.status === 200), 20_000);
    assert.equal(boardPosts(chan(4), mark).length, 0);

    // ---- (h) Changes while a board is being posted ----
    lap('(h) Changes while a board is being posted');
    // Settings saved in the middle of the post: no second board, and nothing lost.
    const mid = await makePoll('Lamplight mid-post', chan(5));
    await addEvent(mid, 'Mid night', flo + 30 * HOUR);
    const held = hold((m) => m.method === 'POST' && m.path === `channels/${chan(5)}/messages` && isBoardBody(m));
    mark = sent.length;
    await settings(mid, { boards: [chan(5)] });
    await held.arrivedAt;
    await settings(mid, { remind: 60 });
    held.release();
    const midBoard = await firstBoard(chan(5), mark);
    await wait(4000);
    assert.equal(boardPosts(chan(5), mark).length, 1, 'a settings save mid-post leaves one board');
    assert.equal(deletes(chan(5), mark).length, 0, 'and doesn’t take it down');
    assert.equal(boardEdits(chan(5), midBoard.id, mark).length, 0, 'or edit it for nothing');
    // The bot disconnected in the middle of the post: the board that was posted is taken down, and nothing is recorded for it.
    const gone = await makePoll('Lamplight disconnect', chan(6));
    await addEvent(gone, 'Gone night', flo + 30 * HOUR);
    const held2 = hold((m) => m.method === 'POST' && m.path === `channels/${chan(6)}/messages` && isBoardBody(m));
    mark = sent.length;
    await settings(gone, { boards: [chan(6)] });
    await held2.arrivedAt;
    await api('DELETE', `${gone.api}/bot`, undefined, gone.admin);
    held2.release();
    const orphan = await firstBoard(chan(6), mark);
    await waitFor('the board posted during the disconnect taken down', (m) => m.method === 'DELETE' && m.path === `channels/${chan(6)}/messages/${orphan.id}`, mark);
    await wait(1500);
    assert.equal(sent.slice(mark).filter((m) => m.method === 'PATCH' && m.path === `channels/${chan(6)}/messages/${orphan.id}`).length, 0, 'nothing is written under the old connection');
    assert.equal(boardPosts(chan(6), mark).length, 1);
    // Connected again, with no layout asked for, it is a first connection: a schedule goes up by itself, and there is one, not two.
    mark = sent.length;
    const reconnect = await interact({
      type: 2,
      guild_id: GUILD,
      channel_id: chan(6),
      member: { user: { id: ANA } },
      data: { name: 'muster', options: [{ type: 1, name: 'connect', options: [{ type: 3, name: 'code', value: (await api('POST', `${gone.api}/bot/code`, undefined, gone.admin)).code }] }] },
    });
    assert.match(reconnect.body.data.content, /^Connected\. The schedule goes up here in a moment/, 'the board’s own words');
    assert.deepEqual((await api('GET', `${gone.api}/bot`, undefined, gone.admin)).link.settings.boards, [chan(6)], 'disconnected and connected again: a first connection');
    const fresh = await firstBoard(chan(6), mark);
    assert.notEqual(fresh.id, orphan.id);
    await wait(2000);
    assert.equal(boardPosts(chan(6), mark).length, 1);
    // A disconnect takes the board of a connected channel down too, best effort.
    mark = sent.length;
    await api('DELETE', `${gone.api}/bot`, undefined, gone.admin);
    await waitFor('the board taken down on disconnect', (m) => m.method === 'DELETE' && m.path === `channels/${chan(6)}/messages/${fresh.id}`, mark);
    // A post whose answer was lost: Discord made the message, and the bot heard nothing. It posts again with the same nonce
    // and is given the same message back, so there is one board.
    const lost = await makePoll('Lamplight lost answer', chan(7));
    await addEvent(lost, 'Lost night', flo + 30 * HOUR);
    rules.push({ test: (m) => m.method === 'POST' && m.path === `channels/${chan(7)}/messages` && isBoardBody(m), times: 1, respond: (call) => void (call.dropAnswer = true) });
    mark = sent.length;
    await settings(lost, { boards: [chan(7)] });
    await until('the post to be sent twice', () => sent.slice(mark).filter((m) => m.method === 'POST' && m.path === `channels/${chan(7)}/messages` && isBoardBody(m)).length >= 2, 20_000);
    const tries = sent.slice(mark).filter((m) => m.method === 'POST' && m.path === `channels/${chan(7)}/messages` && isBoardBody(m));
    assert.equal(new Set(tries.map((m) => m.id)).size, 1, 'both tries are the one message');
    assert.equal(tries[1].deduped, true, 'Discord handed the first message back');
    await wait(7000);
    assert.equal(new Set(boardPosts(chan(7), mark).map((m) => m.id)).size, 1, 'one board');
    assert.equal(deletes(chan(7), mark).length, 0);
    assert.ok(boardEdits(chan(7), tries[0].id, mark).length <= 1, 'at most one edit, to make sure it shows what it should');
    assert.equal(await problemOf(lost), null);

    // ---- (j) More nights and channels than one run can carry ----
    lap('(j) More nights and channels than one run can carry');
    const crowd = await makePoll('Lamplight crowd', chan(8));
    const teamIds = [];
    for (let i = 0; i < 6; i++) {
      const st = await api('POST', `${crowd.api}/teams`, { name: `Crowd ${i}`, members: [], size: 10, makeup: {} }, crowd.admin);
      teamIds.push(st.teams.find((t) => t.name === `Crowd ${i}`).id);
    }
    await settings(crowd, { channels: Object.fromEntries(teamIds.map((id, i) => [id, chan(9 + i)])) });
    mark = sent.length;
    for (let i = 0; i < 20; i++) await addEvent(crowd, `Crowd night ${i}`, flo + (30 + i) * HOUR);
    for (const [i, id] of teamIds.entries()) await addEvent(crowd, `Team night ${i}`, flo + (60 + i) * HOUR, { team: id });
    await until('every night’s card', () => cardPosts(chan(8), 'Crowd night', mark).length >= 20 && teamIds.every((_, i) => cardPosts(chan(9 + i), `Team night ${i}`, mark).length >= 1), 60_000);
    mark = sent.length;
    const channels = [chan(8), ...teamIds.map((_, i) => chan(9 + i))];
    await settings(crowd, { boards: channels });
    await until('every board', () => channels.every((ch) => boardPosts(ch, mark).length === 1), 60_000);
    await until('every card turned into a pointer', () => new Set(sent.slice(mark).filter((m) => m.method === 'PATCH' && isMoved(m)).map((m) => m.path)).size >= 26 - teamIds.length, 60_000);
    await wait(3000);
    const runs = runsOf(sent.slice(mark));
    const boardIds = new Set(channels.flatMap((ch) => boardPosts(ch, mark).map((m) => m.id)));
    assert.ok(runs.filter((run) => run.some((m) => m.method === 'POST' && isBoardBody(m))).length >= 2, 'seven boards take more than one run');
    for (const run of runs) {
      assert.ok(run.length <= BUDGET.allCalls, `no run makes more than ${BUDGET.allCalls} calls (saw ${run.length})`);
      assert.ok(run.filter(boardCall(boardIds)).length <= 10, `or more than ten board calls (saw ${run.filter(boardCall(boardIds)).length})`);
    }
    for (const ch of channels) assert.equal(boardPosts(ch, mark).length, 1, `${ch}: one board`);
    assert.equal(await problemOf(crowd), null, 'none was lost');
    const mainCrowd = boardPosts(chan(8), mark)[0];
    const lastMainEdit = boardEdits(chan(8), mainCrowd.id, mark).at(-1) ?? mainCrowd;
    assert.match(boardText(lastMainEdit), /Crowd night 0/, 'the crowd’s board lists its nights');
    } // end of the part

    skipped5: {
    if (!inPart('notices')) break skipped5;
    // ====================================================================================================
    // Notices for a channel with a board: direct messages instead of channel posts naming people, a weekly
    // heads-up, an officer's ask for people, and the take-down fixes. A poll of its own for each part.
    // ====================================================================================================
    const person = (n) => String(310000000000000000n + BigInt(n));
    const base = () => floorMinute(Date.now());
    const reply429 = (seconds) => ({ status: 429, body: { retry_after: seconds, message: 'You are being rate limited.' }, headers: { 'retry-after': String(Math.ceil(seconds)) } });
    /** The first private message the bot posts to anyone gets a 429: the whole queue waits `seconds`, so rows made meanwhile are still unsent. */
    const holdQueue = (seconds, users) => {
      const rule = { test: (m) => m.method === 'POST' && users.some((u) => m.path === `channels/dm-${u}/messages`), times: 1, respond: () => reply429(seconds) };
      rules.push(rule);
      return rule;
    };
    const isDmMessage = (m) => m.method === 'POST' && /^channels\/dm-\d+\/messages$/.test(m.path);
    const dmsOf = (users, from = 0, test = () => true) => sent.slice(from).filter((m) => isDmMessage(m) && users.some((u) => m.path === `channels/dm-${u}/messages`) && test(m));
    const delivered = (user, from, test) => dmsOf([user], from, (m) => m.status === 200 && (test ?? (() => true))(m));
    const remindText = /^\*\*[^*]+\*\* starts <t:\d+:R>\.$/;
    const answerTo = (p, owner, night, who, body) => api('PUT', `${p.api}/signups/${owner}/${night}/${who.person.id}`, body, bearer(who));
    const channelPosts = (ch, from = 0) => sent.slice(from).filter((m) => m.method === 'POST' && m.path === `channels/${ch}/messages` && !isBoardBody(m));
    const eventBody = (name, at, extra = {}) => ({ name, at, minutes: 120, size: 10, makeup: { tank: 2, healer: 3 }, team: null, note: '', ...extra });
    const linkedPeople = async (p, ids, names = []) => {
      const out = [];
      for (const [i, id] of ids.entries()) out.push(await joinLinked(p.id, id, { name: names[i] ?? `Raider ${i + 1}`, cls: 'warrior', specs: ['protection'] }));
      return out;
    };
    const dueOnce = async (p) => {
      // Another alarm, or two, since a flag that wasn't kept would show as another message.
      for (let i = 0; i < 2; i++) {
        await settings(p, { lead: (await api('GET', `${p.api}/bot`, undefined, p.admin)).link.settings.lead });
        await wait(1800);
      }
    };

    // ---- A night that starts before its reminder can arrive: nothing is sent late. (Started now; checked at the end.) ----
    lap('A night that starts before its reminder can arrive: nothing is sent late. (Started now; checked at the end.)');
    const late = await makePoll('Notices late', chan(30));
    const [lp1, lp2] = await linkedPeople(late, [person(901), person(902)], ['Lia', 'Lou']);
    await settings(late, { boards: [chan(30)] });
    await firstBoard(chan(30), 0);
    // Keep both reminders queued until we deliberately advance past the hold.
    const lateStart = base() + 5 * MIN;
    const evLate = await addEvent(late, 'Short notice', lateStart, { minutes: 15 });
    const lateNight = nightOf(lateStart);
    await answerTo(late, evLate, lateNight, lp1, { status: 'in' });
    await answerTo(late, evLate, lateNight, lp2, { status: 'in' });
    const lateMark = sent.length;
    // The queue is held for longer than the night has before it starts, so the rows are still waiting when it begins.
    const lateHoldSeconds = Math.ceil((lateStart - Date.now()) / 1000) + 12;
    const lateHold = holdQueue(lateHoldSeconds, [person(901), person(902)]);
    await settings(late, { remind: 120 });
    await until('the first reminder to be refused', () => sent.slice(lateMark).some((m) => m.status === 429));
    const lateHoldEnds = Date.now() + lateHoldSeconds * 1000;

    // A player's choices persist across menu opens and apply only to their own sign-ups.
    const alerts = await makePoll('Personal notifications', chan(44));
    const alice = person(911), bob = person(912);
    const [aliceLink, bobLink] = await linkedPeople(alerts, [alice, bob], ['Alice', 'Bob']);
    await settings(alerts, { boards: [alerts.channel] });
    await firstBoard(alerts.channel);
    const prefs = async (user, action = '') => {
      const res = await press(user, 'r:alerts' + action, { channel: alerts.channel });
      assert.equal(res.body.type, 7, JSON.stringify(res.body));
      return res.body.data.components[0].components.map(b => b.label);
    };
    const defaults = ['Event updates · Off', '1 hour before · Off', 'Starting now · Off'];
    assert.deepEqual(await prefs(alice), defaults);
    for (const key of ['updates', 'hour', 'start']) await prefs(alice, ':' + key + ':on');
    assert.deepEqual(await prefs(alice), defaults.map(label => label.replace('Off', 'On')));
    assert.deepEqual(await prefs(bob), defaults);
    await prefs(bob, ':start:on');
    assert.deepEqual(await prefs(bob, ':start:off'), defaults);
    const atAlerts = base() + 100 * MIN;
    const alertId = await addEvent(alerts, 'Alert night', atAlerts);
    for (const who of [aliceLink, bobLink]) await answerTo(alerts, alertId, nightOf(atAlerts), who, { status: 'in' });
    const markAlerts = sent.length;
    await moveClock(alerts, atAlerts - HOUR + 1000);
    await until('personal hour reminder', () => delivered(alice, markAlerts, m => remindText.test(m.body.content)).length);
    await api('PUT', `${alerts.api}/events/${alertId}`, eventBody('Alert night', atAlerts, { note: 'Meet outside' }), alerts.admin);
    await until('edited event', () => delivered(alice, markAlerts, m => m.body.content.includes('was updated')).length);
    await moveClock(alerts, atAlerts + 1000);
    await until('personal start alert', () => delivered(alice, markAlerts, m => m.body.content.includes('starting now')).length);
    await moveClock(alerts, atAlerts + MIN);
    await wait(1800);
    assert.equal(delivered(alice, markAlerts).length, 3);
    assert.equal(delivered(bob, markAlerts).length, 0);

    // The next event uses the same choices. A guild one-hour DM covers the personal one.
    const nextAt = atAlerts + 3 * HOUR;
    await settings(alerts, { remind: 60 });
    const nextId = await addEvent(alerts, 'Second alert night', nextAt);
    await answerTo(alerts, nextId, nightOf(nextAt), aliceLink, { status: 'tentative' });
    const nextMark = sent.length;
    await moveClock(alerts, nextAt - HOUR + 1000);
    await until('shared hour reminder', () => delivered(alice, nextMark).length);
    await answerTo(alerts, nextId, nightOf(nextAt), aliceLink, { status: 'out' });
    await moveClock(alerts, nextAt + 1000);
    await wait(1800);
    assert.equal(delivered(alice, nextMark).length, 1, 'one hour DM and no start alert after answering out');

    // ---- (b) The reminder: a private message to each person coming, once, none in the channel; withdrawn when someone answers out ----
    lap('(b) The reminder: a private message to each person coming, once, none in the channel; withdrawn when someone answers out');
    const nt = await makePoll('Notice night', chan(20));
    const people = await linkedPeople(nt, [1, 2, 3, 4, 5, 6, 7].map(person), ['Pat', 'Quo', 'Ren', 'Sib', 'Tor', 'Ula', 'Vex']);
    const [P1, P2, P3, P4, P5, P6, P7] = people;
    const U = (i) => person(i);
    await settings(nt, { boards: [chan(20)] });
    const ntBoard = await firstBoard(chan(20), 0);
    const remindAt = base() + 100 * MIN;
    const evR = await addEvent(nt, 'Reminder night', remindAt, { size: 2, makeup: {} });
    const rNight = nightOf(remindAt);
    await answerTo(nt, evR, rNight, P1, { status: 'in' });
    await answerTo(nt, evR, rNight, P2, { status: 'late', late: 30 });
    await answerTo(nt, evR, rNight, P3, { status: 'tentative' });
    await answerTo(nt, evR, rNight, P4, { status: 'out' });
    await answerTo(nt, evR, rNight, P6, { status: 'in' });
    await answerTo(nt, evR, rNight, P7, { status: 'in' });
    // P1 and P2 are seated, P6 and P7 on standby, P3 a maybe, P4 out, P5 hasn't answered.
    const rMark = sent.length;
    holdQueue(3.5, [1, 2, 3, 4, 5, 6, 7].map(person));
    await settings(nt, { remind: 120 });
    await until('the first reminder to be refused', () => sent.slice(rMark).some((m) => m.status === 429 && isDmMessage(m)));
    // While the queue waits: Ula answers out (her reminder is taken back), Tor answers in late (too late for one).
    await answerTo(nt, evR, rNight, P7, { status: 'out' });
    await answerTo(nt, evR, rNight, P5, { status: 'in' });
    await until('the reminders', () => [1, 2, 3, 6].every((i) => delivered(U(i), rMark, (m) => remindText.test(m.body.content)).length >= 1), 30_000);
    await dueOnce(nt);
    for (const i of [1, 2, 3, 6]) {
      const got = delivered(U(i), rMark, (m) => remindText.test(m.body.content));
      assert.equal(got.length, 1, `person ${i} is reminded exactly once`);
      assert.deepEqual(got[0].body.allowed_mentions, { parse: [] });
      assert.match(got[0].body.content, /^\*\*Reminder night · [^*]+\*\* starts <t:\d+:R>\.$/);
    }
    for (const i of [4, 5, 7]) assert.equal(dmsOf([U(i)], rMark, (m) => remindText.test(m.body.content)).filter((m) => m.status === 200).length, 0, `person ${i} (out, unanswered, or took it back) is not reminded`);
    assert.equal(channelPosts(chan(20), rMark).length, 0, 'nothing is said in the channel, naming anyone');
    assert.equal(sent.slice(rMark).filter((m) => m.method === 'POST' && m.path === `channels/${chan(20)}/messages` && /<@/.test(m.body?.content ?? '')).length, 0);
    assert.equal(await problemOf(nt), null);

    // ---- (c) A new time, twice before it is sent: the later replaces the earlier. A call-off is not taken back by what takes the others back. ----
    lap('(c) A new time, twice before it is sent: the later replaces the earlier. A call-off is not taken back by what takes the others back.');
    // Both new times must fall on the night people answered for: late in the realm's afternoon, 30 hours on
    // is an evening whose next two hours cross midnight into a night nobody has answered.
    let callAt = base() + 30 * HOUR;
    if (nightOf(callAt + 2 * HOUR) !== nightOf(callAt)) callAt += 3 * HOUR;
    const evC = await addEvent(nt, 'Call night', callAt);
    const cNight = nightOf(callAt);
    await answerTo(nt, evC, cNight, P1, { status: 'in' });
    await answerTo(nt, evC, cNight, P2, { status: 'late', late: 15 });
    await answerTo(nt, evC, cNight, P3, { status: 'tentative' });
    await answerTo(nt, evC, cNight, P4, { status: 'out' });
    await answerTo(nt, evC, cNight, P6, { status: 'in' });
    await wait(2500);
    const coming = [1, 2, 3, 6];
    let cMark = sent.length;
    holdQueue(4.5, [1, 2, 3, 4, 5, 6, 7].map(person));
    const firstTime = callAt + HOUR;
    await api('PUT', `${nt.api}/events/${evC}`, eventBody('Call night', firstTime), nt.admin);
    await until('the new time to be queued and refused', () => sent.slice(cMark).some((m) => m.status === 429 && isDmMessage(m)));
    const secondTime = callAt + 2 * HOUR;
    await api('PUT', `${nt.api}/events/${evC}`, eventBody('Call night', secondTime), nt.admin);
    await until('the new time, once, to each', () => coming.every((i) => delivered(U(i), cMark, (m) => /now starts/.test(m.body.content)).length >= 1), 30_000);
    await dueOnce(nt);
    for (const i of coming) {
      const got = delivered(U(i), cMark, (m) => /now starts/.test(m.body.content));
      assert.equal(got.length, 1, `person ${i} is told of the new time once`);
      assert.ok(got[0].body.content.includes(`<t:${secondTime / 1000}:F>`), 'with the latest time, as a Discord timestamp');
      assert.ok(!got[0].body.content.includes(`<t:${firstTime / 1000}:`), 'not the one that was replaced');
      assert.deepEqual(got[0].body.allowed_mentions, { parse: [] });
    }
    for (const i of [4, 5]) assert.equal(dmsOf([U(i)], cMark, (m) => /now starts/.test(m.body.content)).length, 0, 'those who are out or haven’t answered are not told');
    assert.equal(channelPosts(chan(20), cMark).length, 0, 'and nothing is said in the channel');
    assert.equal(sent.slice(cMark).filter((m) => m.method === 'PATCH' && m.path === `channels/${chan(20)}/messages/${ntBoard.id}` && /new time/.test(boardText(m))).length >= 1, true, 'the board line says new time');

    cMark = sent.length;
    holdQueue(4.5, [1, 2, 3, 4, 5, 6, 7].map(person));
    await api('PUT', `${nt.api}/events/${evC}`, eventBody('Call night', secondTime, { off: true }), nt.admin);
    await until('the call-off to be queued and refused', () => sent.slice(cMark).some((m) => m.status === 429 && isDmMessage(m)));
    // Something that touches every night, while the call-off waits: it takes back reminders and nudges for a night that is off, and must leave this.
    await api('PUT', `${nt.api}/people/${P5.person.id}`, { note: 'still here' }, bearer(P5));
    await api('PUT', `${nt.api}/people/${P5.person.id}`, { note: 'still here too' }, bearer(P5));
    await until('the call-off, once, to each', () => coming.every((i) => delivered(U(i), cMark, (m) => /is called off\.$/.test(m.body.content)).length >= 1), 30_000);
    await dueOnce(nt);
    for (const i of coming) {
      const got = delivered(U(i), cMark, (m) => /is called off\.$/.test(m.body.content));
      assert.equal(got.length, 1, `person ${i} is told it is called off, once`);
      assert.match(got[0].body.content, /^\*\*Call night · [^*]+\*\* is called off\.$/);
      assert.deepEqual(got[0].body.allowed_mentions, { parse: [] });
    }
    for (const i of [4, 5]) assert.equal(dmsOf([U(i)], cMark, (m) => /called off/.test(m.body.content)).length, 0, 'those who are out or haven’t answered are not told');
    assert.equal(channelPosts(chan(20), cMark).length, 0, 'nothing is said in the channel');
    assert.equal(await problemOf(nt), null);

    // ---- (d) and (e) A crowd: 45 people. With nudges queued, a call-off goes first; then a reminder to all 45 drains inside the budget. ----
    lap('(d) and (e) A crowd: 45 people. With nudges queued, a call-off goes first; then a reminder to all 45 drains inside the budget.');
    const crowd2 = await makePoll('Notices crowd', chan(21));
    const crowdPeople = await linkedPeople(crowd2, Array.from({ length: 45 }, (_, i) => person(100 + i)), Array.from({ length: 45 }, (_, i) => `Crowd ${String(i).padStart(2, '0')}`));
    await settings(crowd2, { boards: [chan(21)] });
    const crowdBoard = await firstBoard(chan(21), 0);
    const cb = base();
    // Short and apart: someone coming on one night over another's time isn't nudged for it.
    const evN = await addEvent(crowd2, 'Crowd night', cb + 100 * MIN, { minutes: 15 });
    const evM = await addEvent(crowd2, 'Nudge night', cb + 120 * MIN, { minutes: 15 });
    const evK = await addEvent(crowd2, 'Cut night', cb + 140 * MIN, { minutes: 15 });
    const nNight = nightOf(cb + 100 * MIN);
    const mNight = nightOf(cb + 120 * MIN);
    const kNight = nightOf(cb + 140 * MIN);
    for (const who of crowdPeople) await answerTo(crowd2, evN, nNight, who, { status: 'in' });
    for (const who of crowdPeople.slice(0, 3)) await answerTo(crowd2, evK, kNight, who, { status: 'in' });
    await wait(2000);
    const crowdUsers = Array.from({ length: 45 }, (_, i) => person(100 + i));
    let dMark = sent.length;
    holdQueue(6, crowdUsers);
    await settings(crowd2, { nudge: 12 });
    await until('the queue to be held with nudges waiting', () => sent.slice(dMark).some((m) => m.status === 429 && isDmMessage(m)));
    const heldAt = sent.slice(dMark).find((m) => m.status === 429 && isDmMessage(m)).at;
    await api('PUT', `${crowd2.api}/events/${evK}`, eventBody('Cut night', cb + 140 * MIN, { off: true, minutes: 15 }), crowd2.admin);
    await until('every nudge for the other night', () => crowdUsers.every((u) => delivered(u, dMark, (m) => /Coming\?/.test(m.body.content) && m.body.content.includes('Nudge night')).length >= 1), 60_000);
    const afterHold = sent.slice(dMark).filter((m) => isDmMessage(m) && m.status === 200 && m.at > heldAt);
    const offAt = afterHold.findIndex((m) => /is called off/.test(m.body.content));
    assert.equal(offAt, 0, 'the first message to go once the queue is free is a call-off');
    const offs = afterHold.filter((m) => /is called off/.test(m.body.content));
    assert.equal(offs.length, 3, 'three people were signed up for the night that was called off, and each is told once');
    assert.equal(new Set(offs.map((m) => m.run)).size, 1, 'in the one run, the next one');
    assert.ok(afterHold.slice(0, 3).every((m) => /is called off/.test(m.body.content)), 'ahead of every nudge, though they were queued later');
    assert.ok(afterHold.length >= 45, 'with the nudges still to go, behind it');
    assert.equal(crowdUsers.filter((u) => delivered(u, dMark, (m) => m.body.content.includes('Cut night') && /Coming\?/.test(m.body.content)).length > 0).length, 0, 'nobody is nudged for a night that was called off meanwhile');
    for (const u of crowdUsers) assert.equal(delivered(u, dMark, (m) => /Coming\?/.test(m.body.content) && m.body.content.includes('Nudge night')).length, 1, 'each is nudged once');
    // The nudge points at the schedule and the page, not a raid post.
    const nudgeSample = delivered(crowdUsers[5], dMark, (m) => /Coming\?/.test(m.body.content))[0];
    assert.match(nudgeSample.body.content, new RegExp(`^\\*\\*Nudge night · [^*]+\\*\\* is <t:\\d+:R>\\. Coming\\? Answer on the \\[schedule\\]\\(https://discord\\.com/channels/${GUILD}/${chan(21)}/${crowdBoard.id}\\) or use /raider[.]$`));
    assert.doesNotMatch(nudgeSample.body.content, /raid post/);

    // (e) A reminder to 45, one of whom takes no messages (50007) and one who is rate limited (429).
    for (let i = 0; i < 2; i++) await dueOnce(crowd2);
    const blocked = crowdUsers[10];
    const limited = crowdUsers[20];
    failCalls(blocked, 403, { code: 50007, message: 'Cannot send messages to this user' }, { times: 99 });
    failCalls(limited, 429, { message: 'You are being rate limited.', retry_after: 2.5, global: false }, { headers: { 'retry-after': '3' } });
    const eMark = sent.length;
    await settings(crowd2, { remind: 120 });
    await until('every reminder', () => crowdUsers.filter((u) => u !== blocked).every((u) => delivered(u, eMark, (m) => remindText.test(m.body.content)).length >= 1), 60_000);
    await dueOnce(crowd2);
    for (const u of crowdUsers) {
      const n = delivered(u, eMark, (m) => remindText.test(m.body.content)).length;
      assert.equal(n, u === blocked ? 0 : 1, `${u === blocked ? 'the one who takes no messages is never reached' : 'each hears exactly once'} (${u})`);
    }
    assert.equal(dmsOf([blocked], eMark, (m) => remindText.test(m.body.content)).length, 1, 'and is tried once, not again');
    assert.equal(dmsOf([limited], eMark, (m) => remindText.test(m.body.content)).length, 2, 'the rate limited one is tried twice: the 429, then the message');
    const reminderRuns = runsOf(sent.slice(eMark));
    for (const run of reminderRuns) {
      assert.ok(run.filter(isDmCall).length <= BUDGET.dmCalls, `a run makes at most ${BUDGET.dmCalls} private message calls (saw ${run.filter(isDmCall).length})`);
      assert.ok(run.length <= BUDGET.allCalls, `and at most ${BUDGET.allCalls} calls in all (saw ${run.length})`);
    }
    assert.ok(reminderRuns.filter((run) => run.some((m) => isDmMessage(m) && m.status === 200)).length >= 2, '45 reminders take more than one run');
    assert.equal(channelPosts(chan(21), eMark).length, 0, 'none of it in the channel');

    // ---- (f) The heads-up ----
    lap('(f) The heads-up');
    {
      const DUBAI = 'Asia/Dubai';
      const dubaiAt = (date, minutes) => Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)), 0, minutes) - 4 * HOUR;
      const addDate = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
      let mon2 = addDate(new Intl.DateTimeFormat('en-CA', { timeZone: DUBAI }).format(Date.now()), 1);
      while (new Date(`${mon2}T00:00:00Z`).getUTCDay() !== 1) mon2 = addDate(mon2, 1);
      const [w2, w3, w4, w6] = [0, 7, 14, 28].map((n) => addDate(mon2, n));
      /** The shift that makes the heads-up's clock read this moment in Dubai, now. */
      const clockAt = (date, hour, minute = 0, second = 0) => dubaiAt(date, hour * 60 + minute) + second * 1000 - Date.now();
      const heads = async (title, ch, pings) => {
        const p = await makePoll(title, ch, DUBAI);
        if (pings) await settings(p, { pings });
        return p;
      };
      const roleOne = await heads('Heads roles', chan(40), { raid: ROLE });
      const membersOne = await heads('Heads members', chan(41));
      const noneOne = await heads('Heads none', chan(42), { raid: 'none' });
      const polls = [roleOne, membersOne, noneOne];
      const evAt = (date, h) => dubaiAt(date, h * 60);
      for (const p of polls) {
        await addEvent(p, 'Opening night', evAt(w2, 12));
        await addEvent(p, 'Second week night', evAt(w3, 12));
        await addEvent(p, 'Second week late night', evAt(addDate(w3, 1), 20));
        await addEvent(p, 'Far night', evAt(w6, 12));
      }
      // A team's night in its own channel is on the main board, and the main channel's heads-up still doesn't count it.
      const headsTeam = (await api('POST', `${roleOne.api}/teams`, { name: 'Heads team', members: [], size: 10, makeup: {} }, roleOne.admin)).teams.find((t) => t.name === 'Heads team');
      await addEvent(roleOne, 'Team week night', evAt(w3, 16), { team: headsTeam.id });
      await settings(roleOne, { channels: { [headsTeam.id]: chan(43) } });
      const headUps = (p, from) => channelPosts(p.channel, from).filter((m) => /this week/.test(m.body?.content ?? ''));
      const at = async (label, date, hour, minute = 0, second = 0) => {
        const shift = clockAt(date, hour, minute, second);
        const from = sent.length;
        for (const p of polls) await settings(p, { digestClock: shift });
        await wait(2800);
        return { label, from };
      };
      // The boards are switched on at the clock that reads Monday 10:00 of the first week: a Monday, after 09:00, with a night this week and a role.
      for (const p of polls) await settings(p, { boards: [p.channel], digestClock: clockAt(w2, 10) });
      for (const p of polls) await firstBoard(p.channel, 0);
      await wait(3000);
      for (const p of polls) assert.equal(headUps(p, 0).length, 0, `${p.id}: nothing the day its board is switched on, though it is a Monday morning with a night to come`);
      const total = (p) => headUps(p, 0).length;
      // The week after, a minute and a half before nine: not yet.
      await at('Monday before nine', w3, 8, 58, 30);
      for (const p of polls) assert.equal(total(p), 0, 'not before 09:00 in the guild’s zone');
      // From nine: one post, with the role and no one else, linking the board.
      const nine = await at('Monday at nine', w3, 9, 0, 30);
      await until('the heads-up', () => total(roleOne) >= 1);
      const first = headUps(roleOne, 0)[0];
      assert.match(first.body.content, new RegExp(`^<@&${ROLE}>\\n2 nights this week, 2 still looking for people: https://discord\\.com/channels/${GUILD}/${chan(40)}/m\\d+$`));
      assert.deepEqual(first.body.allowed_mentions, { roles: [ROLE] }, 'only the role');
      const board40 = sent.find((m) => m.method === 'POST' && m.path === `channels/${chan(40)}/messages` && isBoardBody(m));
      assert.ok(first.body.content.endsWith(`/${board40.id}`), 'linking the board message');
      for (const p of [membersOne, noneOne]) assert.equal(total(p), 0, 'a raid that pings its members, or no one, has no role to mention: no post');
      await dueOnce(roleOne);
      await at('Monday afternoon', w3, 15);
      assert.equal(total(roleOne), 1, 'once in the week, however many alarms');
      await at('Tuesday', addDate(w3, 1), 12);
      assert.equal(total(roleOne), 1, 'and not on a Tuesday');
      // The next week has no night yet: nothing. Then one is made, and the week after is announced.
      await at('Monday, nothing planned', w4, 10);
      assert.equal(total(roleOne), 1, 'no night this week, no post');
      await addEvent(roleOne, 'Week four night', evAt(w4, 14));
      await wait(3000);
      await until('the next week’s heads-up', () => total(roleOne) >= 2);
      assert.match(headUps(roleOne, 0)[1].body.content, /^<@&\d+>\n1 night this week, still looking for people: /, 'a night more than a fortnight off was not counted before its week');
      // A night more than two weeks away is counted only once it is within the week.
      await at('Monday of the far night', w6, 10);
      await until('the far night’s heads-up', () => total(roleOne) >= 3);
      assert.match(headUps(roleOne, 0)[2].body.content, /^<@&\d+>\n1 night this week, still looking for people: /);
      for (const p of [membersOne, noneOne]) assert.equal(total(p), 0, 'never, for a raid with no role');
      assert.equal(await problemOf(roleOne), null);
      // Only digestClock changed between weeks. All three posts are still less than a day old on the poll clock.
      const summaries = headUps(roleOne, 0);
      const before = first.at + 24 * HOUR - MIN;
      await moveClock(roleOne, before);
      await until('the alarm before expiry to finish', async () => (await moveClock(roleOne, before)).deadline > before);
      const removed = () => deletes(roleOne.channel, nine.from).map(m => m.path).sort();
      assert.deepEqual(removed(), [], 'no heads-up removed before 24 hours');
      await moveClock(roleOne, summaries.at(-1).at + 24 * HOUR + 2000);
      await until('the weekly heads-ups taken down', () => removed().length >= summaries.length);
      assert.deepEqual(removed(), summaries.map(m => `channels/${roleOne.channel}/messages/${m.id}`).sort(), 'only the heads-ups, never the board');
    }

    // ---- (g) The officer's ask for people ----
    lap('(g) The officer\'s ask for people');
    {
      const ask = await makePoll('Notices ask', chan(22));
      const [ofc, mem1, mem2] = await linkedPeople(ask, [person(201), person(202), person(203)], ['Opal', 'Mox', 'Nan']);
      const maker = ask.admin;
      await api('PUT', `${ask.api}/officers/${ofc.person.id}`, undefined, maker);
      await settings(ask, { boards: [chan(22)], pings: { raid: ROLE } });
      const askBoard = await firstBoard(chan(22), 0);
      const ab = base();
      const small = (name, at, extra) => addEvent(ask, name, at, { size: 4, makeup: { tank: 1, healer: 1 }, ...extra });
      const evShort = await small('Short night', ab + 30 * HOUR);
      const evFull = await small('Full night', ab + 31 * HOUR, { size: 2, makeup: { tank: 2 } });
      const evStood = await small('Stood night', ab + 32 * HOUR);
      const evElsewhere = await small('Far side night', ab + 33 * HOUR);
      const team = (await api('POST', `${ask.api}/teams`, { name: 'Quiet team', members: [ofc.person.id], size: 4, makeup: {} }, ask.admin)).teams.find((t) => t.name === 'Quiet team');
      await settings(ask, { pings: { [team.id]: 'none' } });
      const evQuiet = await small('Quiet night', ab + 34 * HOUR, { team: team.id });
      const night = (at) => nightOf(at);
      await answerTo(ask, evFull, night(ab + 31 * HOUR), mem1, { status: 'in' });
      await answerTo(ask, evFull, night(ab + 31 * HOUR), mem2, { status: 'in' });
      await wait(2500);
      const tap = (user, ev, at, what, extra = {}) =>
        interact({ type: 3, guild_id: extra.guild ?? GUILD, channel_id: chan(22), member: { user: { id: user, username: 'raider' } }, data: { custom_id: `b:${ask.id}:${ev}:${night(at)}:${what}`, component_type: 2 } });
      const open = (user, ev, at) =>
        interact({ type: 3, guild_id: GUILD, channel_id: chan(22), member: { user: { id: user, username: 'raider' } }, data: { custom_id: `bs:${chan(22)}:${ask.id}:${ev}:${night(at)}`, component_type: 2 } });
      const labelsIn = (res) => buttonsOf(res.body.data).map((b) => b.label);
      const asks = (from = 0) => channelPosts(chan(22), from).filter((m) => m.body?.allowed_mentions?.roles);
      const OFC = U(201);
      const MEM1 = U(202);

      // The button is the officer's, and only on a night that is short, to come, and pings a role.
      assert.ok(!labelsIn(await open(MEM1, evShort, ab + 30 * HOUR)).includes('ask for people'), 'a member never sees it');
      assert.ok(labelsIn(await open(OFC, evShort, ab + 30 * HOUR)).includes('ask for people'), 'an officer sees it on a short night');
      assert.ok(!labelsIn(await open(OFC, evFull, ab + 31 * HOUR)).includes('ask for people'), 'not on a night that is full');
      assert.ok(!labelsIn(await open(OFC, evQuiet, ab + 34 * HOUR)).includes('ask for people'), 'nor where the raid pings its members or no one');
      const idOf = (res) => buttonsOf(res.body.data).find((b) => b.label === 'ask for people').custom_id;
      assert.ok(idOf(await open(OFC, evShort, ab + 30 * HOUR)).length <= 100);

      // A member who sends the id anyway, a full night, and a raid with no role are each refused, and nothing is posted.
      let mark2 = sent.length;
      let res = await tap(MEM1, evShort, ab + 30 * HOUR, 'ask');
      assert.equal(res.body.type, 7);
      assert.match(res.body.data.content, /Only officers can ask the channel\./);
      res = await tap(OFC, evFull, ab + 31 * HOUR, 'ask');
      assert.match(res.body.data.content, /This night has everyone it needs\./);
      res = await tap(OFC, evQuiet, ab + 34 * HOUR, 'ask');
      assert.match(res.body.data.content, /No Discord role is set to ping for this raid\./);
      res = await tap(OFC, evElsewhere, ab + 33 * HOUR, 'ask', { guild: '900000000000000099' });
      assert.equal(res.body.type, 4, 'from another server: refused with a private note');
      assert.match(res.body.data.content, /isn’t connected to this server/);
      await wait(3000);
      assert.equal(asks(mark2).length, 0, 'none of those posted anything');

      // The first press posts once, mentioning the raid's role and no one else.
      mark2 = sent.length;
      res = await tap(OFC, evShort, ab + 30 * HOUR, 'ask');
      assert.equal(res.body.type, 7, 'the panel is updated');
      assert.match(res.body.data.content, /^Asking the channel\.$/);
      const post = await waitFor('the ask', (m) => m.method === 'POST' && m.path === `channels/${chan(22)}/messages` && m.body?.allowed_mentions?.roles, mark2);
      assert.deepEqual(post.body.allowed_mentions, { roles: [ROLE] }, 'only the role');
      assert.match(post.body.content, new RegExp(`^<@&${ROLE}>\\n\\*\\*Short night · [^*]+\\*\\* still needs 1 tank, 1 healer, \\d+ dps: https://discord\\.com/channels/${GUILD}/${chan(22)}/${askBoard.id}$`));
      assert.doesNotMatch(post.body.content, /@everyone|@here/);
      // A second press in the six hours posts nothing and says when it can be used again.
      const firstAt = post.at;
      mark2 = sent.length;
      res = await tap(OFC, evShort, ab + 30 * HOUR, 'ask');
      assert.equal(res.body.type, 7);
      const again = Number(res.body.data.content.match(/^You can ask again <t:(\d+):R>\.$/)?.[1]);
      assert.ok(Math.abs(again * 1000 - (firstAt + 6 * HOUR)) < 15_000, `six hours after the first (${again * 1000 - firstAt - 6 * HOUR} ms off)`);
      await wait(3000);
      assert.equal(asks(mark2).length, 0, 'nothing is posted the second time');
      assert.equal(asks(0).length, 1, 'one ask in all');

      // Stood down between presses: refused.
      const stoodNight = ab + 32 * HOUR;
      assert.ok(labelsIn(await open(OFC, evStood, stoodNight)).includes('ask for people'), 'still an officer, and shown it');
      await api('DELETE', `${ask.api}/officers/${ofc.person.id}`, undefined, maker);
      mark2 = sent.length;
      res = await tap(OFC, evStood, stoodNight, 'ask');
      assert.match(res.body.data.content, /Only officers can ask the channel\./, 'stood down, the next press is refused');
      assert.ok(!labelsIn(res).includes('ask for people'), 'and the panel is a member’s again');
      await wait(3000);
      assert.equal(asks(mark2).length, 0);
      assert.equal(await problemOf(ask), null);
    }

    // ---- (i) Board posts that may have reached Discord without their answer, when their channel is switched off ----
    lap('(i) Board posts that may have reached Discord without their answer, when their channel is switched off');
    {
      // Within the few minutes Discord remembers the nonce: it is found and deleted.
      const orph = await makePoll('Notices orphan', chan(23));
      await addEvent(orph, 'Lost night', base() + 30 * HOUR);
      rules.push({ test: (m) => m.method === 'POST' && m.path === `channels/${chan(23)}/messages` && isBoardBody(m), times: 1, respond: (call) => void (call.dropAnswer = true) });
      const lift500 = answerWith((m) => m.method === 'POST' && m.path === `channels/${chan(23)}/messages` && m.body?.nonce, { status: 500, body: { message: 'Internal Server Error' } });
      const oMark = sent.length;
      await settings(orph, { boards: [chan(23)] });
      await until('a second try at the post', () => sent.slice(oMark).filter((m) => m.method === 'POST' && m.path === `channels/${chan(23)}/messages` && isBoardBody(m)).length >= 2);
      const orphanId = sent.slice(oMark).find((m) => m.method === 'POST' && m.path === `channels/${chan(23)}/messages` && isBoardBody(m)).id;
      assert.ok(orphanId, 'Discord made the message, and the bot never heard');
      await settings(orph, { boards: [] });
      lift500();
      await waitFor('the orphan found by its nonce and deleted', (m) => m.method === 'DELETE' && m.path === `channels/${chan(23)}/messages/${orphanId}`, oMark, 20_000);
      assert.ok(sent.slice(oMark).some((m) => m.method === 'POST' && m.deduped && m.id === orphanId), 'by posting again with the same nonce');
      assert.equal(await problemOf(orph), null, 'nothing left to tell the organizer');
      assert.equal(sent.slice(oMark).filter((m) => m.method === 'POST' && m.path === `channels/${chan(23)}/messages` && m.body?.nonce && !m.deduped && m.status === 200).length, 0, 'and no message of its own was left behind by it');

      // After that time: it can't be found, and the organizer is told it may be there.
      const orph2 = await makePoll('Notices orphan late', chan(24));
      await addEvent(orph2, 'Lost night two', base() + 30 * HOUR);
      rules.push({ test: (m) => m.method === 'POST' && m.path === `channels/${chan(24)}/messages` && isBoardBody(m), times: 1, respond: (call) => void (call.dropAnswer = true) });
      const lift500b = answerWith((m) => m.method === 'POST' && m.path === `channels/${chan(24)}/messages` && m.body?.nonce, { status: 500, body: { message: 'Internal Server Error' } });
      const o2Mark = sent.length;
      await settings(orph2, { boards: [chan(24)] });
      await until('a second try at the post', () => sent.slice(o2Mark).filter((m) => m.method === 'POST' && m.path === `channels/${chan(24)}/messages` && isBoardBody(m)).length >= 2);
      await sleep(NONCE_MS + 1000); // the nonce is only good for 3 seconds in this run (5 minutes at 100 times)
      const o2Off = sent.length;
      await settings(orph2, { boards: [] });
      lift500b();
      await until('the organizer to be told', async () => /may be left in #board-124/.test((await problemOf(orph2)) ?? ''));
      await wait(2500);
      assert.equal(sent.slice(o2Off).filter((m) => (m.method === 'POST' && m.body?.nonce) || m.method === 'DELETE').length, 0, 'no post is made to find it, and nothing is deleted');
    }

    // ---- (i) A pointer card's edit that is in flight when Discord is disconnected is still taken down ----
    lap('(i) A pointer card\'s edit that is in flight when Discord is disconnected is still taken down');
    {
      const ptr = await makePoll('Notices pointer', chan(25));
      const evPtr = await addEvent(ptr, 'Pointer night', base() + 30 * HOUR);
      const card = await cardPost(chan(25), 'Pointer night', 0);
      const heldEdit = hold((m) => m.method === 'PATCH' && m.path === `channels/${chan(25)}/messages/${card.id}` && isMoved(m));
      const pMark = sent.length;
      await settings(ptr, { boards: [chan(25)] });
      await heldEdit.arrivedAt;
      await api('DELETE', `${ptr.api}/bot`, undefined, ptr.admin);
      heldEdit.release();
      await waitFor('the pointer card taken down', (m) => m.method === 'DELETE' && m.path === `channels/${chan(25)}/messages/${card.id}`, pMark, 20_000);
      assert.ok(evPtr);
    }

    // ---- (i) Taking a board down is tried again after a wait that grows, not all at once ----
    lap('(i) Taking a board down is tried again after a wait that grows, not all at once');
    {
      const dn = await makePoll('Notices take down', chan(27));
      await addEvent(dn, 'Down night', base() + 30 * HOUR);
      await settings(dn, { boards: [chan(27)] });
      const dnBoard = await firstBoard(chan(27), 0);
      await wait(1500);
      const lift = answerWith((m) => m.method === 'DELETE' && m.path === `channels/${chan(27)}/messages/${dnBoard.id}`, { status: 500, body: { message: 'Internal Server Error' } });
      const dMark2 = sent.length;
      await settings(dn, { boards: [] });
      // Every alarm in the next few seconds would try again, if nothing held it back.
      const stop = Date.now() + 3_000;
      let n = 0;
      while (Date.now() < stop) {
        await settings(dn, { lead: 5 + (n++ % 2) });
        await sleep(50);
      }
      const tries = sent.slice(dMark2).filter((m) => m.method === 'DELETE' && m.path === `channels/${chan(27)}/messages/${dnBoard.id}`).map((m) => m.at);
      assert.ok(tries.length >= 3, `it keeps trying (${tries.length} tries)`);
      assert.ok(tries.length <= 4, `but not on every alarm (${tries.length} tries in 3 seconds, with ${n} alarms asked for)`);
      for (let i = 1; i < tries.length; i++) assert.ok(tries[i] - tries[i - 1] >= 250 * 4 ** (i - 1) * 0.8, `each wait is longer than the last (${tries[i] - tries[i - 1]} ms before try ${i + 1})`);
      lift();
    }

    // ---- (j) "Post now" with a board ----
    lap('(j) "Post now" with a board');
    {
      const pn = await makePoll('Notices post now', chan(28));
      const [pnA, pnB] = await linkedPeople(pn, [person(301), person(302)], ['Ima', 'Jun']);
      await settings(pn, { boards: [chan(28)] });
      const pnBoard = await firstBoard(chan(28), 0);
      const near = await addEvent(pn, 'Near night', base() + 30 * HOUR);
      const nearNight = nightOf(base() + 30 * HOUR);
      await wait(2500);
      const noFar = await api('POST', `${pn.api}/bot/post`, undefined, pn.admin);
      assert.equal(noFar.note, undefined, 'a night within the week: nothing to add');
      const mark3 = sent.length;
      const farAt = base() + 20 * 24 * HOUR;
      await addEvent(pn, 'Far night', farAt);
      await wait(3500);
      assert.equal(channelPosts(chan(28), mark3).length, 0, 'a night more than a week off is not posted when it is made');
      assert.equal(boardEdits(chan(28), pnBoard.id, mark3).filter((m) => /Far night/.test(boardText(m))).length, 0, 'and isn’t on the board');
      const farAnswer = await api('POST', `${pn.api}/bot/post`, undefined, pn.admin);
      assert.equal(farAnswer.note, '**Far night** isn’t on Discord yet. Nights appear seven days before they start.');
      // The board is brought up to date at once, not after the gap between edits.
      await wait(5500);
      const mark4 = sent.length;
      await answerTo(pn, near, nearNight, pnA, { status: 'in' });
      const firstEdit = await waitFor('the board with Ima counted', (m) => m.method === 'PATCH' && m.path === `channels/${chan(28)}/messages/${pnBoard.id}` && /Near night\*\*[^"]*· 1\/10/.test(boardText(m)), mark4);
      await answerTo(pn, near, nearNight, pnB, { status: 'in' });
      await sleep((DEBOUNCE + EDIT_GAP) / 2); // past the wait before the alarm acts, inside the gap before it may edit
      assert.equal(boardEdits(chan(28), pnBoard.id, mark4).length, 1, 'the second answer waits for the gap');
      await api('POST', `${pn.api}/bot/post`, undefined, pn.admin);
      const secondEdit = await waitFor('the board with Jun counted', (m) => m.method === 'PATCH' && m.path === `channels/${chan(28)}/messages/${pnBoard.id}` && /Near night\*\*[^"]*· 2\/10/.test(boardText(m)), mark4);
      assert.ok(secondEdit.at - firstEdit.at < EDIT_GAP * 0.8, `posted now: the board is edited at once (${secondEdit.at - firstEdit.at} ms after the last edit, the gap is ${EDIT_GAP})`);
      assert.equal(channelPosts(chan(28), mark4).length, 0, 'and no card is posted');
    }

    // ---- (l) Discord shows a night from seven times 24 hours before it starts ----
    lap('(l) Discord shows a night from a week before it starts');
    {
      const WEEK = 7 * 24 * HOUR;
      const wk = await makePoll('A week ahead', chan(45));
      const [wkA] = await linkedPeople(wk, [person(951)], ['Wyn']);
      let mark7 = sent.length;
      const cardsOf = (name) => channelPosts(chan(45), mark7).filter((m) => embedText(m).includes(name));
      const startsAt = base() + 15 * 24 * HOUR;
      const made = await interact({
        type: 2, guild_id: GUILD, channel_id: chan(45), member: { user: { id: ANA } },
        data: { name: 'muster', options: [{ type: 1, name: 'event', options: Object.entries({ name: 'Later pug', date: nightOf(startsAt), time: '12pm' }).map(([name, value]) => ({ name, value })) }] },
      });
      assert.match(made.body.data.content, /goes up in the raid channel seven days before it starts/, 'the maker is told when it will show');
      const pug = (await api('GET', wk.api)).events.find((o) => o.name === 'Later pug');
      await wait(2500);
      assert.equal(cardsOf('Later pug').length, 0, 'fifteen days ahead: no post');
      assert.match((await api('POST', `${wk.api}/bot/post`, undefined, wk.admin)).note, /Later pug.*isn’t on Discord yet/);
      await wait(2500);
      assert.equal(cardsOf('Later pug').length, 0, 'and Post now does not put it up early');
      // The alarm is set for the very instant it comes into the week.
      await moveClock(wk, pug.at - WEEK - 2500);
      await wait(1500);
      assert.equal(cardsOf('Later pug').length, 0, 'still a moment early');
      assert.equal((await moveClock(wk, pug.at - WEEK - 2500)).deadline, pug.at - WEEK, 'the alarm is set for exactly seven days before');
      await until('the post a week ahead', () => cardsOf('Later pug').length === 1);
      const first = cardsOf('Later pug')[0];
      assert.deepEqual(first.body.allowed_mentions.users, [person(951)], 'the first post pings');

      // Moved later the same day, it is more than a week off again: the post comes down, and returns without a ping.
      mark7 = sent.length;
      const move = (at) => api('PUT', `${wk.api}/events/${pug.id}`, { ...pug, at }, wk.admin);
      await move(pug.at + 3 * HOUR);
      await until('the early post taken down', () => sent.slice(mark7).some((m) => m.method === 'DELETE' && m.path === `channels/${chan(45)}/messages/${first.id}`));
      await wait(1500);
      assert.equal(cardsOf('Later pug').filter((m) => buttonsOf(m.body).length).length, 0, 'no sign-up post while it is too far off');
      await moveClock(wk, pug.at + 3 * HOUR - WEEK + 500);
      await until('the post back', () => cardsOf('Later pug').some((m) => m.body.components));
      const back = cardsOf('Later pug').find((m) => m.body.components);
      assert.equal(back.body.content, undefined);
      assert.deepEqual(back.body.allowed_mentions, { parse: [] }, 'no second ping');

      // A queued announcement is checked again when it is sent: a night moved out of the week loses its button and roster.
      const annAt = pug.at + 3 * HOUR;
      const annNight = nightOf(annAt);
      await answerTo(wk, pug.id, annNight, wkA, { status: 'in' });
      const words = 'Come to the pug';
      const lift = answerWith((m) => m.method === 'POST' && m.body?.content?.includes(words), { status: 500, body: {} });
      mark7 = sent.length;
      const me = (await api('GET', wk.api)).people.find((p) => p.id === wkA.person.id);
      const label = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: TZ }).format(annAt).replace(',', '');
      const rosterKey = `${pug.id}/${annNight}`;
      const rosterPreview = JSON.stringify({ key: rosterKey, title: `Later pug · ${label} · seated`, members: [{ id: me.id, role: me.roles[0], name: me.name, cls: me.cls, linked: true }] });
      await api('POST', `${wk.api}/bot/announce`, { words, nights: [{ owner: pug.id, night: annNight }], channel: chan(45), ping: 'roster', rosterKey, rosterPreview }, wk.admin);
      await until('the announcement to be refused once', () => sent.slice(mark7).some((m) => m.status === 500));
      assert.match(JSON.stringify(sent.slice(mark7).find((m) => m.status === 500).body.components), /an:/, 'first tried with its button');
      await move(annAt + 2 * HOUR);
      lift();
      await until('the announcement', () => sent.slice(mark7).some((m) => m.status === 200 && m.body?.content?.includes(words)), 60_000);
      const announced = sent.slice(mark7).find((m) => m.status === 200 && m.body?.content?.includes(words));
      assert.equal(announced.body.components, undefined, 'no button for a night too far off');
      assert.equal(announced.body.embeds, undefined, 'nor its lineup');
      assert.equal(announced.body.content, words, 'the words go as written, with no roster pings');
      await assert.rejects(
        api('POST', `${wk.api}/bot/announce`, { words, nights: [{ owner: pug.id, night: annNight }], channel: chan(45), ping: 'none' }, wk.admin),
        /seven days before/,
      );

      const oldButton = await press(person(951), `an:${wk.id}:${pug.id}:${annNight}`, { channel: chan(45) });
      assert.match(oldButton.body.data.content, /seven days before/);
      assert.equal(oldButton.body.data.components, undefined, 'a button sent before the move cannot open a signup panel');
      mark7 = sent.length;
      await move(annAt);
      await until('the time change when moving back into range', () => channelPosts(chan(45), mark7).some(m =>
        m.body.content?.includes('has moved') && m.body.content.includes(`<t:${annAt / 1000}:F>`) && m.body.allowed_mentions.users?.includes(person(951))));
      assert.equal(cardsOf('Later pug').filter(m => m.body.components).length, 1);

      // A weekly event first held more than a week off goes up when it comes within one, for that date.
      const wl = await makePoll('A weekly from later', chan(46));
      const weeklyDate = nightOf(base() + 20 * 24 * HOUR);
      const weekly = await interact({
        type: 2, guild_id: GUILD, channel_id: chan(46), member: { user: { id: ANA } },
        data: { name: 'muster', options: [{ type: 1, name: 'event', options: Object.entries({ name: 'Later weekly', date: weeklyDate, time: '8pm', repeat: 'weekly' }).map(([name, value]) => ({ name, value })) }] },
      });
      const weeklyAt = Number(weekly.body.data.content.match(/<t:(\d+):F>/)[1]) * 1000;
      const weeklyCards = () => channelPosts(chan(46), mark7).filter((m) => embedText(m).includes('Later weekly'));
      await wait(2500);
      assert.equal(weeklyCards().length, 0);
      await moveClock(wl, weeklyAt - WEEK + 500);
      await until('the weekly post a week ahead', () => weeklyCards().length === 1);
      assert.ok(embedText(weeklyCards()[0]).includes(`<t:${weeklyAt / 1000}:`), 'for the date that was asked for');

      const weeklyMessage = weeklyCards()[0].id;
      const later = (await api('GET', wl.api)).events.find(o => o.name === 'Later weekly');
      await moveClock(wl, weeklyAt + (later.minutes + 5) * MIN);
      await until('standalone answer buttons retired after the raid', () => sent.some(m =>
        m.method === 'PATCH' && m.path === `channels/${chan(46)}/messages/${weeklyMessage}` && m.body.components?.length === 0 && !m.body.embeds));

      // A raid ran long. Reopen the original card without posting or pinging again.
      const extending = sent.length;
      await api('PUT', `${wl.api}/events/${later.id}`, { ...later, minutes: later.minutes + 60 }, wl.admin);
      const reopened = await waitFor('extended raid reuses the same card', m =>
        m.method === 'PATCH' && m.path === `channels/${chan(46)}/messages/${weeklyMessage}` &&
        buttonsOf(m.body).some(b => b.custom_id?.startsWith('m:')), extending);
      assert.deepEqual(reopened.body.allowed_mentions, { parse: [] });
      assert.equal(channelPosts(chan(46), extending).filter(m => embedText(m).includes(`<t:${weeklyAt / 1000}:`)).length, 0);

      // A board: the night is added by an edit at the instant it comes into the week.
      await settings(wk, { boards: [chan(45)], pings: { raid: ROLE } });
      const wkBoard = await firstBoard(chan(45), 0);
      const boardAt = pug.at + 10 * 24 * HOUR;
      mark7 = sent.length;
      await addEvent(wk, 'Board later', boardAt);
      await wait(2500);
      const onBoard = () => boardEdits(chan(45), wkBoard.id, mark7).filter((m) => /Board later/.test(boardText(m)));
      assert.equal(onBoard().length, 0, 'not on the board yet');
      await moveClock(wk, boardAt - WEEK - 2000);
      await wait(1500);
      assert.equal(onBoard().length, 0);
      await until('the night on the board', () => onBoard().length >= 1);
      assert.equal(channelPosts(chan(45), mark7).length, 0, 'an edit, with nothing posted');

      // Officers cannot ask for people, and a featured board shows no card, for a night more than a week off.
      await api('PUT', `${wk.api}/officers/${wkA.person.id}`, undefined, wk.admin);
      const team = (await api('POST', `${wk.api}/teams`, { name: 'Far team', members: [wkA.person.id], size: 4, makeup: {} }, wk.admin)).teams[0];
      await settings(wk, { featured: true, pings: { [team.id]: ROLE } });
      const teamAt = boardAt + 10 * 24 * HOUR;
      mark7 = sent.length;
      const farId = await addEvent(wk, 'Far team run', teamAt, { team: team.id });
      const asked = await press(person(951), `b:${wk.id}:${farId}:${nightOf(teamAt)}:ask`, { channel: chan(45) });
      assert.match(JSON.stringify(asked.body.data), /from seven days before/);
      await wait(2500);
      // Posted, or edited into the slot of a guild-wide night that has ended.
      const featured = () => sent.slice(mark7).filter((m) => (m.method === 'POST' || m.method === 'PATCH') && m.path.startsWith(`channels/${chan(45)}/messages`)
        && !isBoardBody(m) && m.body?.components?.[0]?.components[0].custom_id === `f:${wk.id}:${farId}:${nightOf(teamAt)}:in`);
      assert.equal(featured().length, 0, 'no featured card yet');
      await moveClock(wk, teamAt - WEEK + 500);
      await until('the featured card a week ahead', () => featured().length === 1);
      assert.deepEqual(featured()[0].body.allowed_mentions, { parse: [] });
    }

    // ---- (k) An officer's words to go with a post ----
    lap('(k) An officer\'s words to go with a post');
    {
      const wd = await makePoll('Notices words', chan(60));
      const [kit] = await linkedPeople(wd, [person(401)], ['Kit']);
      const team = (await api('POST', `${wd.api}/teams`, { name: 'Words team', members: [kit.person.id], size: 4, makeup: {} }, wd.admin)).teams.find((t) => t.name === 'Words team');
      await settings(wd, { channels: { [team.id]: chan(61) }, boards: [chan(61)], pings: { raid: 'none', [team.id]: 'none' } });
      await firstBoard(chan(61), 0);
      const cardNight = base() + 30 * HOUR;
      const evCards = await addEvent(wd, 'Words night', cardNight);
      await addEvent(wd, 'Board words night', cardNight + HOUR, { team: team.id });
      await cardPost(chan(60), 'Words night', 0);
      const post = (body, admin = wd.admin) => api('POST', `${wd.api}/bot/post`, body, admin);
      const words = '@everyone @here <@&900000000000000009> <@310000000000000001>\nSign up above.\nSee you Friday.';
      // Refused: not an organizer, a role that reaches everyone or isn't a role, a channel the poll doesn't post to, and words that are too long.
      await assert.rejects(post({ words: 'REFUSED', channel: chan(60), ping: 'none' }, { 'x-admin-token': 'not-the-organizer' }), /403/, 'only an organizer');
      for (const [what, body] of [
        ['the server’s own role', { words: 'REFUSED', channel: chan(60), ping: GUILD }],
        ['something that isn’t a role id', { words: 'REFUSED', channel: chan(60), ping: 'everyone' }],
        ['a channel the raids aren’t posted in', { words: 'REFUSED', channel: chan(62), ping: 'none' }],
        ['words that are too long', { words: 'x'.repeat(1001), channel: chan(60), ping: 'none' }],
        ['no words', { words: ' \n ', channel: chan(60), ping: 'none' }],
      ]) await assert.rejects(post(body), /400/, `refused: ${what}`);

      // A card with a change waiting, and the message asked for with the role: the card is edited first, then one message.
      // The press comes while a run is waiting on Discord, with a night that run doesn't know of: the message is not that
      // run's to post, and the run the press asked for is not lost when the first one ends.
      const wMark = sent.length;
      const heldEdit = hold((m) => m.method === 'PATCH' && m.path.startsWith(`channels/${chan(60)}/messages/`) && /Kit/.test(embedText(m)));
      await answerTo(wd, evCards, nightOf(cardNight), kit, { status: 'in' });
      await heldEdit.arrivedAt;
      const evLater = await addEvent(wd, 'Later words night', cardNight + 2 * HOUR);
      await post({ words, channel: chan(60), ping: ROLE });
      heldEdit.release();
      const said = await waitFor('the message', (m) => m.method === 'POST' && m.path === `channels/${chan(60)}/messages` && (m.body?.content ?? '').includes('Sign up above.'), wMark);
      assert.equal(said.body.content, `<@&${ROLE}>\n${words}`, 'the role first, then the words as typed');
      assert.deepEqual(said.body.allowed_mentions, { roles: [ROLE] }, 'only that role, whatever the words say');
      const edit = sent.slice(wMark).find((m) => m.method === 'PATCH' && m.path.startsWith(`channels/${chan(60)}/messages/`) && /Kit/.test(embedText(m)));
      assert.ok(edit, 'the card shows Kit');
      assert.ok(sent.indexOf(edit) < sent.indexOf(said), 'and was edited before the message went up');
      const later = cardPosts(chan(60), 'Later words night', wMark)[0];
      assert.ok(later && sent.indexOf(later) < sent.indexOf(said), 'and the night added while the bot waited has its card above the message');

      // In a channel with a schedule, with no one pinged.
      await post({ words, channel: chan(61), ping: 'none' });
      const onBoard = await waitFor('the message in the schedule’s channel', (m) => m.method === 'POST' && m.path === `channels/${chan(61)}/messages` && (m.body?.content ?? '').includes('Sign up above.'), wMark);
      assert.equal(onBoard.body.content, words);
      assert.deepEqual(onBoard.body.allowed_mentions, { parse: [] }, 'no one at all');
      assert.equal(sent.slice(wMark).filter((m) => m.method === 'POST' && /Sign up above\.|REFUSED/.test(m.body?.content ?? '')).length, 2, 'two messages in all, and none of the refused');
      assert.equal(await problemOf(wd), null);

      // An announcement: two nights and a role in one post with a button for each.
      const announce = (body, admin = wd.admin) => api('POST', `${wd.api}/bot/announce`, body, admin);
      const firstNight = nightOf(cardNight);
      const laterNight = nightOf(cardNight + 2 * HOUR);
      await assert.rejects(announce({ words: 'REFUSED' }, { 'x-admin-token': 'not-the-organizer' }), /403/, 'only an organizer');
      await assert.rejects(announce({ nights: [{ owner: evCards, night: '2001-01-01' }] }), /400/, 'a night that isn’t coming up is refused');
      await assert.rejects(announce({ nights: [] }), /400/, 'and so is nothing to say');
      const aMark = sent.length;
      await announce({ words, nights: [{ owner: evCards, night: firstNight }, { owner: evLater, night: laterNight }], channel: chan(60), ping: ROLE });
      const announced = await waitFor('the announcement', (m) => m.method === 'POST' && m.path === `channels/${chan(60)}/messages` && /an:/.test(JSON.stringify(m.body?.components ?? [])), aMark);
      assert.equal(announced.body.content, `<@&${ROLE}>\n${words}`);
      assert.deepEqual(announced.body.allowed_mentions, { roles: [ROLE] }, 'only the one role');
      const nightButtons = buttonsOf(announced.body).filter((b) => b.custom_id);
      assert.deepEqual(nightButtons.map((b) => b.custom_id), [`an:${wd.id}:${evCards}:${firstNight}`, `an:${wd.id}:${evLater}:${laterNight}`], 'a button for each night, in order');
      assert.match(nightButtons[0].label, /^[A-Z][a-z]{2} [A-Z][a-z]{2} \d{1,2} · Words night$/, 'the date written out');
      assert.equal(buttonsOf(announced.body).filter((b) => b.url).length, 1, 'and a link to muster');
      assert.match(embedText(announced), /Words night.*Later words night/s);

      // A button pressed in a channel that isn't the night's own opens its panel; "in" there edits the night's card.
      const at = (user, customId, channel, guild = GUILD) => interact({ type: 3, guild_id: guild, channel_id: channel, member: { user: { id: user, username: 'kit' } }, data: { custom_id: customId, component_type: 2 } });
      const opened = await at(person(401), nightButtons[1].custom_id, chan(62));
      assert.equal(opened.body.type, 4, 'a reply');
      assert.equal(opened.body.data.flags, 64, 'privately');
      assert.match(JSON.stringify(opened.body.data.components), new RegExp(`b:${wd.id}:${evLater}:${laterNight}:in`), 'with the night’s buttons');
      assert.match((await at(person(401), nightButtons[1].custom_id, chan(62), '999999999999999999')).body.data.content, /isn’t connected to this server/, 'only from the linked server');
      const inMark = sent.length;
      await at(person(401), `b:${wd.id}:${evLater}:${laterNight}:in`, chan(62));
      await waitFor('the night’s card with Kit', (m) => m.method === 'PATCH' && m.path.startsWith(`channels/${chan(60)}/messages/`) && /Later words night/.test(embedText(m)) && /Kit/.test(embedText(m)), inMark);

      // Two announcements to one channel, the first asked for while a run waits on Discord: each goes up once, in order.
      const held = hold((m) => m.method === 'PATCH' && m.path.startsWith(`channels/${chan(60)}/messages/`) && /Words night/.test(embedText(m)) && !/Later/.test(embedText(m)));
      await answerTo(wd, evCards, firstNight, kit, { status: 'out' });
      await held.arrivedAt;
      const twoMark = sent.length;
      await announce({ words: 'First in flight', channel: chan(60) });
      held.release();
      await announce({ words: 'Second right after', channel: chan(60) });
      const second = await waitFor('the second announcement', (m) => m.method === 'POST' && m.path === `channels/${chan(60)}/messages` && m.body?.content === 'Second right after', twoMark);
      const firsts = sent.slice(twoMark).filter((m) => m.method === 'POST' && m.path === `channels/${chan(60)}/messages` && m.body?.content === 'First in flight');
      assert.equal(firsts.length, 1, 'the first went up once');
      assert.ok(sent.indexOf(firsts[0]) < sent.indexOf(second), 'and before the second');
      assert.equal(await problemOf(wd), null);
    }

    // ---- The night that started before its reminder could go: nothing arrived after the start ----
    lap('The night that started before its reminder could go: nothing arrived after the start');
    const queued = () => api('GET', '/api/test-clock/' + late.id);
    assert.equal(await queued(), 2, 'both reminders are still held');
    await moveClock(late, lateHoldEnds + 4000);
    await until('the expired reminders to leave the queue', async () => (await queued()) === 0);
    assert.equal(dmsOf([person(901), person(902)], lateMark, (m) => m.status === 200).length, 0, 'a reminder that could not go before the night began is never sent');
    assert.equal(dmsOf([person(901), person(902)], lateMark).length, 1, 'only the one that was refused was tried');
    assert.equal(lateHold.times, 0);
    assert.equal(await problemOf(late), null);
    } // end of the part
  }

  // BOARD-SECTION-END

  skipped4: {
  if (!inPart('cards')) break skipped4;
  // ---- The guild tab, connected and not, on a phone and a desktop ----
  lap('The guild tab, connected and not, on a phone and a desktop');
  // Two nights to announce, apart from the poll's own.
  for (const [i, eventName] of ['Announce one', 'Announce two'].entries()) {
    await api('POST', `/api/polls/${pollId}/events`, { name: eventName, at: Math.floor((Date.now() + (30 + 24 * i) * 3_600_000) / 60_000) * 60_000, minutes: 120, size: 10, makeup: { tank: 2, healer: 3 }, team: null, note: '' }, adminHeaders);
  }
  for (const [name, viewport] of [
    ['phone', { width: 390, height: 844 }],
    ['desktop', { width: 1366, height: 900 }],
  ]) {
    const context = await browser.newContext({ viewport, timezoneId: TZ, deviceScaleFactor: 2 });
    await context.addInitScript(() => localStorage.setItem('muster:tour', 'done'));
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const opened = [];
    page.on('request', (r) => r.method() === 'GET' && /^\/api\/polls\/[^/]+\/bot$/.test(new URL(r.url()).pathname) && opened.push(r.url()));
    await page.goto(`${BASE}/e/${pollId}#admin=${admin}`);
    await page.click('#tab-organizer');
    await page.waitForSelector('.org-discord .org-post');
    await page.waitForLoadState('networkidle');
    assert.equal(opened.length, 1, 'opening the guild tab asks the server about the bot once, for the Discord section and the calendar together');
    const discordText = await page.locator('.org-discord').innerText();
    assert.match(discordText, /Posting in #raids in Lamplight/);
    assert.equal(await page.locator('#org-tab-discord').getAttribute('aria-selected'), 'true', 'the discord view first');
    assert.equal(await page.locator('details.org-settings').getAttribute('open'), null, 'the settings are closed until asked for');
    assert.equal(await page.locator('#org-view-hub').isHidden(), true, 'and the other view is put away, not gone');
    await page.locator('.org-discord').scrollIntoViewIfNeeded();
    await page.locator('.org-discord').screenshot({ path: `${SHOTS}bot-announce-empty-${name}.png` });
    await typeCheck(page, `bot-announce-empty-${name}`);

    // An announcement: two nights, a message and a role. The draft stays while another view is open; "post" keeps focus.
    const group = page.getByRole('group', { name: 'Post to Discord' });
    const nightToggle = (raid) => group.getByRole('button', { name: new RegExp(`· ${raid}$`) });
    const messageBox = page.getByRole('textbox', { name: 'message' });
    const postSelect = (label) => page.locator('.org-post-where label', { has: page.locator('span', { hasText: new RegExp(`^${label}$`) }) }).locator('select');
    // Only the first few nights show until asked for more; on some weekdays the poll's own nights come first.
    const moreNights = group.getByRole('button', { name: 'more nights' });
    if (await moreNights.isVisible()) await moreNights.click();
    assert.equal(await nightToggle('Announce one').getAttribute('aria-pressed'), 'false', 'a night is a choice, off until picked');
    await nightToggle('Announce one').click();
    await nightToggle('Announce two').click();
    assert.equal(await nightToggle('Announce two').getAttribute('aria-pressed'), 'true');
    await messageBox.fill('Splitting into two tens this week.\nSign up for the one you can make. @everyone');
    assert.equal(await postSelect('in').inputValue(), '', 'never default to signups');
    assert.equal(await page.getByRole('button', { name: 'post', exact: true }).getAttribute('aria-disabled'), 'true');
    await postSelect('in').selectOption(CHANNEL);
    assert.equal(await postSelect('ping').inputValue(), 'none', 'no one unless a role is picked');
    await postSelect('ping').selectOption(ROLE);
    assert.match(await page.locator('.org-preview').innerText(), /@Thursday 10[\s\S]*Splitting into two tens[\s\S]*Announce one[\s\S]*Announce two[\s\S]*open muster/, 'what will go up');
    await page.locator('.org-discord').screenshot({ path: `${SHOTS}bot-announce-filled-${name}.png` });
    await typeCheck(page, `bot-announce-filled-${name}`);
    // One view switch, by keyboard: nothing is fetched again, and the half-written post is still there.
    const botGets = [];
    page.on('request', (r) => r.method() === 'GET' && /^\/api\/polls\/[^/]+\/bot$/.test(new URL(r.url()).pathname) && botGets.push(r.url()));
    await page.focus('#org-tab-discord');
    await page.keyboard.press('ArrowRight');
    await page.locator('#org-tab-hub[aria-selected=true]').waitFor();
    assert.equal(await page.locator('#org-view-discord').isHidden(), true);
    await page.locator('#org-view-hub').screenshot({ path: `${SHOTS}bot-view-hub-${name}.png` });
    await typeCheck(page, `bot-view-hub-${name}`);
    await page.click('#org-tab-discord');
    assert.equal(await messageBox.inputValue(), 'Splitting into two tens this week.\nSign up for the one you can make. @everyone', 'the draft is kept');
    assert.equal(await nightToggle('Announce two').getAttribute('aria-pressed'), 'true', 'and the nights');
    assert.deepEqual(botGets, [], 'switching views asks the server for nothing');
    const announceMark = sent.length;
    await page.getByRole('button', { name: 'post', exact: true }).click();
    const announcement = await waitFor('the announcement', (m) => m.method === 'POST' && m.path === `channels/${CHANNEL}/messages` && /an:/.test(JSON.stringify(m.body?.components ?? [])), announceMark);
    assert.equal(announcement.body.content, `<@&${ROLE}>\nSplitting into two tens this week.\nSign up for the one you can make. @everyone`);
    assert.deepEqual(announcement.body.allowed_mentions, { roles: [ROLE] });
    assert.equal(buttonsOf(announcement.body).filter((b) => b.custom_id?.startsWith('an:')).length, 2, 'a button for each night');
    await page.getByRole('button', { name: 'queued' }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'queued', 'focus stays on the button');
    assert.equal(await messageBox.inputValue(), '', 'the form is cleared');
    assert.equal(await nightToggle('Announce one').getAttribute('aria-pressed'), 'false');

    assert.equal(await postSelect('in').inputValue(), '', 'signup destinations are not remembered');
    const chatOption = postSelect('in').locator(`option[value="${CHAT}"]`);
    const channels = page.locator('.org-post-channels');
    const changeChat = async (include) => {
      await channels.locator('summary').click();
      await channels.screenshot({ path: `${SHOTS}bot-channels-${name}.png` });
      await channels.getByRole('button', { name: '#team-chat', exact: true }).click();
      await chatOption.waitFor({ state: include ? 'attached' : 'detached' });
      await channels.locator('summary').click();
    };
    if (name === 'phone') {
      assert.equal(await chatOption.count(), 0, 'chat channels start off the shortlist');
      await changeChat(true);
    } else assert.equal(await chatOption.count(), 1, 'organizers share the saved shortlist');
    await postSelect('in').selectOption(CHAT);
    await postSelect('insert roster').selectOption({ label: 'Thursday 10' });
    assert.equal(await messageBox.inputValue(), '', 'the custom message stays separate');
    assert.match(await page.locator('.org-preview').innerText(), /Thursday 10 · regular roster[\s\S]*Ana/);
    if (name === 'desktop') {
      await page.getByRole('button', { name: 'edit roster as text' }).click();
      assert.match(await messageBox.inputValue(), /Thursday 10 · regular roster[\s\S]*Ana/);
      await messageBox.fill('');
      await postSelect('insert roster').selectOption({ label: 'Thursday 10' });
    }
    const notify = name === 'phone';
    if (notify) await postSelect('ping').selectOption('roster');
    await page.locator('.org-post').screenshot({ path: `${SHOTS}bot-roster-${name}.png` });
    const chatMark = sent.length;
    const request = page.waitForRequest(req => req.url().endsWith('/bot/announce'));
    await page.getByRole('button', { name: 'post', exact: true }).click();
    const submitted = (await request).postDataJSON();
    const chat = await waitFor('roster in chat', m => m.method === 'POST' && m.path === `channels/${CHAT}/messages` && m.body?.embeds?.[0]?.title === 'Thursday 10 · regular roster', chatMark);
    assert.match(chat.body.embeds[0].description, /muster_tank.*Tanks · 1[\s\S]*muster_warrior.*Ana/);
    assert.deepEqual(chat.body.allowed_mentions, notify ? { parse: [], users: [ANA, BO] } : { parse: [] });
    assert.equal(chat.body.content, notify ? `<@${ANA}> <@${BO}>` : undefined);
    assert.ok(!sent.slice(chatMark).some(m => m.path === `channels/${CHANNEL}/messages` && m.body?.embeds?.[0]?.title === 'Thursday 10 · regular roster'));
    const announce = body => api('POST', `/api/polls/${pollId}/bot/announce`, body, adminHeaders);
    await assert.rejects(announce({ ...submitted, rosterPreview: submitted.rosterPreview.replace('Ana', 'Fake') }), /409/);
    await assert.rejects(announce({ words: 'forged', channel: CHAT, ping: 'roster', users: [CY] }), /400/);
    if (!notify) {
      await changeChat(false);
      assert.equal(await postSelect('in').inputValue(), '');
      await assert.rejects(announce(submitted), /400/);
    }
    await assert.rejects(announce({ words: 'refused', channel: '900000000000000005' }), /400/);

    // The settings, opened.
    await page.locator('details.org-settings summary').click();
    assert.match(await page.locator('.org-discord').innerText(), /Not linked yet \(1\): Fay/);
    const roleSelect = (raid) => page.locator('.org-settings label', { has: page.locator('span', { hasText: new RegExp(`^${raid}$`) }) }).locator('select');
    const ping = roleSelect('Thursday 10');
    assert.equal(await ping.inputValue(), ROLE, 'the team’s role is picked');
    const altCh = page.locator('.org-settings label', { hasText: 'Channel for Alt run' }).locator('select');
    assert.equal(await altCh.inputValue(), ALT_CHANNEL, 'the team’s channel override is shown');
    await page.locator('.org-discord').scrollIntoViewIfNeeded();
    await page.locator('.org-discord').screenshot({ path: `${SHOTS}bot-connected-${name}.png` });
    await typeCheck(page, `bot-connected-${name}`);

    // The organizer switches the connected channel to one schedule through the page: the setting is stored, Discord gets a
    // board, and the page says what changes for people and for a raid that pings no role. Then back: the board comes down.
    const boardsOf = async () => (await api('GET', `/api/polls/${pollId}/bot`, undefined, adminHeaders)).link.settings.boards;
    const mainChoice = page.getByRole('radiogroup', { name: '#raids' });
    const altChoice = page.getByRole('radiogroup', { name: '#alt-raids' });
    const channelNote = page.locator('.org-settings .org-bot-group', { hasText: 'This channel shows' }).locator('.hint').filter({ hasText: 'direct message' });
    const rolesNote = page.locator('.org-settings .org-bot-group', { has: page.locator('legend', { hasText: 'Roles' }) }).locator('.hint');
    const noPing = (raid) => roleSelect(raid).locator('option[value=members]');
    assert.equal(await mainChoice.getByRole('radio', { name: 'a card per raid' }).getAttribute('aria-checked'), 'true', 'cards unless a schedule is chosen');
    assert.equal(await channelNote.count(), 0, 'nothing to say while every channel has cards');
    assert.equal(await rolesNote.count(), 0, 'and no note on a ping');
    assert.equal(await noPing('Barrow Deeps').innerText(), 'everyone here on Discord');
    const switchMark = sent.length;
    await mainChoice.getByRole('radio', { name: 'one schedule' }).click();
    await mainChoice.locator('button[aria-checked=true]:text("one schedule")').waitFor();
    assert.deepEqual(await boardsOf(), [CHANNEL], 'the choice is stored');
    const board = await waitFor('a schedule in the connected channel', (m) => m.method === 'POST' && m.path === `channels/${CHANNEL}/messages` && (m.body?.embeds?.[0]?.title ?? '').endsWith('· schedule') && m.id, switchMark);
    assert.equal(await altChoice.getByRole('radio', { name: 'a card per raid' }).getAttribute('aria-checked'), 'true', 'the team’s own channel keeps its cards');
    assert.match(await channelNote.innerText(), /schedule’s menu.*direct message/s, 'what changes for people');
    assert.match(await rolesNote.innerText(), /weekly heads-up.*ask for people/, 'and for a raid that pings no role');
    assert.equal(await noPing('Barrow Deeps').innerText(), 'no one yet', 'where a schedule has no people to ping');
    assert.equal(await noPing('Alt run').innerText(), 'the team’s people on Discord', 'a channel with cards still does');
    await page.locator('.org-discord').scrollIntoViewIfNeeded();
    await page.locator('.org-discord').screenshot({ path: `${SHOTS}bot-schedule-${name}.png` });
    await typeCheck(page, `bot-schedule-${name}`);
    const feature = page.getByRole('button', { name: /show next raid per team/ });
    await feature.click();
    await page.locator('.org-settings button[aria-pressed=true]', { hasText: 'show next raid per team' }).waitFor();
    // A new destination should get a schedule immediately, without a legacy card in between.
    await altCh.selectOption('default');
    await altChoice.waitFor({ state: 'detached' });
    await altCh.selectOption(ALT_CHANNEL);
    await altChoice.waitFor();
    assert.deepEqual(await boardsOf(), [CHANNEL, ALT_CHANNEL]);
    await feature.click();
    await page.locator('.org-settings button[aria-pressed=false]', { hasText: 'show next raid per team' }).waitFor();
    await altChoice.getByRole('radio', { name: 'a card per raid' }).click();
    await altChoice.locator('button[aria-checked=true]:text("a card per raid")').waitFor();
    await mainChoice.getByRole('radio', { name: 'a card per raid' }).click();
    await mainChoice.locator('button[aria-checked=true]:text("a card per raid")').waitFor();
    assert.equal(await boardsOf(), undefined, 'switched back, nothing stored');
    assert.equal(await channelNote.count(), 0, 'and nothing left to say');
    await waitFor('the schedule taken down', (m) => m.method === 'DELETE' && m.path === `channels/${CHANNEL}/messages/${board.id}`, switchMark);

    const { id: freshId, admin: freshAdmin } = await api('POST', '/api/polls', { title: 'Onyxia', mode: 'weekly', days: ['w4'], start: 1200, end: 1380, slot: 30, tz: TZ });
    await page.goto(`${BASE}/e/${freshId}#admin=${freshAdmin}`);
    await page.click('#tab-organizer');
    await page.click('.org-discord button:text("get a code to connect a channel")');
    const command = await page.locator('.org-command code').innerText();
    assert.match(command, new RegExp(`^/muster connect code:${freshId}-[\\w-]{12}$`), 'the command to send in Discord');
    await page.locator('.org-discord').screenshot({ path: `${SHOTS}bot-connect-${name}.png` });
    await typeCheck(page, `bot-connect-${name}`);
    if (name === 'phone') {
      // Sending it in Discord: the tab notices on its own.
      const fresh = await connect(command.replace('/muster connect code:', ''));
      assert.match(fresh.body.data.content, /^Connected\. The schedule goes up here in a moment, and it keeps itself up to date\.$/, 'a first connection is one schedule, and says so');
      assert.deepEqual((await api('GET', `/api/polls/${freshId}/bot`, undefined, { 'x-admin-token': freshAdmin })).link.settings.boards, [CHANNEL], 'the code asked for no layout: the schedule');
      await page.waitForSelector('.org-discord .org-post', { timeout: 10_000 });
    }
    assert.deepEqual(errors, [], `no page errors on the ${name}`);
    await context.close();
  }

  } // end of the part
  lap('end');
  console.log(`${((Date.now() - startedAt) / 1000).toFixed(1).padStart(7)}s  total`);
  if (inPart('cards')) typeReport('bot');
  console.log(`bot e2e (${ONLY} only): all checks passed`);
} finally {
  await browser?.close();
  fake.close();
  try {
    process.kill(-server.pid, 'SIGTERM');
  } catch {
    // Already gone.
  }
  rmSync(store, { recursive: true, force: true });
}
