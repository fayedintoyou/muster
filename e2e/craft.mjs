// End-to-end run of the crafting side of the Discord bot (`/craft`, the board, its messages, the checklist and
// guild routes) against `wrangler dev`: ported from anvil's e2e/run.mjs. Discord is played by this script. It
// signs interactions with its own key, as Discord does, for three people in one server, and a small server plays
// Discord's REST API, recording what the bot posts, edits and sends. A hub made through muster's own API stands in
// for the one /craft raid counts heads from. The pages themselves, the guild page and the checklist, are opened in
// Chrome at phone and desktop sizes, with shots in e2e/shots/ that go through type.mjs's check. A hub connected to
// a server shows that server's crafting: the matching of its people to the server's characters, the link to the
// crafting page, and what the two JSON answers must never carry are the last section.
//
// Two Workers start together: the first on real time, the second where a day is 86 ms (CRAFT_TIME_SCALE), for what
// takes time in Discord: a cooldown coming ready, a month-old entry, the digest. Needs a built UI (npm run build).

import { execFile, spawn } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createServer } from 'node:http';
import { createServer as createPortProbe } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { COMMAND, HELP_TOPICS } from '../worker/crafting/commands.ts';
import { typeCheck, typeReport } from './type.mjs';

const CHROME =
  process.env.CHROME ??
  (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : '/usr/bin/google-chrome');
const SHOTS = new URL('./shots/', import.meta.url).pathname;
const DIST = new URL('../dist/', import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });

// recipes.json's rows are [id, name, profession, ...]; plain Node can't load recipes.ts, which imports without extensions.
const RECIPE_PROF = new Map(JSON.parse(readFileSync(new URL('../src/core/crafting/recipes.json', import.meta.url), 'utf8')).map((row) => [row[0], row[2]]));
const POLL_RAID = 'raid';
/** The first Worker's CRAFT_MIGRATE_KEY (the second has none): what opens the routes that move a server in from anvil. */
const MIGRATE_KEY = 'a9f3c0de'.repeat(4);
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const PUBLIC_HEX = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');

const CHANNEL = '700000000000000001';
const LOCKED = '700000000000000002'; // a channel muster hasn't been let into
const HUB_GUILD = '900000000000000050'; // the server a hub is connected in, for /craft raid with nothing named
const HUB_CHANNEL = '900000000000000051';

// Dates in the realm's time, as the bot's own run makes them: a hub's raid is tomorrow night.
const TZ = 'America/Chicago';
const local = (instant) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(instant)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
};
const days = [0, 1, 2].map((d) => local(Date.now() + d * 86_400_000));
const tomorrow = days[1];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** How long a Worker waits after a change before editing the board (CRAFT_BOARD_DELAY_MS), and before trying a refused call again. */
const BOARD_DELAY = 300;
/** A wait to see that nothing more happens: two of those, which is as long as the Worker's own pacing, not a fixed few seconds. */
const quiet = () => sleep(2 * BOARD_DELAY);
/** Waits for a state, not for a time. */
async function waitUntil(test, what, timeout = 30_000) {
  for (let waited = 0; waited < timeout; waited += 50) {
    if (test()) return;
    await sleep(50);
  }
  assert.fail(`timed out waiting: ${what}`);
}

/** Discord's REST API, as far as the bot uses it: records each call, and answers as Discord would. */
async function fakeDiscord() {
  const calls = [];
  const nonces = new Map(); // a second post with the same nonce, enforce_nonce set, is answered with the first message, as Discord does
  let posted = 0;
  const state = { calls, down: false, oauthUser: null };
  const http = createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    // OAuth2, for linking hub people to Discord accounts the way the page does (nothing the bot does).
    const asked = new URL(req.url, 'http://x');
    if (asked.pathname === '/oauth2/authorize') {
      const back = new URL(asked.searchParams.get('redirect_uri'));
      back.searchParams.set('code', state.oauthUser.id);
      back.searchParams.set('state', asked.searchParams.get('state'));
      res.writeHead(302, { location: back.toString() });
      return res.end();
    }
    const oauth = (status, body) => (res.writeHead(status, { 'content-type': 'application/json' }), res.end(JSON.stringify(body)));
    if (asked.pathname === '/api/v10/oauth2/token') return oauth(200, { access_token: `at-${new URLSearchParams(text).get('code')}` });
    if (asked.pathname === '/api/v10/users/@me') return oauth(200, { ...state.oauthUser, id: req.headers.authorization.replace('Bearer at-', '') });
    const path = req.url.replace(/^\/api\/v10/, '');
    const call = { method: req.method, path, auth: req.headers.authorization, body: text ? JSON.parse(text) : undefined, run: req.headers['x-muster-run'], status: 0 };
    calls.push(call);
    const send = (status, body) => {
      call.status = status;
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    // What /muster connect asks about.
    if (req.method === 'GET' && path === `/guilds/${HUB_GUILD}`) return send(200, { id: HUB_GUILD, name: 'Hub guild' });
    if (req.method === 'GET' && path === `/channels/${HUB_CHANNEL}`) return send(200, { id: HUB_CHANNEL, name: 'hub-raids', guild_id: HUB_GUILD });
    if (path.startsWith(`/channels/${LOCKED}/`)) return send(403, { code: 50013, message: 'Missing Permissions' });
    if (path === '/users/@me/channels') return state.down ? send(503, { message: 'Down' }) : send(200, { id: `dm-${call.body.recipient_id}` });
    if (req.method === 'POST' && /^\/channels\/[\w-]+\/messages$/.test(path)) {
      const key = call.body?.nonce && call.body.enforce_nonce ? `${path}:${call.body.nonce}` : null;
      if (key && nonces.has(key)) return send(200, { id: nonces.get(key) });
      if (state.down) return send(503, { message: 'Down' });
      const id = `80000000000000000${++posted}`;
      if (key) nonces.set(key, id);
      return send(200, { id });
    }
    if (req.method === 'POST') return send(200, {});
    if (req.method === 'DELETE') return send(204);
    return send(200, {});
  });
  // Longer than any gap between calls: otherwise a connection the Worker reuses can be closed under it, and
  // that call fails for reasons that aren't the bot's.
  http.keepAliveTimeout = 120_000;
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
  return {
    ...state,
    get down() {
      return state.down;
    },
    set down(value) {
      state.down = value;
    },
    /** Who Discord's sign-in says someone is, for the next person linked. */
    set oauthUser(value) {
      state.oauthUser = value;
    },
    url: `http://127.0.0.1:${http.address().port}`,
    close: () => http.close(),
    /** The first call so far, or soon, that matches. */
    async waitFor(match, what, timeout = 20_000) {
      for (let waited = 0; waited < timeout; waited += 50) {
        const call = calls.find(match);
        if (call) return call;
        await sleep(50);
      }
      const recent = calls.slice(-12).map((c) => `${c.method} ${c.path} ${JSON.stringify(c.body ?? '').slice(0, 90)}`);
      assert.fail(`Discord never got ${what}. Its last calls:\n${recent.join('\n')}`);
    },
  };
}

/** A port nothing is listening on. */
const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createPortProbe();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

/**
 * A fresh `wrangler dev` on its own store, with this run's key and stand-in Discord, plus `vars`. Like bot.mjs, it
 * takes its port from the OS just before it starts and gives the inspector port 0, so Workers starting together
 * (here, and the other parts of `npm run test:e2e`) don't meet on one; if one is taken first it starts again.
 */
async function startWrangler(discord, vars = []) {
  const store = mkdtempSync(join(tmpdir(), 'muster-craft-e2e-'));
  for (let attempt = 1; ; attempt++) {
    const port = await freePort();
    const all = [
      `DISCORD_PUBLIC_KEY:${PUBLIC_HEX}`,
      `DISCORD_ORIGIN:${discord.url}`,
      'DISCORD_BOT_TOKEN:test-token',
      `SITE_ORIGIN:http://127.0.0.1:${port}`,
      `CRAFT_BOARD_DELAY_MS:${BOARD_DELAY}`,
      ...vars,
    ];
    const proc = spawn(
      'npx',
      ['wrangler', 'dev', '--port', String(port), '--ip', '127.0.0.1', '--inspector-port', '0', '--persist-to', store, ...all.flatMap((v) => ['--var', v])],
      {
        env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
        stdio: ['ignore', 'pipe', 'pipe'],
        // Its own process group, so stopping it stops wrangler and workerd under npx too.
        detached: true,
      },
    );
    // Kept for when something fails: what the Worker logged.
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

const discord = await fakeDiscord();
const servers = await Promise.all([startWrangler(discord, [`CRAFT_MIGRATE_KEY:${MIGRATE_KEY}`, 'DISCORD_CLIENT_SECRET:e2e-secret']), startWrangler(discord, ['CRAFT_TIME_SCALE:0.000001'])]);
let BASE = servers[0].base;
process.on('SIGTERM', () => (servers.forEach((s) => s.stop()), process.exit(1)));

const api = async (method, path, body, headers = {}) => {
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
};

// ---------- Discord, played by this script ----------

const GUILD = '900000000000000001';
const MANAGE_GUILD = String(1 << 5);
const people = {
  faye: { id: '100000000000000001', name: 'Faye', permissions: '0' },
  brakka: { id: '100000000000000002', name: 'Brakka’s player', permissions: '0' },
  officer: { id: '100000000000000003', name: 'Officer', permissions: MANAGE_GUILD },
};

async function post(body, { signature } = {}) {
  const text = JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const sig = signature ?? sign(null, Buffer.from(timestamp + text), privateKey).toString('hex');
  return fetch(`${BASE}/discord/interactions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-signature-ed25519': sig, 'x-signature-timestamp': timestamp },
    body: text,
  });
}

function interaction(who, type, name, options, channel = CHANNEL, guild = GUILD) {
  const p = people[who];
  return {
    type,
    application_id: 'app-1',
    token: `token-${type}-${Date.now()}`,
    guild_id: guild,
    channel_id: channel,
    member: { nick: p.name, permissions: p.permissions, user: { id: p.id, username: p.name.toLowerCase() } },
    data: { name, options },
  };
}

const opts = (values) =>
  Object.entries(values).map(([name, value]) => ({ name, type: { number: 4, boolean: 5 }[typeof value] ?? 3, value }));

/** `/craft prof set …`, as Discord nests it: one command, a group for those with subcommands of their own. */
const GROUPS = new Set(['prof', 'recipe', 'bounty', 'cooldown']);
const craft = (name, sub, list) => [{ type: GROUPS.has(name) ? 2 : 1, name, options: GROUPS.has(name) ? [{ type: 1, name: sub, options: list }] : list }];
const asCraft = (who, type, name, sub, list, channel, guild) => interaction(who, type, 'craft', craft(name, sub, list), channel, guild);

/** A slash command: `/craft prof set …` is run('faye', 'prof', 'set', {…}). */
async function run(who, name, sub, values = {}, { channel, guild } = {}) {
  const response = await post(asCraft(who, 2, name, sub, opts(values), channel, guild));
  assert.equal(response.status, 200, `/craft ${name} ${sub ?? ''} answered ${response.status}`);
  const body = await response.json();
  assert.equal(body.type, 4, `/craft ${name} ${sub ?? ''} answered with a message`);
  return { text: body.data.content, ephemeral: body.data.flags === 64, data: body.data };
}

/** /craft prof give: Discord sends the picked person's id, with their account and server membership under
 *  `resolved` (no membership when they aren't in the server). */
async function give(who, character, to, { member = true, bot = false } = {}) {
  const p = people[to] ?? { id: '100000000000000099', name: 'Stranger' };
  const i = asCraft(who, 2, 'prof', 'give', [...opts({ character }), { name: 'to', type: 6, value: p.id }]);
  i.data.resolved = {
    users: { [p.id]: { id: p.id, username: p.name.toLowerCase(), ...(bot ? { bot: true } : {}) } },
    ...(member ? { members: { [p.id]: { nick: p.name } } } : {}),
  };
  const body = await (await post(i)).json();
  assert.equal(body.type, 4);
  return { text: body.data.content, data: body.data };
}

/** Pressing a button on a message: the answer either rewrites that message (7) or is a private reply. */
async function press(who, customId) {
  const i = interaction(who, 3);
  i.data = { custom_id: customId, component_type: 2 };
  const body = await (await post(i)).json();
  return { updated: body.type === 7, text: body.data.content, buttons: (body.data.components?.[0]?.components ?? []).map((c) => c.custom_id), data: body.data };
}

/** A command answered with a pop-up rather than a message (/craft recipe add with no recipe). */
async function openModal(who, name, sub, values = {}) {
  const body = await (await post(asCraft(who, 2, name, sub, opts(values)))).json();
  assert.equal(body.type, 9, `/craft ${name} ${sub ?? ''} opens a pop-up`);
  return body.data;
}

/** Sending the pop-up's text box back, as Discord does when someone presses Submit. */
async function submitModal(who, customId, text) {
  const i = interaction(who, 5);
  i.data = { custom_id: customId, components: [{ type: 1, components: [{ type: 4, custom_id: 'text', value: text }] }] };
  const body = await (await post(i)).json();
  assert.ok(body.type === 4 || body.type === 7);
  return { text: body.data.content, ephemeral: body.data.flags === 64, updated: body.type === 7 };
}

/** Autocomplete for the option being typed (`focus`), with the others already filled in. */
async function suggest(who, name, sub, values, focus) {
  const list = opts(values).map((o) => (o.name === focus ? { ...o, focused: true } : o));
  const body = await (await post(asCraft(who, 4, name, sub, list))).json();
  assert.equal(body.type, 8);
  return body.data.choices;
}

const MOONCLOTH = '18560'; // tailoring 230, vendor
const MOONCLOTH_ROBE = '22902'; // tailoring 275, vendor
const SILK_BOLT = '3839'; // tailoring 100, trainer
const FIELD_GUIDE = '1262985'; // skinning 140, campsite: a blueprint, so it's logged rather than counted
const HELM_OF_FIRE = '10632'; // leatherworking 250, taught only by Elemental Leatherworking's trainers

let browser;
try {
  // Discord's own checks: a wrong signature is refused, and a ping is answered.
  assert.equal((await post({ type: 1 }, { signature: '00'.repeat(64) })).status, 401, 'bad signatures are refused');
  assert.deepEqual(await (await post({ type: 1 })).json(), { type: 1 }, 'pings get a pong');

  // A hub for raid prep: 14 people, three of them in for tomorrow night.
  const hub = await api('POST', '/api/polls', {
    title: 'Thursday BWL',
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
  await api('PUT', `/api/polls/${hub.id}/raid`, { start: `${tomorrow}/1140`, minutes: 120 }, { 'x-admin-token': hub.admin });
  for (let n = 0; n < 14; n++) {
    const joined = await api('POST', `/api/polls/${hub.id}/people`, { name: `Rai${String.fromCharCode(97 + n)}`, cls: 'mage', specs: ['frost'], skipDiscord: true });
    if (n < 3) await api('PUT', `/api/polls/${hub.id}/signups/${POLL_RAID}/${tomorrow}/${joined.person.id}`, { status: 'in' }, { authorization: `Bearer ${joined.token}` });
  }

  // Faye logs a tailor-alchemist with cooking. A third primary is turned away.
  let r = await run('faye', 'prof', 'set', { character: 'thalia', profession: 'tailoring', skill: 250 });
  assert.match(r.text, /Thalia: Tailoring 250/, 'names are capitalised as in the game');
  assert.ok(r.ephemeral, 'changes are answered privately');
  assert.match(r.text, /counts already\. Log drops, vendor patterns and your specialty’s recipes with `\/craft recipe add`; `\/craft help` explains the rest\.$/, 'a new character’s first reply says what comes next');
  r = await run('faye', 'prof', 'set', { character: 'Thalia', profession: 'alchemy', skill: 300 });
  assert.equal(r.text, 'Thalia: Alchemy 300.', 'after that, just the change');
  r = await run('faye', 'prof', 'set', { character: 'Thalia', profession: 'mining', skill: 10 });
  assert.match(r.text, /already has Alchemy and Tailoring|already has Tailoring and Alchemy/, 'two primaries at most');
  r = await run('faye', 'prof', 'set', { character: 'Thalia', profession: 'cooking', skill: 150 });
  assert.match(r.text, /Cooking 150/, 'secondary professions are on top of the two');
  r = await run('faye', 'prof', 'set', { character: 'Thalia 2', profession: 'cooking', skill: 1 });
  assert.match(r.text, /first name of 2 to 12 letters/);
  r = await run('faye', 'prof', 'set', { character: 'faye  ashenward', profession: 'cooking', skill: 1 });
  assert.match(r.text, /Faye Ashenward: Cooking 1/, 'a surname is kept, capitalised, spaces tidied');
  r = await run('faye', 'prof', 'set', { character: 'Faye Ashenward', profession: 'cooking', skill: 5 });
  assert.match(r.text, /Faye Ashenward: Cooking 5/, 'and names the same character next time');
  await run('faye', 'prof', 'forget', { character: 'faye ashenward' });

  // Leaving the character out uses the one you last changed, or your only one.
  r = await run('faye', 'prof', 'set', { profession: 'cooking', skill: 150 });
  assert.match(r.text, /^Thalia: Cooking 150/, 'no name: the character you last changed');
  r = await run('brakka', 'prof', 'set', { profession: 'cooking', skill: 1 });
  assert.match(r.text, /Which character\? Add `character:` with its name this once/, 'someone with no characters is asked which');
  r = await run('faye', 'prof', 'forget', {});
  assert.match(r.text, /Which character\?/, 'forgetting always needs the name');

  // Autocomplete: your own characters, and only recipes the character could have and needs to log.
  const chars = await suggest('faye', 'recipe', 'add', { character: 'th', recipe: '' }, 'character');
  assert.deepEqual(chars.map((c) => c.value), ['Thalia']);
  const moon = await suggest('faye', 'recipe', 'add', { character: 'Thalia', recipe: 'moonclo' }, 'recipe');
  assert.ok(moon.some((c) => c.value === MOONCLOTH), 'Mooncloth is offered at 250 tailoring');
  const robe = moon.find((c) => c.value === MOONCLOTH_ROBE);
  assert.equal(robe?.name, 'Mooncloth Robe · needs Tailoring 275, Thalia has 250: /craft prof set', 'the robe needs 275, so it comes last, saying why');
  assert.ok(moon.indexOf(robe) > moon.findIndex((c) => c.value === MOONCLOTH), 'after the ones that can be added');
  const silk = await suggest('faye', 'recipe', 'add', { character: 'Thalia', recipe: 'bolt of silk' }, 'recipe');
  assert.match(silk[0]?.name ?? '', /Bolt of Silk Cloth · counted from your skill, nothing to log/, 'trainer recipes are listed, saying they count already');
  r = await run('faye', 'recipe', 'add', { character: 'Thalia', recipe: SILK_BOLT });
  assert.match(r.text, /taught by trainers, so Thalia’s Tailoring 250 already counts it/);
  assert.equal((await run('faye', 'mine')).text.includes('Bolt of Silk'), false, 'and nothing is logged');

  r = await run('faye', 'recipe', 'add', { character: 'Thalia', recipe: MOONCLOTH });
  assert.match(r.text, /Logged Mooncloth for Thalia/);
  r = await run('faye', 'recipe', 'add', { character: 'Thalia', recipe: MOONCLOTH_ROBE });
  assert.match(r.text, /needs Tailoring 275, and Thalia has 250/);

  // Someone else can't change Faye's character; an officer can.
  r = await run('brakka', 'prof', 'set', { character: 'Thalia', profession: 'tailoring', skill: 300 });
  assert.match(r.text, /belongs to Faye/);
  await run('brakka', 'prof', 'set', { character: 'Brakka', profession: 'leatherworking', skill: 120 });
  await run('brakka', 'prof', 'set', { character: 'Brakka', profession: 'skinning', skill: 140 });
  await run('brakka', 'prof', 'set', { character: 'Morwen', profession: 'tailoring', skill: 90 });
  r = await run('officer', 'prof', 'set', { character: 'Thalia', profession: 'tailoring', skill: 255 });
  assert.match(r.text, /Tailoring 255/, 'Manage Server can fix anyone’s entry');
  const officerChars = await suggest('officer', 'prof', 'set', { character: '' }, 'character');
  assert.equal(officerChars.length, 3, 'and sees everyone’s characters to pick from');
  r = await run('officer', 'prof', 'set', { profession: 'cooking', skill: 1 });
  assert.match(r.text, /Which character\?/, 'fixing someone’s entry doesn’t make it yours to default to');
  r = await run('brakka', 'prof', 'set', { profession: 'tailoring', skill: 95 });
  assert.match(r.text, /^Morwen: Tailoring 95/, 'with two characters, the one changed last');
  const brakkaMoon = await suggest('brakka', 'recipe', 'add', { recipe: 'moonclo' }, 'recipe');
  assert.match(brakkaMoon.find((c) => c.value === MOONCLOTH)?.name ?? '', /needs Tailoring 230, Morwen has 95/, 'autocomplete goes by that character too: Morwen can’t learn Mooncloth yet');
  const brakkaLw = await suggest('brakka', 'recipe', 'add', { character: 'Morwen', recipe: 'devilsaur leggings' }, 'recipe');
  assert.match(brakkaLw[0]?.name ?? '', /needs Leatherworking \d+, Morwen has no Leatherworking: \/craft prof set/, 'a profession not logged at all says so');
  await run('brakka', 'prof', 'set', { character: 'Morwen', profession: 'tailoring', skill: 90 });

  // Asking.
  r = await run('brakka', 'whocan', null, { recipe: SILK_BOLT });
  assert.ok(!r.ephemeral, '/whocan answers in the channel');
  assert.match(r.text, /\*\*Thalia\*\* \(<@100000000000000001>\) · Tailoring 255/, 'trainer recipes count from the skill');
  assert.doesNotMatch(r.text, /Morwen/, '90 tailoring is short of the 100 silk needs');
  r = await run('brakka', 'whocan', null, { recipe: MOONCLOTH });
  assert.match(r.text, /\*\*Thalia\*\* \(<@100000000000000001>\) · logged/);
  r = await run('faye', 'whocan', null, { recipe: FIELD_GUIDE });
  assert.match(r.text, /Nobody’s logged this one yet\. Officers can put a `\/craft bounty add` on it\./);
  assert.match(r.text, /learn it if the recipe turns up: Brakka \(140\)/);
  // A specialty's recipes: a trainer teaches Helm of Fire, but only to Elemental leatherworkers, and the
  // skill doesn't say which specialty someone took, so it's logged rather than counted.
  await run('faye', 'prof', 'set', { character: 'Ember', profession: 'leatherworking', skill: 260 });
  r = await run('faye', 'whocan', null, { recipe: HELM_OF_FIRE });
  assert.match(r.text, / · Leatherworking 250 · Elemental trainer\n/, 'says which specialty it needs');
  assert.match(r.text, /Nobody’s logged this one yet\. Elemental leatherworking trainers teach it to those who took that specialty\./, '260 leatherworking alone doesn’t count it');
  assert.match(r.text, /Has the skill, if their specialty is Elemental: Ember \(260\)/);
  const helm = await suggest('faye', 'recipe', 'add', { character: 'Ember', recipe: 'helm of fire' }, 'recipe');
  assert.equal(helm[0]?.name, 'Helm of Fire · Leatherworking 250 · Elemental', 'offered to log, not as counted from the skill');
  r = await run('faye', 'recipe', 'add', { character: 'Ember', recipe: HELM_OF_FIRE });
  assert.match(r.text, /Logged Helm of Fire for Ember/);
  r = await run('faye', 'whocan', null, { recipe: HELM_OF_FIRE });
  assert.match(r.text, /\*\*Ember\*\* \(<@100000000000000001>\) · logged/, 'once logged, they can make it');
  await run('faye', 'prof', 'forget', { character: 'Ember' });

  r = await run('faye', 'whocan', null, { recipe: 'mooncloth' });
  assert.ok(r.text.startsWith('[**Mooncloth**](<https://www.wowhead.com/forever/spell=18560>)'), 'a typed name still finds the recipe, linked to Wowhead without a preview');
  assert.match(r.text, /\nTakes: 2 Felcloth\n/, 'and says what it takes');

  // Cooldowns: Thalia has Mooncloth logged, Brakka doesn't.
  const cds = await suggest('faye', 'cooldown', 'used', { cooldown: 'moon' }, 'cooldown');
  assert.deepEqual(cds.map((c) => c.value), ['recipe-18560']);
  r = await run('faye', 'cooldown', 'used', { cooldown: 'recipe-18560', character: 'Thalia' });
  assert.match(r.text, /Thalia’s Mooncloth is ready again <t:\d+:R>/);
  r = await run('brakka', 'cooldown', 'used', { cooldown: 'recipe-18560', character: 'Brakka' });
  assert.match(r.text, /Brakka can’t make Mooncloth yet/);
  r = await run('brakka', 'cooldown', 'list');
  assert.ok(!r.ephemeral);
  assert.match(r.text, /\*\*Thalia\*\* · Mooncloth · ready <t:\d+:R>/);
  const asked = await suggest('faye', 'whocan', null, { recipe: 'flask of the ti' }, 'recipe');
  assert.match(asked[0].name, /Flask of the Titans · Alchemy 300/);

  r = await run('faye', 'crafters', null, { profession: 'tailoring' });
  assert.match(r.text, /2 crafters\n- \*\*Thalia\*\* 255 \(<@100000000000000001>\) · 1 logged recipe\n- \*\*Morwen\*\* 90/);
  r = await run('faye', 'mine');
  assert.match(r.text, /\*\*Thalia\*\*: Alchemy 300, Tailoring 255, Cooking 150\n {2}Logged: Mooncloth/);

  // The page.
  r = await run('faye', 'page', null, { title: 'Lamplight' });
  assert.match(r.text, /needs Manage Server/);
  r = await run('officer', 'page', null, { title: 'Lamplight Crafters' });
  assert.match(r.text, /^The page is now called \*\*Lamplight Crafters\*\*\./, 'renaming says so');
  // Links come from the site's own origin (SITE_ORIGIN), not the request's.
  const pagePath = /(\/craft\/\d+\/[a-z0-9]{12})/.exec(r.text)?.[1];
  assert.ok(r.text.includes(`${BASE}${pagePath}`), `the reply links the guild page on the site's own origin: ${r.text}`);
  const pageUrl = `${BASE}${pagePath}`;
  const again = await run('faye', 'page');
  assert.doesNotMatch(again.text, /now called/, 'no rename, no mention of one');
  assert.ok(again.text.includes(pagePath), 'the link stays the same');
  assert.match(again.text, /`\/craft help` explains how it works/, '/page points newcomers at /help');

  // /help: the basics for someone who missed the conversation, then a topic each for the rest.
  r = await run('brakka', 'help');
  assert.ok(r.ephemeral, 'help is just for the person asking');
  assert.match(r.text, /^\*\*How muster works\*\*/);
  assert.match(r.text, /\*\*1\. Log your professions\.\*\* `\/craft prof set`[\s\S]*\*\*2\.[\s\S]*`\/craft recipe add`[\s\S]*\*\*3\. Ask for things\.\*\* `\/craft whocan`/);
  assert.ok(r.text.includes(pagePath), 'with the guild page');
  r = await run('faye', 'help', null, { topic: 'asking', share: true });
  assert.ok(!r.ephemeral, 'share:True posts it for everyone');
  assert.match(r.text, /^\*\*Finding a crafter\*\*/);
  assert.match(r.text, /More with `\/craft help topic:` how it works · logging recipes · raids and cooldowns · for officers/);
  // Every command and subcommand is explained somewhere, and help names nothing that doesn't exist.
  const helped = [];
  for (const t of HELP_TOPICS) {
    const { text } = await run('faye', 'help', null, { topic: t.key });
    assert.ok(!text.endsWith('\n…'), `the ${t.key} topic fits in one message, uncut`);
    helped.push(text);
  }
  const named = new Set(helped.join('\n').match(/(?<=`\/craft )[a-z]+(?: [a-z]+(?![a-z:]))?/g));
  const groups = COMMAND.options.filter((o) => o.options?.some((s) => s.type === 1));
  const real = COMMAND.options.flatMap((c) => {
    const subs = groups.includes(c) ? c.options.map((s) => `${c.name} ${s.name}`) : [];
    return subs.length ? subs : [c.name];
  });
  for (const cmd of real) assert.ok(named.has(cmd), `help explains /${cmd}`);
  for (const n of named) assert.ok(real.includes(n) || groups.some((c) => c.name === n), `help names /${n}, which is a real command`);

  const html = await (await fetch(pageUrl)).text();
  assert.match(html, /<meta property="og:title" content="Lamplight Crafters"/, 'the link unfurls with the name');
  assert.match(html, /3 characters logged/);
  assert.equal((await fetch(`${pageUrl.slice(0, -12)}aaaaaaaaaaaa`)).status, 404, 'a wrong key shows nothing');
  assert.equal((await fetch(`${BASE}/api/craft/g/${GUILD}/aaaaaaaaaaaa`)).status, 404);

  // The recipe data is the pages' own chunk: the one every hub page loads must not hold it.
  const built = readdirSync(`${DIST}assets`).filter((f) => f.endsWith('.js'));
  const entry = /src="\/assets\/([^"]+\.js)"/.exec(readFileSync(`${DIST}index.html`, 'utf8'))?.[1];
  const holdsRecipes = built.filter((f) => readFileSync(`${DIST}assets/${f}`, 'utf8').includes('Mooncloth Robe'));
  assert.ok(holdsRecipes.length > 0 && !holdsRecipes.includes(entry), `the main chunk (${entry}) holds no recipe data; ${holdsRecipes} do`);

  // The guild's page, in Chrome at desktop and phone sizes.
  browser = await chromium.launch({ executablePath: CHROME });
  const errors = [];
  const watch = (page, who) => {
    page.on('console', (m) => m.type() === 'error' && errors.push(`${who}: ${m.text()}`));
    page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
  };
  const shot = async (page, name, fullPage = true) => {
    await page.screenshot({ path: `${SHOTS}${name}.png`, fullPage });
    await typeCheck(page, name);
  };
  const desk = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await desk.newPage();
  watch(page, 'desk');
  await page.goto(pageUrl);
  await page.waitForSelector('h1.title:text("Lamplight Crafters")');
  assert.equal(await page.locator('.craft-prof[data-prof="tailoring"] li').count(), 2);
  assert.equal(await page.locator('.craft-prof.none').count(), 12 - 5, 'professions nobody has are shown dimmed');
  await shot(page, 'craft-01-guild-desk');
  await page.fill('.craft-search', 'moonc');
  await page.click('.craft-matches button:has-text("Mooncloth")');
  await page.waitForSelector('.craft-answer[data-recipe="18560"]');
  assert.match(await page.locator('.craft-answer').innerText(), /Thalia[\s\S]*logged/);
  await page.click('.craft-missing details[data-prof="tailoring"] summary');
  const missing = await page.locator('.craft-missing details[data-prof="tailoring"]').innerText();
  assert.ok(missing.includes('Mooncloth Robe'), 'unlogged recipes are listed');
  assert.ok(!/\nMooncloth\n/.test(missing), 'logged ones aren’t');
  await shot(page, 'craft-02-search-missing-desk');

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const p2 = await phone.newPage();
  watch(p2, 'phone');
  await p2.goto(pageUrl);
  await p2.waitForSelector('.craft-profs');
  const overflow = await p2.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 0, `nothing runs off a phone's screen (${overflow}px)`);
  await shot(p2, 'craft-03-guild-phone');

  // The board: one message in a channel, edited as things change. Only with this run's own wrangler dev,
  // whose Discord API is the stand-in above.
  if (discord) {
    r = await run('faye', 'board');
    assert.match(r.text, /needs Manage Server/);
    r = await run('officer', 'board', null, {}, { channel: LOCKED });
    assert.match(r.text, /can’t post here[\s\S]*View Channel, Send Messages and Embed Links/, 'a channel muster can’t post in says what to fix');
    r = await run('officer', 'board');
    assert.match(r.text, new RegExp(`board is up in <#${CHANNEL}>`));
    const first = discord.calls.find((c) => c.method === 'POST' && c.path === `/channels/${CHANNEL}/messages`);
    assert.equal(first.auth, 'Bot test-token');
    const [embed] = first.body.embeds;
    assert.equal(embed.title, 'Lamplight Crafters');
    assert.ok(embed.url.endsWith(pagePath), 'the board links the guild page');
    const tailoring = embed.fields.find((f) => f.name.startsWith('Tailoring'));
    assert.equal(tailoring.value, 'Thalia 255 (<@100000000000000001>) · Morwen 90 (<@100000000000000002>)', 'crafters, highest skill first, each tagged to their owner');
    assert.match(tailoring.name, /^Tailoring · 2 · \d+%$/, 'with how much of the profession the guild covers');
    assert.deepEqual(first.body.allowed_mentions, { parse: [] });

    await run('faye', 'prof', 'set', { character: 'Thalia', profession: 'cooking', skill: 160 });
    await run('faye', 'prof', 'set', { character: 'Thalia', profession: 'cooking', skill: 170 });
    const edit = await discord.waitFor(
      (c) => c.method === 'PATCH' && c.path === `/channels/${CHANNEL}/messages/800000000000000001`,
      'an edit to the board',
    );
    const cooking = edit.body.embeds[0].fields.find((f) => f.name.startsWith('Cooking'));
    assert.match(cooking.value, /Thalia 170/, 'the board catches up with a burst of changes');
    assert.equal(discord.calls.filter((c) => c.method === 'PATCH').length, 1, 'in one edit');

    r = await run('officer', 'board', null, {}, { channel: '700000000000000003' });
    assert.match(r.text, /board is up in <#700000000000000003>/);
    await discord.waitFor(
      (c) => c.method === 'DELETE' && c.path === `/channels/${CHANNEL}/messages/800000000000000001`,
      'the old board taken down when it moves',
    );
    r = await run('officer', 'board', null, { stop: true });
    assert.match(r.text, /Took the board down/);
    await discord.waitFor((c) => c.method === 'DELETE' && c.path.endsWith('/800000000000000002'), 'the board taken down');
    const before = discord.calls.length;
    await run('faye', 'prof', 'set', { character: 'Thalia', profession: 'cooking', skill: 150 });
    await quiet();
    assert.equal(discord.calls.length, before, 'with no board, changes don’t call Discord');
  }

  // Lots to log: a pasted list, then the private checklist page.
  await run('faye', 'prof', 'set', { character: 'Ysolde', profession: 'alchemy', skill: 300 });
  await run('faye', 'prof', 'set', { character: 'Ysolde', profession: 'tailoring', skill: 250 });
  const form = await openModal('faye', 'recipe', 'add');
  assert.equal(form.custom_id, 'craft:bulk:Ysolde', 'the paste box is for the character last changed');
  r = await submitModal(
    'faye',
    form.custom_id,
    ['Recipe: Flask of the Titans', '- elixir of the mongoose', '', 'Pattern: Mooncloth Robe', '[Runecloth Bag]', 'Bolt of Silk Cloth', 'Glorbnax the Unfindable'].join('\n'),
  );
  assert.ok(r.ephemeral);
  assert.match(r.text, /Logged 3 for Ysolde: Flask of the Titans, Elixir of the Mongoose, Runecloth Bag\./, 'item prefixes, bullets and brackets are ignored');
  assert.match(r.text, /Already counted from the skill[^\n]*Bolt of Silk Cloth/, 'trainer recipes are said to be counted already');
  assert.match(r.text, /doesn’t have the skill yet: Mooncloth Robe \(Tailoring 275\)/, 'one too high is skipped, not the whole list');
  assert.match(r.text, /Didn’t recognise: “Glorbnax the Unfindable”/);
  r = await run('brakka', 'recipe', 'add', { character: 'Ysolde' });
  assert.match(r.text, /Ysolde belongs to Faye/, 'no paste box for someone else’s character');
  r = await submitModal('brakka', 'craft:bulk:Ysolde', 'Runecloth Bag');
  assert.match(r.text, /belongs to Faye/, 'the paste box checks ownership too');

  r = await run('brakka', 'recipe', 'edit', { character: 'Ysolde' });
  assert.match(r.text, /belongs to Faye/);
  r = await run('faye', 'recipe', 'edit', { character: 'Ysolde' });
  assert.ok(r.ephemeral, 'the edit link is only shown to the person');
  const editPath = /(\/craft\/edit\/\d+\/[a-z0-9]{24})/.exec(r.text)?.[1];
  assert.ok(editPath, `the reply links the checklist: ${r.text}`);
  // The checklist's page is slice 2 (its ticks, the save bar, shots 05); its data and saves are the Worker's.
  const editUrl = `${BASE}${editPath}`;
  const editHeaders = (await fetch(editUrl)).headers;
  assert.equal(editHeaders.get('referrer-policy'), 'no-referrer', 'the private page sends no referrer');
  assert.equal(editHeaders.get('cache-control'), 'no-store');
  assert.match(editHeaders.get('x-robots-tag') ?? '', /noindex/);
  const editApi = `${BASE}/api/craft/e/${GUILD}/${editPath.split('/').pop()}`;
  const view = await (await fetch(editApi)).json();
  assert.ok(view.character.recipes.includes(17635), 'what’s logged is ticked');
  assert.ok(!view.character.recipes.includes(22902), 'what needs more skill isn’t');
  const save = await (await fetch(editApi, { method: 'POST', body: JSON.stringify({ add: [2389], remove: [17571] }) })).json();
  assert.deepEqual([save.added, save.removed], [['Red Linen Robe'], ['Elixir of the Mongoose']], 'a save logs and takes off');
  const saved = await (await fetch(editApi)).json();
  assert.ok(saved.character.recipes.includes(2389) && !saved.character.recipes.includes(17571), 'the save is kept');
  const wrongToken = `${BASE}/api/craft/e/${GUILD}/${'a'.repeat(24)}`;
  assert.equal((await fetch(wrongToken)).status, 404, 'a wrong or expired link shows nothing');
  assert.equal((await fetch(wrongToken, { method: 'POST', body: '{"add":[1]}' })).status, 404, 'and saves nothing');
  assert.equal((await fetch(`${BASE}/api/craft/e/${'1'.repeat(18)}/${editPath.split('/').pop()}`)).status, 404, 'a link from one server does nothing in another');
  // An expired link's 404 is expected here, so this page isn't watched for console errors.
  const expired = await phone.newPage();
  await expired.goto(`${BASE}/craft/edit/${GUILD}/${'a'.repeat(24)}`);
  await expired.waitForSelector('h1.title:text("This link has expired")');
  await shot(expired, 'craft-06-edit-expired-phone', false);

  // Asking for something: the people who can make it are pinged, and nobody else.
  r = await run('brakka', 'want', null, { recipe: '17635', note: 'I have the mats' });
  assert.ok(!r.ephemeral, '/want is said in the channel');
  assert.match(r.text, new RegExp(`^<@${people.brakka.id}> is looking for \\[\\*\\*Flask of the Titans\\*\\*\\]\\(<https://www\\.wowhead\\.com/forever/spell=17635>\\)`));
  assert.match(r.text, /“I have the mats”/);
  assert.ok(r.text.includes(`<@${people.faye.id}> can make it (Ysolde).`), 'Thalia has the skill but hasn’t logged it');
  assert.deepEqual(r.data.allowed_mentions, { parse: [], users: [people.faye.id] }, 'only the crafters are pinged');
  assert.match(r.text, /Takes: [^\n]*Gromsblood/, 'with what it takes');
  const [claim, cancel] = r.data.components[0].components.map((c) => c.custom_id);
  assert.match(claim, /^craft:req:\d+:claim$/);
  assert.match(cancel, /^craft:req:\d+:cancel$/);
  let b = await press('faye', claim);
  assert.ok(b.updated, 'taking a request on rewrites the post');
  assert.match(b.text, new RegExp(`<@${people.faye.id}> is making it`));
  assert.deepEqual(b.data.allowed_mentions, { parse: [] }, 'rewrites ping nobody');
  const [done, noteButton, unclaim] = b.buttons;
  b = await press('faye', noteButton);
  assert.equal(b.data.custom_id, `craft:reqnote:${claim.split(':')[2]}`, 'the crafter’s note opens a pop-up');
  r = await submitModal('brakka', b.data.custom_id, 'cheap');
  assert.match(r.text, /Only Faye can add a note/);
  r = await submitModal('faye', b.data.custom_id, 'Free for guild');
  assert.ok(r.updated);
  assert.match(r.text, /\n> Faye: Free for guild$/, 'the note shows under who’s making it');
  b = await press('officer', claim);
  assert.ok(!b.updated);
  assert.match(b.text, /Faye is already making it/);
  b = await press('brakka', unclaim);
  assert.match(b.text, /Only Faye can let this one go/);
  b = await press('faye', done);
  assert.ok(b.updated);
  assert.match(b.text, new RegExp(`Made by <@${people.faye.id}>`));
  assert.deepEqual(b.buttons, [], 'a finished request has no buttons');
  const ping = await discord.waitFor((c) => c.method === 'POST' && c.path === '/webhooks/app-1/' + c.path.split('/').pop() && c.body?.content?.includes('is ready'), 'the asker pinged');
  assert.match(ping.body.content, new RegExp(`^<@${people.brakka.id}> your \\*\\*Flask of the Titans\\*\\* is ready, from <@${people.faye.id}>`));
  assert.deepEqual(ping.body.allowed_mentions, { parse: [], users: [people.brakka.id] });
  b = await press('faye', done);
  assert.match(b.text, /already done/);

  r = await run('faye', 'want', null, { recipe: '17635' });
  assert.match(r.text, /Only your own characters can make it/);

  // Bounties: officers only, and only for what nobody can make yet.
  r = await run('brakka', 'bounty', 'add', { recipe: MOONCLOTH_ROBE, reward: '50g' });
  assert.match(r.text, /needs Manage Server/);
  r = await run('officer', 'bounty', 'add', { recipe: MOONCLOTH });
  assert.match(r.text, /Thalia can already make Mooncloth/);
  r = await run('officer', 'bounty', 'add', { recipe: MOONCLOTH_ROBE, reward: '50g' });
  assert.match(r.text, /Bounty up for Mooncloth Robe \(50g\)/);
  r = await run('brakka', 'bounty', 'list');
  assert.match(r.text, /\*\*Wanted\*\*\n- Mooncloth Robe · 50g/);

  // Links and batches: a Wowhead link to the item made, or to the spell, finds the recipe.
  r = await run('brakka', 'whocan', null, { recipe: 'https://www.wowhead.com/forever/item=14342/mooncloth' });
  assert.ok(r.text.startsWith('[**Mooncloth**]'), 'an item link finds the recipe that makes it');
  const linked = await suggest('brakka', 'whocan', null, { recipe: 'https://www.wowhead.com/forever/spell=17635' }, 'recipe');
  assert.deepEqual(linked.map((c) => c.value), ['17635']);
  r = await run('brakka', 'want', null, { recipe: MOONCLOTH, quantity: 3 });
  assert.match(r.text, /looking for 3 × \[\*\*Mooncloth\*\*\]/);
  assert.match(r.text, /Takes: 6 Felcloth \(3 crafts\)/, 'what a batch takes');

  // Levelling: what still gives points, with what someone's asked for first.
  r = await run('faye', 'level', null, { profession: 'tailoring', character: 'Thalia' });
  assert.match(r.text, /^\*\*Thalia\*\* · Tailoring 255/);
  assert.match(r.text, /Skill-ups someone’s asked for[^\n]*\n- \*\*Mooncloth\*\* · orange/, 'an open request that’s also a skill-up comes first');
  assert.doesNotMatch(r.text, /Orange \(always\): Mooncloth/, 'and isn’t listed twice');
  r = await run('brakka', 'alt');
  assert.ok(!r.ephemeral);
  assert.match(r.text, /^\*\*Professions the guild is short of\*\*/);
  assert.match(r.text, /- Blacksmithing: nobody/);

  // Raid prep, counting heads from a hub: its name, its people, and one night's sign-ups.
  const hubLink = `${BASE}/e/${hub.id}`;
  r = await run('officer', 'raid', null, { raid: 'bwl', hub: hubLink });
  assert.ok(!r.ephemeral, 'raid prep is posted for everyone');
  assert.match(r.text, /^\*\*Blackwing Lair prep\*\* · 14 signed up on “Thursday BWL”/, 'the headcount comes from the hub, by its name');
  assert.match(r.text, /- \*\*Flask of the Titans\*\* × 2 · Ysolde can make it\n {2}Takes [^\n]*Gromsblood/, 'one in ten, rounded up, with who and what it takes');
  assert.match(r.text, /- \*\*Elixir of the Mongoose\*\* × 7 · \*\*nobody can make it yet\*\*/);
  assert.match(r.text, /Resistance gear nobody can make yet: Enchant Cloak - Greater Fire Resistance \(Enchanting 300\)/);
  const ask = r.data.components[0].components.find((c) => c.custom_id === 'craft:prep:17635:2');
  assert.ok(ask, 'a button to ask for what someone can make');
  b = await press('brakka', ask.custom_id);
  assert.ok(!b.updated, 'pressing it posts a new request');
  assert.match(b.text, /looking for 2 × \[\*\*Flask of the Titans\*\*\][^\n]*: “for the raid”/);
  assert.match(b.buttons[0], /^craft:req:\d+:claim$/);
  r = await run('officer', 'raid', null, { raid: 'bwl', hub: `${hubLink}?raid=${POLL_RAID}&night=${tomorrow}` });
  assert.match(r.text, /^\*\*Blackwing Lair prep\*\* · 3 signed up on “Thursday BWL”/, 'a link to a night, like the ones muster’s own cards carry, counts who is in that night');
  r = await run('officer', 'raid', null, { raid: 'bwl', hub: `${hubLink}?raid=${POLL_RAID}&night=${days[2]}` });
  assert.match(r.text, /^\*\*Blackwing Lair prep\*\* · 14 signed up/, 'a night nobody is in yet counts the hub’s people');
  r = await run('officer', 'raid', null, { raid: 'mc', raiders: 25 });
  assert.match(r.text, /^\*\*Molten Core prep\*\* · 25 raiders/);
  r = await run('officer', 'raid', null, { raid: 'mc', hub: 'not a link' });
  assert.match(r.text, /doesn’t look like a hub link/);
  r = await run('officer', 'raid', null, { raid: 'mc', hub: `${BASE}/e/zzzz9999` });
  assert.match(r.text, /muster doesn’t have that hub/);
  // With neither, the hub connected to the channel.
  const code = (await api('POST', `/api/polls/${hub.id}/bot/code`, { layout: 'cards' }, { 'x-admin-token': hub.admin })).code;
  const connected = await post({ ...interaction('officer', 2, 'muster', [{ type: 1, name: 'connect', options: [{ type: 3, name: 'code', value: code }] }], HUB_CHANNEL), guild_id: HUB_GUILD });
  assert.match((await connected.json()).data.content, /^Connected: raid posts for \*\*Thursday BWL\*\*/);
  r = await run('officer', 'raid', null, { raid: 'bwl' }, { channel: HUB_CHANNEL, guild: HUB_GUILD });
  assert.match(r.text, /^\*\*Blackwing Lair prep\*\* · 14 signed up on “Thursday BWL”/, 'the connected hub is used when neither is given');
  await api('DELETE', `/api/polls/${hub.id}/bot`, undefined, { 'x-admin-token': hub.admin });
  assert.deepEqual(r.data.allowed_mentions.users, [], 'nobody pings themselves');

  // A reply that would pass Discord's 2,000 characters ends at a whole line instead.
  for (const name of ['Aela', 'Brinn', 'Cass', 'Dov', 'Eir', 'Fen', 'Gale', 'Hest', 'Ivo', 'Jun', 'Kell', 'Lio', 'Mara']) {
    await run('faye', 'prof', 'set', { character: name, profession: 'cooking', skill: 300 });
    for (const recipe of await suggest('faye', 'recipe', 'add', { character: name, recipe: 'a' }, 'recipe')) {
      await run('faye', 'recipe', 'add', { character: name, recipe: recipe.value });
    }
  }
  r = await run('faye', 'mine');
  assert.ok(r.text.length <= 2000 && r.text.endsWith('\n…'), `long replies are cut (${r.text.length})`);

  // Handing a character over: only its owner or an officer can, and everything logged goes with it.
  r = await give('faye', 'Brakka', 'faye');
  assert.match(r.text, /belongs to Brakka’s player/, 'nobody takes someone else’s character');
  r = await give('brakka', 'Brakka', 'brakka');
  assert.match(r.text, /already yours/);
  r = await give('brakka', 'Brakka', 'stranger', { member: false });
  assert.match(r.text, /Pick someone in this server/);
  r = await give('brakka', 'Brakka', 'faye', { bot: true });
  assert.match(r.text, /not bots/);
  const before = (await run('brakka', 'mine')).text;
  r = await give('brakka', 'Brakka', 'faye');
  assert.equal(r.text, `Brakka now belongs to <@${people.faye.id}>, with everything logged for them.`);
  assert.deepEqual(r.data.allowed_mentions.users, [], 'handing over doesn’t ping');
  assert.doesNotMatch((await run('brakka', 'mine')).text, /\*\*Brakka\*\*/, 'it leaves the old owner’s list');
  assert.ok((await run('faye', 'mine')).text.includes(before.match(/\*\*Brakka\*\*[^\n]*(\n  Logged[^\n]*)?/)[0]), 'it arrives with its skills and recipes');
  r = await run('brakka', 'prof', 'set', { character: 'Brakka', profession: 'skinning', skill: 150 });
  assert.match(r.text, /belongs to Faye/, 'the old owner can’t change it any more');
  r = await run('brakka', 'prof', 'drop', { profession: 'skinning' });
  assert.match(r.text, /^Morwen /, 'nor is it their default character: their other one is');
  assert.ok((await suggest('faye', 'prof', 'drop', { character: 'Bra' }, 'character')).some((c) => c.value === 'Brakka' && c.name === 'Brakka'));
  r = await give('officer', 'Brakka', 'brakka');
  assert.match(r.text, /Brakka now belongs to <@100000000000000002>/, 'an officer can hand it back');

  // Tidying up: dropping a profession takes its logged recipes; forgetting takes the character.
  r = await run('faye', 'prof', 'drop', { character: 'Thalia', profession: 'tailoring' });
  assert.match(r.text, /Dropped Tailoring and 1 logged recipe from Thalia/);
  r = await run('faye', 'prof', 'forget', { character: 'Brakka' });
  assert.match(r.text, /belongs to Brakka’s player/);
  r = await run('brakka', 'prof', 'forget', { character: 'Brakka' });
  assert.match(r.text, /Forgot Brakka/);
  r = await run('faye', 'whocan', null, { recipe: MOONCLOTH });
  assert.match(r.text, /Nobody’s logged this one yet/);

  // Moving a server in from anvil (docs/crafting-migration.md): the admin routes behind CRAFT_MIGRATE_KEY, and
  // scripts/crafting/migrate.mjs run against a stand-in for anvil. Fictional names throughout.
  {
    const started = Date.now();
    const MOVED = '900000000000000099';
    const OTHER = '900000000000000098'; // a second, empty server, for the dumps that must be refused
    const MOVED_CHANNEL = '700000000000000009';
    const SMITH = '100000000000000031';
    const MOSS = '100000000000000032';
    const KEY = MIGRATE_KEY;
    const ANVIL_KEY = '5eed1e55'.repeat(4);
    const PAGE_KEY = 'mosshollow23';
    const admin = (path, { key = KEY, body, method = 'POST', base = servers[0].base } = {}) =>
      fetch(`${base}/api/craft/admin/${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      });
    const now = Date.now();
    const dumpFor = (server, change = (d) => d) =>
      JSON.stringify(
        change({
          version: 1,
          server,
          exportedAt: now,
          retired: true,
          tables: {
            characters: [
              { key: 'sylra', name: 'Sylra', owner: MOSS, owner_name: 'Moss Keeper', updated: now },
              { key: 'orrin', name: 'Orrin', owner: SMITH, owner_name: 'Smith', updated: now },
            ],
            skills: [
              { character: 'sylra', profession: 'tailoring', skill: 250 },
              { character: 'sylra', profession: 'cooking', skill: 150 },
              { character: 'orrin', profession: 'leatherworking', skill: 260 },
            ],
            recipes: [{ character: 'sylra', recipe: 18560 }],
            last_used: [{ owner: MOSS, character: 'sylra' }],
            requests: [7, 12, 9].map((id, n) => ({
              id,
              recipe: 18560,
              asker: SMITH,
              asker_name: 'Smith',
              body: `<@${SMITH}> is looking for Mooncloth.`,
              claimer: n === 1 ? MOSS : null,
              claimer_name: n === 1 ? 'Moss Keeper' : null,
              status: ['open', 'claimed', 'done'][n],
              created: now - 1000 * (n + 1),
              updated: now,
              quantity: n + 1,
              crafter_note: n === 1 ? 'free for the guild' : null,
            })),
            cooldowns: [{ character: 'sylra', cooldown: 'recipe-18560', ends: now + 2 * 86_400_000, notified: 0 }],
            people: [{ owner: SMITH, reminders: 0, nudged: 0 }],
            events: [
              { id: 3, at: now, kind: 'recipe', character: 'Sylra', owner: MOSS, recipe: 18560, profession: 'tailoring', before: null, after: null },
              { id: 5, at: now, kind: 'skill', character: 'Sylra', owner: MOSS, recipe: null, profession: 'tailoring', before: 200, after: 250 },
            ],
            outbox: [{ id: 2, content: 'A waiting announcement.' }],
            bounties: [{ recipe: 17635, reward: '50g', set_by: 'Officer', created: now, finder: null, found_at: null }],
          },
          settings: {
            pageKey: PAGE_KEY,
            title: 'Moss Hollow Crafters',
            boardChannel: MOVED_CHANNEL,
            boardMessage: '800000000000000555',
            boardDirty: '3',
            nudgeCheck: String(now),
            digestAt: String(now + 7 * 86_400_000),
            boardSince: String(now - 86_400_000),
            guildId: server,
            origin: 'https://anvil.fayelore.com',
            retired: '1',
            mystery: 'x',
          },
        }),
      );
    const COUNTS = { characters: 2, skills: 3, recipes: 1, last_used: 1, requests: 3, cooldowns: 1, people: 1, events: 2, outbox: 1, bounties: 1 };
    const roster = async (server, key = PAGE_KEY) => fetch(`${servers[0].base}/api/craft/g/${server}/${key}`);

    // The gate: 404 with no header, a wrong key, or no key set on the Worker at all, whatever the path or method,
    // and nothing is written by a request it turned away.
    for (const [path, options] of [
      ['import/' + MOVED, { body: dumpFor(MOVED), key: null }],
      ['import/' + MOVED, { body: dumpFor(MOVED), key: 'not-the-key' }],
      ['import/' + MOVED, { body: dumpFor(MOVED), key: KEY.slice(0, -1) }],
      ['clear/' + MOVED, { key: null }],
      ['clear/' + MOVED, { key: KEY + '0' }],
      ['anything/else', { key: 'not-the-key', method: 'GET' }],
      ['import/' + MOVED, { body: dumpFor(MOVED), base: servers[1].base }], // that Worker has no key set
    ]) {
      const refused = await admin(path, options);
      assert.equal(refused.status, 404, `${path} with ${options.key === null ? 'no key' : 'another key'} is not found`);
      assert.doesNotMatch(await refused.text(), new RegExp(`${KEY}|${PAGE_KEY}|Moss`), 'and says nothing about why');
    }
    assert.equal((await admin('import/' + MOVED, { method: 'GET' })).status, 405, 'with the key, a GET is the wrong method');

    // Dumps that are refused, whole: an unknown column and an unknown table (before anything is written), and a
    // duplicate row in the last table, which only the write finds and which must leave nothing of the rest.
    let bad = await admin('import/' + OTHER, { body: dumpFor(OTHER, (d) => (d.tables.skills[1].extra = 1, d)) });
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /^skills row 2: there is no "extra" here\.$/, 'names the table and row, not what was in it');
    bad = await admin('import/' + OTHER, { body: dumpFor(OTHER, (d) => ((d.tables.edit_links = []), d)) });
    assert.match((await bad.json()).error, /there is no "edit_links" here/, 'edit_links is never part of a dump');
    bad = await admin('import/' + OTHER, { body: dumpFor(OTHER, (d) => ((d.tables.recipes[0].recipe = 1.5), d)) });
    assert.match((await bad.json()).error, /recipes row 1: recipe must be a whole number/);
    bad = await admin('import/' + OTHER, { body: dumpFor(MOVED) });
    assert.match((await bad.json()).error, /different server/, 'a dump for another server');
    bad = await admin('import/' + OTHER, { body: 'x'.repeat(1_048_577) });
    assert.equal(bad.status, 413, 'a dump over 1 MB is refused');
    bad = await admin('import/' + OTHER, { body: dumpFor(OTHER, (d) => (d.tables.bounties.push({ ...d.tables.bounties[0] }), d)) });
    assert.equal(bad.status, 422);
    assert.match((await bad.json()).error, /^bounties has rows that clash with one another, so nothing was imported\.$/);

    // The script, against a stand-in for anvil's export route: refuses a server that isn't retired, and moves one that is.
    let retired = false;
    const anvil = createServer((req, res) => {
      const authorised = req.headers.authorization === `Bearer ${ANVIL_KEY}`;
      const guilds = authorised && req.url === '/api/admin/guilds';
      const ok = authorised && req.url === `/api/admin/export/${OTHER}`;
      res.writeHead(ok || guilds ? 200 : 404, { 'content-type': 'application/json' });
      res.end(guilds ? JSON.stringify({ guilds: [{ id: OTHER, name: 'Lava Test Hall' }] }) : ok ? dumpFor(OTHER, (d) => ((d.retired = retired), d)) : '{"error":"Not found."}');
    });
    await new Promise((resolve) => anvil.listen(0, '127.0.0.1', resolve));
    const migrate = (args, env = {}) =>
      new Promise((resolve) =>
        execFile(
          process.execPath,
          [new URL('../scripts/crafting/migrate.mjs', import.meta.url).pathname, ...args],
          {
            env: { ...process.env, ANVIL_ORIGIN: `http://127.0.0.1:${anvil.address().port}`, ANVIL_MIGRATE_KEY: ANVIL_KEY, MUSTER_MIGRATE_KEY: KEY, ...env },
          },
          (error, stdout, stderr) => resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr }),
        ),
      );
    const SHOWN = new RegExp(`Sylra|Moss|Smith|Officer|${PAGE_KEY}|${KEY}|${ANVIL_KEY}|50g|free for the guild`);
    let m = await migrate(['move', MOVED, '--to', servers[0].base]);
    assert.notEqual(m.code, 0, 'move refuses a server id anvil’s bot isn’t in (a typo)');
    assert.match(m.stderr, new RegExp(`${OTHER}\\tLava Test Hall`), 'and prints the servers it is in, with their ids');
    m = await migrate(['move', OTHER, '--to', servers[0].base]);
    assert.notEqual(m.code, 0, 'move refuses a server anvil has not retired');
    assert.match(m.stderr, /hasn’t retired/);
    retired = true;
    m = await migrate(['move', OTHER, '--to', servers[0].base], { MUSTER_MIGRATE_KEY: 'not-the-key' });
    assert.notEqual(m.code, 0, 'a wrong key is a failure');
    assert.match(m.stderr, /404/);
    m = await migrate(['move', OTHER, '--to', servers[0].base]);
    assert.equal(m.code, 0, `move: ${m.stderr}`);
    for (const [table, n] of Object.entries(COUNTS)) {
      assert.match(m.stdout, new RegExp(`^ {2}${table} +${n} +${n}$`, 'm'), `${table}: ${n} exported, ${n} imported, side by side`);
    }
    assert.match(m.stdout, /^ {2}open requests +2 +2$/m);
    assert.match(m.stdout, /^settings copied: .*pageKey/m);
    assert.match(m.stdout, /^settings skipped: boardDirty, boardMessage, guildId, mystery, nudgeCheck, origin, retired$/m, 'what was not copied is named, never shown');
    assert.match(m.stdout, /^board: up$/m);
    assert.match(m.stdout, /^dump: \d+ bytes/m);
    assert.doesNotMatch(m.stdout + m.stderr, SHOWN, 'no row, id or key is printed');

    // What arrived: the page at the dump's key, the board from muster's bot, and an id above the imported ones.
    const page = await (await roster(OTHER)).json();
    assert.equal(page.guildName, 'Moss Hollow Crafters');
    assert.deepEqual(page.characters.map((c) => [c.name, c.recipes.length]), [['Orrin', 0], ['Sylra', 1]]);
    assert.equal((await roster(OTHER, 'wrongkey1234')).status, 404);
    const shell = await fetch(`${servers[0].base}/craft/${OTHER}/${PAGE_KEY}`);
    assert.match(await shell.text(), /<title>Moss Hollow Crafters · muster<\/title>/, 'the page opens at the key anvil had');
    const posted = await discord.waitFor((c) => c.method === 'POST' && c.path === `/channels/${MOVED_CHANNEL}/messages` && c.body?.embeds, 'the board posted from muster’s bot');
    assert.deepEqual(posted.body.allowed_mentions, { parse: [] }, 'with allowed_mentions, as setBoard sends it');
    assert.match(JSON.stringify(posted.body.embeds), /Moss Hollow Crafters/);
    // What the server holds, read without writing: the import's counts again (the alarm may since have posted `outbox`
    // and dropped old `events`, so those two aren't compared), the board up, and a 404 without the key.
    const held = await (await admin('status/' + OTHER, { method: 'GET' })).json();
    for (const table of ['characters', 'skills', 'recipes', 'last_used', 'requests', 'cooldowns', 'people', 'bounties']) {
      assert.equal(held.counts[table], COUNTS[table], `status: ${table}`);
    }
    assert.deepEqual(held.board, { channel: true, message: true });
    assert.equal((await admin('status/' + OTHER, { method: 'GET', key: null })).status, 404, 'status without the key is not found');
    r = await run('faye', 'want', null, { recipe: MOONCLOTH }, { guild: OTHER });
    const [claim] = r.data.components[0].components.map((c) => c.custom_id);
    assert.ok(Number(claim.split(':')[2]) > 12, `a new request takes an id above the imported ones (${claim})`);

    // A second import is refused and changes nothing. Its rows share no key with the first's, so without the check
    // for a server that holds anything they would all be written beside the first's.
    const apart = (d) => {
      d.settings.title = 'Another Name';
      d.settings.pageKey = 'tarnhollow23';
      d.tables.characters = [{ key: 'tarn', name: 'Tarn', owner: SMITH, owner_name: 'Smith', updated: now }];
      d.tables.skills = [{ character: 'tarn', profession: 'cooking', skill: 100 }];
      d.tables.recipes = [{ character: 'tarn', recipe: 18561 }];
      d.tables.last_used = [];
      d.tables.requests[0].id = 100;
      d.tables.requests = [d.tables.requests[0]];
      d.tables.cooldowns = [{ character: 'tarn', cooldown: 'recipe-18561', ends: now + 86_400_000, notified: 0 }];
      d.tables.people = [];
      d.tables.events = [{ ...d.tables.events[0], id: 100 }];
      d.tables.outbox = [{ id: 100, content: 'Another announcement.' }];
      d.tables.bounties = [{ ...d.tables.bounties[0], recipe: 17636 }];
      return d;
    };
    let again = await admin('import/' + OTHER, { body: dumpFor(OTHER, apart) });
    assert.equal(again.status, 409);
    assert.match((await again.json()).error, /already has crafting data/);
    const kept = await (await roster(OTHER)).json();
    assert.equal(kept.guildName, 'Moss Hollow Crafters', 'the first title stands');
    assert.equal(kept.characters.length, 2, 'and both characters');
    assert.equal((await (await admin('status/' + OTHER, { method: 'GET' })).json()).counts.skills, COUNTS.skills, 'and nothing of the second was written beside them');

    // The refusals above left nothing behind: that server was empty when the move began, which the import's own
    // emptiness check had to find. The same goes for the other server, taking a good dump now with every count right.
    const fresh = await admin('import/' + MOVED, { body: dumpFor(MOVED) });
    assert.equal(fresh.status, 200);
    const answer = await fresh.json();
    assert.deepEqual(answer.counts, COUNTS);
    assert.deepEqual(answer.board, { requested: false, up: false }, 'no board unless asked for');
    // Asked for with a channel muster can't post in, the import stands and says why.
    const locked = await admin('clear/' + MOVED);
    assert.deepEqual(await locked.json(), { server: MOVED, cleared: true, board: { existed: false } }, 'no board message was up there');
    const lockedImport = await admin('import/' + MOVED + '?board=1', { body: dumpFor(MOVED, (d) => ((d.settings.boardChannel = LOCKED), d)) });
    const lockedAnswer = await lockedImport.json();
    assert.equal(lockedImport.status, 200, 'the import stands');
    assert.deepEqual(lockedAnswer.counts, COUNTS);
    assert.equal(lockedAnswer.board.up, false);
    assert.match(lockedAnswer.board.reason, /I can’t post here/);

    // Clear: both servers are empty and the objects still work on their next request, and take another import.
    for (const server of [MOVED, OTHER]) {
      const cleared = await (await admin('clear/' + server)).json();
      // The imported board's message comes down with the rest (the undo must not leave it in the channel).
      assert.deepEqual(cleared, { server, cleared: true, board: server === OTHER ? { existed: true, down: true } : { existed: false } });
      assert.equal((await roster(server)).status, 404, 'the page is gone');
    }
    await discord.waitFor((c) => c.method === 'DELETE' && c.path.startsWith(`/channels/${MOVED_CHANNEL}/messages/`), 'the board’s message taken down by the clear');
    r = await run('faye', 'mine', null, {}, { guild: OTHER });
    assert.match(r.text, /^Nothing logged yet\./, 'a cleared server answers commands');
    const rebuilt = await admin('import/' + OTHER, { body: dumpFor(OTHER) });
    assert.deepEqual((await rebuilt.json()).counts, COUNTS, 'and takes an import');
    await admin('clear/' + OTHER);
    anvil.close();
    assert.ok(!servers[0].log.join('\n').includes(KEY), 'the key is in no log line');
    console.log(`the move section took ${((Date.now() - started) / 1000).toFixed(1)} seconds`);
  }

  // Time passing, on a second wrangler dev where a day is 86 ms: a cooldown coming ready, a month-old
  // entry, and a board's requests and cooldowns.
  if (discord) {
    BASE = servers[1].base; // the second Worker, started with the first: a day is 86 ms there
    const from = discord.calls.length;
    const since = (match) => discord.calls.slice(from).filter(match);
    await run('faye', 'prof', 'set', { character: 'Thalia', profession: 'tailoring', skill: 250 });
    await run('faye', 'recipe', 'add', { character: 'Thalia', recipe: MOONCLOTH });
    await run('brakka', 'prof', 'set', { character: 'Brakka', profession: 'leatherworking', skill: 260 });
    r = await run('brakka', 'mine', null, { reminders: false });
    assert.match(r.text, /No more reminders/);
    r = await run('officer', 'board');
    assert.match(r.text, /board is up/);
    // A first for the guild, with a bounty on it, and a request filled: all for Sunday's digest.
    await run('officer', 'bounty', 'add', { recipe: '17635', reward: '50g' });
    await run('faye', 'prof', 'set', { character: 'Thalia', profession: 'alchemy', skill: 300 });
    await run('faye', 'recipe', 'add', { character: 'Thalia', recipe: '17635' });
    const first = await discord.waitFor(
      (c) => discord.calls.indexOf(c) >= from && c.method === 'POST' && /just learned/.test(c.body?.content ?? ''),
      'a first announced',
    );
    assert.match(first.body.content, /^🎉 Thalia just learned \*\*Flask of the Titans\*\*: a first for the guild! Alchemy is now \d+% covered\.$/);
    assert.equal(first.path, `/channels/${CHANNEL}/messages`, 'in the board’s channel');
    assert.ok(first.body.nonce && first.body.enforce_nonce, 'with a nonce, so one whose answer is lost isn’t posted twice');
    assert.deepEqual(first.body.allowed_mentions, { parse: [] });
    await discord.waitFor((c) => discord.calls.indexOf(c) >= from && /🎯 Bounty found: Thalia brought in \*\*Flask of the Titans\*\* \(50g\)/.test(c.body?.content ?? ''), 'the bounty called out');
    r = await run('brakka', 'want', null, { recipe: '17635' });
    const [claimIt] = r.data.components[0].components.map((c) => c.custom_id);
    const taken = await press('faye', claimIt);
    await press('faye', taken.buttons[0]);
    const digest = await discord.waitFor(
      (c) => discord.calls.indexOf(c) >= from && /This week in the guild’s workshop/.test(c.body?.content ?? ''),
      'the weekly digest',
    );
    assert.match(digest.body.content, /Skill-ups: [^\n]*Thalia · Alchemy \+300/);
    assert.match(digest.body.content, /firsts for the guild \([^)]*Flask of the Titans/);
    assert.match(digest.body.content, /🏆 Crafter of the week: \*\*Faye\*\*, with 1 filled/);
    r = await run('brakka', 'cooldown', 'used', { cooldown: 'salt-shaker' });
    assert.match(r.text, /Brakka’s Salt Shaker is ready again/, 'any leatherworker at 250 can have the Salt Shaker');
    // Handed over while the cooldown runs: the message goes to whoever owns Brakka when it comes ready.
    await give('brakka', 'Brakka', 'faye');
    r = await run('faye', 'cooldown', 'used', { cooldown: 'recipe-18560' });
    assert.match(r.text, /Mooncloth is ready again/, 'the cooldown is started for the character Faye last used');
    await run('brakka', 'want', null, { recipe: MOONCLOTH });

    const ready = await discord.waitFor(
      (c) => discord.calls.indexOf(c) >= from && c.path === `/channels/dm-${people.faye.id}/messages` && /Mooncloth is ready again/.test(c.body.content),
      'a message when the cooldown is ready',
    );
    assert.match(ready.body.content, /^Thalia’s Mooncloth is ready again/);
    const nudge = await discord.waitFor(
      (c) => discord.calls.indexOf(c) >= from && c.path === `/channels/dm-${people.faye.id}/messages` && /haven’t changed/.test(c.body.content),
      'a reminder about a month-old entry',
    );
    await discord.waitFor(
      (c) => discord.calls.indexOf(c) >= from && c.path === `/channels/dm-${people.faye.id}/messages` && /Brakka’s Salt Shaker is ready again/.test(c.body.content),
      'the Salt Shaker message, to Brakka’s new owner',
    );
    assert.equal(since((c) => c.path === `/channels/dm-${people.brakka.id}/messages` && /Salt Shaker/.test(c.body.content)).length, 0, 'not to the old owner');
    assert.match(nudge.body.content, /- \*\*Thalia\*\*: Tailoring 250/);
    assert.match(nudge.body.content, /`\/craft mine reminders:False` stops these/);
    await quiet();
    assert.equal(
      since((c) => c.path === `/channels/dm-${people.brakka.id}/messages` && /haven’t changed/.test(c.body.content)).length,
      0,
      'someone who turned reminders off gets none',
    );
    assert.equal(since((c) => /Mooncloth is ready again/.test(c.body?.content ?? '')).length, 1, 'a cooldown is announced once');
    const board = since((c) => c.method === 'PATCH' && c.path.startsWith(`/channels/${CHANNEL}/`)).pop();
    const fields = board.body.embeds[0].fields;
    assert.match(fields.find((f) => f.name.startsWith('Requests')).value, /Mooncloth for Brakka’s player \(<@100000000000000002>\) · open/);
    assert.match(fields.find((f) => f.name === 'Cooldowns').value, /Thalia · Mooncloth · \*\*ready\*\*/);

    // More due than one run can send: sixty people's month-old entries while Discord can't be reached. Every run
    // takes only what its 50 calls allow, none is marked done before Discord answers, and once Discord is back
    // each person is messaged once, over more than one run. While it is down the runs are spaced out, longer each
    // time: a run that both failed and ran out of room must not run again at once.
    const MANY = '900000000000000077';
    const owners = Array.from({ length: 60 }, (_, n) => ({ id: `1000000000001${String(n).padStart(2, '0')}`, name: `Owner ${n}`, permissions: '0' }));
    const crafterName = (n) => `Cx${String.fromCharCode(97 + (n % 26))}${String.fromCharCode(97 + Math.floor(n / 26))}`;
    discord.down = true;
    for (const [n, o] of owners.entries()) {
      people[`owner${n}`] = o;
      await run(`owner${n}`, 'prof', 'set', { character: crafterName(n), profession: 'cooking', skill: 100 }, { guild: MANY });
    }
    const tried = (o) => discord.calls.filter((c) => c.path === '/users/@me/channels' && c.body.recipient_id === o.id && c.status === 503);
    await waitUntil(() => owners.filter((o) => tried(o).length > 0).length >= 40, 'a run filled with failures while Discord was down');
    const downFrom = discord.calls.length;
    await sleep(8 * BOARD_DELAY);
    const theirs = new Set(owners.map((o) => o.id));
    const downRuns = new Set(discord.calls.slice(downFrom).filter((c) => c.status === 503 && theirs.has(c.body?.recipient_id)).map((c) => c.run));
    assert.ok(downRuns.size <= 4, `runs wait longer each time while Discord is down (${downRuns.size} in eight delays)`);
    const mark = discord.calls.length;
    discord.down = false;
    const messaged = (o) => discord.calls.filter((c) => c.path === `/channels/dm-${o.id}/messages` && /haven’t changed/.test(c.body?.content ?? ''));
    await waitUntil(() => owners.every((o) => messaged(o).length > 0), 'every owner messaged once Discord was back');
    await quiet(); // nothing is sent twice after that
    for (const o of owners) assert.equal(messaged(o).length, 1, `${o.name} was messaged once`);
    const runs = new Map();
    for (const c of discord.calls.slice(mark)) if (c.run && /recipient_id|dm-/.test(`${c.path}${JSON.stringify(c.body ?? '')}`)) runs.set(c.run, (runs.get(c.run) ?? 0) + 1);
    assert.ok(runs.size >= 2, `it took more than one run (${runs.size})`);
    console.log(`the sixty messages took ${runs.size} runs, ${[...runs.values()].join(' and ')} calls each (the free plan allows 50)`);
    for (const [run, n] of runs) assert.ok(n <= 50, `run ${run} made ${n} calls: the free plan stops an invocation at 50`);
  }

  // The checklist page, last because its save changes what the raid prep above counts: Elixir of the Mongoose is off
  // and Red Linen Robe on, as the API's save left them. The link is the first Worker's, whichever one BASE names now.
  const editPage = await phone.newPage();
  watch(editPage, 'edit');
  await editPage.goto(editUrl);
  await editPage.waitForSelector('h1.title:text("Ysolde’s recipes")');
  assert.ok(await editPage.locator('input[data-recipe="17635"]').isChecked(), 'what’s logged is ticked');
  assert.equal(await editPage.locator('input[data-recipe="22902"]').count(), 0, 'what needs more skill isn’t listed');
  assert.equal(await editPage.locator('input[data-recipe="3839"]').count(), 0, 'nor trainer recipes');
  // Essentials first, open, with a count; everything else behind "show the rest".
  assert.match(await editPage.locator('[data-essentials]').innerText(), /^Essentials: \d+ of \d+ ticked/);
  assert.ok(await editPage.locator('section[data-prof="alchemy"] > .craft-ticks input[data-recipe="17635"]').isVisible(), 'an essential is open');
  assert.equal(await editPage.locator('section[data-prof="tailoring"] details.craft-rest').getAttribute('open'), null, 'the rest starts closed');
  await shot(editPage, 'craft-05-edit-start-phone', false);
  const editDesk = await desk.newPage();
  await editDesk.goto(editUrl);
  await editDesk.waitForSelector('[data-essentials]');
  await shot(editDesk, 'craft-05-edit-start-desk', false); // its save bar is fixed to the window, so not a whole-page shot
  await editDesk.close();
  await editPage.locator('input[data-recipe="17571"]').check();
  await editPage.fill('.craft-search', 'linen robe');
  assert.notEqual(await editPage.locator('section[data-prof="tailoring"] details.craft-rest').getAttribute('open'), null, 'a filter opens the rest');
  await editPage.locator('input[data-recipe="2389"]').uncheck();
  assert.match(await editPage.locator('.craft-save').innerText(), /2 changes to save/);
  await shot(editPage, 'craft-05-edit-phone', false);
  // The save is held on its way, and a tick made meanwhile is still there when it lands; the keyboard keeps its place.
  let letGo;
  const held = new Promise((resolve) => (letGo = resolve));
  await editPage.route('**/api/craft/e/**', async (route) => {
    if (route.request().method() === 'POST') await held;
    await route.continue();
  });
  await editPage.focus('.craft-save button');
  await editPage.keyboard.press('Enter');
  await editPage.waitForSelector('.craft-save button:text("saving…")');
  assert.ok(await editPage.evaluate(() => document.activeElement?.matches('.craft-save button')), 'the keyboard is still on the save button while it saves');
  await editPage.locator('input[data-recipe="2389"]').check();
  letGo();
  await editPage.waitForSelector('.craft-save button:text-is("save")');
  await editPage.unroute('**/api/craft/e/**');
  assert.match(await editPage.locator('.craft-save').innerText(), /1 change to save/);
  assert.ok(await editPage.locator('input[data-recipe="2389"]').isChecked(), 'a tick made during the save survives it');
  await editPage.locator('input[data-recipe="2389"]').uncheck();
  assert.match(await editPage.locator('.craft-save').innerText(), /No changes/);
  await editPage.focus('.craft-save button');
  assert.ok(await editPage.evaluate(() => document.activeElement?.matches('.craft-save button')), 'the save button can hold focus with nothing to save');
  // A tick the keyboard reaches is scrolled clear of the save bar.
  await editPage.fill('.craft-search', '');
  await editPage.locator('section[data-prof="alchemy"] details.craft-rest summary').click();
  await editPage.evaluate(() => window.scrollTo(0, 0));
  await editPage.locator('section[data-prof="alchemy"] details.craft-rest input').first().focus();
  let under = -Infinity;
  for (let n = 0; n < 20; n++) {
    await editPage.keyboard.press('Tab');
    under = Math.max(under, await editPage.evaluate(() => document.activeElement.getBoundingClientRect().bottom - document.querySelector('.craft-save').getBoundingClientRect().top));
  }
  assert.ok(under <= 0, `no tick the keyboard reaches is under the save bar (${under}px)`);
  const kept = await (await fetch(editApi)).json();
  assert.ok(kept.character.recipes.includes(17571) && !kept.character.recipes.includes(2389), 'the page’s save is kept');
  const overflowEdit = await editPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflowEdit <= 0, `the checklist fits a phone (${overflowEdit}px)`);

  // Syncing from the game: the addon's text (addon/tests/professions.txt, which the addon's own test makes) pasted on the
  // checklist of a character whose stored skill is lower. It names Faye, not Ysolde, so the page asks first.
  assert.ok(kept.character.recipes.includes(18405), 'Runecloth Bag is logged by hand, and the game’s list lacks it');
  const refused = await fetch(editApi, { method: 'POST', body: JSON.stringify({ add: [2403], remove: [], skills: { tailoring: 300, herbalism: 100 } }) });
  assert.equal(refused.status, 403, 'a third primary profession is refused');
  assert.match((await refused.json()).error, /\/craft prof drop/);
  const afterRefusal = await (await fetch(editApi)).json();
  assert.deepEqual([afterRefusal.character.skills, afterRefusal.character.recipes.includes(2403)], [kept.character.skills, false], 'and nothing else of that save is kept');
  const fromGame = readFileSync(new URL('../addon/tests/professions.txt', import.meta.url), 'utf8').trim();
  await editPage.fill('.craft-paste', fromGame.slice(0, -8));
  assert.match(await editPage.locator('[data-paste-error]').innerText(), /cut short/, 'a text cut short is refused');
  await editPage.fill('.craft-paste', fromGame);
  assert.match(await editPage.locator('[data-paste-name]').innerText(), /from Faye, and this page is Ysolde’s/);
  await editPage.getByRole('button', { name: 'use it anyway' }).click();
  const told = await editPage.locator('[data-paste-notes]').innerText();
  assert.match(told, /Tailoring 250 → 275/);
  assert.match(told, /Fishing 225, new/);
  assert.ok(await editPage.locator('input[data-recipe="22902"]').isChecked(), 'a recipe above the stored skill has a row, ticked');
  assert.ok(!(await editPage.locator('input[data-recipe="18405"]').isChecked()), 'what the game lacks is unticked');
  await shot(editPage, 'craft-07-edit-paste-phone', false);
  await editPage.locator('.craft-save button').click();
  await editPage.waitForSelector('[role="status"]:text("Saved")');
  assert.match(await editPage.locator('.craft-save').innerText(), /updated Tailoring 250 → 275, Fishing 225/);
  const synced = (await (await fetch(editApi)).json()).character;
  assert.deepEqual([synced.skills.alchemy, synced.skills.tailoring, synced.skills.fishing], [300, 275, 225], 'the skills are kept');
  const ofProf = (prof) => synced.recipes.filter((id) => RECIPE_PROF.get(id) === prof).sort((a, b) => a - b);
  assert.deepEqual([ofProf('alchemy'), ofProf('tailoring')], [[17571, 17635], [2389, 22902]], 'the recipes are what the game said');

  // ---------- A hub shows its server's crafting ----------
  // Fictional people, each with a Discord account for crafting (/craft, as the bot sees them) and, for those linked in
  // the hub, an account the hub knows by another display name: neither id nor name may reach the hub's page.
  BASE = servers[0].base; // the first Worker again, on real time, with Discord sign-in set up
  const here = { guild: HUB_GUILD, channel: HUB_CHANNEL };
  const crew = {
    fennel: { id: '100000000000000021', name: 'Fennel Ashgrove', permissions: '0' },
    tamsin: { id: '100000000000000022', name: 'Tamsin Reedwater', permissions: '0' },
    orsolya: { id: '100000000000000023', name: 'Orsolya Pike', permissions: '0' },
    lysander: { id: '100000000000000024', name: 'Lysander Quill', permissions: '0' },
    ned: { id: '100000000000000026', name: 'Ned Falk', permissions: '0' },
  };
  Object.assign(people, crew);
  /** The hub's own Discord sign-ins: the same account as `fennel` (so Bramble is Fennel's), and another for Lysandra. */
  const signedIn = { fennel: { id: crew.fennel.id, name: 'Hollis Reed' }, pip: { id: '100000000000000025', name: 'Pip Marlow' } };
  const setSkill = (who, character, profession, skill) => run(who, 'prof', 'set', { character, profession, skill }, here);

  const crewHub = await api('POST', '/api/polls', {
    title: 'Crafting night', mode: 'dates', days, start: 0, end: 0, slot: 15, tz: TZ, realm: TZ,
    roles: ['tank', 'healer', 'dps'], classes: ['warrior', 'priest', 'mage', 'rogue'], size: 10, makeup: { tank: 2, healer: 3 },
  });
  const crewApi = `/api/polls/${crewHub.id}`;
  const mage = { cls: 'mage', specs: ['frost'] };
  const joinOpen = (name) => api('POST', `${crewApi}/people`, { name, ...mage, skipDiscord: true });
  /** Linking a new person to a Discord account as the page does: sign in with Discord, then answer with the ticket. */
  const joinLinked = async (account, name) => {
    discord.oauthUser = { ...account, username: name.toLowerCase(), global_name: account.name };
    const start = await fetch(`${BASE}${crewApi}/discord`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const cookie = start.headers.get('set-cookie').split(';')[0];
    const toCallback = await fetch((await start.json()).url, { redirect: 'manual' });
    const back = await fetch(toCallback.headers.get('location'), { redirect: 'manual', headers: { cookie } });
    const hash = new URLSearchParams(new URL(back.headers.get('location')).hash.slice(1));
    assert.equal(hash.get('discord'), 'none', 'not in the hub yet');
    return api('POST', `${crewApi}/people`, { name, ...mage, discordTicket: hash.get('ticket') });
  };
  const bramble = await joinLinked(signedIn.fennel, 'Bramble');
  const lysandra = await joinLinked(signedIn.pip, 'Lysandra');
  const cedric = await joinOpen('Cedric');
  const perrin = await joinOpen('Perrin');
  const thorne = await joinOpen('Thorne');
  const odile = await joinOpen('Odile');
  await joinOpen('Wren');
  await joinOpen('Marrow'); // nobody logged anything for them: their row is as it was
  const addAlts = (who, names) =>
    api('PUT', `${crewApi}/people/${who.person.id}`, { alts: names.map((name) => ({ name, ...mage })) }, { authorization: `Bearer ${who.token}` });
  await addAlts(bramble, ['Brakka']);
  await addAlts(cedric, ['Sable']);
  await addAlts(odile, ['Wren']); // Wren is also Wren's own name: two hub characters with one name
  const altOf = async (who, name) => (await api('GET', crewApi)).people.find((p) => p.id === who.person.id).alts.find((a) => a.name === name).id;
  const [brakka, sable] = [await altOf(bramble, 'Brakka'), await altOf(cedric, 'Sable')];

  // What the guild logged, each by its Discord account. Rule 1 (Discord first): Fennel's three go to Bramble, one on
  // the main by first name, one on the alt by name, and one, Thorne, under its own name though a hub person is called
  // that. Rule 2 (name only): Tamsin's Cedric, Sable (Cedric's alt) and Perrin. Rule 3: Lysandra is linked to another
  // account than the Lysander who logged Lysandra. Rule 4: Wren is twice in the hub. Rule 5: Gorrim isn't in it.
  await setSkill('fennel', 'Bramble Oakhart', 'tailoring', 285);
  await setSkill('fennel', 'Bramble Oakhart', 'alchemy', 300);
  await setSkill('fennel', 'Bramble Oakhart', 'cooking', 150);
  await setSkill('fennel', 'Brakka', 'mining', 225);
  await setSkill('fennel', 'Brakka', 'enchanting', 300);
  await setSkill('fennel', 'Thorne', 'skinning', 75);
  await setSkill('fennel', 'Thorne', 'herbalism', 150);
  await setSkill('tamsin', 'Cedric', 'leatherworking', 210);
  await setSkill('tamsin', 'Sable', 'skinning', 90);
  await setSkill('tamsin', 'Perrin', 'mining', 300);
  await setSkill('tamsin', 'Perrin', 'blacksmithing', 300);
  await setSkill('orsolya', 'Wren', 'tailoring', 120);
  await setSkill('lysander', 'Lysandra', 'alchemy', 111);
  await setSkill('ned', 'Gorrim', 'engineering', 222);
  await setSkill('ned', 'Fisher', 'fishing', 77); // a character with no primary profession isn't shown

  // Connected to the server: matched, with no link yet, since nothing has made the page's key.
  const crewCode = (await api('POST', `${crewApi}/bot/code`, { layout: 'cards' }, { 'x-admin-token': crewHub.admin })).code;
  const crewConnected = await post({ ...interaction('officer', 2, 'muster', [{ type: 1, name: 'connect', options: [{ type: 3, name: 'code', value: crewCode }] }], HUB_CHANNEL), guild_id: HUB_GUILD });
  assert.match((await crewConnected.json()).data.content, /^Connected: raid posts for \*\*Crafting night\*\*/);
  const rawCrafting = async () => (await fetch(`${BASE}${crewApi}/crafting`)).text();
  const crafted = async () => JSON.parse(await rawCrafting());
  const oakhart = [{ profs: [['alchemy', 300], ['tailoring', 285]] }, { alt: brakka, profs: [['enchanting', 300], ['mining', 225]] }, { name: 'Thorne', profs: [['herbalism', 150], ['skinning', 75]] }];
  const matched = {
    [bramble.person.id]: oakhart,
    [cedric.person.id]: [{ profs: [['leatherworking', 210]] }, { alt: sable, profs: [['skinning', 90]] }],
    [perrin.person.id]: [{ profs: [['blacksmithing', 300], ['mining', 300]] }],
  };
  let found = await crafted();
  assert.equal(found.path, undefined, 'no page key yet, so no link: a read makes none');
  assert.deepEqual(found.people, matched, 'rules 1 to 5: Discord first, a full name alone, never another account’s, never a name twice, never a stranger');
  assert.equal(found.people[thorne.person.id], undefined, 'a Discord match beats the hub person who has that name');

  // The crafting page's key is made by /craft page, and from then on the hub has the link.
  r = await run('officer', 'page', null, { title: 'Crafting Night Crafters' }, here);
  const crewPath = /(\/craft\/\d+\/[a-z0-9]{12})/.exec(r.text)?.[1];
  assert.ok(crewPath, `the page was made: ${r.text}`);
  found = await crafted();
  assert.equal(found.path, crewPath, 'the link is the crafting page’s own path');
  assert.deepEqual(found.people, matched);

  // Nothing Discord knows about anyone is in either answer: not an id, not a display name (the crafting page's own
  // answer still has them: its page shows who a character belongs to).
  const everyId = [...Object.values(crew).map((c) => c.id), signedIn.pip.id];
  const everyName = [...Object.values(crew).map((c) => c.name), ...Object.values(signedIn).map((c) => c.name)];
  const hubRaw = await rawCrafting();
  for (const secret of [...everyId, ...everyName]) assert.ok(!hubRaw.includes(secret), `the hub's crafting answer holds nothing of ${secret}: ${hubRaw}`);
  const pageRaw = await (await fetch(`${BASE}/api/craft/g/${HUB_GUILD}/${crewPath.slice(-12)}`)).text();
  assert.ok(JSON.parse(pageRaw).characters.length >= 8, 'the crafting page still has its characters');
  assert.doesNotMatch(pageRaw, /"owner"\s*:/, 'the crafting page is not sent whose each character is');
  for (const id of everyId) assert.ok(!pageRaw.includes(id), `the crafting page's answer holds no Discord id: ${id}`);

  // The hub in Chrome, at a phone's and a desktop's width.
  const hubUrl = `${BASE}/e/${crewHub.id}?view=availability&chart=group`;
  const onHub = async (context, name) => {
    const tab = await context.newPage();
    watch(tab, name);
    await tab.goto(hubUrl);
    await tab.waitForSelector('.people-list li');
    await tab.waitForSelector('.person-crafts');
    assert.equal(await tab.locator('.hub-actions a:text-is("crafting")').getAttribute('href'), crewPath, 'the crafting link opens the crafting page');
    assert.equal(await tab.locator('.hub-actions a:text-is("crafting")').evaluate((a) => a.referrerPolicy), 'no-referrer');
    const row = (who) => tab.locator('.people-list li', { has: tab.locator('.person-name', { hasText: new RegExp(`^${who}$`) }) });
    const words = async (who) => (await row(who).locator('.person-crafts').innerText()).replaceAll('\u00a0', ' '); // a line breaks after a dot and keeps a level with its profession, by no-break spaces
    assert.equal(await words('Bramble'), 'Alchemy 300 · Tailoring 285 · Brakka: Enchanting 300 · Mining 225 · Thorne: Herbalism 150 · Skinning 75');
    assert.equal(await words('Cedric'), 'Leatherworking 210 · Sable: Skinning 90');
    assert.equal(await words('Perrin'), 'Blacksmithing 300 · Mining 300');
    assert.equal(await tab.locator('.person-crafts').count(), 3, 'and nobody else has a line');
    assert.equal(await tab.locator('.hub-actions > :first-child').innerText(), 'crafting', 'the link comes first among the hub’s actions');
    const hubOverflow = await tab.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(hubOverflow <= 0, `nothing runs off the screen (${hubOverflow}px)`);
    await shot(tab, name);
    return tab;
  };
  await (await onHub(phone, 'craft-hub-phone')).close();
  await (await onHub(desk, 'craft-hub-desktop')).close();

  // Disconnected, the hub has nothing of the server's.
  await api('DELETE', `${crewApi}/bot`, undefined, { 'x-admin-token': crewHub.admin });
  assert.deepEqual(await crafted(), { people: {} }, 'a hub that isn’t connected has no link and no one');

  assert.deepEqual(errors, [], 'Chrome logged no errors on the pages');
  typeReport('craft');
  console.log(`ok: ${pageUrl}`);
} catch (e) {
  for (const [n, s] of servers.entries()) console.error(`\n--- wrangler dev ${n + 1}, last lines ---\n${s.log.join('\n')}`);
  throw e;
} finally {
  await browser?.close();
  discord.close();
  for (const s of servers) s.stop();
}
process.exit(0);
