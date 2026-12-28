// End-to-end run in real Chrome against `wrangler dev` (started here on a fresh store unless BASE is set):
// a phone in New York makes a poll and paints with touch, a desktop in Berlin answers with a mouse, two
// more people answer through the API, then the group view, best times and Discord copy are checked.
// Screenshots land in e2e/shots/. Needs a built UI (npm run build) and Chrome (CHROME=/path/to/chrome).

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { renderedContrast, typeCheck, typeReport } from './type.mjs';
import { BENCHED, seedGuild } from './guild.mjs';
import { takeTurn } from '../scripts/turn.mjs';

await takeTurn();

const suite = process.argv[2] ?? 'all';
assert.ok(['all', 'board', 'guild'].includes(suite), 'expected board, guild or all');

const CHROME =
  process.env.CHROME ??
  (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : '/usr/bin/google-chrome');
const SHOTS = new URL('./shots/', import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });

let BASE = process.env.BASE;
let server;
let store;
// A stand-in for Discord's OAuth2, which says whoever `discordUser` is when the Worker asks.
let discord;
let discordUser = null;
function cleanup() {
  discord?.close();
  if (server) {
    try {
      process.kill(-server.pid, 'SIGTERM');
    } catch {
      server.kill('SIGTERM');
    }
    server.stdout.destroy();
    server.stderr.destroy();
    server.unref();
  }
  if (store) rmSync(store, { recursive: true, force: true });
}
process.on('SIGTERM', () => (cleanup(), process.exit(143)));
process.on('SIGINT', () => (cleanup(), process.exit(130)));

if (!BASE) {
  discord = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/oauth2/authorize') {
      const back = new URL(url.searchParams.get('redirect_uri'));
      back.searchParams.set('code', discordUser.id);
      back.searchParams.set('state', url.searchParams.get('state'));
      res.writeHead(302, { location: back.toString() }).end();
    } else if (url.pathname === '/api/v10/oauth2/token' && req.method === 'POST') {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        const code = new URLSearchParams(body).get('code');
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: `at-${code}` }));
      });
    } else if (url.pathname === '/api/v10/users/@me') {
      const id = req.headers.authorization?.replace('Bearer at-', '');
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...discordUser, id }));
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve) => discord.listen(0, '127.0.0.1', resolve));

  store = mkdtempSync(join(tmpdir(), 'muster-e2e-'));
  // Ask the OS for an available port when several local Workers start together.
  const probe = createServer();
  await new Promise((resolve, reject) => probe.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  BASE = `http://127.0.0.1:${port}`;
  const discordVars = [
    '--var',
    `DISCORD_ORIGIN:http://127.0.0.1:${discord.address().port}`,
    '--var',
    'DISCORD_CLIENT_SECRET:e2e-secret',
    '--var',
    `SITE_ORIGIN:${BASE}`,
  ];
  server = spawn('npx', ['wrangler', 'dev', '--port', String(port), '--ip', '127.0.0.1', '--inspector-port', '0', '--persist-to', store, ...discordVars], {
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
    stdio: ['ignore', 'pipe', 'pipe'],
    // Its own process group, so stopping it stops wrangler and workerd under npx too.
    detached: true,
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('wrangler dev did not start')), 60_000);
    const onData = (d) => {
      if (String(d).includes('Ready on')) {
        clearTimeout(timer);
        resolve();
      }
    };
    server.stdout.on('data', onData);
    server.stderr.on('data', onData);
  });
}

const errors = [];
const watch = (page, who) => {
  page.on('console', (m) => m.type() === 'error' && errors.push(`${who}: ${m.text()}`));
  page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
};
const shot = async (page, name, fullPage = true) => {
  // Finished, not part way: a sheet fades up as it opens.
  await page.screenshot({ path: `${SHOTS}${name}.png`, fullPage, animations: 'disabled' });
  await typeCheck(page, name);
};
async function goTab(page, tab) {
  if (tab === 'mine' || tab === 'group' || tab === 'best') {
    const av = page.locator('#tab-availability');
    if ((await av.getAttribute('aria-selected')) !== 'true') await av.click();
    await page.click(`#tab-${tab}`);
  } else {
    await page.click(`#tab-${tab}`);
  }
}

/** A raid on its own page, reached as a person would: your next raid's link, or its first night on the list. */
const openRaid = async (page, name, card = name) => {
  await goTab(page, 'raids'); // the tab is also the way back to the list
  const next = page.locator('.next-raid', { has: page.locator(`.next-name:text-is("${name}")`) }).getByRole('button', { name: 'roster and details' });
  const row = page.locator('.raid-row:not([data-off])', { has: page.locator(`.raid-row-name:text-is("${name}")`) }).first();
  await next.or(row).first().click();
  const raid = page.locator(`.raid-alone .team[aria-label="${card}"]`);
  await raid.locator('.raid-body').waitFor();
  return raid;
};

// ---- The roster: the guild, a team's page and its groups, and a sheet for a team, a person or an open seat ----
const sheetOn = (page) => page.locator('dialog.sheet[open]');
/** Shuts the sheet the way a keyboard does. */
const shut = async (page) => {
  await page.keyboard.press('Escape');
  await sheetOn(page).waitFor({ state: 'detached' });
};
const rosterView = (page, view) => page.locator('[aria-label="Roster view"] button', { hasText: view }).click();
/** The name at the top of the roster that's open: "Roster" is the guild's. */
const heading = (page, name) => page.locator(`.roster h1:text-is("${name}")`);
/** The guild's page, from whichever roster is open. */
const showGuild = async (page) => {
  await page.locator('.roster h1').waitFor();
  const up = page.locator('.team-nav button:text-is("all teams")');
  if (await up.count()) await up.click();
  await heading(page, 'Roster').waitFor();
};
/** A team's page, from the guild's list of them. */
const pickTeam = async (page, name) => {
  await showGuild(page);
  await rosterView(page, 'teams');
  await page.locator('.team-row', { has: page.locator(`.team-row-name:text-is("${name}")`) }).click();
  await heading(page, name).waitFor();
};
/** The open roster by role, without the column of whoever isn't on it. */
const whole = (page) => page.locator('.roster-cols > .role');
const showAs = (page, how) => page.locator(`[aria-label="Show the roster as"] button:text-is("${how}")`).click();
/** A group's column, when a roster shows its groups. On a phone one shows at a time, chosen above them. */
/** Opens a line of your own page ("Class and specs", "Alts", "Dates away", "Note", "Sign-in") if it's shut. */
const unfold = async (page, label) => {
  const line = page.locator('.mine-facts .fold', { has: page.locator(`summary > span:first-child:text-is("${label}")`) });
  if ((await line.getAttribute('open')) === null) await line.locator('summary').click();
};
const column = (page, name) => page.locator('.team-col', { has: page.locator(`.team-open:text-is("${name}")`) });
const named = (page, name) => page.locator(`.who:text-is("${name}")`);
/** Someone's sheet, from the searchable list of everyone. */
const openPerson = async (page, name) => {
  await showGuild(page);
  await rosterView(page, 'everyone');
  await page.getByRole('searchbox', { name: 'Search people' }).fill(name);
  await page.locator('.everyone .seat-row', { has: named(page, name) }).click();
  return sheetOn(page);
};
/** Presses a team in someone's sheet, to put them on it or take them off; `under` names a team's groups instead. */
const place = async (page, name, choice, under = /^Teams?$/) => {
  const sheet = await openPerson(page, name);
  const chip = sheet.locator('.pick', { has: page.locator('h3', { hasText: under }) }).locator(`.chip:text-is("${choice}")`);
  const was = await chip.getAttribute('aria-pressed');
  await chip.click();
  await chip.and(page.locator(`[aria-pressed="${was !== 'true'}"]`)).waitFor();
  await shut(page);
};
/** Takes someone for an open seat, on a roster by role or in a group's column. */
const fillSeat = async (page, roster, role, name) => {
  await roster.locator(`.seat-open:text-is("add ${role}")`).click();
  await sheetOn(page).locator('.seat-row', { has: named(page, name) }).click();
  await roster.locator('.seat-row', { has: named(page, name) }).waitFor();
};

async function touch(client, type, point) {
  await client.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] });
}
// Centre the element first: near the window's edges a held drag scrolls the page by design.
async function centre(page, selector) {
  const el = page.locator(selector);
  await el.evaluate((e) => e.scrollIntoView({ block: 'center', inline: 'center' }));
  const box = await el.boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
async function box(page, selector) {
  const b = await page.locator(selector).boundingBox();
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
async function touchDrag(page, client, from, to) {
  await page.locator(from).evaluate((e) => e.scrollIntoView({ block: 'center', inline: 'center' }));
  const a = await box(page, from);
  const b = await box(page, to);
  await touch(client, 'touchStart', a);
  for (let i = 1; i <= 10; i++) {
    const t = i / 10;
    await touch(client, 'touchMove', { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  }
  await touch(client, 'touchEnd');
}
async function tap(page, client, selector) {
  const p = await centre(page, selector);
  await touch(client, 'touchStart', p);
  await touch(client, 'touchEnd');
}
const marks = (page, prefix) =>
  page.$$eval(`.paint .cell[data-key^="${prefix}"]`, (els) =>
    Object.fromEntries(els.filter((e) => e.dataset.mark !== '0').map((e) => [e.dataset.key, Number(e.dataset.mark)])),
  );

const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
const newPhone = () => browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  timezoneId: 'America/New_York',
  locale: 'en-US',
});

async function boardChecks() {
  // A file from another version isn't there, and nothing keeps that answer; the page's own files are kept for a year.
  {
    const gone = await fetch(`${BASE}/assets/index-gone.css`);
    assert.deepEqual([gone.status, gone.headers.get('cache-control')], [404, 'no-store'], 'a missing file is not the page');
    const css = (await (await fetch(`${BASE}/`)).text()).match(/\/assets\/[^"]+\.css/)[0];
    const kept = await fetch(BASE + css);
    assert.match(kept.headers.get('content-type'), /text\/css/);
    assert.match(kept.headers.get('cache-control'), /immutable/);
  }
  // The private pages reuse the homepage shell, but must never run its analytics script.
  for (const path of ['/', '/?test=1', '/e/example', '/craft/edit/123/example', '/logs/123/example']) {
    const response = await fetch(BASE + path);
    const policy = response.headers.get('content-security-policy') ?? '';
    assert.match(policy, /script-src 'self'/, path);
    assert.equal(policy.includes('https://static.cloudflareinsights.com/beacon.min.js/'), path === '/', path);
  }

  // A hub's state rides in its page, so the first load asks for nothing, and hostile text can't break out of it.
  {
    const evil = '</script><img src=x onerror="window.pwned=1"><!-- \u2028';
    const post = (path, body) => fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
    const hub = await post('/api/polls', { title: evil, mode: 'weekly', days: ['w4'], start: 1200, end: 1380, slot: 30, tz: 'America/Chicago', classes: ['mage'] });
    await post(`/api/polls/${hub.id}/people`, { name: evil, cls: 'mage', specs: ['frost'] });
    const html = await (await fetch(`${BASE}/e/${hub.id}`)).text();
    assert.equal(html.split('<script type="application/json" id="hub-state">')[1].split('</script>')[0].includes('<'), false, 'no < inside the state');
    // A name cut at its limit in the middle of an emoji, as one sent that way is stored, still opens.
    const cut = await post('/api/polls', { title: `${'x'.repeat(79)}\u{1f525}`, mode: 'weekly', days: ['w4'], start: 1200, end: 1380, slot: 30, tz: 'America/Chicago', classes: ['mage'] });
    const half = await post('/api/polls', { title: 'ha\ud83dlf', mode: 'weekly', days: ['w4'], start: 1200, end: 1380, slot: 30, tz: 'America/Chicago', classes: ['mage'] });
    assert.deepEqual(await Promise.all([cut, half].map(async (h) => (await fetch(`${BASE}/e/${h.id}`)).status)), [200, 200], 'half an emoji in a hub’s name doesn’t break its page');
    const page = await browser.newPage();
    watch(page, 'embedded state');
    const reads = [];
    page.on('request', (r) => /\/api\/polls\/[a-z0-9]+$/.test(r.url()) && reads.push(r.url()));
    await page.goto(`${BASE}/e/${hub.id}`);
    await page.waitForSelector('.hub-bar');
    assert.deepEqual(reads, [], 'the first load needs no API read');
    assert.deepEqual(await page.evaluate(() => [window.pwned ?? null, document.querySelector('img[src="x"]') === null, document.getElementById('hub-state') === null]), [null, true, true], 'nothing ran, and the state is taken');
    await page.close();
  }

  // Gone home and back, a hub's state is no longer in the page, so it is asked for. A read that fails then must not
  // leave its error up once a later one succeeds. The page's clock stands still except where this moves it.
  {
    const post = (path, body) => fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
    const hub = await post('/api/polls', { title: 'Back again', mode: 'weekly', days: ['w4'], start: 1200, end: 1380, slot: 30, tz: 'America/Chicago', classes: ['mage'] });
    const ann = await post(`/api/polls/${hub.id}/people`, { name: 'Ann', cls: 'mage', specs: ['frost'] });
    const context = await browser.newContext();
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(`back again: ${e.message}`)); // the refused reads are meant
    const answers = []; // statuses for the next reads; after those, the Worker's own
    let reads = 0, syncs = 0;
    page.on('request', (r) => {
      const { pathname } = new URL(r.url());
      if (pathname === `/api/polls/${hub.id}`) reads++;
      if (pathname === `/api/polls/${hub.id}/discord/sync`) syncs++;
    });
    await page.route((url) => url.pathname === `/api/polls/${hub.id}`, (route) => {
      const status = answers.shift();
      return status ? route.fulfill({ status, json: { error: 'Not just now.' } }) : route.fallback();
    });
    // The clock moves a millisecond per look while waiting, too little to reach any of the page's waits.
    const shown = async (locator) => {
      for (let i = 0; i < 2000 && !(await locator.count()); i++) await page.clock.runFor(1);
      await locator.waitFor();
    };
    // Moves the clock on until the page's next timed read has been answered.
    const nextRead = async () => {
      const before = reads;
      const answer = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/polls/${hub.id}`);
      for (let i = 0; i < 40 && reads === before; i++) await page.clock.runFor(500);
      await answer;
      await page.clock.runFor(100); // and the page takes it in
    };
    // A request made now is reported after any the page made before it, so the count is then complete.
    const counted = () => page.evaluate(() => fetch('/favicon.svg').then(() => 0, () => 0));
    const hubBar = page.locator('.hub-bar');
    const heading = (text) => page.locator('h1', { hasText: text });
    const selected = () => page.locator('[aria-selected="true"], [aria-pressed="true"]').allInnerTexts();
    const remembered = () => page.evaluate((id) => JSON.stringify({ ...localStorage }).includes(id), hub.id);
    const leave = async () => {
      await page.locator('a.hub-name').click();
      await page.locator('.street').waitFor();
      await page.evaluate(() => localStorage.clear());
    };
    await page.clock.install();
    await page.goto(`${BASE}/e/${hub.id}?view=availability&chart=group`);
    await hubBar.waitFor();
    const atOnce = await selected();
    await leave();
    await page.clock.pauseAt(new Date(Date.now() + 60_000));

    answers.push(500);
    reads = syncs = 0;
    await page.goBack();
    await shown(heading('Couldn’t open the chart'));
    await page.clock.runFor(1000);
    await counted();
    assert.equal(reads, 1, 'the retry waits');
    await page.clock.runFor(1500);
    await shown(hubBar);
    assert.equal(reads, 2, 'one early retry');
    assert.deepEqual(await selected(), atOnce, 'the recovered page opens where one loaded at once does');
    assert.equal(await remembered(), true, 'and the hub is remembered');
    assert.equal(syncs, 1, 'and Discord is asked about once');

    answers.push(500);
    await nextRead();
    assert.equal(await hubBar.count(), 1, 'a failed read after a good one stays quiet');
    answers.push(404);
    await nextRead();
    await shown(heading('No availability chart here'));
    await nextRead();
    await shown(hubBar);
    assert.equal(reads, 5, 'one read each time');

    await leave();
    answers.push(404);
    reads = 0;
    await page.goBack();
    await shown(heading('No availability chart here'));
    await page.clock.runFor(5000);
    await counted();
    assert.equal(reads, 1, 'a missing hub gets no early retry');

    await page.clock.resume();
    await page.goto(`${BASE}/e/${hub.id}`);
    await hubBar.waitFor();
    await leave();
    await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 60_000));
    await context.setOffline(true);
    reads = 0;
    await page.goBack();
    await shown(heading('Couldn’t open the chart'));
    await page.clock.runFor(3000);
    await counted();
    assert.equal(reads, 2, 'the read and its retry, both with no network');
    await context.setOffline(false);
    await shown(hubBar); // the next timed read is 15 s off
    await counted();
    assert.equal(reads, 3, 'one read on coming back online');

    // Discord is asked once who this is. The hub changing before the answer comes doesn't lose it.
    const held = Promise.withResolvers();
    await page.route((url) => url.pathname === `/api/polls/${hub.id}/discord/sync`, async (route) => {
      await held.promise;
      await route.fulfill({ json: { ready: true, user: { id: '1', name: 'ann' }, outcome: 'signedin', person: ann.person.id, token: ann.token } });
    });
    await page.clock.resume(); // a click waits for frames, which a paused clock doesn't give
    await leave();
    await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 60_000));
    syncs = 0;
    await page.goBack();
    await shown(hubBar);
    await post(`/api/polls/${hub.id}/people`, { name: 'Bea', cls: 'mage', specs: ['frost'] });
    await nextRead();
    assert.equal(syncs, 1, 'asked, and not answered yet');
    held.resolve();
    await shown(page.getByText('Signed in with Discord.'));
    await context.close();
  }

  // The verification links must serve real text to a signed-out visitor, even without JavaScript.
  for (const width of [390, 1366]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, javaScriptEnabled: false });
    for (const [path, heading] of [['terms', 'Terms of Service'], ['privacy', 'Privacy Policy']]) {
      const response = await page.goto(`${BASE}/${path}`);
      assert.equal(response.status(), 200);
      assert.equal(await page.locator('h1').textContent(), heading);
      assert.ok(await page.locator('a[href^="mailto:"]').count());
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: `${SHOTS}${path}-${width}.png`, fullPage: true });
    }
    await page.close();
  }
  // ---- A phone in New York makes the poll ----
  const phone = await newPhone();
  await phone.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
  const p1 = await phone.newPage();
  watch(p1, 'phone');
  await p1.goto(`${BASE}/`);
  await p1.waitForSelector('.street .window');
  assert.equal(await p1.locator('.street .house').count(), 7, 'the home street has a house for each night');
  await p1.waitForTimeout(2500);
  await shot(p1, '01-home-phone');

  await p1.fill('#poll-title', 'Raid nights');
  assert.equal(await p1.locator('.time-presets .chip[aria-pressed="true"]').innerText(), 'all 24 hours', 'new polls default to all 24 hours');
  for (const d of ['Mon', 'Fri', 'Sat', 'Sun']) await p1.click(`.day-chips button:text-is("${d}")`);
  const times = p1.locator('.poll-form .time-row select');
  await times.nth(0).selectOption(String(20 * 60));
  await times.nth(1).selectOption('60');
  // Classes are buttons to switch on and off; there's no separate question about roles.
  assert.equal(await p1.locator('.poll-form [aria-label="Roles to ask about"]').count(), 0, 'roles aren’t asked separately');
  assert.equal(await p1.locator('.poll-form [aria-label="Classes to offer"] .chip[aria-pressed="true"]').count(), 9, 'all nine classes start on');
  assert.equal(await p1.locator('.poll-form [aria-label="Classes to offer"] .chip .class-icon').count(), 9, 'each class has its icon');
  assert.equal(await p1.locator('.poll-form .class-chip').first().isVisible(), false);
  await p1.click('.poll-form .more summary');
  await p1.click('.poll-form .class-chip:text-is("druid")');
  await p1.click('button:text("start the hub")');
  await p1.waitForURL(/\/e\/[a-z0-9]{8}$/);
  const pollUrl = p1.url();
  const pollId = pollUrl.split('/').pop();
  await p1.waitForSelector('.share-panel');
  // ---- A first-time tour, once: the grid, available vs if needed, the time zone, who you are, the tabs ----
  await p1.click('.how.first button:text("show me how")');
  await p1.waitForSelector('.tour-card');
  assert.equal(await p1.locator('.tour-count').innerText(), '1 of 5');
  await p1.waitForTimeout(1200);
  await shot(p1, '02a-tour-grid-phone', false);
  await p1.click('.tour-card button:text("next")');
  assert.match(await p1.locator('.tour-title').innerText(), /Available, or if needed/);
  await p1.waitForTimeout(1200);
  await shot(p1, '02a-tour-if-needed-phone', false);
  for (let n = 0; n < 3; n++) await p1.click('.tour-card button:text("next")');
  await p1.click('.tour-card button:text("got it")');
  assert.equal(await p1.locator('.tour-card').count(), 0, 'the tour closes');
  assert.equal(await p1.evaluate(() => localStorage.getItem('muster:tour')), 'done', 'and is remembered, so it doesn’t come back');
  // A first-time visitor is offered it unprompted, once. The step lit is in view under the hub's bar.
  const newcomer = await newPhone();
  const first = await newcomer.newPage();
  watch(first, 'first visit');
  await first.goto(pollUrl);
  await first.waitForSelector('.tour-card');
  await first.click('.tour-card button:text("next")');
  await first.waitForFunction(() => {
    const lit = document.querySelector('.panel-mine .tool').getBoundingClientRect();
    return lit.top >= document.querySelector('.hub-bar').getBoundingClientRect().bottom - 1 && lit.bottom <= innerHeight;
  });
  await first.click('.tour-card button:text("skip")');
  assert.equal(await first.locator('.tour-card').count(), 0, 'it can be skipped');
  await first.reload();
  await first.locator('.panel-mine .paint .cell').first().waitFor();
  assert.equal(await first.locator('.tour-card').count(), 0, 'and doesn’t come back');
  await newcomer.close();
  await p1.evaluate(() => window.scrollTo(0, 0));
  assert.match(await p1.locator('.share-panel').innerText(), /Mark your own times first/, 'the maker is told what to do next');
  // Someone opening the poll marks their times first, then says who they are.
  assert.ok(await p1.locator('.panel-mine .first-steps').isVisible(), 'a first-time visitor sees how answering works');
  assert.ok(await p1.locator('.panel-mine .paint .cell').first().isVisible(), 'the grid to mark is there before joining');
  assert.ok(await p1.locator('.how.first').isVisible(), 'the first-time drag hint shows before any marks');
  assert.equal(await p1.locator('.next-step').count(), 0, 'no next step before any marks');
  await shot(p1, '02-made-phone');

  const cdp = await phone.newCDPSession(p1);
  // Drag Tue 8pm → Wed 10:30pm: two nights, six half hours each.
  await touchDrag(p1, cdp, '.paint .cell[data-key="w2/1200"]', '.paint .cell[data-key="w3/1350"]');
  // Then Thu 9pm and 9:30pm as "if needed", by tapping.
  await p1.click('.tool button:text("if needed")');
  await tap(p1, cdp, '.paint .cell[data-key="w4/1260"]');
  await tap(p1, cdp, '.paint .cell[data-key="w4/1290"]');
  // Starting on an "if needed" slot with that tool clears it.
  await tap(p1, cdp, '.paint .cell[data-key="w4/1290"]');
  await p1.click('.tool button:text("available")');
  await shot(p1, '02b-marked-before-joining-phone');

  await p1.fill('#join-name', 'Faye');
  assert.equal(await p1.locator('.join legend:text("What do you play?")').count(), 0, 'no separate roles question');
  // Class and spec are required: saving without them says which is missing, and saves nothing.
  await p1.click('button:text("save my times")');
  assert.match(await p1.locator('#join-class-missing').innerText(), /Pick your class/);
  // Classes come as buttons in WoW's class colours; picking one offers its specs.
  assert.equal(await p1.locator('.join .class-picker fieldset:first-of-type .class-chip').count(), 8, 'a class switched off isn’t offered');
  await p1.click('.join .class-chip:text-is("paladin")');
  assert.deepEqual(await p1.locator('.join .class-picker fieldset:nth-of-type(2) .class-chip').allInnerTexts(), ['holy', 'protection', 'retribution'], 'a paladin picks from paladin specs');
  await p1.click('button:text("save my times")');
  assert.match(await p1.locator('#join-spec-missing').innerText(), /Pick your spec/);
  assert.equal(await p1.locator('.me-line').count(), 0, 'nothing saved without a spec');
  // Up to two specs: once two are picked, the third waits.
  await p1.click('.join .class-chip:text-is("protection")');
  await p1.click('.join .class-chip:text-is("retribution")');
  assert.equal(await p1.locator('.join .class-chip:text-is("holy")').isDisabled(), true, 'at most two specs');
  // With two specs, the first picked is the main until they say otherwise.
  const mainSpec = p1.locator('.join [role="radiogroup"][aria-label="Main spec"] [role="radio"]');
  assert.deepEqual(await mainSpec.allInnerTexts(), ['protection', 'retribution']);
  await mainSpec.nth(1).click();
  assert.deepEqual(await mainSpec.allInnerTexts(), ['retribution', 'protection'], 'the main moves to the front');
  assert.equal(await mainSpec.first().getAttribute('aria-checked'), 'true');
  await mainSpec.nth(1).click();
  assert.deepEqual(await mainSpec.allInnerTexts(), ['protection', 'retribution']);
  await p1.fill('#join-note', 'Fridays I might be late');
  await p1.check('.join-level input');
  await p1.locator('.join').screenshot({ path: `${SHOTS}02c-join-level-phone.png` });
  await p1.click('button:text("save my times")');
  await p1.waitForSelector('.mine-facts');
  // What shows now is the saved copy from the server, so this checks the times went along with the join.
  const mine = { ...(await marks(p1, 'w2')), ...(await marks(p1, 'w3')), ...(await marks(p1, 'w4')) };
  assert.equal(Object.values(mine).filter((m) => m === 2).length, 12, 'touch drag filled a 2×6 rectangle, saved on join');
  assert.deepEqual(
    Object.entries(mine).filter(([, m]) => m === 1).map(([k]) => k),
    ['w4/1260'],
    'a tap marked "if needed" and a second tap cleared one',
  );
  assert.equal(await p1.locator('.how.first').count(), 0, 'the first-time hint goes once times are marked');
  assert.ok(await p1.locator('.next-step').isVisible(), 'the next step shows once times are marked');
  await unfold(p1, 'Class and specs');
  assert.deepEqual(await p1.locator('.my-class .class-chip[aria-pressed="true"]').allInnerTexts(), ['paladin', 'protection', 'retribution'], 'the class and both specs were saved');
  await shot(p1, '03-painted-phone');
  await p1.click('.next-step button:text("see who else is free")');
  assert.equal(await p1.locator('#tab-group').getAttribute('aria-selected'), 'true', 'the next step opens everyone');
  assert.equal(await p1.locator('.people-list .class-name').innerText(), 'protection / retribution paladin', 'everyone sees the class and specs');
  assert.equal(await p1.locator('.people-list .person-roles').innerText(), 'tank, dps', 'the roles come from the specs');
  assert.equal(await p1.locator('.person-note').innerText(), 'Fridays I might be late', 'everyone sees the note');
  await p1.click('#tab-mine');
  // The note can be changed after joining; it saves when the field loses focus.
  await unfold(p1, 'Note');
  await p1.fill('.my-note textarea', 'Fridays I’m 30 minutes late');
  await p1.locator('.my-note textarea').blur();
  await p1.waitForFunction(
    async (url) => (await (await fetch(url)).json()).people.some((p) => p.note === 'Fridays I’m 30 minutes late'),
    `${BASE}/api/polls/${pollId}`,
  );

  // US zones go by their region, and the map switches between them.
  assert.equal(await p1.locator('.topbar .zone-current').innerText(), 'Eastern time', 'New York reads as Eastern time');
  assert.match(await p1.locator('.paint .row-head').first().innerText(), /^8pm/);
  await p1.click('.topbar .zone-trigger');
  await p1.waitForSelector('.zone-panel .zone-map');
  assert.equal(await p1.locator('.zone-region[aria-pressed="true"]').getAttribute('aria-label').then((l) => l.split(' ')[0]), 'Eastern', 'the map shows Eastern as chosen');
  await shot(p1, '03b-zone-map-phone', false);
  await p1.click('.zone-region[aria-label^="Pacific"]');
  assert.equal(await p1.locator('.zone-panel').count(), 0, 'choosing a zone closes the map');
  assert.equal(await p1.locator('.topbar .zone-current').innerText(), 'Pacific time');
  assert.match(await p1.locator('.paint .row-head').first().innerText(), /^5pm/, 'Pacific shows the 8pm Eastern start as 5pm');
  await p1.click('.topbar .zone-trigger');
  await p1.click('.zone-region[aria-label^="Eastern"]');
  assert.match(await p1.locator('.paint .row-head').first().innerText(), /^8pm/, 'and back to Eastern');

  // ---- A desktop in Berlin, 24-hour clock ----
  const desk = await browser.newContext({
    viewport: { width: 1366, height: 900 },
    timezoneId: 'Europe/Berlin',
    locale: 'en-GB',
  });
  await desk.addInitScript(() => localStorage.setItem('muster:tour', 'done'));
  const p2 = await desk.newPage();
  watch(p2, 'desk');
  await p2.goto(pollUrl);
  await p2.waitForSelector('.paint .cell');
  // One view at a time on a wide screen too: your grid first, everyone's behind its own tab.
  assert.equal(await p2.locator('.panel-group').isVisible(), false, 'everyone’s grid is its own view');
  assert.equal(await p2.locator('.panel-best').isVisible(), false, 'and best times too');
  await shot(p2, '04a-desk-before-answering', false);
  await goTab(p2, 'group');
  assert.ok(await p2.locator('.panel-group .heat .cell').first().isVisible(), 'you can look at everyone’s first');
  assert.equal(await p2.locator('.panel-mine').isVisible(), false, 'without your own grid beside it');
  await goTab(p2, 'mine');
  const rowLabel = await p2.locator('.paint .row-head').first().innerText();
  assert.match(rowLabel, /^02:00/, `Berlin sees the 8pm ET start as 02:00 (got ${rowLabel})`);
  assert.match(await p2.locator('.topbar .zone-current').innerText(), /^Berlin/, 'zones outside the US keep their city');
  const from = await centre(p2, '.paint .cell[data-key="w2/1260"]');
  const to = await box(p2, '.paint .cell[data-key="w4/1410"]');
  await p2.mouse.move(from.x, from.y);
  await p2.mouse.down();
  await p2.mouse.move(to.x, to.y, { steps: 12 });
  await p2.mouse.up();
  // Saving without a name says so and puts the cursor in the name field, rather than doing nothing.
  await p2.click('button:text("save my times")');
  assert.match(await p2.locator('#join-name-missing').innerText(), /Add your character’s name/, 'saving without a name says what’s missing');
  assert.equal(await p2.evaluate(() => document.activeElement?.id), 'join-name', 'and focuses the name field');
  assert.equal(await p2.locator('.me-line').count(), 0, 'nothing is saved without a name');
  await p2.fill('#join-name', 'Bo');
  await p2.click('.join .class-chip:text-is("priest")');
  await p2.click('.join .class-chip:text-is("holy")');
  assert.equal(await p2.locator('#join-name-missing').count(), 0, 'typing a name clears the message');
  await p2.click('button:text("save my times")');
  await p2.waitForSelector('.mine-facts');
  const bo = { ...(await marks(p2, 'w2')), ...(await marks(p2, 'w3')), ...(await marks(p2, 'w4')) };
  assert.equal(Object.keys(bo).length, 18, 'mouse drag filled a 3×6 rectangle');

  // ---- Keeping answers yours: a password, then Discord ----
  if (discord) {
    await unfold(p2, 'Sign-in');
    assert.match(await p2.locator('.my-lock').innerText(), /Anyone who types your name/, 'unlocked to start with');
    // While unlocked, someone else claims Bo on their own browser…
    const impostor = await fetch(`${BASE}/api/polls/${pollId}/people`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Bo', claim: true }),
    }).then((r) => r.json());
    const asImpostor = () =>
      fetch(`${BASE}/api/polls/${pollId}/people/${impostor.person.id}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${impostor.token}` },
        body: JSON.stringify({ note: 'not Bo' }),
      }).then((r) => r.status);
    assert.equal(await asImpostor(), 200, 'an unlocked name is anyone’s');
    await p2.click('.my-lock button:text("lock with a password")');
    await typeCheck(p2, 'password-form');
    await p2.fill('.my-lock input[type="password"]', 'healz4days');
    await p2.click('.my-lock button:text("save password")');
    await p2.waitForSelector('.my-lock :text("locked with a password")');
    assert.equal(await asImpostor(), 403, '…and locking it signs every other browser out');
    const claimBo = (password) =>
      fetch(`${BASE}/api/polls/${pollId}/people`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Bo', claim: true, password }),
      });
    assert.equal((await claimBo('nope')).status, 403, 'a wrong password is refused');

    await p2.locator('.my-lock').screenshot({ path: `${SHOTS}04b-desk-link-discord.png` });
    discordUser = { id: '208123456789012345', username: 'bo_heals', global_name: 'Bo the Holy' };
    await p2.click('.my-lock button:text("link discord")');
    await p2.waitForSelector('.notice');
    assert.match(await p2.locator('.notice').innerText(), /Linked to Discord as Bo the Holy/, 'back from Discord, linked');
    assert.equal(new URL(p2.url()).hash, '', 'and the hash is cleared');
    await unfold(p2, 'Sign-in');
    assert.match(await p2.locator('.my-lock').innerText(), /password, and linked to Discord/);
    await shot(p2, '04c-desk-locked');
    await p2.click('.my-lock button:text("remove password")');
    await p2.waitForSelector('.my-lock :text("linked to Discord: sign in")');
    const byName = await claimBo(undefined);
    assert.equal(byName.status, 401, 'linked to Discord, a name alone no longer signs in');
    assert.equal((await byName.json()).discord, true);

    // A new browser signs in as Bo with Discord, and someone not linked is told so.
    const fresh = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'America/Chicago' });
    await fresh.addInitScript(() => localStorage.setItem('muster:tour', 'done'));
    const p7 = await fresh.newPage();
    watch(p7, 'fresh');
    await p7.goto(pollUrl);
    await p7.click('.join button:text("sign in with discord")');
    // Back from Discord first: until then the old page's "mark your times" tab matches too.
    await p7.waitForSelector('.notice:has-text("Signed in with Discord")');
    // Someone who has answered opens on everyone's times, as on any return.
    await goTab(p7, 'mine');
    await p7.waitForSelector('.mine-facts');
    await unfold(p7, 'Sign-in');
    assert.match(await p7.locator('.me-line').innerText(), /Answering as Bo/, 'Discord signs a new device in as Bo');
    assert.match(await p7.locator('.notice').innerText(), /Signed in with Discord/);
    await shot(p7, '04d-phone-signed-in-with-discord');
    await p7.click('.me-line button:text("not you?")');
    discordUser = { id: '308123456789012345', username: 'stranger' };
    await p7.click('.notice button:text("ok")');
    await p7.click('.join button:text("sign in with discord")');
    // Not in the poll yet: the join form says so, with their Discord name filled in, and saving links it.
    await p7.waitForSelector('.discord-joined');
    assert.match(await p7.locator('.discord-joined').innerText(), /Signed in with Discord as stranger/);
    assert.equal(await p7.locator('.join button:text("lock my answers with a password")').count(), 0, 'Discord is the lock');
    await p7.fill('#join-name', 'Strangerdk');
    assert.equal(await p7.locator('.join button:text("sign in with discord")').count(), 0, 'no second sign-in button');
    await shot(p7, '04e-phone-discord-not-linked');
    await p7.click('.join .class-chip:text-is("mage")');
    await p7.click('.join .class-chip:text-is("frost")');
    await p7.click('button:text("save my times")');
    await p7.waitForSelector('.mine-facts');
    await unfold(p7, 'Sign-in');
    assert.match(await p7.locator('.my-lock').innerText(), /linked to Discord/, 'saved, and linked to Discord');
    const strangerId = await p7.evaluate((id) => JSON.parse(localStorage.getItem(`muster:poll:${id}`)).personId, pollId);
    const strangerToken = await p7.evaluate((id) => JSON.parse(localStorage.getItem(`muster:poll:${id}`)).token, pollId);
    await fetch(`${BASE}/api/polls/${pollId}/people/${strangerId}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${strangerToken}` },
    });
    await fresh.close();

    // Ten wrong passwords for one person, and the next try waits, even with the right one.
    const gus = await fetch(`${BASE}/api/polls/${pollId}/people`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Gus', cls: 'warrior', specs: ['protection'], password: 'right-one' }),
    }).then((r) => r.json());
    const claimGus = (password) =>
      fetch(`${BASE}/api/polls/${pollId}/people`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Gus', claim: true, password }),
      }).then((r) => r.status);
    for (let i = 0; i < 10; i++) assert.equal(await claimGus(`wrong-${i}`), 403);
    assert.equal(await claimGus('right-one'), 429, 'too many wrong passwords and claiming waits');
    await fetch(`${BASE}/api/polls/${pollId}/people/${gus.person.id}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${gus.token}` },
    });
  }

  // ---- A poll where everyone answers through Discord ----
  if (discord) {
    const locked = await fetch(`${BASE}/api/polls`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Discord only',
        mode: 'weekly',
        days: ['w4'],
        start: 1200,
        end: 1380,
        slot: 30,
        tz: 'America/Chicago',
        classes: ['mage', 'priest'],
        discordOnly: true,
      }),
    }).then((r) => r.json());
    const byName = await fetch(`${BASE}/api/polls/${locked.id}/people`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Zed', cls: 'mage', specs: ['frost'] }),
    });
    assert.equal(byName.status, 403, 'a name alone can’t answer');
    const only = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'America/Chicago' });
    await only.addInitScript(() => localStorage.setItem('muster:tour', 'done'));
    const p8 = await only.newPage();
    watch(p8, 'discord-only');
    await p8.goto(`${BASE}/e/${locked.id}`);
    await p8.locator('.paint .cell[data-key="w4/1200"]').click();
    assert.equal(await p8.locator('#join-name').count(), 0, 'no name field, only Discord');
    assert.match(await p8.locator('.join').innerText(), /asks everyone to sign in with Discord/);
    await shot(p8, '04f-phone-discord-only');
    discordUser = { id: '408123456789012345', username: 'zed', global_name: 'Zed' };
    await p8.click('.join button:text("sign in with discord")');
    await p8.waitForSelector('.discord-joined');
    assert.deepEqual(await marks(p8, 'w4'), { 'w4/1200': 2 }, 'the times marked before Discord are kept');
    await p8.fill('#join-name', 'Zedfrost');
    await p8.click('.join .class-chip:text-is("mage")');
    await p8.click('.join .class-chip:text-is("frost")');
    await p8.click('button:text("save my times")');
    await p8.waitForSelector('.mine-facts');
    await unfold(p8, 'Sign-in');
    assert.match(await p8.locator('.my-lock').innerText(), /linked to Discord/);
    assert.match(await p8.locator('.topbar-discord-name').innerText(), /Zed/, 'topbar shows app-wide Discord session');

    // App-wide Discord session: visiting another hub where Zed already has an unlinked row auto-links them without OAuth.
    const zedUnlinked = await fetch(`${BASE}/api/polls/${pollId}/people`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Zed', cls: 'mage', specs: ['frost'] }),
    }).then((r) => r.json());
    await p8.evaluate(
      ({ id, personId, token }) => localStorage.setItem(`muster:poll:${id}`, JSON.stringify({ personId, token })),
      { id: pollId, personId: zedUnlinked.person.id, token: zedUnlinked.token },
    );
    await p8.goto(pollUrl);
    await p8.waitForSelector('.notice:has-text("Linked to Discord as Zed")');
    const afterSync = await fetch(`${BASE}/api/polls/${pollId}`).then((r) => r.json());
    assert.equal(afterSync.people.find((p) => p.id === zedUnlinked.person.id)?.discord, true, 'auto-linked on second hub');
    await fetch(`${BASE}/api/polls/${pollId}/people/${zedUnlinked.person.id}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${zedUnlinked.token}` },
    });
    await only.close();
  }

  // ---- Two more people, straight through the API ----
  const join = async (name, cls, specs, keys, mark = 2) => {
    const r = await fetch(`${BASE}/api/polls/${pollId}/people`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, cls, specs }),
    }).then((x) => x.json());
    await fetch(`${BASE}/api/polls/${pollId}/people/${r.person.id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${r.token}` },
      body: JSON.stringify({ marks: Object.fromEntries(keys.map((k) => [k, mark])) }),
    });
  };
  const span = (day, from, to) => {
    const out = [];
    for (let m = from; m < to; m += 30) out.push(`${day}/${m}`);
    return out;
  };
  await join('Cy', 'mage', ['frost'], [...span('w3', 1230, 1440), ...span('w4', 1200, 1500)]);
  await join('Dee', 'priest', ['holy', 'shadow'], [...span('w4', 1200, 1440), ...span('w2', 1290, 1500)]);
  // The server holds the same rules: no class, no answer.
  const noClass = await fetch(`${BASE}/api/polls/${pollId}/people`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Eve' }),
  });
  assert.equal(noClass.status, 400, 'joining a poll with classes needs a class');
  const threeSpecs = await fetch(`${BASE}/api/polls/${pollId}/people`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Eve', cls: 'priest', specs: ['holy', 'shadow', 'discipline'] }),
  });
  assert.equal(threeSpecs.status, 400, 'and at most two specs');

  await p2.goto(pollUrl);
  await p2.waitForSelector('.heat .cell');
  await p2.locator('.heat .cell[data-key="w4/1290"]').hover();
  await p2.waitForSelector('.slot-detail-head');
  await shot(p2, '04-desk-berlin');
  await goTab(p2, 'best');
  await shot(p2, '04b-desk-best');
  await goTab(p2, 'group');
  // Level 60 or not: Faye ticked it on saving, Bo didn't, so Bo shows as levelling until they tick it.
  assert.equal(await p2.locator('.people-list li', { hasText: 'Faye' }).locator('.levelling').count(), 0, 'a 60 isn’t marked');
  assert.equal(await p2.locator('.people-list li', { hasText: 'Bo' }).locator('.levelling').innerText(), 'levelling', 'not 60 yet shows');
  await p2.locator('.people-list').screenshot({ path: `${SHOTS}04h-desk-levelling.png` });
  await goTab(p2, 'mine');
  await unfold(p2, 'Class and specs');
  assert.equal(await p2.locator('.my-level input').isChecked(), false);
  await p2.check('.my-level input');
  await p2.waitForFunction(
    async (url) => (await (await fetch(url)).json()).people.some((p) => p.name === 'Bo' && p.level60 === true),
    `${BASE}/api/polls/${pollId}`,
  );
  await goTab(p2, 'group');
  assert.equal(await p2.locator('.people-list li', { hasText: 'Bo' }).locator('.levelling').count(), 0, 'ticked on their own tab later');
  // On a desktop, pointing at a person or a window moves neither the grid nor the People heading.
  const places = () =>
    p2.evaluate(() => {
      const top = (s) => document.querySelector(s).getBoundingClientRect().top;
      return {
        hint: document.querySelector('.group-hint').offsetHeight,
        grid: Math.round(top('.group-main .heat') - top('.group-main')),
        people: Math.round(top('.group-side .sub-heading') - top('.group-side') + document.querySelector('.group-side').scrollTop),
      };
    });
  await p2.mouse.move(0, 0);
  const still = await places();
  assert.ok(still.hint > 15, `the empty hint still holds its line (${still.hint}px)`);
  await p2.locator('.people-list li', { hasText: 'Cy' }).hover();
  assert.match(await p2.locator('.group-hint').innerText(), /^Outlined: when Cy is free/);
  assert.deepEqual(await places(), still, 'tracing someone moves nothing');
  await p2.locator('.group-main .heat .cell').first().hover();
  await p2.locator('.slot-detail-head').waitFor();
  assert.deepEqual(await places(), still, 'and neither does pointing at a window');
  await p2.mouse.move(0, 0);

  // ---- Back on the phone: everyone, then best times ----
  await p1.reload();
  await p1.waitForSelector('.hub-tabs');
  await goTab(p1, 'group');
  await tap(p1, cdp, '.heat .cell[data-key="w4/1290"]');
  const detail = await p1.locator('.slot-detail').innerText();
  assert.match(detail, /3 of 4 free/, `slot detail counts (got ${detail})`);
  assert.match(detail, /8:30pm server/, 'with the realm’s Central time beside it');
  assert.equal(await p1.locator('.composition').innerText(), 'Of the 4: 2 priests, 1 paladin, 1 mage', 'everyone shows the class makeup');
  await shot(p1, '05-everyone-phone');

  // ---- Yourself against everyone: how long each person is free when you are, and tracing times ----
  const asked = await fetch(`${BASE}/api/polls/${pollId}`).then((r) => r.json());
  const faye = asked.people.find((p) => p.name === 'Faye');
  const hours = (m) => (m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m`.replace(/^0h /, '') : `${m / 60}h`);
  const others = asked.people.filter((p) => p.id !== faye.id && Object.keys(p.marks).length > 0);
  const sharedWith = Object.fromEntries(
    others.map((p) => [p.name, Object.keys(faye.marks).filter((k) => p.marks[k]).length * asked.poll.slot]),
  );
  assert.ok(Object.values(sharedWith).some((m) => m > 0), 'someone shares time with Faye');
  for (const [name, minutes] of Object.entries(sharedWith)) {
    assert.equal(
      await p1.locator('.people-list li', { hasText: name }).locator('.with-you').innerText(),
      minutes === 0 ? 'never free when you are' : `${hours(minutes)} with you`,
      `${name} says how long they're free when Faye is`,
    );
  }
  assert.equal(await p1.locator('.people-list li', { hasText: 'Faye' }).locator('.with-you').count(), 0, 'not shown against yourself');
  const hintHeight = (await p1.locator('.group-hint').boundingBox()).height;
  await tap(p1, cdp, '.legend .toggle:text("my times")');
  assert.equal(await p1.locator('.legend .toggle').getAttribute('aria-pressed'), 'true');
  assert.equal(await p1.locator('.group-hint').innerText(), 'Outlined: when you’re free.');
  assert.equal(await p1.locator('.heat .cell[data-outline="2"]').count(), 12, 'my times traces your available slots');
  assert.equal(await p1.locator('.heat .cell[data-outline="1"]').count(), 1, 'and your if-needed one');
  const boAnswers = asked.people.find((p) => p.name === 'Bo');
  await tap(p1, cdp, '.people-list li:has-text("Bo") .toggle:text("show")');
  assert.equal(await p1.locator('.legend .toggle').getAttribute('aria-pressed'), 'false', 'showing someone else lets go of yours');
  assert.equal(
    await p1.locator('.group-hint').innerText(),
    `Outlined: when Bo is free, ${hours(sharedWith.Bo)} of it with you.`,
    'a tap pins someone’s times, on a phone too',
  );
  assert.equal(await p1.locator('.heat .cell[data-outline="2"]').count(), Object.keys(boAnswers.marks).length, 'Bo’s times are traced');
  assert.equal((await p1.locator('.group-hint').boundingBox()).height, hintHeight, 'the hint keeps to one line, so the grid holds still');
  await shot(p1, '05b-with-you-phone');
  await tap(p1, cdp, '.people-list li:has-text("Bo") .toggle:text("show")');
  assert.equal(await p1.locator('.heat .cell[data-outline]').count(), 0, 'a second tap lets go');
  assert.equal(await p1.locator('.group-hint').innerText(), 'Tap a window to see who’s free.');

  await goTab(p1, 'best');
  await p1.waitForSelector('.best-item');
  const top = await p1.locator('.best-item').first().innerText();
  assert.match(top, /Thursday/, `best window is Thursday (got ${top})`);
  assert.equal(await p1.locator('.best-item').first().locator('.best-classes').innerText(), '2 priests, 1 mage', 'a best window shows the classes of who can come');
  assert.match(await p1.locator('.best-item').first().locator('.best-server').innerText(), /server time$/, 'and its time on the server');
  assert.match(await p1.locator('.best-item').first().locator('.roles-count').innerText(), /0\s*tank\s+2\s*healer\s+2\s*dps/, 'and its roles, counted from specs');
  await shot(p1, '06-best-phone');
  await p1.locator('.best-item').first().locator('button:text("copy for discord")').click();
  await p1.waitForSelector('.best-item button:text("copied")');
  const clip = await p1.evaluate(() => navigator.clipboard.readText());
  assert.match(clip, /^\*\*Raid nights\*\* · <t:\d+:F> – <t:\d+:t> \(<t:\d+:R>\)$/, `discord text (got ${clip})`);

  // "Must come": only windows with Cy.
  await goTab(p1, 'group');
  await p1.locator('.people-list li', { hasText: 'Cy' }).locator('button:text("must come")').click();
  await goTab(p1, 'best');
  const withCy = await p1.locator('.best-item').allInnerTexts();
  const notFree = await p1.locator('.best-missing .event-line:first-child > span:last-child').allInnerTexts();
  assert.ok(withCy.length > 0 && notFree.every((t) => !/\bCy\b/.test(t)), 'every window includes Cy');

  // ---- Lock it in: the maker picks the top time, and it becomes the raid ----
  await p1.locator('.best-item').first().locator('button:text("lock in this time")').click();
  await p1.locator('.best-item').first().locator('button:text("locked in")').waitFor();
  const guildCard = await openRaid(p1, 'Guild raid', 'Raid nights');
  assert.match(await guildCard.locator('.raid-when').innerText(), /^Thursdays, /, 'the raid repeats on its night');
  assert.match(await guildCard.locator('.raid-when').innerText(), /server time$/);
  assert.equal(await guildCard.locator('.event-nights button').count(), 4, 'and the nights coming up');
  await guildCard.locator('.raid-foot button:text("call off night")').click();
  await guildCard.locator('.event-nights button[data-off]').waitFor();
  const [download] = await Promise.all([p1.waitForEvent('download'), guildCard.locator('.raid-foot button:text("add to calendar")').click()]);
  const ics = readFileSync(await download.path(), 'utf8');
  assert.match(ics, /RRULE:FREQ=WEEKLY/, 'the calendar file repeats weekly');
  assert.match(ics, /EXDATE;TZID=America\/New_York:/, 'without the night called off');
  await p1.evaluate(() => window.scrollTo(0, 0));
  await shot(p1, '06b-raid-phone');
  await p2.goto(pollUrl);
  const guildCardDesk = await openRaid(p2, 'Guild raid', 'Raid nights');
  assert.match(await guildCardDesk.locator('.raid-when').innerText(), /^[A-Z][a-z]+days, \d{2}:\d{2}/, 'Berlin sees the raid on its own night and 24-hour clock');
  assert.equal(await guildCardDesk.locator('.raid-foot button:text("call off"), .raid-foot button:text("remove weekly raid")').count(), 0, 'only the maker can change the raid');

  // ---- Teams: the maker splits everyone into raid teams on the roster, each with its own time ----
  const hubAdmin = await p1.evaluate((id) => JSON.parse(localStorage.getItem(`muster:poll:${id}`)).admin, pollId);
  const stateNow = () => fetch(`${BASE}/api/polls/${pollId}`).then((r) => r.json());
  /** A team as the Worker holds it, with its own members' names. */
  const teamNamed = async (name) => {
    const state = await stateNow();
    const team = state.teams.find((t) => t.name === name);
    return team && { ...team, names: team.members.map((id) => state.people.find((p) => p.id === id).name).sort() };
  };
  const toast = p1.locator('.toast:not([hidden])');
  const said = (text) => toast.filter({ hasText: text }).waitFor();
  const address = (page) => Object.fromEntries(new URL(page.url()).searchParams);
  /** A team's sheet, from its own page. */
  const teamSheet = async (name) => {
    if (!(await heading(p1, name).count())) await pickTeam(p1, name);
    await p1.locator('.roster button:text-is("times and settings")').click();
    return sheetOn(p1);
  };
  const newTeam = async (name, size, { groups = false } = {}) => {
    await showGuild(p1);
    await p1.locator('.roster button:text-is("new team")').click();
    await sheetOn(p1).getByLabel('Name', { exact: true }).fill(name);
    await sheetOn(p1).locator(`.segmented[aria-label="Raid size"] button:text("${size} players")`).click();
    if (groups) await sheetOn(p1).getByLabel('It also raids in smaller groups').check();
  };
  /** Makes it, and lands on its page. */
  const make = async (name) => {
    await sheetOn(p1).locator('button:text("make the team")').click();
    await heading(p1, name).waitFor();
  };
  await goTab(p1, 'teams');
  await newTeam('Thursday 10', 10);
  await typeCheck(p1, 'team-form');
  await make('Thursday 10');
  assert.deepEqual(address(p1), { view: 'teams', team: (await teamNamed('Thursday 10')).id }, 'the address says which roster is open');
  assert.deepEqual(await whole(p1).locator('h3 > span:first-child').allInnerTexts(), ['tanks', 'healers', 'dps'], 'the team reads in role columns');
  assert.equal(await p1.locator('[aria-label="Show the roster as"]').count(), 0, 'a team with no groups has no switch');
  // An open seat takes someone who can play it, and anyone can be placed from their own sheet.
  await fillSeat(p1, whole(p1), 'a healer', 'Dee');
  await fillSeat(p1, whole(p1), 'dps', 'Cy');
  await place(p1, 'Bo', 'Thursday 10'); // the only team is "Team" in the sheet
  await said('Bo is on Thursday 10');
  await toast.locator('button:text("undo")').waitFor(); // the message and its way back outlast the sheet
  await pickTeam(p1, 'Thursday 10');
  assert.equal(await p1.locator('.roster-pick button').first().innerText(), 'Thursday 10 3/10', 'the roster counts toward the size');
  assert.equal(await p1.locator('.team-facts .seats').getAttribute('aria-label'), '0 of 2 tanks, 2 of 3 healers, 1 of 5 dps');
  assert.deepEqual((await teamNamed('Thursday 10')).names, ['Bo', 'Cy', 'Dee'], 'every change is saved as it’s made');

  // Dee also plays shadow: on this team she counts as dps, and one press puts it back.
  const deeIn = (role) => whole(p1).filter({ has: p1.locator(`h3 span:text-is("${role}")`) }).locator('.seat-row', { has: named(p1, 'Dee') });
  const deeSpec = async (spec) => {
    const sheet = await openPerson(p1, 'Dee');
    await sheet.locator(`.pick:has(h3:text-is("In Thursday 10")) .chip:text-is("${spec}")`).click();
    await sheet.locator(`.chip[aria-pressed="true"]:text-is("${spec}")`).waitFor();
    await shut(p1);
    await pickTeam(p1, 'Thursday 10');
  };
  assert.match(await deeIn('healers').innerText(), /can dps/, 'a row says what else they can play');
  await deeSpec('dps, shadow');
  await deeIn('dps').waitFor();
  assert.equal(await deeIn('healers').count(), 0);
  assert.match(await deeIn('dps').innerText(), /can heal/);
  await shot(p1, '06c-team-main-spec-phone');
  await toast.locator('button:text("undo")').click();
  await deeIn('healers').waitFor();
  await deeSpec('dps, shadow');
  const afterSpec = await stateNow();
  const deeSaved = afterSpec.people.find((p) => p.name === 'Dee');
  assert.deepEqual(deeSaved.specs, ['holy', 'shadow'], 'team changes leave the profile untouched');
  assert.equal(afterSpec.teams.find((t) => t.name === 'Thursday 10').specByMember[deeSaved.id], 'shadow');
  await deeSpec('healer, holy');
  await deeIn('healers').waitFor();

  // ---- Its regular time: picked from the hours of the people on it ----
  let sheet = await teamSheet('Thursday 10');
  await sheet.locator('button:text("add a regular time")').click();
  await sheet.getByLabel('Raid name').fill('Thursday 10');
  const bestSlot = sheet.locator('.slot-pick').first();
  await bestSlot.waitFor();
  assert.equal(await bestSlot.locator('.muted').innerText(), '3 of 3', 'best times for the team reads only its members');
  assert.match(await bestSlot.innerText(), /^Thursdays, /);
  await bestSlot.click();
  await typeCheck(p1, 'regular-time');
  await sheet.locator('button:text-is("save")').click();
  await sheet.locator('.lines li', { hasText: 'Thursday 10' }).waitFor();
  await shut(p1);
  assert.match(await p1.locator('.team-facts').innerText(), /Thursdays, /, 'the team’s page says when it raids');

  // A second team sharing Bo and Cy.
  await newTeam('Alt run', 10);
  await make('Alt run');
  await p1.locator('.roster-pick button', { hasText: 'others' }).click();
  assert.equal(
    await p1.locator('.roster-cols > .others .seat-row', { has: named(p1, 'Bo') }).locator('.seat-note').innerText(),
    'Thursday 10',
    'who is already on a team says which',
  );
  await p1.locator('.roster-pick button', { hasText: 'Alt run' }).click();
  // By keyboard: Enter on a name takes them, and focus goes back to the seat for the next.
  await whole(p1).locator('.seat-open:text-is("add dps")').focus();
  await p1.keyboard.press('Enter');
  await sheetOn(p1).locator('.seat-row', { has: named(p1, 'Cy') }).focus();
  await p1.keyboard.press('Enter');
  await whole(p1).locator('.seat-row', { has: named(p1, 'Cy') }).waitFor();
  assert.equal(await p1.evaluate(() => document.activeElement.textContent), 'add dps', 'focus comes back to the seat');
  await fillSeat(p1, whole(p1), 'a healer', 'Bo');
  await fillSeat(p1, whole(p1), 'a healer', 'Dee');
  await place(p1, 'Dee', 'Alt run'); // pressed again, it takes them off
  await pickTeam(p1, 'Alt run');
  assert.equal(await whole(p1).locator('.seat-row', { has: named(p1, 'Dee') }).count(), 0);
  assert.deepEqual((await teamNamed('Alt run')).names, ['Bo', 'Cy'], 'someone taken off is gone from it');
  assert.deepEqual((await teamNamed('Thursday 10')).names, ['Bo', 'Cy', 'Dee'], 'and only from it');
  await shot(p1, '06c-roster-phone');
  // Alt run's time is a locked-in team raid, as hubs made before the roster have. It clashes with
  // Thursday 10's weekly event, and the sheet changes it where it is.
  const locked = await fetch(`${BASE}/api/polls/${pollId}/teams/${(await teamNamed('Alt run')).id}/raid`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'x-admin-token': hubAdmin },
    body: JSON.stringify({ start: 'w4/1260', minutes: 180 }),
  });
  assert.equal(locked.status, 200);
  await p1.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const clash = p1.locator('.team-facts .error');
  await clash.waitFor();
  assert.match(await clash.innerText(), /^(Bo and Cy|Cy and Bo) also in Thursday 10 then$/, 'a clash is flagged');
  sheet = await teamSheet('Alt run');
  await sheet.locator('.lines li button:text("change")').click();
  await sheet.getByLabel('Runs').selectOption('150');
  await sheet.locator('button:text-is("save")').click();
  await sheet.locator('.lines li', { hasText: '9–11:30pm' }).waitFor();
  await shut(p1);
  assert.equal((await teamNamed('Alt run')).raid.minutes, 150, 'the team’s own raid is the one changed');
  assert.deepEqual((await stateNow()).events.map((e) => e.name), ['Thursday 10'], 'and no event is made beside it');

  // A 20 with a 10 inside it: the whole team counts both, and the group has its own column.
  await newTeam('Hyjal 20', 20);
  await make('Hyjal 20');
  const personSheet = await openPerson(p1, 'Faye');
  assert.deepEqual(
    await personSheet.locator('.pick:has(h3:text-is("Teams")) .chip').allInnerTexts(),
    ['Thursday 10', 'Alt run', 'Hyjal 20'],
    'a sheet offers every team',
  );
  await shot(p1, '06c-person-sheet-phone', false); // someone with a note, and a choice for each team
  await shut(p1);
  await place(p1, 'Faye', 'Hyjal 20');
  /** Adds a group from the open team's sheet. */
  const addGroup = async (team, name) => {
    const open = await teamSheet(team);
    await open.locator('.fold summary', { hasText: 'Name and place' }).click();
    await open.locator('button:text("add a group inside it")').click();
    // Escape shuts only the sheet on top, and the team's stays.
    await p1.keyboard.press('Escape');
    await sheetOn(p1).getByLabel('Group name').waitFor({ state: 'detached' });
    assert.equal(await sheetOn(p1).count(), 1, 'the team’s sheet is still open');
    await open.locator('button:text("add a group inside it")').click();
    await sheetOn(p1).last().getByLabel('Group name').fill(name);
    await sheetOn(p1).last().locator('button:text-is("add the group")').click();
    await said(`Added ${name}`);
    await shut(p1);
  };
  await addGroup('Hyjal 20', 'Murky 10');
  await showAs(p1, 'groups');
  await column(p1, 'Murky 10').locator('.seat-open:text-is("add a tank")').click();
  const elsewhere = sheetOn(p1).locator('.pick', { has: p1.locator('h3:text-is("Already on Hyjal 20")') });
  assert.deepEqual(await elsewhere.locator('.who').allInnerTexts(), ['Faye'], 'a group’s seat offers the team’s own people apart');
  await elsewhere.locator('.seat-row').click();
  await column(p1, 'Murky 10').locator('.seat-row', { has: named(p1, 'Faye') }).waitFor();
  await fillSeat(p1, column(p1, 'Murky 10'), 'a healer', 'Bo');
  await fillSeat(p1, column(p1, 'Murky 10'), 'dps', 'Cy');
  // A group can hold groups of its own, opened the same way; someone is moved into one, and back.
  await column(p1, 'Murky 10').locator('.team-open').click();
  await heading(p1, 'Murky 10').waitFor();
  await addGroup('Murky 10', 'Murky five');
  await showAs(p1, 'groups');
  await column(p1, 'Murky five').locator('.team-open').click();
  await heading(p1, 'Murky five').waitFor();
  assert.deepEqual(await p1.locator('.crumbs button').allInnerTexts(), ['Hyjal 20', 'Murky 10'], 'the trail leads back up');
  assert.deepEqual(
    await p1.locator('.team-nav button:not(:text-is("all teams"))').allInnerTexts(),
    (await fetch(`${BASE}/api/polls/${pollId}`).then((r) => r.json())).teams.filter((t) => !t.parent).map((t) => t.name),
    'and every team is a tap away, whichever is open',
  );
  assert.equal(address(p1).team, (await teamNamed('Murky five')).id);
  await p1.locator('.roster-pick button', { hasText: 'others' }).click();
  await p1.locator('.roster-cols > .others .seat-row', { has: named(p1, 'Cy') }).click();
  await sheetOn(p1).locator('.pick:has(h3:text-is("Group in Murky 10")) .chip:text-is("Murky five")').click();
  await sheetOn(p1).locator('.chip[aria-pressed="true"]:text-is("Murky five")').waitFor();
  await shut(p1);
  const nested = async () => [(await teamNamed('Murky five')).names, (await teamNamed('Murky 10')).names];
  assert.deepEqual(await nested(), [['Cy'], ['Bo', 'Faye']], 'moved one deeper');
  await toast.locator('button:text("undo")').click();
  await whole(p1).locator('.seat-row', { has: named(p1, 'Cy') }).waitFor({ state: 'detached' });
  assert.deepEqual(await nested(), [[], ['Bo', 'Cy', 'Faye']], 'and undone');
  await p1.goBack();
  await heading(p1, 'Murky 10').waitFor(); // back goes to the roster that was open
  const five = await fetch(`${BASE}/api/polls/${pollId}/teams/${(await teamNamed('Murky five')).id}`, { method: 'DELETE', headers: { 'x-admin-token': hubAdmin } });
  assert.equal(five.status, 200);
  await p1.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await p1.locator('[aria-label="Show the roster as"]').waitFor({ state: 'detached' });
  await p1.locator('.crumbs button:text-is("Hyjal 20")').click();
  await heading(p1, 'Hyjal 20').waitFor();
  await showAs(p1, 'whole team');
  await p1.locator('.roster-pick button', { hasText: 'Hyjal 20' }).click(); // a phone is still on "others", picked a level down
  const seatedRows = whole(p1).locator('.seat-row:not(.seat-open)');
  assert.deepEqual(await seatedRows.locator('.seat-note').allInnerTexts(), ['Murky 10', 'Murky 10', 'Murky 10'], 'the 20 counts its group’s people, and says where they are');
  // Open spots: an organizer holds a healer seat, and a visitor sees it too.
  await whole(p1).locator('.seat-open:text-is("add a healer")').click();
  await sheetOn(p1).locator('.fold summary').click();
  await sheetOn(p1).locator('button:text("hold the seat")').click();
  await sheetOn(p1).waitFor({ state: 'detached' });
  const held = whole(p1).locator('.seat-open', { hasText: 'held' });
  await held.waitFor();
  await p2.reload();
  await goTab(p2, 'teams');
  await pickTeam(p2, 'Hyjal 20');
  await p2.locator('.seat-open:disabled', { hasText: 'held' }).waitFor();
  assert.equal(await p2.locator('.roster [aria-label="Show"]').count(), 0);
  assert.doesNotMatch(await p2.locator('.roster').innerText(), /not on Discord/, 'and never who hasn’t linked Discord');
  await shot(p2, '06d-teams-hierarchy-desk');
  // Someone new takes the held seat: added to the guild, then seated, and the seat stops being held.
  await showGuild(p1);
  await rosterView(p1, 'everyone');
  await p1.locator('.roster button:text-is("add someone")').click();
  await sheetOn(p1).locator('input[id^="org-name"]').fill('Moss');
  await sheetOn(p1).locator('.class-chip:text-is("priest")').click();
  await sheetOn(p1).locator('.class-chip:text-is("holy")').click();
  await sheetOn(p1).locator('button:text-is("add to the guild")').click();
  await sheetOn(p1).waitFor({ state: 'detached' });
  if (discord) {
    await p1.locator('[aria-label="Show"] button', { hasText: 'not on Discord' }).click();
    await p1.locator('.everyone .seat-row', { has: named(p1, 'Moss') }).waitFor();
  }
  await pickTeam(p1, 'Hyjal 20');
  await held.click();
  await sheetOn(p1).locator('.seat-row', { has: named(p1, 'Moss') }).click();
  await held.waitFor({ state: 'detached' });
  if (discord) assert.match(await whole(p1).locator('.seat-row', { has: named(p1, 'Moss') }).innerText(), /not on Discord/, 'an officer’s row says so');
  assert.equal(await seatedRows.count(), 4);
  const hyjal = await teamNamed('Hyjal 20');
  assert.equal(hyjal.spots, undefined, 'and the seat is no longer held');
  assert.deepEqual(hyjal.names, ['Moss']);
  const mossId = (await stateNow()).people.find((x) => x.name === 'Moss').id;
  const dropped = await fetch(`${BASE}/api/polls/${pollId}/people/${mossId}`, { method: 'DELETE', headers: { 'x-admin-token': hubAdmin } });
  assert.equal(dropped.status, 200, 'Moss is taken out of the hub again');
  // Deleting the parent team leaves its sub-group intact as a team of its own, then clean that up too.
  const deleteTeam = async (name) => {
    const open = await teamSheet(name);
    await open.locator('button:text-is("delete team")').click();
    await open.locator('button:text-is("delete it")').click();
    await heading(p1, 'Roster').waitFor();
    await p1.locator(`.team-row-name:text-is("${name}")`).waitFor({ state: 'detached' });
  };
  await deleteTeam('Hyjal 20');
  await pickTeam(p1, 'Murky 10');
  assert.equal((await teamNamed('Murky 10')).parent, undefined);
  await deleteTeam('Murky 10');
  assert.deepEqual(await p1.locator('.team-row-name').allInnerTexts(), ['Thursday 10', 'Alt run']);
  assert.equal(await p1.locator('.loose .who:text-is("Faye")').count(), 1, 'whoever is on no team is listed under the teams');
  await p1.evaluate(() => window.scrollTo(0, 0));
  await shot(p1, '06c-teams-phone');
  // Each team's time stays readable at every phone width.
  await pickTeam(p1, 'Thursday 10');
  const phoneSize = p1.viewportSize();
  await p1.setViewportSize({ width: 420, height: phoneSize.height });
  await typeCheck(p1, 'team-directory');
  for (const width of [320, 360, 390, 420]) {
    await p1.setViewportSize({ width, height: phoneSize.height });
    assert.ok(await p1.locator('.team-facts p', { hasText: 'Thursdays' }).isVisible(), `the time shows at ${width}`);
  }
  await p1.setViewportSize(phoneSize);
  // From someone's sheet an organizer goes to a night they're on, and back.
  const fromRoster = p1.url();
  await whole(p1).locator('.seat-row', { has: named(p1, 'Cy') }).click();
  sheet = sheetOn(p1);
  await sheet.locator('.fold summary', { hasText: 'Coming up' }).click();
  await sheet.locator('.lines button', { hasText: 'Alt run' }).first().click();
  await p1.locator('.raid-alone .team[aria-label="Alt run"]').waitFor();
  assert.equal(await p1.locator('#tab-raids').getAttribute('aria-selected'), 'true', 'a night from the roster opens its raid');
  await p1.goBack();
  await heading(p1, 'Thursday 10').waitFor();
  assert.equal(p1.url(), fromRoster, 'and back returns to the same roster');

  await p2.goto(pollUrl);
  await p2.locator('.raid-row').first().waitFor();
  assert.equal(await p2.locator('#tab-raids').getAttribute('aria-selected'), 'true', 'raids tab is default once a team raid is locked');
  await p2.click('#tab-teams');
  await showGuild(p2);
  const officersOnly = '.seat-open:not(:disabled), .roster button:text-is("new team"), .roster button:text-is("add someone"), .roster button:text-is("times and settings"), .roster button:text-is("divide into groups"), .roster-cols > .others';
  assert.equal(await p2.locator(officersOnly).count(), 0, 'only the maker changes teams');
  await pickTeam(p2, 'Thursday 10');
  assert.equal(await p2.locator(officersOnly).count(), 0);
  // A member reads when it raids, and the time leads to the raid.
  assert.match(await p2.locator('.team-facts').innerText(), /Thursday 10: Fridays, \d{2}:\d{2}.*server/, 'in Berlin’s own time, with the server’s');
  await p2.locator('.team-facts .fact-time').click();
  await p2.locator('.raid-alone .team[aria-label="Thursday 10"] .raid-body').waitFor();
  await p2.goBack();
  await heading(p2, 'Thursday 10').waitFor();
  // The roster tab goes back to where the page opens, their own team, and the address goes with it.
  await pickTeam(p2, 'Alt run');
  await p2.click('#tab-teams');
  await heading(p2, 'Thursday 10').waitFor();
  assert.equal(address(p2).team, undefined, 'the address no longer names the team left');
  await shot(p2, '06d-teams-desk');
  await p2.reload();
  await p2.waitForSelector('#panel-teams');
  await p2.locator('#tab-teams').press('Home');
  await p2.waitForSelector('#panel-raids');
  await p2.locator('#tab-raids').press('End');
  await p2.waitForSelector('#panel-availability');
  await p2.locator('#tab-availability').press('ArrowLeft');
  await p2.waitForSelector('#panel-teams');
  assert.equal(await p2.locator('.hub-tabs [tabindex="0"]').count(), 1);

  // ---- A 20 that runs as two 10s: a move between them, its undo, and a stale save ----
  await newTeam('Onyxia', 20, { groups: true });
  await make('Onyxia'); // and is asked about its groups straight away
  await sheetOn(p1).locator('button:text-is("add the groups")').click();
  await said('Added Onyxia 1 and Onyxia 2');
  await sheetOn(p1).waitFor({ state: 'detached' });
  await column(p1, 'Onyxia 2').waitFor({ state: 'attached' });
  assert.equal(await p1.locator('[aria-label="Show the roster as"]').count(), 1, 'a divided team has the switch');
  assert.deepEqual((await p1.locator('.roster-pick button').allInnerTexts()).slice(0, 2), ['Onyxia 1 0/10', 'Onyxia 2 0/10']);
  await fillSeat(p1, column(p1, 'Onyxia 1'), 'a healer', 'Bo');
  const officer = await browser.newContext({ viewport: { width: 1366, height: 900 }, timezoneId: 'America/New_York' });
  await officer.addInitScript(([key, value]) => {
    localStorage.setItem('muster:tour', 'done');
    localStorage.setItem(key, value);
  }, [`muster:poll:${pollId}`, JSON.stringify({ admin: hubAdmin })]);
  const second = await officer.newPage();
  watch(second, 'second officer');
  await second.goto(`${pollUrl}?view=roster`);
  await pickTeam(second, 'Onyxia');
  await showAs(second, 'groups');
  const boOn = (team) => column(second, team).locator('.seat-row', { has: named(second, 'Bo') });
  const tens = async () => [(await teamNamed('Onyxia 1')).names, (await teamNamed('Onyxia 2')).names];
  await boOn('Onyxia 1').dragTo(column(second, 'Onyxia 2').locator('.team-col-head'));
  await boOn('Onyxia 2').waitFor();
  assert.deepEqual(await tens(), [[], ['Bo']], 'a drag moves him to the other 10');
  await second.locator('.toast button:text("undo")').click();
  await boOn('Onyxia 1').waitFor();
  assert.deepEqual(await tens(), [['Bo'], []], 'and undo puts him back');
  // The phone moves Bo. This page hasn't read that yet, and its own move of him is turned away.
  await second.route((url) => url.pathname === `/api/polls/${pollId}` && url.searchParams.has('since'), () => {});
  await showAs(second, 'whole team'); // where dragging off the team is
  await place(p1, 'Bo', 'Onyxia 2', /^Group in Onyxia$/);
  const beforeStale = await stateNow();
  const logged = errors.length;
  const [stale] = await Promise.all([
    second.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith('/roster')),
    whole(second).locator('.seat-row', { has: named(second, 'Bo') }).dragTo(second.locator('.roster-cols > .others')),
  ]);
  assert.equal(stale.status(), 409);
  await second.locator('.toast', { hasText: 'Someone else has changed this roster.' }).waitFor();
  await whole(second).locator('.seat-row', { hasText: 'Onyxia 2', has: named(second, 'Bo') }).waitFor(); // and it shows what's there now
  assert.deepEqual((await stateNow()).teams, beforeStale.teams, 'with nothing changed');
  errors.splice(logged); // Chrome logs the refused request; that one is meant.
  await officer.close();
  for (const name of ['Onyxia 1', 'Onyxia 2', 'Onyxia']) {
    const res = await fetch(`${BASE}/api/polls/${pollId}/teams/${(await teamNamed(name)).id}`, { method: 'DELETE', headers: { 'x-admin-token': hubAdmin } });
    assert.equal(res.status, 200);
  }

  // ---- Sign-ups: Bo says in from the raids tab; Faye, not on the team, signs up from its card ----
  const t10 = await openRaid(p2, 'Thursday 10');
  await t10.locator('.raid-answer button:text-is("in")').click();
  await t10.locator('.raid-answer button[aria-pressed="true"]:text-is("in")').waitFor();
  assert.match(await t10.locator('.event-roster').innerText(), /Bo \(you\)/, 'Bo is seated');
  assert.match(await t10.locator('.event-quiet').innerText(), /Cy.*Dee|Dee.*Cy/, 'and Cy and Dee haven’t answered');
  assert.equal(await t10.locator('.event button:text("bench"), .event-seats').count(), 0, 'only the maker moves people');
  await p1.reload();
  const t10Maker = await openRaid(p1, 'Thursday 10');
  await t10Maker.locator('.raid-answer button:text-is("in")').click();
  await t10Maker.locator('.event-roster :text("Faye")').waitFor();
  assert.match(await t10Maker.locator('.event-roster').innerText(), /Faye \(you\) guild/, 'anyone in the guild can sign up, marked as such');
  // Late, by how much.
  await t10.locator('.raid-answer button:text-is("late")').click();
  await t10.locator('select[aria-label="How late"]').waitFor();
  await t10.locator('select[aria-label="How late"]').selectOption('30');
  await t10.locator('.event-roster :text("30 min late")').waitFor();
  // The maker benches Faye for the night, and puts her back.
  await p1.reload();
  await openRaid(p1, 'Thursday 10');
  await t10Maker.locator('button:text-is("edit seats and specs")').click();
  await t10Maker.locator('.event-person', { hasText: 'Faye' }).locator('button:text("bench")').click();
  await t10Maker.locator('.event-line:has-text("standby") :text("Faye")').waitFor();
  await p1.evaluate(() => window.scrollTo(0, 0));
  assert.match(await t10Maker.locator('.standby-note').innerText(), /raid lead put you on standby/);
  // The list says standby on that night too, not a plain "in".
  await goTab(p1, 'raids');
  assert.match(await p1.locator('.raid-row, .next-raid').filter({ hasText: 'Thursday 10' }).first().innerText(), /standby/);
  await openRaid(p1, 'Thursday 10');
  await t10Maker.locator('button:text-is("edit seats and specs")').click();
  await shot(p1, '06e-signups-phone');
  await t10Maker.locator('.event-person', { hasText: 'Faye' }).locator('button:text("undo bench")').click();
  await t10Maker.locator('.event-roster :text("Faye")').waitFor();
  await shot(p2, '06f-signups-desk');

  // ---- Groups: the maker splits the night into groups of five, and everyone sees them ----
  await t10Maker.locator('.event-groups-details summary').click();
  const groups = t10Maker.locator('.groups');
  assert.equal(await groups.locator('.group').count(), 2, 'a 10 makes two groups');
  assert.match(await groups.locator('.groups-unplaced').innerText(), /Faye[\s\S]*Bo|Bo[\s\S]*Faye/, 'everyone seated starts unplaced');
  // On the phone: tap Bo, then a free place in group 1.
  await groups.locator('.groups-unplaced .group-person', { hasText: 'Bo' }).tap();
  await groups.locator('.group[data-group="1"] button.group-free').tap();
  await groups.locator('.group[data-group="1"] .group-person', { hasText: 'Bo' }).waitFor();
  assert.equal(await groups.locator('.group[data-group="1"] .group-hints').innerText(), 'priest', 'a group with a priest says so');
  assert.equal(await groups.locator('.group[data-group="1"] .group-meta').textContent(), 'priest, healer', 'with each person’s class and role, in words');
  assert.equal(await groups.locator('.group[data-group="1"] .group-person .role-icon').count(), 1, 'and the role’s icon on their line');
  // Dragged with a mouse: Faye into group 2.
  await groups.locator('.groups-unplaced .group-person', { hasText: 'Faye' }).dragTo(groups.locator('.group[data-group="2"]'));
  await groups.locator('.group[data-group="2"] .group-person', { hasText: 'Faye' }).waitFor();
  assert.equal(await groups.locator('.groups-unplaced').count(), 0, 'no one is left unplaced');
  assert.equal(await groups.locator('.group[data-group="2"] .group-hints').innerText(), 'aura', 'a paladin brings an aura');
  // Tap one, then the other, to swap them.
  await groups.locator('.group-person', { hasText: 'Bo' }).tap();
  await groups.locator('.group-person', { hasText: 'Faye' }).tap();
  await groups.locator('.group[data-group="1"] .group-person', { hasText: 'Faye' }).waitFor();
  assert.match(await groups.locator('.group[data-group="2"]').innerText(), /Bo/, 'tapping two people swaps them');
  await shot(p1, '06g-groups-phone');
  // The Worker holds the rules: only people seated that night go in groups.
  const adminToken = await p1.evaluate((id) => JSON.parse(localStorage.getItem(`muster:poll:${id}`)).admin, pollId);
  const before = await fetch(`${BASE}/api/polls/${pollId}`).then((r) => r.json());
  const t10Raid = before.events.find((e) => e.name === 'Thursday 10');
  const idOf = (name) => before.people.find((p) => p.name === name).id;
  const firstNight = Object.keys(before.groups).find((k) => k.startsWith(`${t10Raid.id}/`)).split('/')[1];
  const asAdmin = { 'content-type': 'application/json', 'x-admin-token': adminToken };
  const notSeated = await fetch(`${BASE}/api/polls/${pollId}/groups/${t10Raid.id}/${firstNight}/${idOf('Dee')}`, {
    method: 'PUT',
    headers: asAdmin,
    body: JSON.stringify({ group: 1 }),
  });
  assert.equal(notSeated.status, 409, 'someone not seated can’t be put in a group');
  // Bo, on a desktop, sees the groups and can't change them.
  await p2.reload();
  await openRaid(p2, 'Thursday 10');
  const boGroups = p2.locator('.team[aria-label="Thursday 10"] .groups');
  await boGroups.waitFor();
  assert.match(await boGroups.locator('.group[data-group="1"]').innerText(), /Faye/, 'another browser sees the groups');
  assert.match(await boGroups.locator('.group[data-group="2"]').innerText(), /Bo \(you\)/);
  assert.equal(await boGroups.locator('button').count(), 0, 'and only the maker arranges them');
  await shot(p2, '06h-groups-desk');

  // ---- A template: this night's groups, laid over the next night ----
  await groups.locator('button:text("save as template")').tap();
  await groups.locator(':text("matches the template")').waitFor();
  // Next week Cy comes and Bo doesn't.
  const nextNight = new Date(Date.parse(`${firstNight}T12:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10);
  const cyIn = await fetch(`${BASE}/api/polls/${pollId}/signups/${t10Raid.id}/${nextNight}/${idOf('Cy')}`, {
    method: 'PUT',
    headers: asAdmin,
    body: JSON.stringify({ status: 'in' }),
  });
  assert.equal(cyIn.status, 200, 'the organizer signs Cy up for the next night');
  await p1.reload();
  await openRaid(p1, 'Thursday 10');
  await t10Maker.locator('.event-nights button').nth(1).tap();
  await t10Maker.locator('.raid-answer button:text-is("in")').tap();
  await t10Maker.locator('.event-roster :text("Faye")').waitFor();
  await t10Maker.locator('.event-groups-details summary').tap();
  assert.match(await groups.locator('.groups-unplaced').innerText(), /Faye[\s\S]*Cy|Cy[\s\S]*Faye/, 'a new night starts unplaced');
  await groups.locator('button:text("use the template")').tap();
  await groups.locator('.group[data-group="1"] .group-person', { hasText: 'Faye' }).waitFor();
  assert.equal(await groups.locator('.group[data-group="2"] .group-person').count(), 0, 'Bo, not coming, is left out');
  assert.match(await groups.locator('.groups-unplaced').innerText(), /Cy/, 'and Cy, new, is unplaced');
  await shot(p1, '06i-groups-template-phone');

  // ---- Dated absences: Bo is away for the next four weeks, so every night counts him out ----
  const nyDate = (days) => {
    const d = new Date(Date.now() + days * 86_400_000);
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(d);
  };
  await goTab(p2, 'mine');
  await unfold(p2, 'Dates away');
  await p2.click('.my-away button:text("add dates away")');
  await p2.fill('.my-away-form input[type="date"] >> nth=0', nyDate(0));
  assert.equal(await p2.locator('.my-away-form input[type="date"]').nth(1).inputValue(), nyDate(0), 'the last night follows the first');
  await p2.fill('.my-away-form input[type="date"] >> nth=1', nyDate(27));
  await p2.fill('.my-away-form .my-away-note input', 'family');
  await p2.click('.my-away-form button:text("save")');
  await p2.waitForSelector('.my-away-list li:has-text("family")');
  // Changing one: the note.
  await p2.click('.my-away-list li button:text("change")');
  await p2.fill('.my-away-form .my-away-note input', 'holidays');
  await p2.click('.my-away-form button:text("save")');
  await p2.waitForSelector('.my-away-list li:has-text("holidays")');
  assert.equal(await p2.locator('.my-away-list li').count(), 1, 'changing keeps one absence');
  // Longer than 60 days is two absences, and the page says so before the Worker does.
  await p2.click('.my-away button:text("add dates away")');
  await p2.fill('.my-away-form input[type="date"] >> nth=0', nyDate(30));
  await p2.fill('.my-away-form input[type="date"] >> nth=1', nyDate(100));
  await p2.click('.my-away-form button:text("save")');
  assert.match(await p2.locator('.my-away .error').innerText(), /at most 60 days/);
  await p2.click('.my-away-form button:text("cancel")');
  assert.equal(await p2.locator('.my-away .error').count(), 0, 'cancelling the form clears its error');
  await p2.locator('.my-away').screenshot({ path: `${SHOTS}06g-away-desk.png` });
  // The Worker holds the same rules: 61 days is refused, and the same dates twice are kept once.
  {
    const bo = await p2.evaluate((id) => JSON.parse(localStorage.getItem(`muster:poll:${id}`)), pollId);
    const put = (absences) =>
      fetch(`${BASE}/api/polls/${pollId}/people/${bo.personId}/absences`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${bo.token}` },
        body: JSON.stringify({ absences }),
      });
    assert.equal((await put([{ from: nyDate(30), to: nyDate(90), note: '' }])).status, 400, 'the Worker refuses 61 days');
    const twice = [{ from: nyDate(0), to: nyDate(27), note: 'holidays' }, { from: nyDate(0), to: nyDate(27), note: 'again' }];
    const saved = await put(twice).then((r) => r.json());
    assert.deepEqual(saved.absences.map((a) => a.note), ['holidays'], 'the same dates twice are one absence');
  }

  // The organizer sees him away on a night he hasn't answered, with the note, and not as unanswered.
  await p1.reload();
  await openRaid(p1, 'Thursday 10');
  const firstNightHead = await t10Maker.locator('.raid-summary').innerText();
  await t10Maker.locator('.event-nights button').nth(1).click();
  await t10Maker.locator('.event-line:has-text("away")').waitFor();
  assert.notEqual(await t10Maker.locator('.raid-summary').innerText(), firstNightHead, 'the head shows the night picked');
  assert.match(await t10Maker.locator('.event-line:has-text("away")').innerText(), /Bo\s[\s\S]*holidays/, 'Bo is away, with his note');
  assert.doesNotMatch(await t10Maker.locator('.event-quiet').innerText(), /Bo/, 'and not among those who haven’t answered');
  await shot(p1, '06h-away-phone');
  // On the first night he said late before he went away, and what he said for a night wins.
  await t10Maker.locator('.event-nights button').nth(0).click();
  assert.match(await t10Maker.locator('.event-roster').innerText(), /Bo/, 'an answer for the night wins over the absence');

  // The organizer's away list: Bo, with the raid nights it touches but not a night answered for, and an
  // absence an officer sets for Cy from the people row, starting three weeks out and running 41 days.
  {
    const tFirst = (await fetch(`${BASE}/api/polls/${pollId}`).then((r) => r.json())).events.find((e) => e.name === 'Thursday 10');
    const t10First = Object.keys((await fetch(`${BASE}/api/polls/${pollId}`).then((r) => r.json())).groups).find((k) => k.startsWith(`${tFirst.id}/`)).split('/')[1];
    const plusDays = (key, n) => new Date(Date.parse(`${key}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
    const cyFrom = plusDays(t10First, 21);
    // Cy answers for the second night of Cy's absence, so that night isn't counted.
    const asOrganizer = { 'content-type': 'application/json', 'x-admin-token': await p1.evaluate((id) => JSON.parse(localStorage.getItem(`muster:poll:${id}`)).admin, pollId) };
    const cyId = (await fetch(`${BASE}/api/polls/${pollId}`).then((r) => r.json())).people.find((x) => x.name === 'Cy').id;
    assert.equal((await fetch(`${BASE}/api/polls/${pollId}/signups/${tFirst.id}/${plusDays(cyFrom, 7)}/${cyId}`, { method: 'PUT', headers: asOrganizer, body: JSON.stringify({ status: 'in' }) })).status, 200);
    await p1.reload();
    await goTab(p1, 'organizer');
    await p1.click('#org-tab-hub');
    const awayList = p1.locator('section[aria-labelledby="org-away"]');
    const boLine = awayList.locator('li', { hasText: 'Bo' });
    await boLine.waitFor();
    assert.match(await boLine.innerText(), /holidays/, 'the list shows Bo’s note');
    assert.match(await boLine.locator('.org-away-nights').innerText(), /\+\d+ more/, 'the raid nights it takes Bo out of, cut with a count');
    assert.equal(await awayList.locator('[role="radiogroup"]').count(), 0, 'no window choice while every absence starts soon');
    // An officer enters Cy's dates from Cy's sheet on the roster.
    await goTab(p1, 'teams');
    const cy = await openPerson(p1, 'Cy');
    await cy.locator('.fold summary', { hasText: 'Dates away' }).click();
    assert.match(await cy.locator('.my-away > .muted').innerText(), /^Cy sees these too\.$/);
    await cy.locator('.my-away button:text("add dates away")').click();
    await cy.locator('.my-away-form input[type="date"] >> nth=0').fill(cyFrom);
    await cy.locator('.my-away-form input[type="date"] >> nth=1').fill(plusDays(cyFrom, 40));
    await cy.locator('.my-away-form button:text("save")').click();
    await cy.locator('.my-away-list li').waitFor();
    await shut(p1);
    assert.match(await p1.locator('.everyone .seat-row', { has: named(p1, 'Cy') }).locator('.seat-note').innerText(), /^away .*–/, 'the row shows the dates');
    await goTab(p1, 'organizer');
    // Cy starts more than two weeks out, so there's a window, and it begins on the near one.
    await awayList.locator('button[role="radio"]:text("next 2 weeks")').waitFor();
    assert.equal(await awayList.locator('li', { hasText: 'Cy' }).count(), 0, 'Cy isn’t in the next two weeks');
    await awayList.locator('button[role="radio"]:text-is("all")').click();
    const cyLine = awayList.locator('li', { hasText: 'Cy' });
    assert.match(await cyLine.locator('.org-away-nights').innerText(), /\+14 more$/, 'three raids’ six Thursdays, less the night Cy answered for, found well past four');
    await shot(p1, '06j-away-list-phone');
    await openRaid(p1, 'Thursday 10');
    await t10Maker.locator('.event-nights button').nth(3).click();
    assert.match(await t10Maker.locator('.event-line:has-text("away")').innerText(), /Cy/, 'and Cy is away on that night’s roster');
  }

  // Nobody else sees it: not a browser that isn't signed in, and not the poll's state.
  // Also verify deep-linking (?raid=...) opens straight to Raids with a sign-in prompt for signed-out visitors.
  const outsider = await browser.newContext({ viewport: { width: 1366, height: 900 }, timezoneId: 'Europe/Berlin' });
  await outsider.addInitScript(() => localStorage.setItem('muster:tour', 'done'));
  const pub = await outsider.newPage();
  watch(pub, 'outsider');
  await pub.goto(`${pollUrl}?raid=${t10Raid.id}`);
  assert.equal(await pub.locator('#tab-raids').getAttribute('aria-selected'), 'true', 'deep link opens raids even when signed out');
  const t10Pub = pub.locator('.team[aria-label="Thursday 10"]');
  await t10Pub.locator('.event-me button:text("sign in to sign up")').waitFor();
  await t10Pub.locator('.event-nights button').nth(1).click();
  await t10Pub.locator('.event-quiet').waitFor();
  assert.equal(await t10Pub.locator('.event-line:has-text("away")').count(), 0, 'no away line for the public');
  assert.doesNotMatch(await pub.locator('body').innerText(), /holidays/, 'nor the note');
  const publicState = await fetch(`${BASE}/api/polls/${pollId}`).then((r) => r.text());
  assert.doesNotMatch(publicState, /holidays|absences/, 'the poll’s state carries no absences');
  assert.deepEqual(await fetch(`${BASE}/api/polls/${pollId}/absences`).then((r) => r.json()), { absences: {} }, 'and asking without signing in gets none');
  await outsider.close();

  // Bo comes back early: signing up for a night inside the absence counts.
  const t10Bo = await openRaid(p2, 'Thursday 10');
  await t10Bo.locator('.event-nights button').nth(1).click();
  assert.match(await t10Bo.locator('.event-me').innerText(), /away \(holidays\), unless you sign up/, 'Bo is told he counts as away');
  await t10Bo.locator('.raid-answer button:text-is("in")').click();
  await t10Bo.locator('.event-roster :text("Bo")').waitFor();
  assert.equal(await t10Bo.locator('.event-line:has-text("away")').count(), 0, 'and is no longer away that night');
  await p1.reload();
  await openRaid(p1, 'Thursday 10');
  await t10Maker.locator('.event-nights button').nth(1).click();
  await t10Maker.locator('.event-roster :text("Bo")').waitFor();
  assert.equal(await t10Maker.locator('.event-line:has-text("away")').count(), 0, 'the organizer sees him seated');
  // A phone's view of adding one.
  await goTab(p1, 'mine');
  await unfold(p1, 'Dates away');
  await p1.click('.my-away button:text("add dates away")');
  await p1.locator('.my-away').screenshot({ path: `${SHOTS}06i-away-form-phone.png` });
  await p1.click('.my-away-form button:text("cancel")');
  // And taking it off.
  await goTab(p2, 'mine');
  await unfold(p2, 'Dates away');
  await p2.click('.my-away-list li button:text("remove")');
  await p2.waitForSelector('.my-away-list', { state: 'detached' });

  // ---- Alts, and a spec for the night: Bo adds a paladin alt and brings it to Thursday 10 ----
  await goTab(p2, 'mine');
  await unfold(p2, 'Alts');
  await p2.click('.my-alts button:text("add an alt")');
  await p2.fill('.alt-form input', 'Bolt');
  await p2.click('.alt-form .class-chip:text-is("paladin")');
  await p2.click('.alt-form .class-chip:text-is("holy")');
  await p2.click('.alt-form button:text("add the alt")');
  await p2.locator('.alt-list li', { hasText: 'Bolt' }).waitFor();
  await p2.locator('.my-alts').screenshot({ path: `${SHOTS}06g-alts-desk.png` });
  await openRaid(p2, 'Thursday 10');
  const playing = t10.locator('select[aria-label="Playing"]');
  await playing.selectOption({ label: 'Bolt, holy paladin' });
  await t10.locator('.event-roster :text("Bolt")').waitFor();
  assert.match(await t10.locator('.event-roster').innerText(), /healer[\s\S]*Bolt \(Bo’s alt\)/, 'the roster seats the alt as a healer, and says whose');
  await playing.selectOption({ label: 'Bo, shadow priest this night' });
  await t10.locator('.event-roster :text("shadow priest")').waitFor();
  assert.match(await t10.locator('.event-roster').innerText(), /dps[\s\S]*Bo shadow priest/, 'Bo plays shadow this night, as dps');
  await t10.locator('.event-me').screenshot({ path: `${SHOTS}06h-playing-desk.png` });

  // ---- Team only: the maker closes Thursday 10, and Faye, not on it, comes off ----
  const signUps = async (choice) => {
    await goTab(p1, 'teams');
    await pickTeam(p1, 'Thursday 10');
    await p1.locator('.roster button:text-is("times and settings")').click();
    await sheetOn(p1).locator('.fold summary', { hasText: 'Who can sign up' }).click();
    await sheetOn(p1).locator(`.chip:text-is("${choice}")`).click();
    await sheetOn(p1).locator(`.chip[aria-pressed="true"]:text-is("${choice}")`).waitFor();
    await shut(p1);
    await openRaid(p1, 'Thursday 10');
  };
  await signUps('only the team');
  await t10Maker.locator('.team-only').waitFor();
  assert.equal(await t10Maker.locator('.raid-answer').count(), 0, 'nothing to answer with in the head');
  assert.match(await t10Maker.locator('.event-me').innerText(), /Team only: for the people on Thursday 10/, 'Faye can’t sign up');
  assert.doesNotMatch(await t10Maker.locator('.event-roster').innerText(), /Faye/, 'and isn’t seated');
  await p1.evaluate(() => window.scrollTo(0, 0));
  await shot(p1, '06i-team-only-phone');
  await t10Maker.getByRole('button', { name: 'request a spot' }).click();
  await t10Maker.getByText('Waiting for an organizer', { exact: false }).waitFor();
  await p1.getByRole('button', { name: 'all raids' }).click();
  await p1.getByRole('button', { name: /Thursday 10 .*1 request/ }).click();
  await t10Maker.getByRole('button', { name: 'approve', exact: true }).click();
  await t10Maker.getByText('You’re approved', { exact: false }).waitFor();
  assert.doesNotMatch(await t10Maker.locator('.event-roster').innerText(), /Faye/, 'approval did not bring back the old answer');
  await t10Maker.locator('.raid-answer button:text-is("in")').click();
  await t10Maker.locator('.event-roster :text("Faye")').waitFor();
  await t10Maker.locator('.event-nights button').nth(1).click();
  await t10Maker.getByRole('button', { name: 'request a spot' }).click();
  await t10Maker.getByRole('button', { name: 'decline', exact: true }).click();
  await t10Maker.getByText('An organizer declined', { exact: false }).waitFor();
  assert.equal(await t10Maker.locator('.raid-answer').count(), 0, 'permission did not carry over');
  await signUps('team first, then the guild');
  await t10Maker.locator('.event-roster :text("Faye")').waitFor();

  // ---- A one-off event: the maker makes a pug night in two days, 9pm server time ----
  const inTwoDays = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(Date.now() + 2 * 86_400_000);
  await goTab(p1, 'raids');
  await p1.click('.events button:text("new raid")');
  const eventForm = sheetOn(p1).locator('.team-form');
  await eventForm.locator('input[id^="event-name"]').fill('Pug night');
  // Best-times assistant updates live with duration and lets the organizer fill date/time in 1 tap.
  await eventForm.getByLabel('How long').selectOption('60');
  const firstSuggest = eventForm.locator('.event-suggest-btn').first();
  await firstSuggest.waitFor();
  await firstSuggest.click();
  assert.equal(await firstSuggest.getAttribute('aria-pressed'), 'true', 'clicked best-time suggestion activates');
  assert.match(await eventForm.locator('.event-picked-avail').innerText(), /free/, 'live picked-time turnout shows');
  await shot(p1, '06k-event-form-phone');
  await eventForm.locator('input[type="date"]').fill(inTwoDays);
  await eventForm.getByLabel('Starts').selectOption(String(21 * 60));
  const preview = eventForm.locator('p[aria-live="polite"]').filter({ hasText: 'Your time' });
  assert.match(await preview.innerText(), /10–11pm/);
  await eventForm.getByLabel('How long').selectOption('120');
  assert.match(await preview.innerText(), /10pm–12am/);
  const eventViewport = p1.viewportSize();
  await p1.setViewportSize({ width: 1366, height: 900 });
  await eventForm.screenshot({ path: `${SHOTS}06k-event-form-desk.png` });
  await p1.setViewportSize(eventViewport);
  await eventForm.locator('.segmented[aria-label="Raid size"] button:text("10 players")').click();
  await eventForm.locator('input[id^="event-note"]').fill('Bring fire resistance');
  // Who gets pinged is asked, never assumed to be the whole guild: Faye is on no one team, so nothing is picked.
  const pingFor = eventForm.locator('fieldset:has(legend:text-is("Who’s it for?"))');
  const signUp = eventForm.locator('fieldset:has(legend:text-is("Who can sign up?"))');
  assert.equal(await pingFor.locator('.chip[aria-pressed="true"]').count(), 0, 'nothing is picked to begin with');
  await eventForm.locator('button:text("create raid")').click();
  assert.match(await eventForm.locator('.error').innerText(), /Pick who it’s for/, 'and it won’t be made until something is');
  assert.ok(!(await stateNow()).events.some((e) => e.name === 'Pug night'));
  // A team picked brings up who can sign up, starting where the team's own setting is.
  await pingFor.locator('.chip:text-is("Thursday 10")').click();
  assert.equal(await signUp.locator('[role="radio"][aria-checked="true"]').innerText(), 'anyone');
  assert.match(await signUp.locator('.hint').innerText(), /Thursday 10 is seated first/);
  assert.equal(await signUp.locator('[role="radio"]').nth(1).innerText(), 'only Thursday 10');
  await shot(p1, '06l-event-form-who-phone');
  await signUp.locator('[role="radio"]').nth(1).click();
  await pingFor.locator('.chip:text-is("the whole guild")').click();
  assert.equal(await signUp.count(), 0, 'the whole guild is anyone');
  await pingFor.locator('.chip:text-is("Thursday 10")').click();
  assert.equal(await signUp.locator('[role="radio"][aria-checked="true"]').innerText(), 'anyone', 'a team picked afresh starts from its own setting');
  await pingFor.locator('.chip:text-is("the whole guild")').click();
  await eventForm.locator('button:text("create raid")').click();
  await sheetOn(p1).waitFor({ state: 'detached' });
  const pug = await openRaid(p1, 'Pug night');
  assert.match(await pug.locator('.raid-summary').innerText(), /10pm–12am/, 'New York sees it');
  assert.match(await pug.locator('.team-size').innerText(), /tanks.*healers.*dps.*open to the guild.*9–11pm server time/, 'an hour later than server time');
  assert.equal(await pug.locator('.raid-when').count(), 0, 'a one-off’s time is in the head, not said again');
  // Dual-spec player (Faye: protection / retribution) can sign up directly as a specific role in one tap.
  await pug.locator('.signup-role-btn', { hasText: 'dps · retribution' }).click();
  await pug.locator('.event-roster li:has-text("dps") :text("Faye")').waitFor();
  await pug.locator('.signup-role-btn', { hasText: 'tank · protection' }).click();
  await pug.locator('.event-roster li:has-text("tank") :text("Faye")').waitFor();
  await pug.locator('.signup-note-toggle').click();
  await pug.locator('.signup-note-form input').fill('can flex heal');
  await pug.locator('.signup-note-form button[type="submit"]').click();
  await pug.locator('.event-roster .signup-note:text("can flex heal")').waitFor();
  assert.equal(await p1.locator('#panel-mine').isVisible(), false, 'the events tab shows only the events');
  await shot(p1, '06j-events-phone');
  // Returning with raids scheduled, Bo lands straight on the raids tab.
  await p2.goto(pollUrl);
  await p2.locator('.raid-row, .next-raid').filter({ hasText: 'Pug night' }).first().waitFor();
  assert.equal(await p2.locator('#tab-raids').getAttribute('aria-selected'), 'true', 'raids tab is the default once raids exist');
  assert.equal(await p2.locator('.events button:text("new raid")').count(), 0, 'only organizers make events');
  const pugDesk = await openRaid(p2, 'Pug night');
  await pugDesk.locator('.raid-answer button:text-is("in")').click();
  await pugDesk.locator('.event-roster :text("Bo")').waitFor();
  assert.equal(await p2.locator('#panel-mine').isVisible(), false, 'on a desktop too');
  await shot(p2, '06k-events-desk');

  // ---- Who's out shows on closed cards; two raids at once are both saved, with a private warning ----
  const organizer = await p1.evaluate((id) => JSON.parse(localStorage.getItem(`muster:poll:${id}`)).admin, pollId);
  const asOrganizer = { 'content-type': 'application/json', 'x-admin-token': organizer };
  const { id: _, version: __, ...like } = (await stateNow()).events.find((e) => e.name === 'Pug night');
  const soon = Math.ceil((Date.now() + 3_600_000) / 900_000) * 900_000; // Bo's next raid, whichever of the two
  const twins = [];
  for (const [name, at] of [['Early run', soon], ['Late run', soon + 2_700_000]]) {
    const made = await fetch(`${BASE}/api/polls/${pollId}/events`, { method: 'POST', headers: asOrganizer, body: JSON.stringify({ ...like, name, at }) });
    assert.equal(made.status, 201);
    twins.push((await made.json()).events.find((e) => e.name === name).id);
  }
  const boId = (await stateNow()).people.find((p) => p.name === 'Bo').id;
  const twinAnswers = async () => {
    const { signups } = await stateNow();
    return twins.map((id) => Object.entries(signups).find(([k]) => k.startsWith(`${id}/`))?.[1].people[boId]?.status);
  };
  const press = async (card, status) => {
    await Promise.all([
      p2.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes('/signups/')),
      card.locator(`.raid-answer button:text-is("${status}")`).click(),
    ]);
    await card.locator('.raid-answer button[aria-disabled="true"]').waitFor({ state: 'detached' });
  };
  await p2.reload();
  let late = await openRaid(p2, 'Late run');
  await press(late, 'out');
  await p2.getByRole('button', { name: 'all raids' }).click();
  assert.match(await p2.locator('.raid-row, .next-raid').filter({ hasText: 'Late run' }).first().innerText(), /1 out: Bo/, 'who is out shows without opening the raid');
  await shot(p2, '06m-out-desk');
  let early = await openRaid(p2, 'Early run');
  await press(early, 'in');
  const warning = p2.locator('.signup-clash');
  assert.equal(await warning.count(), 0, 'out of the other raid: nothing to warn about');
  await p2.getByRole('button', { name: 'all raids' }).click();
  late = await openRaid(p2, 'Late run');
  await press(late, 'late');
  assert.deepEqual(await twinAnswers(), ['in', 'late'], 'both are saved without asking');
  assert.match(await warning.innerText(), /overlaps another raid[\s\S]*Early run, \w{3} [^\n]*\d[^\n]*–[^\n]*\d[\s\S]*Both sign-ups are saved/);
  await shot(p2, '06m-clash-card-desk');
  await p2.getByRole('button', { name: 'all raids' }).click();
  const next = p2.locator('.next-raid');
  assert.match(await next.locator('.signup-clash').innerText(), /Late run/, 'your next raid says it too');
  await shot(p2, '06m-clash-next-desk');
  const wide = p2.viewportSize();
  await p2.setViewportSize({ width: 390, height: 844 });
  await shot(p2, '06m-clash-next-phone');
  early = await openRaid(p2, 'Early run');
  await warning.waitFor();
  await shot(p2, '06m-clash-card-phone');
  await press(early, 'in'); // pressed again, the answer is taken back
  await warning.waitFor({ state: 'detached' });
  await p2.getByRole('button', { name: 'all raids' }).click();
  await openRaid(p2, 'Late run');
  assert.equal(await warning.count(), 0, 'clearing either answer clears both warnings');
  await p2.setViewportSize(wide);
  for (const id of twins) assert.equal((await fetch(`${BASE}/api/polls/${pollId}/events/${id}`, { method: 'DELETE', headers: asOrganizer })).status, 200);
  await p2.reload();
  await goTab(p2, 'raids');
  // ---- The raids tab: the coming nights by lockout, and one raid opens on its own ----
  const listed = (page) => page.$$eval('.raid-row-name, .next-name', (els) => [...new Set(els.map((e) => e.textContent))].sort());
  for (const [page, name, width] of [[p1, '06l-raids-phone', 390], [p2, '06l-raids-desk', 1366]]) {
    await page.reload();
    await goTab(page, 'raids');
    await page.locator('.raid-row, .next-raid').filter({ hasText: 'Pug night' }).first().waitFor();
    assert.deepEqual(await listed(page), ['Alt run', 'Guild raid', 'Pug night', 'Thursday 10'], 'every coming raid is listed');
    assert.equal(await page.locator('.raid-card').count(), 0, 'and none is opened for you');
    await page.evaluate(() => document.fonts.ready);
    const views = page.locator('.raid-view');
    if (width > 800) {
      await views.getByText('calendar', { exact: true }).click();
    } else {
      // A phone has the list. One left on the calendar (chosen before the phone lost the switch) can get back.
      assert.equal(await views.isVisible(), false);
      await page.evaluate(() => localStorage.setItem('muster:raid-view', 'month'));
      await page.reload();
    }
    await page.locator('.cal-entry').first().waitFor();
    const onCal = await page.$$eval('.cal-entry', (els) => els.map((e) => e.getAttribute('aria-label')));
    for (const n of ['Alt run', 'Raid nights', 'Pug night', 'Thursday 10']) assert.ok(onCal.some((l) => l.startsWith(`${n}, `)), `${n} is on the calendar`);
    assert.equal(await page.locator('.cal-week:not(.cal-head) .cal-day').count() % 7, 0, 'whole weeks');
    assert.equal(await page.locator('.cal-day[data-today]').count(), 1, 'today is marked');
    // The last night showing (a phone folds a day's extras away).
    const entry = page.locator('.cal-entry:not([data-off]):visible').last();
    const picked = (await entry.getAttribute('aria-label')).split(', ')[0];
    await entry.click();
    await page.locator(`.raid-alone .team[aria-label="${picked}"] .raid-body`).waitFor();
    assert.equal(await page.locator('.raid-card').count(), 1, 'the night picked opens its raid, alone');
    await page.locator('.raid-back').click();
    await views.getByText('list', { exact: true }).click();
    await page.reload();
    await page.locator('.raid-row').first().waitFor();
    assert.equal(await page.locator('.cal-entry').count(), 0, 'the list is remembered');
    console.log(`raids tab: ${await page.evaluate(() => document.documentElement.scrollHeight)}px tall at ${width}`);
    await shot(page, name);
  }

  // Answers from a raid's head: what's sent and what's saved.
  const alt1 = await openRaid(p1, 'Alt run');
  const altOwner = (await alt1.getAttribute('id')).slice('raid-'.length);
  const signingUp = () => p1.waitForRequest((r) => r.method() === 'PUT' && r.url().includes('/signups/'));
  // Does `act`, waits for the page to show it saved, and returns what was sent and what the Worker kept.
  let altNight;
  const answers = async (act, saved) => {
    const [req] = await Promise.all([signingUp(), act()]);
    await saved.waitFor();
    const [, owner, night, who] = new URL(req.url()).pathname.match(/signups\/([^/]+)\/([^/]+)\/([^/]+)$/);
    assert.equal(owner, altOwner);
    assert.equal(who, idOf('Faye'));
    altNight = night;
    return { sent: req.postDataJSON(), kept: (await stateNow()).signups[`${owner}/${night}`].people[who] };
  };
  const head = (label) => alt1.locator(`.raid-answer button:text-is("${label}")`);
  const pressed = (label) => alt1.locator(`.raid-answer button[aria-pressed="true"]:text-is("${label}")`);
  let got = await answers(() => head('out').click(), pressed('out'));
  assert.deepEqual(got.sent, { status: 'out' });
  assert.equal(got.kept.status, 'out');
  got = await answers(() => head('maybe').click(), pressed('maybe'));
  assert.deepEqual(got.sent, { status: 'tentative' });
  assert.equal(got.kept.status, 'tentative');
  assert.equal(await p1.evaluate(() => document.activeElement.textContent), 'maybe', 'the keyboard stays on the button');

  // Under it: the role, then a note.
  const retribution = alt1.locator('.signup-role-btn', { hasText: 'dps · retribution' });
  got = await answers(() => retribution.click(), alt1.locator('.signup-role-btn[aria-pressed="true"]', { hasText: 'retribution' }));
  assert.deepEqual(got.sent, { status: 'tentative', as: null, specs: ['retribution'] });
  assert.deepEqual(got.kept.specs, ['retribution']);
  await alt1.locator('.signup-note-toggle').click();
  await alt1.locator('.signup-note-form input').fill('on my healer if needed');
  got = await answers(() => alt1.locator('.signup-note-form button[type="submit"]').click(), alt1.locator('.signup-note-toggle:text("edit note")'));
  assert.deepEqual(got.sent, { status: 'tentative', note: 'on my healer if needed' });
  assert.equal(got.kept.note, 'on my healer if needed');
  assert.equal(await alt1.locator('.raid-body .segmented').count(), 0, 'in · late · maybe · out is only in the head');

  // Late, and how late, from the head again.
  got = await answers(() => head('late').click(), pressed('late'));
  assert.deepEqual(got.sent, { status: 'late', late: 15 });
  const howLate = alt1.locator('.raid-answer select[aria-label="How late"]');
  got = await answers(() => howLate.selectOption('30'), alt1.locator('.raid-answer select:not([aria-disabled="true"])'));
  await p1.waitForFunction((id) => document.querySelector(`#raid-${id} .raid-answer select`).value === '30', altOwner);
  assert.deepEqual(got.sent, { status: 'late', late: 30 });
  assert.equal((await stateNow()).signups[`${altOwner}/${altNight}`].people[idOf('Faye')].late, 30);

  // A refresh from the Worker leaves the raid open, and the keyboard where it was.
  await pressed('late').focus();
  const summaryBefore = await alt1.locator('.raid-summary').textContent();
  const cyToo = await fetch(`${BASE}/api/polls/${pollId}/signups/${altOwner}/${altNight}/${idOf('Cy')}`, {
    method: 'PUT',
    headers: asAdmin,
    body: JSON.stringify({ status: 'in' }),
  });
  assert.equal(cyToo.status, 200);
  await p1.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await p1.waitForFunction(([id, was]) => document.querySelector(`#raid-${id} .raid-summary`).textContent !== was, [altOwner, summaryBefore]);
  assert.equal(await p1.evaluate(() => document.activeElement.textContent), 'late', 'focus stays through a refresh');

  // The keyboard: a row opens its raid, and the answers follow the way back.
  await goTab(p1, 'raids');
  // The first Thursday was called off above. Its next active date can be beyond the two visible lockouts.
  const laterRaids = p1.getByRole('button', { name: 'later raids', exact: true });
  if (await laterRaids.isVisible()) await laterRaids.click();
  await p1.locator('.raid-row:not([data-off])', { has: p1.locator('.raid-row-name:text-is("Guild raid")') }).first().focus();
  await p1.keyboard.press('Enter');
  const guild1 = p1.locator('.raid-alone .team[aria-label="Raid nights"]');
  await guild1.waitFor();
  await p1.locator('.raid-back').focus();
  const tabbed = [];
  for (let i = 0; i < 4; i++) {
    await p1.keyboard.press('Tab');
    tabbed.push(await p1.evaluate(() => document.activeElement.textContent));
  }
  assert.deepEqual(tabbed, ['in', 'late', 'maybe', 'out']);
  await p1.keyboard.press('Enter');
  await guild1.locator('.raid-answer button[aria-pressed="true"]:text-is("out")').waitFor();
  await guild1.locator('.raid-answer button:not([aria-disabled="true"])').first().waitFor();
  assert.equal(await p1.evaluate(() => document.activeElement.textContent), 'out', 'saving keeps the keyboard where it was');

  // Calling a night off: the raid says so for that night, and so does the list.
  await openRaid(p1, 'Alt run');
  await alt1.locator('.raid-foot button:text("call off night")').click();
  await alt1.locator('.event-nights button[data-off]').waitFor();
  await alt1.locator('.raid-foot button:text("back on")').waitFor();
  assert.equal(await p1.evaluate(() => document.activeElement.textContent), 'back on', 'the keyboard stays on the button');
  assert.equal(await alt1.locator('.raid-head .raid-answer').innerText(), 'called off');
  assert.equal(await alt1.locator('.raid-head .segmented').count(), 0);
  assert.equal((await stateNow()).teams.find((t) => t.name === 'Alt run').raid.skips.length, 1);
  await p1.locator('.raid-back').click();
  const offRow = p1.locator('.raid-row[data-off]').filter({ hasText: 'Alt run' });
  assert.match(await offRow.innerText(), /called off/);
  await offRow.click();
  await alt1.locator('.raid-foot button:text("back on")').click();
  await head('in').waitFor();
  assert.equal((await stateNow()).teams.find((t) => t.name === 'Alt run').raid.skips.length, 0);

  // The rest of the card's actions are all still there.
  await alt1.locator('.raid-foot button:text("copy for discord")').click();
  await alt1.locator('.raid-foot button:text("copied for discord")').waitFor();
  assert.match(await p1.evaluate(() => navigator.clipboard.readText()), /Alt run/);
  const [altIcs] = await Promise.all([p1.waitForEvent('download'), alt1.locator('.raid-foot button:text("add to calendar")').click()]);
  assert.match(readFileSync(await altIcs.path(), 'utf8'), /BEGIN:VCALENDAR/);
  await alt1.locator('.raid-foot button:text("remove weekly raid")').click();
  await alt1.locator('.confirm button:text("keep it")').click();
  await alt1.locator('.raid-foot button:text("remove weekly raid")').waitFor();
  const pug1 = await openRaid(p1, 'Pug night');
  await pug1.locator('.raid-foot button:text("change event")').click();
  await pug1.locator('.team-form button:text("save the event")').click();
  await pug1.locator('.raid-head').waitFor();
  await pug1.locator('.raid-foot button:text-is("call off")').click();
  await pug1.locator('.raid-head .raid-answer:text("called off")').waitFor();
  await pug1.locator('.raid-foot button:text("back on")').click();
  await pug1.locator('.raid-head .segmented').waitFor();

  // A raid of two with a long name: more answer than fit, so the organizer can seat one from standby.
  const longName = 'Blackwing attunement run';
  const made = await fetch(`${BASE}/api/polls/${pollId}/events`, {
    method: 'POST',
    headers: asAdmin,
    body: JSON.stringify({ name: longName, at: (Math.floor(Date.now() / 3_600_000) + 80) * 3_600_000, minutes: 120, size: 2, makeup: { tank: 0, healer: 0 }, teams: [], note: '' }),
  }).then((r) => r.json());
  const longId = made.events.find((e) => e.name === longName).id;
  await p1.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await openRaid(p1, longName);
  const long = p1.locator(`#raid-${longId}`);
  await long.locator('.raid-answer button:text-is("late")').click();
  await long.locator('.raid-answer select').waitFor();
  await long.locator('.raid-answer button[aria-pressed="true"]:text-is("late")').waitFor();
  const longNight = Object.keys((await stateNow()).signups).find((k) => k.startsWith(`${longId}/`)).split('/')[1];
  // Faye answered first, so with Cy the two seats go and Dee, who can also deal damage, stands by.
  for (const who of ['Cy', 'Dee']) {
    const res = await fetch(`${BASE}/api/polls/${pollId}/signups/${longId}/${longNight}/${idOf(who)}`, {
      method: 'PUT',
      headers: asAdmin,
      body: JSON.stringify({ status: 'in' }),
    });
    assert.equal(res.status, 200);
  }
  await p1.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const standby = long.locator('.event-line:has-text("standby") .event-person').first();
  await standby.waitFor();
  const waiting = (await standby.locator('.roster-name').innerText()).split(' ')[0];
  await long.locator('button:text-is("edit seats and specs")').click();
  await standby.locator('button:text-is("seat")').click();
  const seatedNow = long.locator('.event-roster .event-person', { hasText: waiting });
  await seatedNow.locator('button:text("undo seat")').click();
  await long.locator('.event-line:has-text("standby") .event-person', { hasText: waiting }).locator('button:text-is("seat")').waitFor();

  // At every width, on the raid and in the list: nothing past its box, thumb-sized on a phone, and the
  // raid's line and answers each on one line.
  await shot(p1, '06m-raids-long-name-phone');
  const size = p1.viewportSize();
  const settle = () => p1.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  for (const width of [320, 360, 390, 768, 1366]) {
    await p1.setViewportSize({ width, height: size.height });
    const h = await long.evaluate((card) => {
      const box = card.getBoundingClientRect();
      // Lines of text, not the box: a name may carry padding to be a finger's height.
      const lines = (e) => {
        const s = getComputedStyle(e);
        return Math.round((e.getBoundingClientRect().height - parseFloat(s.paddingTop) - parseFloat(s.paddingBottom)) / parseFloat(s.lineHeight));
      };
      const controls = [...card.querySelectorAll('.raid-head button, .raid-head select')].map((e) => e.getBoundingClientRect());
      return {
        height: Math.round(card.querySelector('.raid-head').getBoundingClientRect().height),
        nameLines: card.querySelector('.raid-name').getClientRects().length,
        // The night and count take one line; what's missing, when anything is, at most one more.
        summaryLines: lines(card.querySelector('.raid-summary')),
        needs: card.querySelector('.raid-needs') ? lines(card.querySelector('.raid-needs')) : 0,
        answerRows: new Set(controls.map((r) => Math.round(r.top + r.height / 2))).size,
        shortest: Math.min(...controls.map((r) => r.height)),
        outside: controls.filter((r) => r.left < box.left || r.right > box.right).length,
        sideways: document.documentElement.scrollWidth - innerWidth,
        // How far the chosen "n min late" is cut off: its text against the room inside the select.
        cut: [...card.querySelectorAll('.raid-head select')].map((e) => {
          const s = getComputedStyle(e);
          const ruler = document.createElement('canvas').getContext('2d');
          ruler.font = `${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
          const room = e.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
          return Math.max(0, Math.ceil(ruler.measureText(e.selectedOptions[0].text).width - room));
        })[0] ?? 0,
      };
    });
    console.log(`raid head at ${width}: ${h.height}px (${h.nameLines}+${h.summaryLines}, ${h.answerRows} rows)`);
    if (width === 320) {
      await settle();
      await long.screenshot({ path: `${SHOTS}06m-raids-head-320.png` });
    }
    assert.equal(h.cut, 0, `how late is read whole (${h.cut}px short) at ${width}`);
    assert.equal(h.outside, 0, `controls inside the card at ${width}`);
    assert.ok(h.sideways <= 0, `no sideways scroll at ${width}`);
    assert.equal(h.answerRows, 1, `answers on one row at ${width}`);
    if (width <= 390) assert.ok(h.shortest >= 44, `${h.shortest}px to tap at ${width}`);
    assert.ok(h.nameLines <= 2, `the name at ${width}`);
    assert.ok(h.needs <= 1, `what’s missing on one line at ${width}`);
    assert.ok(h.summaryLines <= (h.needs ? 2 : 1), `night and count on one line (${h.summaryLines}) at ${width}`);
  }
  await p1.locator('.raid-back').click();
  for (const width of [320, 360, 390, 768, 1366]) {
    await p1.setViewportSize({ width, height: size.height });
    const rows = await p1.$$eval('.raid-row', (els) =>
      els.map((row) => {
        const box = row.getBoundingClientRect();
        const past = [...row.querySelectorAll('*')].map((e) => e.getBoundingClientRect()).filter((r) => r.width && (r.left < box.left - 0.5 || r.right > box.right + 0.5));
        return { name: row.querySelector('.raid-row-name').textContent, height: box.height, outside: past.length, sideways: document.documentElement.scrollWidth - innerWidth };
      }),
    );
    assert.ok(rows.some((r) => r.name === longName));
    for (const r of rows) {
      assert.equal(r.outside, 0, `inside its row: ${r.name} at ${width}`);
      assert.ok(r.sideways <= 0, `no sideways scroll in the list at ${width}`);
      assert.ok(r.height >= 44, `${r.height}px to tap: ${r.name} at ${width}`);
    }
  }
  await p1.setViewportSize(size);
  // An answer the Worker refuses is said under the buttons, inside the card, at the narrowest width.
  await openRaid(p1, longName);
  const logged2 = errors.length;
  await p1.setViewportSize({ width: 320, height: size.height });
  await p1.route('**/signups/**', (route) =>
    route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'That night has just been called off by the organizer.' }) }),
  );
  await long.locator('.raid-answer button:text-is("maybe")').click();
  const refused = long.locator('.raid-answer [role="alert"]');
  await refused.waitFor();
  const [cardBox, alertBox, buttonsBox] = await Promise.all([long, refused, long.locator('.raid-answer .segmented')].map((l) => l.boundingBox()));
  assert.ok(alertBox.x >= cardBox.x && alertBox.x + alertBox.width <= cardBox.x + cardBox.width, 'the error stays in the card');
  assert.ok(alertBox.y >= buttonsBox.y + buttonsBox.height, 'and under the buttons');
  await p1.unroute('**/signups/**');
  errors.splice(logged2); // Chrome logs the refused request; that one is meant.
  await p1.setViewportSize(size);
  await long.locator('.raid-foot button:text("delete event")').click();
  await long.locator('.confirm button:text("delete it")').click();
  await long.waitFor({ state: 'detached' });

  // A link to a raid opens it on its own, on screen.
  await p1.goto(`${pollUrl}?raid=raid`);
  await guild1.locator('.raid-body').waitFor();
  assert.ok(await p1.evaluate(() => {
    const r = document.getElementById('raid-raid').getBoundingClientRect();
    return r.top >= -1 && r.top < innerHeight - 100;
  }));
  assert.equal(await p1.locator('.raid-card').count(), 1);

  // The organizer renames the hub, and its name at the top follows.
  await p1.goto(pollUrl);
  await p1.waitForSelector('.hub-name');
  await goTab(p1, 'organizer');
  await p1.click('#org-tab-hub');
  await p1.fill('#org-title-input', 'Molten Core Hub');
  await typeCheck(p1, 'title-edit');
  await p1.click('.org-rename button[type="submit"]');
  await p1.waitForSelector('.hub-name > span:text-is("Molten Core Hub")');
  await p1.fill('#org-title-input', 'Raid nights');
  await p1.click('.org-rename button[type="submit"]');
  await p1.waitForSelector('.hub-name > span:text-is("Raid nights")');

  await goTab(p2, 'group');
  await shot(p2, '07-desk-full');

  // ---- The unfurl ----
  const html = await fetch(pollUrl).then((r) => r.text());
  assert.match(html, /<meta property="og:title" content="Raid nights"/);
  assert.match(html, /4 people · 2 teams · Next raid:/);
  assert.match(html, /\/og\.png\?v=2/);

  // ---- Home on a desktop ----
  const p3 = await desk.newPage();
  watch(p3, 'desk-home');
  await p3.goto(`${BASE}/`);
  await p3.waitForTimeout(2500);
  await shot(p3, '08-home-desk');
  // Close each extra tab once it's done with. Chrome draws a background tab slowly and Playwright waits for drawn
  // frames before it clicks, so a tab left in front made every later step on p1 or p2 take seconds.
  await p3.close();

  // ---- Seven nights in 15-minute slots on a phone: the densest common case ----
  const dense = await fetch(`${BASE}/api/polls`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      title: 'Mythic+ pushes',
      notes: '',
      mode: 'weekly',
      days: ['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w0'],
      start: 19 * 60,
      end: 120,
      slot: 15,
      tz: 'America/Chicago',
      roles: [],
      length: 120,
    }),
  }).then((r) => r.json());
  const p4 = await phone.newPage();
  watch(p4, 'phone-dense');
  await p4.goto(`${BASE}/e/${dense.id}`);
  // Saving a name before marking anything works too: the times then save as they're marked.
  await p4.fill('#join-name', 'Faye');
  await p4.click('button:text("save my times")');
  await p4.waitForSelector('.mine-facts');
  const cdp4 = await phone.newCDPSession(p4);
  await touchDrag(p4, cdp4, '.paint .cell[data-key="w1/1200"]', '.paint .cell[data-key="w5/1305"]');
  await p4.waitForSelector('.save-state.saved');
  const denseMarks = await p4.$$eval('.paint .cell[data-mark="2"]', (els) => els.length);
  assert.equal(denseMarks, 5 * 8, 'dense drag filled five nights of two hours');
  const check = p4.waitForResponse((r) => r.url().includes('?since='));
  await p4.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  assert.equal((await check).status(), 204, 'your own save doesn’t make the next check read the whole hub again');

  // Nights with the same hours and the same people make one best-times entry, copied as one line a night.
  const sameNights = {};
  for (const d of [1, 2, 3, 4, 5]) for (let m = 1200; m < 1320; m += 15) sameNights[`w${d}/${m}`] = 2;
  await fetch(`${BASE}/api/polls/${dense.id}/people`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Bo', cls: 'mage', specs: ['frost'], marks: sameNights }),
  });
  await p4.reload();
  await p4.waitForSelector('.hub-tabs');
  await goTab(p4, 'best');
  await p4.waitForSelector('.best-item');
  const grouped = p4.locator('.best-item').first();
  assert.match(await grouped.locator('h3').innerText(), /^Mon, Tue, Wed, Thu and Fri, /, 'the five same nights are one entry');
  assert.equal(await p4.locator('.best-item').count(), 1, 'and the only one');
  assert.equal(await grouped.locator('.best-classes').count(), 0, 'with everyone there, no repeat of the class list');
  await grouped.locator('button:text("copy for discord")').click();
  const nightsClip = await p4.evaluate(() => navigator.clipboard.readText());
  assert.equal(nightsClip.split('\n').length, 5, `one discord line a night (got ${nightsClip})`);
  await shot(p4, '09b-grouped-best-phone');

  // A guild-sized list: eighteen more, each free a different two hours on a few nights.
  for (let i = 0; i < 18; i++) {
    const nights = [1, 2, 3, 4, 5, 6, 0].filter((_, d) => (i + d) % 3 !== 0);
    const from = 1140 + (i % 6) * 30;
    const keys = {};
    for (const d of nights) for (let m = from; m < from + 120; m += 15) keys[`w${d}/${m}`] = 2;
    await fetch(`${BASE}/api/polls/${dense.id}/people`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: `Raider${i + 1}`, marks: keys }),
    });
  }
  await p4.reload();
  await p4.waitForSelector('.hub-tabs');

  // Scrolling down a grid taller than the phone keeps the nights in view, just under the tabs.
  await goTab(p4, 'group');
  assert.equal(await p4.locator('.heat-wrap').getAttribute('data-wide'), null, 'seven nights fit the phone across');
  const barBottom = (await p4.locator('.hub-bar').boundingBox()).height;
  await p4.locator('.heat .row-head').last().evaluate((e) => e.scrollIntoView({ block: 'end' }));
  const night = await p4.locator('.heat .col-head').first().boundingBox();
  const firstRow = await p4.locator('.heat .cell').first().boundingBox();
  assert.ok(firstRow.y + firstRow.height < barBottom, 'the first rows have scrolled away');
  assert.ok(Math.abs(night.y - barBottom) < 3, `the nights stay just under the bar (${night.y} vs ${barBottom})`);
  const onTop = await p4.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('.col-head') !== null, [night.x + night.width / 2, night.y + night.height / 2]);
  assert.ok(onTop, 'over the cells scrolled under them');
  await shot(p4, '09d-frozen-heads-phone', false);

  // Down in the people list the big grid has gone, so a small copy holds under the tabs and traces whoever's shown.
  assert.equal(await p4.locator('.heat-glance[data-shown]').count(), 0, 'no glance while the grid is in view');
  await p4.locator('.people-list li').last().evaluate((e) => e.scrollIntoView({ block: 'end' }));
  await p4.waitForSelector('.heat-glance[data-shown]');
  // Raider10 is free 7:30–9:30pm on four of the nights: 32 quarter hours.
  await tap(p4, cdp4, '.people-list li:has-text("Raider10") .toggle:text("show")');
  assert.equal(await p4.locator('.heat-glance[data-shown]').count(), 1, 'still shown after tapping show far down the list');
  assert.equal(await p4.locator('.heat-glance-grid > [data-outline="2"]').count(), 32, 'the glance traces Raider10’s times');
  assert.match(await p4.locator('.heat-glance-label').innerText(), /^Outlined: when Raider10 is free/);
  await p4.waitForFunction(() => getComputedStyle(document.querySelector('.heat-glance')).opacity === '1');
  await p4.waitForFunction(() => Math.abs(document.querySelector('.heat-glance').getBoundingClientRect().top - document.querySelector('.hub-bar').getBoundingClientRect().bottom) < 3);
  await shot(p4, '09e-glance-phone', false);
  // The names scroll on their own: going down the list leaves the page, and the glance, where they are.
  const list = p4.locator('.people-list');
  assert.ok(await list.evaluate((e) => e.scrollHeight > e.clientHeight), 'twenty names overflow their box');
  const pageBefore = await p4.evaluate(() => scrollY);
  await list.evaluate((e) => (e.scrollTop = 0));
  await list.evaluate((e) => (e.scrollTop = e.scrollHeight));
  assert.equal(await p4.evaluate(() => scrollY), pageBefore, 'the page stays put');
  assert.equal(await p4.locator('.heat-glance[data-shown]').count(), 1, 'and so does the glance');
  await tap(p4, cdp4, '.heat-glance');
  await p4.waitForFunction(
    () => document.querySelector('.group-main').getBoundingClientRect().top >= document.querySelector('.hub-bar').getBoundingClientRect().bottom - 1,
  );
  assert.equal(
    await p4.evaluate(() => document.elementFromPoint(40, document.querySelector('.group-hint').getBoundingClientRect().top + 6)?.closest('.group-hint') !== null),
    true,
    'back at the grid, the trace line isn’t under the bar',
  );
  await p4.waitForSelector('.heat-glance:not([data-shown])', { state: 'attached' });
  await goTab(p4, 'mine');

  // ---- A raid of 10: everyone takes one seat, in a role they play ----
  const ten = await fetch(`${BASE}/api/polls`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      title: 'Barrow Deeps', notes: '', mode: 'weekly', days: ['w3'], start: 20 * 60, end: 23 * 60, slot: 30,
      tz: 'America/Chicago', roles: ['tank', 'healer', 'dps'], classes: ['warrior', 'paladin', 'priest', 'mage'], length: 180, size: 10, makeup: { tank: 2, healer: 3 },
    }),
  }).then((r) => r.json());
  const wed = (mark) => Object.fromEntries([1200, 1230, 1260, 1290, 1320, 1350].map((m) => [`w3/${m}`, mark]));
  for (const [name, cls, specs, mark] of [
    ['Ana', 'warrior', ['protection'], 2],
    ['Ben', 'paladin', ['protection', 'retribution'], 2],
    ['Cat', 'priest', ['holy'], 2],
    ['Dan', 'mage', ['frost'], 1],
  ]) {
    await fetch(`${BASE}/api/polls/${ten.id}/people`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, cls, specs, marks: wed(mark) }),
    });
  }
  // ---- Fourteen dates on a phone: too wide, so the grid scrolls in its own frame ----
  const fortnight = Array.from({ length: 14 }, (_, i) => new Date(Date.UTC(2027, 0, 4 + i)).toISOString().slice(0, 10));
  const wideRes = await fetch(`${BASE}/api/polls`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Two weeks', notes: '', mode: 'dates', days: fortnight, start: 19 * 60, end: 23 * 60, slot: 15, tz: 'America/Chicago', roles: [], length: 120 }),
  }).then((r) => r.json());
  await fetch(`${BASE}/api/polls/${wideRes.id}/people`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Ana', marks: { [`${fortnight[3]}/1200`]: 2, [`${fortnight[10]}/1260`]: 2 } }),
  });
  const p9 = await phone.newPage();
  watch(p9, 'phone-wide');
  await p9.goto(`${BASE}/e/${wideRes.id}`);
  await goTab(p9, 'group');
  const wideFrame = p9.locator('.heat-wrap');
  await p9.waitForSelector('.heat-wrap[data-wide]');
  assert.ok(await wideFrame.evaluate((e) => e.scrollWidth > e.clientWidth), 'the fortnight scrolls sideways in its frame');
  assert.equal(await p9.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'not the page');
  // Once the frame's top, and its nights, go under the tabs, the glance takes over.
  assert.equal(await p9.locator('.heat-glance[data-shown]').count(), 0);
  await p9.evaluate(() => scrollBy(0, document.querySelector('.heat-wrap').getBoundingClientRect().top - 20));
  await p9.waitForSelector('.heat-glance[data-shown]');
  await p9.close();

  const p6 = await phone.newPage();
  watch(p6, 'phone-seats');
  await p6.goto(`${BASE}/e/${ten.id}`);
  await p6.waitForSelector('.hub-tabs');
  await goTab(p6, 'best');
  await p6.waitForSelector('.best-item');
  const seated = p6.locator('.best-item').first();
  assert.match(await seated.locator('.best-count').innerText(), /4\s*\/10\s*seated, needs 2 healers, 4 dps/, 'a window says what the 10 still needs');
  assert.match(await seated.locator('.roles-count').innerText(), /2\/2\s*tank\s+1\/3\s*healer\s+1\/5\s*dps/, 'seat by seat');
  assert.equal(await seated.locator('.best-seating').innerText(), 'Counting Ben as tank, Dan only if needed.', 'and who the lineup counts on');
  await shot(p6, '09c-seats-phone');
  await p6.close();
  await shot(p4, '09-dense-phone');

  // Holding a drag at the bottom edge scrolls the page and keeps painting.
  await p4.evaluate(() => window.scrollTo(0, 0));
  await p4.click('.tool button:text("if needed")');
  const startAt = await centre(p4, '.paint .cell[data-key="w6/1140"]');
  await p4.evaluate(() => window.scrollTo(0, 0));
  const scrolledFrom = await p4.evaluate(() => window.scrollY);
  const s0 = await box(p4, '.paint .cell[data-key="w6/1140"]');
  await touch(cdp4, 'touchStart', s0);
  const edge = { x: s0.x, y: 844 - 12 };
  for (let i = 1; i <= 6; i++) await touch(cdp4, 'touchMove', { x: s0.x, y: s0.y + ((edge.y - s0.y) * i) / 6 });
  await p4.waitForTimeout(900);
  await touch(cdp4, 'touchMove', edge);
  await touch(cdp4, 'touchEnd');
  const scrolledTo = await p4.evaluate(() => window.scrollY);
  assert.ok(scrolledTo > scrolledFrom + 50, `edge scrolling moved the page (${scrolledFrom} → ${scrolledTo}, start ${JSON.stringify(startAt)})`);
  await p4.waitForSelector('.save-state.saved');
  const satMaybe = await p4.$$eval('.paint .cell[data-key^="w6/"][data-mark="1"]', (els) => els.length);
  const visibleRows = Math.floor((844 - 12 - s0.y) / 31);
  assert.ok(satMaybe > visibleRows, `the drag kept painting past the first screen (${satMaybe} slots, ${visibleRows} visible)`);
  await p4.close();

  // ---- Helping someone locked out, renaming, closing to new answers ----
  const joinPoll = (body) =>
    fetch(`${BASE}/api/polls/${pollId}/people`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const hal = await (await joinPoll({ name: 'Hal', cls: 'mage', specs: ['frost'], password: 'forgotten' })).json();
  await p1.reload();
  await p1.waitForSelector('.hub-tabs');
  await goTab(p1, 'teams');
  let halSheet = await openPerson(p1, 'Hal');
  await halSheet.locator('button:text-is("reset sign-in")').waitFor(); // only someone locked has a sign-in to reset
  await shut(p1);
  const everyone = p1.locator('.everyone .who');
  await p1.getByRole('searchbox', { name: 'Search people' }).fill('');
  await p1.locator('[aria-label="Show"] button', { hasText: 'no hours' }).click();
  assert.ok((await everyone.allInnerTexts()).includes('Hal'), 'and who hasn’t marked times');
  await p1.locator('[aria-label="Show"] button:text-is("all")').click();
  halSheet = await openPerson(p1, 'Hal');
  await halSheet.locator('button:text-is("reset sign-in")').click();
  assert.match(await halSheet.locator('.sheet-ask').innerText(), /signs Hal out everywhere/);
  await halSheet.locator('.sheet-ask button:text-is("reset it")').click();
  await halSheet.locator('button:text-is("reset sign-in")').waitFor({ state: 'detached' });
  const halSaves = await fetch(`${BASE}/api/polls/${pollId}/people/${hal.person.id}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${hal.token}` },
    body: JSON.stringify({ note: 'still me?' }),
  });
  assert.equal(halSaves.status, 403, 'unlocking signs them out everywhere');
  assert.equal((await joinPoll({ name: 'Hal', claim: true })).status, 201, 'then they sign back in by name');
  // The organizer changes what someone answered: their name, their specs, whether they're 60.
  await halSheet.locator('.fold summary', { hasText: 'Name, class and note' }).click();
  await halSheet.locator('.org-change input[id^="org-name"]').fill('Halric');
  await halSheet.locator('.org-change button:text-is("fire")').click();
  await halSheet.locator('.org-change .check input').check();
  await typeCheck(p1, 'organizer-change');
  await shot(p1, '12-organizer-change-phone');
  await halSheet.locator('.org-change button:text("save")').click();
  await halSheet.locator('h2 .who:text-is("Halric")').waitFor();
  assert.match(await halSheet.locator('.sheet-head p').innerText(), /frost.*fire/i, 'the second spec is saved, the main still first');
  const afterChange = (await (await fetch(`${BASE}/api/polls/${pollId}`)).json()).people.find((x) => x.id === hal.person.id);
  assert.equal(afterChange.level60, true, 'and they count as 60');
  assert.equal(afterChange.note, '', 'what the organizer left alone stays as it was');
  // A name someone else has is refused in the form, and cancelling leaves nothing behind.
  const beforeRefusal = errors.length;
  await halSheet.locator('.org-change input[id^="org-name"]').fill('Bo');
  await halSheet.locator('.org-change button:text("save")').click();
  await halSheet.locator('.org-change .error').waitFor();
  errors.splice(beforeRefusal); // Chrome logs the refused request; that one is meant.
  await halSheet.locator('.org-change button:text("cancel")').click();
  await sheetOn(p1).waitFor({ state: 'detached' });
  halSheet = await openPerson(p1, 'Halric');
  assert.equal(await halSheet.locator('.error').count(), 0, 'the refusal goes with the form');
  await shut(p1);
  // And adds someone who hasn't answered, for them to take over later.
  assert.equal(
    (await joinPoll({ add: true, name: 'Sneak', cls: 'rogue', specs: ['combat'] })).status,
    403,
    'only organizers add people',
  );
  const addSomeone = async () => {
    await p1.locator('.roster button:text-is("add someone")').click();
    return sheetOn(p1).locator('.org-change');
  };
  const addForm = await addSomeone();
  await addForm.locator('input[id^="org-name"]').fill('Jun');
  await addForm.locator('button:text-is("add to the guild")').click();
  await addForm.locator('[aria-invalid="true"]').first().waitFor();
  assert.ok(!(await stateNow()).people.some((p) => p.name === 'Jun'), 'a class and spec are asked for first');
  await addForm.locator('button:text-is("priest")').click();
  await addForm.locator('button:text-is("holy")').click();
  await addForm.locator('button:text-is("add to the guild")').click();
  await sheetOn(p1).waitFor({ state: 'detached' });
  const junSheet = await openPerson(p1, 'Jun');
  assert.match(await junSheet.locator('.sheet-head p').innerText(), /levelling/, 'left unticked, they’re levelling');
  assert.equal(await junSheet.locator('button:text-is("reset sign-in")').count(), 0, 'and no one holds the name yet');
  await shut(p1);
  const junTaken = await joinPoll({ name: 'jun', cls: 'priest', specs: ['holy'] });
  assert.equal(junTaken.status, 409, 'the name is taken');
  const junClaims = await joinPoll({ name: 'jun', claim: true });
  assert.equal(junClaims.status, 201, 'until Jun signs in by name and takes it over');
  const jun = await junClaims.json();
  assert.equal(jun.person.cls, 'priest', 'with what the organizer set');
  await fetch(`${BASE}/api/polls/${pollId}/people/${jun.person.id}`, { method: 'DELETE', headers: { authorization: `Bearer ${jun.token}` } });
  // Closed: no one new, but people who've answered still sign in.
  await goTab(p1, 'organizer');
  await p1.click('#org-tab-hub');
  await p1.click('.org-closed button:text("close to new people")');
  await p1.locator('.org-status').waitFor();
  const ivy = await joinPoll({ name: 'Ivy', cls: 'rogue', specs: ['combat'] });
  assert.equal(ivy.status, 403, 'a closed poll takes no new answers');
  assert.equal((await ivy.json()).closed, true);
  assert.equal((await joinPoll({ name: 'Halric', claim: true })).status, 201, 'but someone who answered can still sign in');
  // The organizer still adds someone, who then takes the name over though the hub is closed.
  await goTab(p1, 'teams');
  await showGuild(p1);
  await rosterView(p1, 'everyone');
  const lateForm = await addSomeone();
  await lateForm.locator('input[id^="org-name"]').fill('Kit');
  await lateForm.locator('button:text-is("rogue")').click();
  await lateForm.locator('button:text-is("combat")').click();
  await lateForm.locator('.check input').check();
  await lateForm.locator('button:text-is("add to the guild")').click();
  const kitRow = p1.locator('.everyone .seat-row', { has: named(p1, 'Kit') });
  await kitRow.waitFor();
  const kit = await (await joinPoll({ name: 'Kit', claim: true })).json();
  assert.equal(kit.person.level60, true, 'Kit claims the name on the closed hub, 60 as the organizer said');
  await fetch(`${BASE}/api/polls/${pollId}/people/${kit.person.id}`, { method: 'DELETE', headers: { authorization: `Bearer ${kit.token}` } });
  await p1.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await kitRow.waitFor({ state: 'detached' });
  await goTab(p1, 'organizer');
  await shot(p1, '12-organizer-phone');
  await p1.click('#org-tab-hub');
  await p1.click('.org-closed button:text("open to new people")');
  await p1.locator('.org-closed button:text("close to new people")').waitFor();
  assert.equal((await joinPoll({ name: 'Ivy', cls: 'rogue', specs: ['combat'] })).status, 201, 'opened again');

  // ---- Officers: picked by the maker from people linked to Discord ----
  if (discord) {
    const bo = (await (await fetch(`${BASE}/api/polls/${pollId}`)).json()).people.find((p) => p.name === 'Bo');
    assert.ok(bo.discord, 'Bo is linked to Discord');
    assert.deepEqual(await p1.locator('.org-officers li').count(), 0);
    assert.equal(await p1.locator('select[aria-label="Make an officer"] option').allInnerTexts().then((o) => o.includes('Halric')), false, 'only people linked to Discord can be picked');
    await p1.selectOption('select[aria-label="Make an officer"]', bo.id);
    await p1.click('button:text("make officer")');
    await p1.locator('.org-officers li', { hasText: 'Bo' }).waitFor();
    await shot(p1, '12b-officers-phone');
    // Bo, signed in on their own browser, organizes too: everything but picking officers and deleting.
    await p2.reload();
    await p2.locator('#tab-organizer').click();
    await p2.locator('.organizer').waitFor();
    await p2.click('#org-tab-hub');
    await p1.click('#org-tab-hub');
    assert.equal(await p2.locator('.organizer :text("The private link is yours")').count(), 0, 'the private link’s warning is for its holder');
    assert.equal(await p1.locator('.organizer :text("The private link is yours")').count(), 1, 'and the maker still reads it');
    assert.equal(await p2.locator('.organizer :text("delete this hub"), .organizer :text("copy private link")').count(), 0, 'officers can’t delete the hub or copy its private link');
    assert.equal(await p2.locator('#org-officers').count(), 0, 'or pick officers');
    await p2.click('.org-closed button:text("close to new people")');
    await p2.locator('.org-status').waitFor();
    await p2.click('.org-closed button:text("open to new people")');
    await p2.locator('.org-closed button:text("close to new people")').waitFor();
    // An officer on one team starts a new event on that team, not on the whole guild.
    // Bo is on two teams here, so for this check the second lets Bo go, and takes Bo back after.
    const boTeams = (await stateNow()).teams.filter((t) => t.members.includes(bo.id));
    assert.equal(boTeams.length, 2);
    const saveTeam = (t) =>
      fetch(`${BASE}/api/polls/${pollId}/teams/${t.id}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-admin-token': adminToken },
        body: JSON.stringify({ name: t.name, parent: t.parent ?? null, members: t.members, size: t.size, makeup: t.makeup, closed: t.closed }),
      }).then((r) => assert.equal(r.status, 200));
    await saveTeam({ ...boTeams[1], members: boTeams[1].members.filter((id) => id !== bo.id) });
    await p2.reload();
    await p2.waitForSelector('.hub-tabs');
    await goTab(p2, 'raids');
    await p2.click('.events button:text("new raid")');
    const boPicked = sheetOn(p2).locator('.team-form fieldset:has(legend:text-is("Who’s it for?")) .chip[aria-pressed="true"]');
    assert.deepEqual(await boPicked.allInnerTexts(), [boTeams[0].name]);
    await sheetOn(p2).locator('.team-form button:text("cancel")').click();
    await saveTeam(boTeams[1]);
    const officerToken = await p2.evaluate((id) => JSON.parse(localStorage.getItem(`muster:poll:${id}`)).admin, pollId);
    const asOfficer = (method, path, body) =>
      fetch(`${BASE}/api/polls/${pollId}${path}`, {
        method,
        headers: { 'content-type': 'application/json', 'x-admin-token': officerToken },
        body: body && JSON.stringify(body),
      }).then((r) => r.status);
    assert.equal(await asOfficer('DELETE', ''), 403, 'an officer can’t delete the poll');
    assert.equal(await asOfficer('PUT', `/officers/${bo.id}`), 403, 'or pick officers');
    // Stood down: the tab goes, and the token stops working.
    await p1.locator('.org-officers li', { hasText: 'Bo' }).locator('button:text("stand down")').click();
    await p1.locator('.org-officers li').waitFor({ state: 'detached' });
    assert.equal(await asOfficer('PATCH', '', { closed: true }), 403, 'a stood-down officer can’t organize');
    await p2.reload();
    await p2.waitForSelector('.hub-tabs');
    await p2.waitForFunction((id) => !JSON.parse(localStorage.getItem(`muster:poll:${id}`)).admin, pollId);
    assert.equal(await p2.locator('#tab-organizer').count(), 0, 'and the organizer tab goes');

    // ---- Owners: the private link opened while signed in with Discord makes the hub theirs on any device ----
    const boToken = await p2.evaluate((id) => JSON.parse(localStorage.getItem(`muster:poll:${id}`)).token, pollId);
    const own = (admin, token) =>
      fetch(`${BASE}/api/polls/${pollId}/owner`, {
        method: 'PUT',
        headers: { ...(admin ? { 'x-admin-token': admin } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      });
    assert.equal((await own(officerToken, boToken)).status, 403, 'only the private link makes an owner');
    assert.equal((await own(undefined, boToken)).status, 403);
    assert.equal((await own(adminToken, undefined)).status, 401, 'and only for someone signed in');
    assert.deepEqual((await stateNow()).owners, []);
    // Bo opens the private link in the browser signed in with Discord: the page asks, with nothing to press.
    await p2.goto(`${pollUrl}#admin=${adminToken}`);
    await p2.waitForSelector('.hub-tabs');
    await assert.doesNotReject(async () => {
      for (let i = 0; i < 100 && !(await stateNow()).owners.includes(bo.id); i++) await new Promise((r) => setTimeout(r, 100));
      assert.deepEqual((await stateNow()).owners, [bo.id]);
    });
    await p2.click('#tab-organizer');
    await p2.click('#org-tab-hub');
    assert.equal(await p2.locator('.organizer :text("copy private link")').count(), 1, 'this browser still holds the link');
    // Bo's other browser never saw the link: the sign-in alone makes it the maker's.
    await p2.evaluate((id) => {
      const key = `muster:poll:${id}`;
      const { personId, token } = JSON.parse(localStorage.getItem(key));
      localStorage.setItem(key, JSON.stringify({ personId, token }));
    }, pollId);
    await p2.reload();
    await p2.locator('#tab-organizer').click();
    await p2.click('#org-tab-hub');
    assert.ok((await p2.locator('.organizer :text("delete this hub")').count()) > 0, 'an owner can delete the hub');
    assert.equal(await p2.locator('.organizer :text("copy private link")').count(), 0, 'but holds no private link to copy');
    assert.match(await p2.locator('.org-owners').innerText(), /^Owner: Bo/);
    const ownerToken = await p2.evaluate((id) => JSON.parse(localStorage.getItem(`muster:poll:${id}`)).admin, pollId);
    const asOwner = (method, path, token = ownerToken) =>
      fetch(`${BASE}/api/polls/${pollId}${path}`, { method, headers: { 'content-type': 'application/json', 'x-admin-token': token } }).then((r) => r.status);
    assert.equal(await asOwner('PUT', `/officers/${bo.id}`), 200, 'an owner picks officers');
    assert.equal(await asOwner('DELETE', `/officers/${bo.id}`), 200);
    assert.equal(await asOwner('PUT', `/officers/${bo.id}`), 200, 'and standing down as officer leaves the owner’s token working');
    assert.equal((await own(ownerToken, boToken)).status, 403, 'an owner’s sign-in can’t make more owners');
    assert.equal(await asOwner('PUT', `/officers/${bo.id}`, officerToken), 403, 'the stood-down officer token gained nothing');
    // Unlinking Discord ends it, officer or not.
    const unlinked = await fetch(`${BASE}/api/polls/${pollId}/people/${bo.id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${boToken}` },
      body: JSON.stringify({ discord: null }),
    });
    assert.equal(unlinked.status, 200);
    assert.deepEqual((await stateNow()).owners, []);
    assert.equal(await asOwner('PATCH', ''), 403, 'the owner’s token stops with the link');
    await p2.reload();
    await p2.waitForSelector('.hub-tabs');
    await p2.waitForFunction((id) => !JSON.parse(localStorage.getItem(`muster:poll:${id}`)).admin, pollId);
  }

  // ---- Specific dates, made on a desktop with the calendar, then edited ----
  const p5 = await desk.newPage();
  watch(p5, 'desk-dates');
  await p5.goto(`${BASE}/`);
  await p5.fill('#poll-title', 'Launch week');
  await p5.click('.segmented button:text("specific dates")');
  await p5.click('button[aria-label="Next month"]');
  for (const d of ['1', '2', '3', '8', '9']) await p5.click(`.calendar-day:text-is("${d}")`);
  await p5.click('.segmented[aria-label="Raid size"] button:text("10 players")');
  assert.equal(await p5.locator('.makeup-rest').innerText(), '5 dps', 'a 10 starts as 2 tanks, 3 healers and 5 dps');
  await shot(p5, '10-dates-form-desk');
  await p5.click('button:text("start the hub")');
  await p5.waitForURL(/\/e\/[a-z0-9]{8}$/);
  await p5.waitForSelector('.share-panel');
  const heads = await p5.locator('.paint-wrap .col-head, .join').count();
  assert.ok(heads > 0);
  await p5.click('#tab-organizer');
  await p5.click('#org-tab-hub');
  await p5.click('.org-edit summary');
  await p5.fill('.org-edit #poll-title', 'Launch week raids');
  await p5.click('.org-edit button:text("save changes")');
  await p5.waitForSelector('.org-edit button:text("saved")');
  assert.equal(await p5.locator('.hub-name').innerText(), 'Launch week raids', 'editing renames the poll');
  await shot(p5, '11-dates-admin-desk');
  await p5.close();

  // ---- A 24-hour weekly poll: empty hours fold on everyone, and best times crosses midnight ----
  const fullRes = await fetch(`${BASE}/api/polls`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      title: 'All-day guild poll',
      notes: '',
      mode: 'weekly',
      days: ['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w0'],
      start: 0,
      end: 0,
      slot: 30,
      tz: 'America/New_York',
      realm: 'America/Chicago',
      roles: ['tank', 'healer', 'dps'],
      length: 180,
    }),
  }).then((r) => r.json());
  const lateMarks = {
    'w5/1140': 2, 'w5/1170': 2, 'w5/1200': 2, 'w5/1230': 2, 'w5/1260': 2, 'w5/1290': 2, 'w5/1320': 2, 'w5/1350': 2, 'w5/1380': 2, 'w5/1410': 2,
    'w6/0': 2, 'w6/30': 2, 'w6/60': 2, 'w6/90': 2,
  };
  for (const [name, cls, specs] of [['Faye', 'paladin', ['protection']], ['Gwaka', 'warrior', ['protection']], ['Crimson', 'paladin', ['retribution']]]) {
    await fetch(`${BASE}/api/polls/${fullRes.id}/people`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, cls, specs, marks: lateMarks }),
    });
  }
  // Check desktop (Berlin zone, 24h aligned cleanly to viewer midnight) and phone (Eastern).
  const fullPhone = await phone.newPage();
  watch(fullPhone, 'full-phone');
  await fullPhone.goto(`${BASE}/e/${fullRes.id}`);
  await fullPhone.waitForSelector('#tab-group');
  assert.equal(await fullPhone.locator('.topbar .zone-current').innerText(), 'Eastern time');
  assert.equal(await fullPhone.locator('#tab-group').innerText(), 'everyone (3)', 'the 24-hour hub says how many have answered');
  await fullPhone.click('#tab-group');
  await fullPhone.waitForSelector('.heat .empty-band');
  const foldedRows = await fullPhone.locator('.heat .row-head').count();
  assert.ok(foldedRows < 48, `empty hours folded on everyone (saw ${foldedRows} rows)`);
  await shot(fullPhone, '13-full-day-folded-phone');
  await fullPhone.click('.heat .empty-band');
  assert.equal(await fullPhone.locator('.heat .row-head').count(), 48, 'clicking show reveals all 48 half-hour rows');
  await shot(fullPhone, '13b-full-day-expanded-phone');
  await fullPhone.click('#tab-best');
  await fullPhone.waitForSelector('.best-item');
  assert.match(await fullPhone.locator('.best-item').first().innerText(), /Friday/, 'best times ranks Friday');

  const fullDesk = await desk.newPage();
  watch(fullDesk, 'full-desk');
  await fullDesk.goto(`${BASE}/e/${fullRes.id}`);
  await fullDesk.waitForSelector('#tab-group');
  await fullDesk.click('#tab-group');
  await fullDesk.waitForSelector('.heat .empty-band');
  await shot(fullDesk, '13c-full-day-folded-desk');
  // A desktop's frozen headings stop under the bar too, not behind it.
  await fullDesk.click('.heat .empty-band');
  await fullDesk.locator('.heat .row-head').last().evaluate((e) => e.scrollIntoView({ block: 'end' }));
  const [deskBar, deskHead] = await Promise.all(['.hub-bar', '.heat .col-head'].map((s) => fullDesk.locator(s).first().boundingBox()));
  assert.ok(Math.abs(deskHead.y - (deskBar.y + deskBar.height)) < 3, `the nights stay just under the bar (${deskHead.y})`);

  console.log(`ok: ${pollUrl}`);
  return p1;
}

async function guildChecks(p1) {
  // ---- A guild-sized raid night (guild.mjs): every row full, long notes, and a crowd who haven't answered ----
  {
    const guild = await seedGuild(BASE);
    const teamUrl = `${BASE}/api/polls/${guild.id}/teams/${guild.teams.wick}`;
    const declaration = { status: 'subs', roles: ['healer'], contact: guild.mine.personId, note: 'Fill in on Thursdays' };
    const setRecruit = (body, admin = guild.admin) => fetch(`${teamUrl}/recruit`, {
      method: body ? 'PUT' : 'DELETE',
      headers: { 'content-type': 'application/json', 'x-admin-token': admin },
      body: body ? JSON.stringify(body) : undefined,
    });
    assert.equal((await setRecruit(declaration, guild.mine.token)).status, 403, 'membership cannot change recruiting');
    assert.equal((await setRecruit({ ...declaration, contact: 'missing' })).status, 400);
    assert.equal((await setRecruit({ ...declaration, roles: ['unknown'] })).status, 400);
    const wickOf = async (res) => {
      assert.equal(res.status, 200);
      return (await res.json()).teams.find((team) => team.id === guild.teams.wick);
    };
    const published = await wickOf(await setRecruit(declaration));
    assert.equal(published.recruit.contact, guild.mine.personId);
    assert.deepEqual(published.recruit.roles, ['healer']);
    assert.equal((await setRecruit(null, guild.mine.token)).status, 403);
    const withdrawn = await wickOf(await setRecruit(null));
    assert.equal(withdrawn.recruit, undefined);
    assert.deepEqual(withdrawn.members, published.members, 'recruiting never changes membership');
    const { vault, barrow } = guild.events;
    const spaced = async (locator) => (await locator.textContent()).replaceAll(' ', ' ');
    // What a write sends. src/app/api.ts is the same as it was before the seat controls went behind a toggle,
    // and these are the requests that build sent for the same clicks.
    const sends = async (page, act) => {
      const [request] = await Promise.all([page.waitForRequest((r) => r.method() !== 'GET' && r.url().includes('/api/')), act()]);
      const sent = { method: request.method(), path: new URL(request.url()).pathname, body: request.postData() };
      await request.response();
      return sent;
    };
    const moved = (who, move) => ({
      method: 'PUT',
      path: `/api/polls/${guild.id}/moves/${vault}/${guild.nights.vault}/${guild.ids[who]}`,
      body: JSON.stringify({ move }),
    });
    const grouped = (who, to) => ({
      method: 'PUT',
      path: `/api/polls/${guild.id}/groups/${vault}/${guild.nights.vault}/${guild.ids[who]}`,
      body: JSON.stringify(to),
    });

    const big = await browser.newContext({ viewport: { width: 1366, height: 900 }, timezoneId: 'America/New_York', locale: 'en-US' });
    await big.addInitScript(() => localStorage.setItem('muster:tour', 'done'));
    const bigDesk = await big.newPage();
    watch(bigDesk, 'dense-desk');
    for (const [page, name] of [[bigDesk, 'desk'], [p1, 'phone']]) {
      await page.goto(`${BASE}/`);
      await page.evaluate(([key, value]) => localStorage.setItem(key, value), [`muster:poll:${guild.id}`, JSON.stringify(guild.mine)]);
      await page.goto(`${BASE}/e/${guild.id}`);
      await goTab(page, 'raids');
      // The list first: your next raid, and on a wide screen the calendar beside it.
      await page.locator('.next-raid .next-standing').waitFor();
      assert.match(await page.locator('.next-standing').innerText(), /seated as tank/i);
      assert.ok(await page.locator('.raid-row').count() > 0);
      if (name === 'desk') {
        await page.locator('.raid-view').getByText('calendar', { exact: true }).click();
        await page.locator('.cal-entry').first().waitFor();
        await page.locator('.raid-view').getByText('list', { exact: true }).click();
      }
      // The head says how many, and what's missing only when something is.
      await openRaid(page, 'Barrow Run');
      assert.match(await spaced(page.locator(`#raid-${barrow} .raid-summary`)), /· 5\/10 · needs 1 tank, 2 healers, 2 dps$/, 'a short one says what it needs');
      await openRaid(page, 'Sunken Vault');
      const card = page.locator(`#raid-${vault}`);
      await card.locator('.group[data-group="2"] .group-person').nth(4).waitFor();
      assert.match(await spaced(card.locator('.raid-summary')), /· 10\/10$/, 'a full raid is just the count');
      assert.equal(await page.locator('.event-count').count(), 0, 'and no line under the head says it again');
      assert.doesNotMatch(await card.locator('.raid-body').innerText(), /fills the|seated, needs|10 players/);
      assert.equal(
        await spaced(card.locator('.raid-meta')),
        '2 tanks, 2 healers, 6 dps · open to the guild · 6:30–9:30pm server time',
        'one quiet line under it',
      );
      assert.equal(await card.locator('.raid-when').count(), 0);

      assert.equal(await card.locator('.event-roster .event-person').count(), 10);
      assert.equal(await card.locator('.event-line:has-text("standby") .event-person').count(), 2);
      const quiet = card.locator('details.event-quiet');
      assert.equal(await quiet.getAttribute('open'), null, 'a crowd who haven’t answered starts folded');
      assert.equal(await quiet.locator('summary').innerText(), 'not answered (11 · 5 usually free)');
      assert.equal(await quiet.locator('.event-bucket').first().isVisible(), false);

      // Seat controls wait behind one toggle; someone moved by hand still says so.
      const toggle = card.locator('.event-seats');
      assert.equal(await toggle.innerText(), 'edit seats and specs');
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      assert.equal(await card.locator('.event-person button').count(), 0, 'no action beside any name');
      assert.equal(await card.locator('.event-person', { hasText: BENCHED }).locator('.seat-moved').innerText(), 'benched');
      assert.equal(await card.locator('.seat-moved').count(), 1);

      // Notes are in the person's own words, quoted, with no dash from the page.
      const note = card.locator('.signup-note', { hasText: 'visiting family all weekend' });
      assert.equal(await note.textContent(), 'visiting family all weekend', 'the words are as written');
      assert.deepEqual(
        await note.evaluate((e) => [getComputedStyle(e, '::before').content, getComputedStyle(e, '::after').content, getComputedStyle(e).fontStyle]),
        ['"“"', '"”"', 'italic'],
      );
      assert.doesNotMatch(await card.innerText(), /—/);

      // The seated lead: out and maybe keep their class's colour, stepped back; "levelling" never looks like a name.
      const colour = (locator) => locator.evaluate((e) => getComputedStyle(e).color);
      assert.notEqual(
        await colour(card.locator('.event-person[data-back] .roster-name', { hasText: 'Quillon' })),
        await colour(card.locator('.event-person:not([data-back]) .roster-name', { hasText: 'Garrow' })),
        'a rogue who is out is quieter than a rogue who is seated',
      );
      for (const levelling of await card.locator('.levelling').all()) {
        assert.deepEqual(
          await levelling.evaluate((e) => [getComputedStyle(e).fontStyle, getComputedStyle(e, '::before').content]),
          ['italic', '"↑"'],
        );
      }

      await page.evaluate(() => scrollTo(0, 0));
      await shot(page, `14-dense-raid-${name}`);
      await quiet.locator('summary').click();
      assert.equal(await quiet.locator('.event-bucket').count(), 3);
      await page.evaluate(() => scrollTo(0, 0));
      await shot(page, `14b-dense-raid-open-${name}`);

      // One line a person, the role's icon and the name; class and role are still said to a screen reader.
      for (const slot of await card.locator('.group-person').all()) {
        const lines = await slot.locator('.roster-name').evaluate((e) => new Set([...e.getClientRects()].map((r) => Math.round(r.top))).size);
        assert.equal(lines, 1, `${await slot.textContent()} takes one line at ${name}`);
        assert.ok((await slot.boundingBox()).height >= 43.9, 'with a finger’s height for the organizer');
      }
      assert.equal(await card.getByRole('button', { name: /Corvane\s*,\s*paladin, tank/ }).count(), 1);
    }

    // Opened, the controls are the same ones as before, each sending the same request.
    const card = bigDesk.locator(`#raid-${vault}`);
    const toggle = card.locator('.event-seats');
    await toggle.focus();
    await bigDesk.keyboard.press('Enter');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(await toggle.innerText(), 'done');
    assert.equal(await card.locator('.event-roster button:text-is("bench")').count(), 10, 'every seat can be benched');
    assert.equal(await card.locator('.event-line button:text-is("seat"), .event-line button:text-is("undo bench")').count(), 2);
    assert.equal(await card.locator('.seat-moved').count(), 0, 'the buttons say it while they show');
    await shot(bigDesk, '14d-edit-seats-desk');
    await p1.locator(`#raid-${vault} .event-seats`).click();
    await shot(p1, '14d-edit-seats-phone');
    const nightPhone = p1.locator(`#raid-${vault}`);
    await nightPhone.getByRole('button', { name: 'Change spec for Corvane' }).click();
    const phoneSheet = p1.getByRole('dialog');
    await phoneSheet.getByText('healer · holy', { exact: true }).click();
    assert.match(await phoneSheet.locator('.night-result').innerText(), /Thistlewick · healer → standby/);
    await shot(p1, '14d-night-spec-phone', false);
    await phoneSheet.getByRole('button', { name: 'close', exact: true }).click();
    await p1.locator(`#raid-${vault} .event-seats`).click();
    const person = (who) => card.locator('.event-person', { hasText: who });
    const changeCorvane = card.getByRole('button', { name: 'Change spec for Corvane' });
    const specSheet = bigDesk.getByRole('dialog');
    const specPath = `/api/polls/${guild.id}/specs/${vault}/${guild.nights.vault}/${guild.ids.Corvane}`;
    const saveSpec = async (spec) => {
      const sent = await sends(bigDesk, () => specSheet.getByText('save for this night', { exact: true }).click());
      assert.equal(sent.path, specPath);
      assert.equal(JSON.parse(sent.body).spec, spec);
      await specSheet.waitFor({ state: 'detached' });
    };
    await changeCorvane.dragTo(card.locator('[data-role="healer"] h3'));
    assert.match(await specSheet.locator('.night-result').innerText(), /Corvane · healer[\s\S]*Thistlewick · healer → standby/);
    await shot(bigDesk, '14d-night-spec-desk', false);
    await saveSpec('holy');
    await card.locator('[data-role="healer"]').getByText('holy paladin', { exact: true }).waitFor();
    await card.locator('.event-line').getByRole('button', { name: 'Change spec for Thistlewick' }).waitFor();
    await changeCorvane.and(card.locator(':focus')).waitFor();
    await changeCorvane.press('Enter');
    await specSheet.getByText(/restore usual/).click();
    await saveSpec(null);
    await changeCorvane.and(card.locator(':focus')).waitFor();
    await card.locator('[data-role="tank"]').getByText('protection paladin', { exact: true }).waitFor();
    assert.deepEqual(await sends(bigDesk, () => person('Corvane').locator('button:text-is("bench")').click()), moved('Corvane', 'bench'));
    const undoBench = card.locator('.fill').getByRole('button', { name: 'undo bench · Corvane' });
    assert.deepEqual(await sends(bigDesk, () => undoBench.click()), moved('Corvane', null));
    await card.locator('.event-split:not([data-fill])').waitFor();
    await person('Corvane').locator('button:text-is("bench")').waitFor();
    assert.deepEqual(await sends(bigDesk, () => person('Mossback').locator('button:text-is("seat")').click()), moved('Mossback', 'seat'));
    await person('Mossback').locator('button:text-is("undo seat")').waitFor();
    // A refresh from the Worker leaves the controls as they were.
    await bigDesk.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await bigDesk.waitForLoadState('networkidle');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    await toggle.click();
    assert.equal(await person('Mossback').locator('.seat-moved').innerText(), 'seated by hand');
    await toggle.click();
    assert.deepEqual(await sends(bigDesk, () => person('Mossback').locator('button:text-is("undo seat")').click()), moved('Mossback', null));
    await person('Mossback').locator('button:text-is("seat")').waitFor();
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');

    // Groups still move by tapping and by dragging.
    const slot = (n, who) => card.locator(`.group[data-group="${n}"] button.group-person`, { hasText: who });
    await slot(1, 'Corvane').click();
    assert.deepEqual(await sends(bigDesk, () => slot(2, 'Fenwick').click()), grouped('Corvane', { swap: guild.ids.Fenwick }));
    await slot(2, 'Corvane').waitFor();
    await card.locator('button.group-person:disabled').waitFor({ state: 'detached' });
    assert.deepEqual(await sends(bigDesk, () => slot(1, 'Fenwick').dragTo(slot(2, 'Corvane'))), grouped('Fenwick', { swap: guild.ids.Corvane }));
    await slot(1, 'Corvane').waitFor();

    const size = bigDesk.viewportSize();
    for (const width of [768, 1366]) {
      await bigDesk.setViewportSize({ width, height: size.height });
      const rows = await card.locator('.event-roster li, p.event-line:not(.groups-unplaced)').evaluateAll((els) =>
        els.map((row) => {
          const label = row.querySelector('.event-role').getBoundingClientRect();
          const people = [...row.querySelectorAll('.event-person, .event-bucket')].map((e) => e.getBoundingClientRect());
          return {
            row: row.querySelector('.event-role').textContent,
            under: people.filter((p) => p.left < label.right - 1).length,
            lines: new Set(people.map((p) => Math.round(p.top))).size,
          };
        }),
      );
      for (const row of rows) assert.equal(row.under, 0, `${row.row} stays beside its label at ${width}`);
      if (width === 768) assert.ok(rows.some((row) => row.lines > 1), 'and some of these rows did wrap');
    }
    for (const width of [360, 390, 1366]) {
      await bigDesk.setViewportSize({ width, height: size.height });
      const [one, two] = await Promise.all(
        [1, 2].map((g) => card.locator(`.group[data-group="${g}"] .group-slot`).first().boundingBox()),
      );
      assert.ok(Math.abs(one.y - two.y) < 1 && two.x > one.x, `the two groups start level at ${width}`);
      const wrapped = await card.locator('.group-person .roster-name').evaluateAll((els) =>
        els.filter((e) => new Set([...e.getClientRects()].map((r) => Math.round(r.top))).size > 1).map((e) => e.textContent),
      );
      assert.deepEqual(wrapped, [], `every slot is one line at ${width}`);
      const adrift = await card.locator('.event-bucket').evaluateAll((els) =>
        els.filter((e) => Math.abs(e.getBoundingClientRect().bottom - e.querySelector('.muted').getBoundingClientRect().bottom) > 6).length,
      );
      assert.equal(adrift, 0, `each bucket’s label ends its last line at ${width}`);
    }
    await bigDesk.setViewportSize({ width: 320, height: size.height });
    await card.screenshot({ path: `${SHOTS}14c-dense-raid-320.png` });
    await bigDesk.setViewportSize(size);
    const [grid, last, foot] = await Promise.all(
      ['.group-grid', '.group[data-group="2"]', '.raid-foot'].map((s) => card.locator(s).boundingBox()),
    );
    const inner = await card.locator('.raid-body').evaluate((e) => {
      const s = getComputedStyle(e);
      return e.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
    });
    assert.ok(Math.abs(foot.width - inner) <= 1, `the foot spans the card (${foot.width} of ${inner})`);
    assert.ok(Math.abs(grid.width - inner) <= 1 && grid.x + grid.width - (last.x + last.width) <= 1, 'and so do the two groups');
    const tops = await card.locator('.event-line:has-text("out") .event-person').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top));
    assert.equal(tops.length, 4);
    assert.ok(tops.every((top, i) => i === 0 || top > tops[i - 1] + 10), `each note has its own line (${tops})`);

    // Contrast, read off the screen: every kind of text this card has, in each state.
    const read = {};
    const contrast = async (what, locator, least = 4.5) => {
      const ratio = await renderedContrast(bigDesk, locator);
      read[what] = ratio.toFixed(1);
      assert.ok(ratio >= least, `${what}: ${ratio.toFixed(2)}:1 on screen`);
    };
    // The reader itself, against text it must fail: dim words beside bright ones, and a mark painted
    // differently from its words, either way round.
    await bigDesk.evaluate(() => {
      const probe = document.createElement('div');
      probe.id = 'contrast-probe';
      probe.style.cssText = 'position: fixed; left: 0; top: 0; z-index: 9; padding: 8px; background: #07060b; font: 20px Arial;';
      probe.innerHTML =
        '<style>#contrast-probe .dim-mark::before { content: "↑ "; color: #333; } #contrast-probe .bright-mark::before { content: "↑ "; color: #fff; } #contrast-probe .same-mark::before { content: "↑ "; }</style>' +
        '<p class="two"><span style="color:#fff">bright words</span> <span style="color:#333">dim words</span></p>' +
        '<p class="dim-mark" style="color:#fff">bright words</p><p class="bright-mark" style="color:#333">dim words</p>' +
        '<p class="same-mark" style="color:#fff">bright words</p>';
      document.body.append(probe);
    });
    for (const probe of ['two', 'dim-mark', 'bright-mark']) {
      const ratio = await renderedContrast(bigDesk, bigDesk.locator(`#contrast-probe .${probe}`));
      assert.ok(ratio < 4.5, `the reader fails the ${probe} probe (${ratio.toFixed(2)}:1)`);
    }
    assert.ok((await renderedContrast(bigDesk, bigDesk.locator('#contrast-probe .same-mark'))) > 15, 'and passes bright words behind a mark of their own colour');
    await bigDesk.evaluate(() => document.getElementById('contrast-probe').remove());
    for (const name of await card.locator('.event-person[data-back] .roster-name').all()) {
      await contrast(`stepped back ${(await name.textContent()).split(' ')[0]}`, name);
    }
    await contrast('seated levelling', card.locator('.event-person:not([data-back]) .levelling').first());
    await contrast('out levelling', card.locator('.event-person[data-back] .levelling').first());
    await contrast('note under out', card.locator('.event-person[data-back] .signup-note').first());
    await contrast('benched', card.locator('.seat-moved'));
    await contrast('role label', card.locator('.event-role').first());
    await contrast('meta line', card.locator('.raid-meta'));
    await contrast('not answered', card.locator('details.event-quiet summary'));
    await contrast('edit seats and specs', card.locator('.event-seats'));
    await openRaid(bigDesk, 'Barrow Run');
    await contrast('needs', bigDesk.locator(`#raid-${barrow} .raid-needs`));
    await contrast('away note', bigDesk.locator(`#raid-${barrow} .event-line:has-text("away") .signup-note`).first());

    // Someone who isn't signed in: no controls, no sentence under the button, closer group rows.
    const member = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'America/New_York', locale: 'en-US', hasTouch: true, isMobile: true });
    await member.addInitScript(() => localStorage.setItem('muster:tour', 'done'));
    const pub = await member.newPage();
    watch(pub, 'dense-public');
    await pub.goto(`${BASE}/e/${guild.id}`);
    await pub.waitForSelector('#panel-teams');
    await pub.keyboard.press('Tab');
    assert.ok(await pub.locator('.guild-skip:focus').isVisible(), 'first tab offers a skip link');
    await pub.keyboard.press('Enter');
    await pub.waitForSelector('#panel-teams:focus');
    await pub.evaluate(() => window.scrollTo(0, 0));
    await shot(pub, '15e-visitor-teams-phone');
    // Recruiting narrows both the teams offered and the board, and the team's sheet says who to ask.
    await pub.locator('.roster-bar .toggle:text-is("recruiting")').click();
    assert.deepEqual(await pub.locator('.team-row-name').allInnerTexts(), ['Ember']);
    assert.match(await pub.locator('.team-row').innerText(), /recruiting tanks/);
    await pub.locator('.team-row').click();
    await heading(pub, 'Ember').waitFor();
    assert.equal(await pub.locator('.recruit-line').innerText(), 'recruiting tanks. Looking for a regular off-tank. Ask Alder Quill.');
    for (const title of ['Barrow Run', 'Sunken Vault']) {
      const raid = await openRaid(pub, title);
      assert.equal(await raid.locator('.event-me button:text-is("sign in to sign up"):visible').count(), 1, `a button on ${title}`);
      assert.doesNotMatch(await pub.locator('.events').innerText(), /Sign in with Discord/, 'the button says it; the panel it opens offers both ways');
      assert.equal(await pub.locator('.event-seats, .seat-moved, .fill, .night-ready, .next-raid').count(), 0);
    }
    await pub.locator(`#raid-${vault} .group-person`).first().waitFor();
    const rowHeights = await pub.locator(`#raid-${vault} .group-person`).evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
    assert.ok(rowHeights.every((h) => h < 36), `rows nobody can move are closer (${rowHeights})`);
    await shot(pub, '14e-dense-public-phone');
    await member.close();

    // ---- Availability: quiet pills down the list, and the people level with the chart ----
    await goTab(bigDesk, 'group');
    await bigDesk.waitForSelector('.legend');
    const level = () =>
      bigDesk.evaluate(() => ['.legend', '.group-side .sub-heading'].map((s) => document.querySelector(s).getBoundingClientRect().top));
    await bigDesk.mouse.move(0, 0);
    await bigDesk.evaluate(() => scrollTo(0, 0));
    const [legendTop, peopleTop] = await level();
    assert.ok(Math.abs(legendTop - peopleTop) <= 1, `People starts level with the legend (${peopleTop} vs ${legendTop})`);
    // Pointing at a time covers the top of the column without moving it; picking one makes room above People.
    const cell = bigDesk.locator('.group-main .heat .cell').first();
    await cell.hover();
    await bigDesk.locator('.slot-detail-head').waitFor();
    assert.equal((await level())[1], peopleTop, 'pointing moves nothing');
    assert.ok(Math.abs((await bigDesk.locator('.slot-detail').boundingBox()).y - legendTop) <= 1, 'and who’s free starts level with the legend too');
    // Plain photograph: the type check would count the covered list as printed over.
    await bigDesk.screenshot({ path: `${SHOTS}15a-pointing-desk.png` });
    await contrast('who’s free, pointed at', bigDesk.locator('.slot-detail p').last());
    await cell.click();
    await bigDesk.mouse.move(0, 0);
    const detail = await bigDesk.locator('.slot-detail').boundingBox();
    assert.ok((await level())[1] >= detail.y + detail.height, 'a picked time sits above People');
    await shot(bigDesk, '15a-picked-desk');
    await cell.click();
    await bigDesk.mouse.move(0, 0);
    await bigDesk.evaluate(() => scrollTo(0, 0)); // the photographs leave the page where they measured last
    assert.equal((await level())[1], peopleTop, 'and unpicked, it’s level again');
    const row = bigDesk.locator('.people-list li', { hasText: 'Vesper' });
    const frame = (button) => button.evaluate((e) => [getComputedStyle(e).borderTopColor, getComputedStyle(e).color]);
    const [show, must] = ['show', 'must come'].map((t) => row.locator(`button.toggle.quiet:text-is("${t}")`));
    const clear = 'rgba(0, 0, 0, 0)';
    assert.equal((await frame(show))[0], clear, 'no frame at rest');
    assert.equal((await frame(must))[0], clear);
    await contrast('show at rest', show);
    await show.hover();
    await bigDesk.waitForFunction((e) => getComputedStyle(e).borderTopColor !== 'rgba(0, 0, 0, 0)', await show.elementHandle());
    await bigDesk.mouse.move(0, 0);
    await show.focus();
    await bigDesk.keyboard.press('Shift+Tab');
    await bigDesk.keyboard.press('Tab');
    await bigDesk.waitForFunction((e) => getComputedStyle(e).borderTopColor !== 'rgba(0, 0, 0, 0)', await show.elementHandle());
    const writes = [];
    const count = (r) => r.method() !== 'GET' && writes.push(r.url());
    bigDesk.on('request', count);
    await must.click();
    await bigDesk.mouse.move(0, 0);
    assert.equal(await must.getAttribute('aria-pressed'), 'true');
    await bigDesk.waitForFunction((e) => getComputedStyle(e).borderTopColor !== 'rgba(0, 0, 0, 0)', await must.elementHandle());
    await contrast('must come pressed', must);
    await must.click();
    await row.locator('input[type="checkbox"]').click();
    assert.ok(await must.isDisabled());
    await bigDesk.mouse.move(0, 0);
    await contrast('must come switched off', must, 3);
    await row.locator('input[type="checkbox"]').click();
    await show.click();
    await show.click();
    // "level 60 only" unticks everyone still levelling in one tap, and brings them back with another.
    const only60 = bigDesk.locator('.people-filter .toggle');
    const levellers = await bigDesk.locator('.people-list li:has(.levelling)').count();
    assert.ok(levellers > 0, 'the guild has people still levelling');
    assert.equal(await bigDesk.locator('.people-list li[data-out]').count(), 0);
    await only60.click();
    assert.equal(await only60.getAttribute('aria-pressed'), 'true');
    assert.equal(await bigDesk.locator('.people-list li[data-out]').count(), levellers);
    assert.equal(await bigDesk.locator('.people-list li[data-out]:not(:has(.levelling))').count(), 0);
    await only60.click();
    assert.equal(await only60.getAttribute('aria-pressed'), 'false');
    assert.equal(await bigDesk.locator('.people-list li[data-out]').count(), 0);
    // Asking before removing someone leaves their name its width: the question goes under it.
    const ask = row.locator('.person-actions > .text-button');
    assert.equal(await ask.count(), 1, 'an organizer can remove someone');
    {
      const wide = (await row.locator('.person-name').boundingBox()).width;
      await ask.click();
      await row.locator('.confirm').waitFor();
      const asked = await row.locator('.person-name').boundingBox();
      assert.ok(asked.width >= wide && asked.height < 30, `the name keeps its line while asked (${asked.width}x${asked.height})`);
      await row.locator('.confirm button', { hasText: 'keep' }).click();
    }
    assert.deepEqual(writes, [], 'showing, requiring and leaving out stay in this browser');
    bigDesk.off('request', count);
    await shot(bigDesk, '15-quiet-people-desk');
    await goTab(p1, 'group');
    await shot(p1, '15-quiet-people-phone');

    // ---- Best times: headings level across a row, who can't in two labelled rows ----
    await goTab(bigDesk, 'best');
    await bigDesk.waitForSelector('.best-item .best-missing');
    const heads = await bigDesk.locator('.best-item').evaluateAll((els) =>
      els.map((e) => ({
        row: Math.round(e.getBoundingClientRect().top),
        top: e.querySelector('h3').getBoundingClientRect().top,
        size: getComputedStyle(e.querySelector('h3')).fontSize,
      })),
    );
    const rows = Object.values(Object.groupBy(heads, (h) => h.row));
    assert.ok(rows.some((r) => r.length === 2), 'two nights sit side by side');
    for (const r of rows) for (const h of r) assert.ok(Math.abs(h.top - r[0].top) < 0.5, `headings in a row share a top (${r.map((x) => x.top)})`);
    assert.equal(new Set(heads.map((h) => h.size)).size, 1, 'one heading size');
    const labels = await bigDesk.locator('.best-missing .event-role').allInnerTexts();
    assert.ok(labels.includes('not free') && labels.includes('part of it'), `labelled rows (${labels})`);
    assert.doesNotMatch(await bigDesk.locator('.best').innerText(), /can make .* of it/);
    await contrast('not free', bigDesk.locator('.best-missing .event-line > span:last-child').first());
    await shot(bigDesk, '15b-best-desk');
    await goTab(p1, 'best');
    await p1.waitForSelector('.best-item .best-missing');
    await shot(p1, '15b-best-phone');

    // ---- The roster on a phone: a short role still says so, and an open seat lists who could take it ----
    await goTab(p1, 'teams');
    await pickTeam(p1, 'Ember');
    const ember = whole(p1);
    const seatsIn = (team, role) => team.locator('h3', { hasText: role }).locator('span').nth(1);
    assert.equal(await seatsIn(ember, 'tanks').innerText(), '0/2', 'an empty role that’s short keeps its heading');
    const colour = (locator) => locator.evaluate((e) => getComputedStyle(e).color);
    const variable = (page, name) =>
      page.evaluate((name) => {
        const e = document.body.appendChild(document.createElement('span'));
        e.style.color = `var(${name})`;
        const c = getComputedStyle(e).color;
        e.remove();
        return c;
      }, name);
    assert.equal(await colour(seatsIn(ember, 'tanks')), await variable(p1, '--lamp'), 'in the lamp’s colour');
    assert.notEqual(await colour(seatsIn(ember, 'healers')), await variable(p1, '--lamp'));
    await shot(p1, '15c-teams-phone');
    await ember.locator('.seat-open:text-is("add a tank")').click();
    await sheetOn(p1).locator('.seat-row').nth(3).waitFor();
    await shot(p1, '15d-seat-list-phone');
    await shut(p1);

    // A mouse drags people on and off the board; only the place under them is marked, and each drop saves.
    await goTab(bigDesk, 'teams');
    await pickTeam(bigDesk, 'Ember');
    const emberDesk = whole(bigDesk);
    const others = bigDesk.locator('.roster-cols > .others');
    const role = (name) => emberDesk.filter({ has: bigDesk.locator(`h3 span:text-is("${name}")`) });
    const rowOf = (place, who) => place.locator('.seat-row', { has: named(bigDesk, who) });
    const emberNow = async () => (await (await fetch(`${BASE}/api/polls/${guild.id}`)).json()).teams.find((t) => t.id === guild.teams.ember);
    const original = await emberNow();
    await shot(bigDesk, '15d-roster-desk');
    // Tall enough for the whole board, so a drag never has to scroll under the pointer.
    const desk = bigDesk.viewportSize();
    await bigDesk.setViewportSize({ width: desk.width, height: 2000 });
    const dragMarked = async (from, to) => {
      const at = async (loc) => {
        const b = await loc.boundingBox();
        return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
      };
      const a = await at(from);
      await bigDesk.mouse.move(a.x, a.y);
      await bigDesk.mouse.down();
      const b = await at(to);
      await bigDesk.mouse.move(b.x, b.y, { steps: 6 });
      // A held pointer keeps sending its position in a browser; here it has to move to say so.
      await bigDesk.mouse.move(b.x + 3, b.y + 3, { steps: 3 });
      await to.and(bigDesk.locator('[data-landing]')).waitFor();
      assert.equal(await bigDesk.locator('[data-landing]').count(), 1, 'one place is marked as where they land');
      await bigDesk.mouse.up();
      await bigDesk.locator('[data-landing]').waitFor({ state: 'detached' });
    };
    await dragMarked(rowOf(others, 'Dunmara Vale'), role('tanks'));
    await bigDesk.locator('.toast', { hasText: 'Dunmara Vale has no tank spec' }).waitFor();
    assert.deepEqual((await emberNow()).members, original.members, 'a role they don’t play takes nobody');
    await dragMarked(rowOf(others, 'Dunmara Vale'), role('dps'));
    await rowOf(role('dps'), 'Dunmara Vale').waitFor();
    await rowOf(emberDesk, 'Dunmara Vale').dragTo(others.locator('h2'));
    await rowOf(others, 'Dunmara Vale').waitFor();
    assert.deepEqual((await emberNow()).members, original.members, 'and back off the team');
    // Someone with a second spec dropped on its column plays it there; their sheet moves them back, once.
    await rowOf(others, 'Larkspur').dragTo(role('tanks'));
    await rowOf(role('tanks'), 'Larkspur').waitFor();
    assert.equal((await emberNow()).specByMember[guild.ids.Larkspur], 'protection', 'the spec for that column leads there');
    assert.equal(await seatsIn(emberDesk, 'tanks').innerText(), '1/2');
    await rowOf(emberDesk, 'Larkspur').click();
    await sheetOn(bigDesk).locator('.pick:has(h3:text-is("In Ember")) .chip:text-is("dps, fury")').click();
    await rowOf(role('dps'), 'Larkspur').waitFor({ state: 'attached' });
    await shut(bigDesk);
    assert.equal(await rowOf(role('tanks'), 'Larkspur').count(), 0, 'moved, once');
    await rowOf(role('dps'), 'Larkspur').dragTo(role('tanks'));
    await rowOf(role('tanks'), 'Larkspur').waitFor();
    // A role past its seats still takes people, and says so in the error colour.
    for (const name of ['Isolde Marsh', 'Juniper']) {
      await rowOf(others, name).dragTo(role('healers'));
      await rowOf(role('healers'), name).waitFor();
    }
    assert.equal(await seatsIn(emberDesk, 'healers').innerText(), '5/3');
    assert.equal(await colour(seatsIn(emberDesk, 'healers')), await variable(bigDesk, '--accent'), 'in the error colour');
    assert.equal(await role('healers').locator('h3 [data-count="over"]').count(), 1);
    await shot(bigDesk, '15e-roster-over-desk');
    await bigDesk.locator('.toast button:text("undo")').click();
    await rowOf(others, 'Juniper').waitFor();
    assert.equal(await seatsIn(emberDesk, 'healers').innerText(), '4/3');
    const restored = await fetch(`${BASE}/api/polls/${guild.id}/teams/${guild.teams.ember}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-admin-token': guild.admin },
      body: JSON.stringify({ name: 'Ember', members: original.members, size: original.size, makeup: original.makeup, closed: original.closed }),
    });
    assert.equal(restored.status, 200);
    await bigDesk.setViewportSize(desk);

    // An officer's word on taking people on, kept, and shown to whoever looks.
    await p1.reload();
    await goTab(p1, 'teams');
    await pickTeam(p1, 'Ember');
    const recruitForm = async () => {
      await p1.locator('.roster button:text-is("times and settings")').click();
      await sheetOn(p1).locator('.fold summary', { hasText: 'Recruiting' }).click();
      return sheetOn(p1).locator('.recruit-form');
    };
    const recruiting = await recruitForm();
    await recruiting.locator('[role=radio]:text-is("substitutes welcome")').click();
    await recruiting.locator('input').fill('Friday substitutes');
    await recruiting.locator('select').selectOption({ label: 'Fenwick' });
    await shot(p1, '15f-recruiting-phone');
    await recruiting.locator('button[type=submit]').click();
    await p1.locator('.toast', { hasText: 'Saved recruiting' }).waitFor();
    await shut(p1);
    await p1.locator('.recruit-line:text-is("substitutes welcome. Friday substitutes Ask Fenwick.")').waitFor();
    await p1.reload();
    await goTab(p1, 'teams');
    await pickTeam(p1, 'Ember');
    const kept = await recruitForm();
    assert.equal(await kept.locator('input').inputValue(), 'Friday substitutes');
    assert.equal(await kept.locator('select').inputValue(), guild.ids.Fenwick);
    await shut(p1);

    // ---- The zone map: each name and time stays inside its own zone, even at the longest times ----
    for (const width of [320, 360, 390]) {
      const zones = await browser.newContext({ viewport: { width, height: 844 }, timezoneId: 'America/New_York', locale: 'en-US', hasTouch: true, isMobile: true });
      await zones.addInitScript(() => localStorage.setItem('muster:tour', 'done'));
      const map = await zones.newPage();
      watch(map, 'zones');
      await map.clock.setFixedTime(new Date('2027-01-06T20:30:00Z')); // 12:30pm Pacific
      await map.goto(`${BASE}/e/${guild.id}`);
      await map.click('.zone-trigger');
      await map.waitForSelector('.zone-map');
      await map.evaluate(() => document.fonts.ready);
      const strays = await map.evaluate(() => {
        const svg = document.querySelector('.zone-map');
        const toMap = svg.getScreenCTM().inverse();
        const at = (x, y) => new DOMPoint(x, y).matrixTransform(toMap);
        const regions = [...svg.querySelectorAll('.zone-region')];
        const boxes = [...svg.querySelectorAll('.zone-label')].flatMap((label, zone) =>
          [...label.querySelectorAll('text')].map((text) => {
            const r = text.getBoundingClientRect();
            // The letters sit inside the line box.
            const from = at(r.left, r.top + r.height * 0.18);
            const to = at(r.right, r.bottom - r.height * 0.18);
            return { zone, text: text.textContent, x: from.x, y: from.y, right: to.x, bottom: to.y };
          }),
        );
        const out = [];
        for (const b of boxes) {
          for (let i = 0; i <= 10; i++) {
            for (let j = 0; j <= 4; j++) {
              const p = new DOMPoint(b.x + ((b.right - b.x) * i) / 10, b.y + ((b.bottom - b.y) * j) / 4);
              if (!regions[b.zone].isPointInFill(p) && regions.some((r) => r.isPointInFill(p))) out.push(`${b.text} is over a border`);
            }
          }
          for (const o of boxes) {
            if (o.zone > b.zone && b.x < o.right && o.x < b.right && b.y < o.bottom && o.y < b.bottom) out.push(`${b.text} is over ${o.text}`);
          }
        }
        return [...new Set(out)];
      });
      assert.deepEqual(strays, [], `zone labels at ${width}`);
      await map.screenshot({ path: `${SHOTS}15d-zones-${width}.png` });
      await zones.close();
    }
    console.log(`contrast on screen: ${Object.entries(read).map(([k, v]) => `${k} ${v}`).join(', ')}`);
    // Joining from a team's selected occurrence returns to that same night, without answering for them.
    const guest = await browser.newPage({ viewport: { width: 390, height: 844 }, timezoneId: 'America/New_York' });
    watch(guest, 'new raider');
    await guest.addInitScript(() => localStorage.setItem('muster:tour', 'done'));
    await guest.goto(`${BASE}/e/${guild.id}`);
    await guest.waitForSelector('#panel-teams');
    await pickTeam(guest, 'Ember');
    assert.match(await guest.locator('.recruit-line').innerText(), /Friday substitutes[\s\S]*Ask Fenwick\./);
    await openRaid(guest, 'Ember Hall');
    const weeklyCard = guest.locator(`#raid-${guild.events.hall}`);
    const secondNight = weeklyCard.locator('.event-nights button').nth(1);
    await secondNight.click();
    const chosen = await secondNight.innerText();
    await weeklyCard.locator('button:text-is("sign in to sign up")').click();
    await guest.fill('#join-name', 'Larch');
    await guest.click('.join .class-chip:text-is("priest")');
    await guest.click('.join .class-chip:text-is("holy")');
    await guest.click('button:text("save my times")');
    await weeklyCard.locator('.raid-answer').waitFor();
    assert.equal(await weeklyCard.locator('.event-nights button[aria-pressed=true]').innerText(), chosen);
    assert.equal(await weeklyCard.locator('.raid-answer [aria-pressed=true]').count(), 0);
    await guest.close();
    await big.close();
  }

}

try {
  // The local full run keeps its returning phone. The independent guild job starts
  // with just the completed tour and seeds the same member through seedGuild.
  let page;
  if (suite !== 'guild') page = await boardChecks();
  if (suite !== 'board') {
    if (!page) {
      page = await (await newPhone()).newPage();
      watch(page, 'guild phone');
      await page.addInitScript(() => localStorage.setItem('muster:tour', 'done'));
    }
    await guildChecks(page);
  }
  typeReport(suite === 'all' ? 'run' : suite);
} finally {
  await browser.close();
  cleanup();
}

if (errors.length) {
  console.error(`Console errors:\n${errors.join('\n')}`);
  process.exit(1);
}
