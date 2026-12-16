#!/usr/bin/env node
// Moves a Discord server's crafting data from anvil's Worker to muster's, in the order docs/crafting-migration.md
// gives. Plain Node (22.18 or later), no dependencies.
//
//   node scripts/crafting/migrate.mjs guilds
//   node scripts/crafting/migrate.mjs rehearse <server> --to <preview origin> [--clear]
//   node scripts/crafting/migrate.mjs retire <server>
//   node scripts/crafting/migrate.mjs unretire <server>
//   node scripts/crafting/migrate.mjs move <server> [--to <origin>]
//   node scripts/crafting/migrate.mjs board-down <server>
//   node scripts/crafting/migrate.mjs commands-clear
//   node scripts/crafting/migrate.mjs clear <server> --to <origin>
//   node scripts/crafting/migrate.mjs status <server> [--to <origin>]
//
// The keys come from the environment and nowhere else (never an argument or a file): ANVIL_MIGRATE_KEY for anvil's
// Worker, MUSTER_MIGRATE_KEY for muster's. anvil is at https://anvil.fayelore.com (ANVIL_ORIGIN says otherwise) and
// muster at https://muster.fayelore.com (`--to` says otherwise). A key is sent only over https, or to this machine.
// The export holds Discord ids and names: it passes from one Worker to the other in memory, is never written to a
// file, and what this prints is counts and names of tables and settings, never a row.

const ANVIL = 'https://anvil.fayelore.com';
const MUSTER = 'https://muster.fayelore.com';
const SERVER = /^\d{5,25}$/;
const PREVIEW_HOST = 'muster-preview.fayelore.workers.dev';
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

function fail(message) {
  console.error(message);
  process.exit(1);
}

/** An origin to send a key to: https, or plain http only to this machine (the end-to-end run's stand-ins). */
function originOf(raw, what) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return fail(`${what} isn’t a web address.`);
  }
  const here = LOOPBACK.includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && here)) return fail(`${what} must be https (a key isn’t sent in the clear).`);
  return url.origin;
}

function keyFrom(name) {
  const key = process.env[name];
  if (!key) fail(`${name} isn’t set. Keys come from the environment.`);
  return key;
}

/** One request, and what came of it: `status` 0 means no answer at all. Never follows a redirect, and never prints
 *  the key or what came back. */
async function request(base, key, method, path, { body } = {}) {
  let response;
  try {
    response = await fetch(new URL(path, base), {
      method,
      redirect: 'manual',
      headers: { authorization: `Bearer ${key}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body,
    });
  } catch (e) {
    return { status: 0, text: '', json: undefined, why: e?.cause?.code ?? e?.name ?? 'error' };
  }
  let text;
  try {
    text = await response.text();
  } catch (e) {
    return { status: 0, text: '', json: undefined, why: e?.cause?.code ?? e?.name ?? 'error' }; // the answer broke off
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: response.status, ok: response.ok, text, json };
}

/** The reason a request failed, in a line: what the Worker said (its `error` only), and what a 404 usually means. */
function refusal(base, what, r) {
  if (r.status === 0) return `${what}: no answer from ${base} (${r.why}).`;
  const reason = typeof r.json?.error === 'string' ? ` ${r.json.error.slice(0, 300)}` : '';
  return `${what}: ${r.status}.${reason}${r.status === 404 ? ' (404 is what a wrong or missing key looks like.)' : ''}`;
}

/** One request that must succeed: anything else ends the run. */
async function call(base, key, method, path, { body, what }) {
  const r = await request(base, key, method, path, { body });
  if (!r.ok) return fail(refusal(base, what, r));
  return r;
}

/** The server's state as the Worker answered a retire, an un-retire or a board-down: its plain values only. */
function printState(json) {
  if (json === null || typeof json !== 'object') return;
  for (const [name, value] of Object.entries(json)) {
    if (['string', 'number', 'boolean'].includes(typeof value)) console.log(`  ${name}: ${String(value).slice(0, 120)}`);
  }
}

async function exportOf(server) {
  const anvil = originOf(process.env.ANVIL_ORIGIN ?? ANVIL, 'ANVIL_ORIGIN');
  const { text, json } = await call(anvil, keyFrom('ANVIL_MIGRATE_KEY'), 'GET', `/api/admin/export/${server}`, { what: 'anvil’s export' });
  if (json?.version !== 1 || json.server !== server || typeof json.tables !== 'object' || json.tables === null) {
    fail('anvil’s export isn’t version 1 for this server.');
  }
  return { text, data: json, bytes: Buffer.byteLength(text) };
}

const yesNo = (v) => (v ? 'yes' : 'no');

/** Counts side by side: the export, and what muster holds. True when they agree. Right after an import (`later`
 *  false) every table must. Later, muster's alarm has been at work: it posts what was waiting (`outbox`) and drops
 *  old `events`, which are shown and not judged, and it adds a `people` row for each person it reminds, so that
 *  one may only have grown. */
function compare(data, held, { later = false } = {}) {
  const names = [...new Set([...Object.keys(data.tables), ...Object.keys(held.counts)])];
  const width = Math.max(...names.map((n) => n.length), 'open requests'.length);
  let same = true;
  const line = (name, exported, now, how = 'exact') => {
    const ok = how === 'ignored' || (how === 'grows' ? now >= exported : exported === now);
    same &&= ok;
    const note = !ok ? '   <-- differs' : how === 'ignored' ? '   (not judged)' : how === 'grows' ? '   (may grow)' : '';
    console.log(`  ${name.padEnd(width)}  ${String(exported ?? '-').padStart(7)}  ${String(now ?? '-').padStart(7)}${note}`);
  };
  console.log(`  ${'table'.padEnd(width)}  ${'export'.padStart(7)}  ${(later ? 'muster' : 'import').padStart(7)}`);
  for (const n of names) {
    const how = later && (n === 'outbox' || n === 'events') ? 'ignored' : later && n === 'people' ? 'grows' : 'exact';
    line(n, Array.isArray(data.tables[n]) ? data.tables[n].length : undefined, held.counts[n], how);
  }
  const open = (data.tables.requests ?? []).filter((r) => r.status === 'open' || r.status === 'claimed').length;
  line('open requests', open, held.openRequests);
  if (later) console.log('  Taken after the import: muster’s alarm may have posted what was in `outbox`, dropped old `events` and added a `people` row for someone it reminded, so those three aren’t held to the export’s numbers.');
  return { same, open };
}

function report(exported, answer) {
  console.log(`dump: ${exported.bytes} bytes (${(exported.bytes / 1024).toFixed(1)} KB), exported ${new Date(exported.data.exportedAt).toISOString()}, anvil says retired: ${exported.data.retired}`);
  const { same, open } = compare(exported.data, answer);
  console.log(`settings copied: ${answer.settings.copied.join(', ') || 'none'}`);
  console.log(`settings skipped: ${answer.settings.skipped.join(', ') || 'none'}`);
  return { same, open };
}

/** What muster holds for this server now, read-only (`GET status`). Undefined, after saying why, if it can't be read. */
async function statusOf(muster, server) {
  const r = await request(muster, keyFrom('MUSTER_MIGRATE_KEY'), 'GET', `/api/craft/admin/status/${server}`);
  const ok = r.status === 200 && r.json?.counts && typeof r.json.counts === 'object' && typeof r.json.board === 'object';
  if (!ok) console.error(refusal(muster, 'muster’s status', r));
  return ok ? r.json : undefined;
}

/** Whether muster holds nothing for this server: every table empty and no board. */
const isEmpty = (held) => Object.values(held.counts).every((n) => n === 0) && !held.board.channel && !held.board.message;

/** Says what muster holds against the export, when an import may or may not have landed (no answer, a 5xx, or a
 *  409 from a second try). It always ends the run: nothing after this can be taken as done. */
async function whatLanded(muster, server, exported, heading) {
  console.error(heading);
  console.log(`What muster holds for ${server} now, against the export:`);
  const held = await statusOf(muster, server);
  if (!held) {
    return fail(`Couldn’t read what muster holds either. Run \`status ${server} --to ${muster}\` once it answers. Until then take the import as possibly landed: don’t un-retire anvil, and don’t run move again.`);
  }
  const { same } = compare(exported.data, held, { later: true });
  console.log(`board: ${held.board.message ? 'up' : 'not up'} (channel set: ${yesNo(held.board.channel)}, message set: ${yesNo(held.board.message)})`);
  if (isEmpty(held)) {
    return fail('muster holds nothing for this server: the import did not land. Running move again is safe.');
  }
  if (same) {
    return fail(`muster holds what anvil exported: the import landed, and muster may be sending for this server now. Don’t un-retire anvil. To carry on, check the counts above and go to step 6; to undo, clear it (\`clear ${server} --to ${muster}\`) and only then un-retire anvil.`);
  }
  return fail(`muster holds something that is not what anvil exported (the lines marked above). Don’t un-retire anvil and don’t run move again, which is refused while the server holds anything. To start over: \`clear ${server} --to ${muster}\`, check \`status\` says empty, then move.`);
}

/** Puts the export, byte for byte, into muster's. The Worker reads it as it arrives. If it didn't answer, answered
 *  5xx or answered in a form this doesn't know, the import may have landed: that is looked into, never retried. */
async function importInto(muster, server, exported, board) {
  const r = await request(muster, keyFrom('MUSTER_MIGRATE_KEY'), 'POST', `/api/craft/admin/import/${server}${board ? '?board=1' : ''}`, { body: exported.text });
  if (r.ok && r.json?.ok === true && typeof r.json.counts === 'object') return r.json;
  if (r.status === 0 || r.status >= 500 || r.ok) {
    return whatLanded(
      muster,
      server,
      exported,
      `muster’s import: ${r.status === 0 ? `no answer from ${muster} (${r.why})` : r.ok ? 'answered in a form this doesn’t know' : `answered ${r.status}`}.\nThe import may have landed, and if it did, muster may now be sending for this server (cooldown messages, reminders, the digest, board edits). Do not un-retire anvil before the check below.`,
    );
  }
  if (r.status === 409) {
    return whatLanded(muster, server, exported, `${refusal(muster, 'muster’s import', r)}\nThat is what a second try after an import that did land looks like. Looking at what is there:`);
  }
  return fail(refusal(muster, 'muster’s import', r));
}

/** anvil's list of servers, from its admin route (`{ guilds: [{ id, name }] }`). */
async function anvilGuilds() {
  const { json } = await anvilCall('GET', '/api/admin/guilds', 'anvil’s servers');
  if (!Array.isArray(json?.guilds) || json.guilds.some((g) => typeof g?.id !== 'string' || typeof g?.name !== 'string')) {
    fail('anvil’s list of servers came back in a form this doesn’t know.');
  }
  return json.guilds;
}

/** Refuses a server id anvil's bot isn't in: its retire and export take any well-formed id, so a typo would otherwise
 *  go through, and the list is printed to find the right one. */
async function knownToAnvil(server) {
  const guilds = await anvilGuilds();
  if (guilds.some((g) => g.id === server)) return;
  console.error(`${server} isn’t one of anvil’s servers. anvil’s bot is in:`);
  for (const g of guilds) console.error(`  ${g.id}\t${g.name}`);
  fail('Nothing was done.');
}

/** Empties the server in muster, and says what happened to muster's board message. True unless that message is still up. */
async function clearOf(muster, server) {
  const { json } = await call(muster, keyFrom('MUSTER_MIGRATE_KEY'), 'POST', `/api/craft/admin/clear/${server}`, { what: 'muster’s clear' });
  console.log(`cleared ${server} at ${muster}`);
  const board = json?.board;
  if (!board?.existed) console.log('muster’s board: no message was up');
  else if (board.down) console.log('muster’s board: its message came down');
  else {
    console.log(`muster’s board: its message is STILL UP. ${String(board.reason ?? '').slice(0, 200)} Take it down by hand before anvil is un-retired, or both boards will be in the channel.`);
    return false;
  }
  return true;
}

function keypress() {
  return new Promise((resolve) => {
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.once('data', (buffer) => {
      process.stdin.setRawMode(false);
      process.stdin.pause();
      resolve(buffer[0] !== 3);
    });
  });
}

const [command, ...rest] = process.argv.slice(2);
const flags = { to: undefined, clear: false };
const positional = [];
for (let n = 0; n < rest.length; n++) {
  if (rest[n] === '--to') flags.to = rest[++n] ?? fail('--to needs an address.');
  else if (rest[n] === '--clear') flags.clear = true;
  else positional.push(rest[n]);
}
const server = positional[0];
const needsServer = !['guilds', 'commands-clear', undefined].includes(command);
if (needsServer && !SERVER.test(server ?? '')) fail(`${command} needs a Discord server id.`);
const anvil = () => originOf(process.env.ANVIL_ORIGIN ?? ANVIL, 'ANVIL_ORIGIN');
const anvilCall = (method, path, what) => call(anvil(), keyFrom('ANVIL_MIGRATE_KEY'), method, path, { what });

switch (command) {
  case 'guilds': {
    for (const g of await anvilGuilds()) console.log(`${g.id}\t${g.name}`);
    break;
  }
  case 'retire':
  case 'unretire': {
    if (command === 'retire') await knownToAnvil(server);
    const { json } = await anvilCall('POST', `/api/admin/${command}/${server}`, `anvil’s ${command}`);
    console.log(`${command}d ${server}`);
    printState(json);
    break;
  }
  case 'board-down': {
    const { json } = await anvilCall('POST', `/api/admin/board-down/${server}`, 'anvil’s board-down');
    console.log(`anvil’s board for ${server} is down`);
    printState(json);
    break;
  }
  case 'commands-clear': {
    await anvilCall('POST', '/api/admin/commands/clear', 'anvil’s commands clear');
    console.log('anvil’s global commands are cleared');
    break;
  }
  case 'clear': {
    if (!flags.to) fail('clear needs --to <origin>: which muster to empty.');
    if (!(await clearOf(originOf(flags.to, '--to'), server))) process.exitCode = 1;
    break;
  }
  case 'status': {
    const muster = originOf(flags.to ?? MUSTER, '--to');
    const held = await statusOf(muster, server);
    if (!held) fail('Nothing to show.');
    console.log(`muster at ${muster} holds for ${server}:`);
    console.log(`board: ${held.board.message ? 'up' : 'not up'} (channel set: ${yesNo(held.board.channel)}, message set: ${yesNo(held.board.message)})`);
    if (!process.env.ANVIL_MIGRATE_KEY) {
      for (const [n, v] of Object.entries(held.counts)) console.log(`  ${n.padEnd(13)}  ${String(v).padStart(7)}`);
      console.log(`  ${'open requests'.padEnd(13)}  ${String(held.openRequests).padStart(7)}`);
      console.log(isEmpty(held) ? 'It holds nothing for this server.' : 'Set ANVIL_MIGRATE_KEY to see these against anvil’s export.');
      break;
    }
    const { same } = compare((await exportOf(server)).data, held, { later: true });
    if (!same) fail('The counts differ from anvil’s export.');
    break;
  }
  case 'rehearse': {
    if (!flags.to) fail('rehearse needs --to <preview origin>.');
    const muster = originOf(flags.to, '--to');
    const host = new URL(muster).hostname;
    if (host !== PREVIEW_HOST && !LOOPBACK.includes(host)) {
      fail(`rehearse imports without a board and leaves the server filled, so it goes only into ${PREVIEW_HOST} or this machine, not ${host}.`);
    }
    await knownToAnvil(server);
    const exported = await exportOf(server);
    const answer = await importInto(muster, server, exported, false);
    const { same } = report(exported, answer);
    if (flags.clear) await clearOf(muster, server);
    else if (process.stdin.isTTY) {
      console.log('Open the page there now. Press any key to clear the preview’s copy, or ctrl-c to leave it.');
      if (await keypress()) await clearOf(muster, server);
    } else console.log(`left in place. Clear it with: node scripts/crafting/migrate.mjs clear ${server} --to ${muster}`);
    if (!same) fail('The counts differ.');
    break;
  }
  case 'move': {
    const muster = originOf(flags.to ?? MUSTER, '--to');
    await knownToAnvil(server);
    const exported = await exportOf(server);
    if (exported.data.retired !== true) fail(`anvil hasn’t retired ${server}, so its data could still change. Run retire first.`);
    const answer = await importInto(muster, server, exported, true);
    const { same, open } = report(exported, answer);
    console.log(`open requests: ${open} (the buttons on their old messages belong to anvil’s app and will say it has moved)`);
    if (answer.board.up) console.log('board: up');
    else {
      console.log(`board: NOT up${answer.board.requested ? ` — ${answer.board.reason ?? 'no reason given'}` : ' (not asked for)'}`);
      console.log('anvil’s old board stays up. Once muster has what it needs in that channel, an officer can run /craft board there, then board-down takes anvil’s down.');
    }
    if (!same) fail('The counts differ. The import stands; clear it with the clear command to undo, then un-retire anvil.');
    break;
  }
  default:
    fail('Commands: guilds, rehearse, retire, unretire, move, board-down, commands-clear, clear, status. See the top of scripts/crafting/migrate.mjs.');
}
