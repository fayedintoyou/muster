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
//
// The keys come from the environment and nowhere else (never an argument or a file): ANVIL_MIGRATE_KEY for anvil's
// Worker, MUSTER_MIGRATE_KEY for muster's. anvil is at https://anvil.fayelore.com (ANVIL_ORIGIN says otherwise) and
// muster at https://muster.fayelore.com (`--to` says otherwise). A key is sent only over https, or to this machine.
// The export holds Discord ids and names: it passes from one Worker to the other in memory, is never written to a
// file, and what this prints is counts and names of tables and settings, never a row.

const ANVIL = 'https://anvil.fayelore.com';
const MUSTER = 'https://muster.fayelore.com';
const SERVER = /^\d{5,25}$/;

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
  const here = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && here)) return fail(`${what} must be https (a key isn’t sent in the clear).`);
  return url.origin;
}

function keyFrom(name) {
  const key = process.env[name];
  if (!key) fail(`${name} isn’t set. Keys come from the environment.`);
  return key;
}

/** One request. Never follows a redirect, and never prints the key or what came back beyond its `error`. */
async function call(base, key, method, path, { body, what }) {
  let response;
  try {
    response = await fetch(new URL(path, base), {
      method,
      redirect: 'manual',
      headers: { authorization: `Bearer ${key}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body,
    });
  } catch (e) {
    return fail(`${what}: no answer from ${base} (${e?.cause?.code ?? e?.name ?? 'error'}).`);
  }
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  if (!response.ok) {
    const reason = typeof json?.error === 'string' ? ` ${json.error.slice(0, 300)}` : '';
    return fail(`${what}: ${response.status}.${reason}${response.status === 404 ? ' (404 is what a wrong or missing key looks like.)' : ''}`);
  }
  return { text, json };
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

/** Puts the export, byte for byte, into muster's. The Worker reads it as it arrives. */
async function importInto(muster, server, text, board) {
  const { json } = await call(muster, keyFrom('MUSTER_MIGRATE_KEY'), 'POST', `/api/craft/admin/import/${server}${board ? '?board=1' : ''}`, {
    body: text,
    what: 'muster’s import',
  });
  if (json?.ok !== true || typeof json.counts !== 'object') fail('muster’s import answered in a form this doesn’t know.');
  return json;
}

/** Counts side by side, export against what the import wrote. True when every table and the open requests agree. */
function compare(data, answer) {
  const names = [...new Set([...Object.keys(data.tables), ...Object.keys(answer.counts)])];
  const width = Math.max(...names.map((n) => n.length), 'open requests'.length);
  let same = true;
  const line = (name, exported, imported) => {
    const ok = exported === imported;
    same &&= ok;
    console.log(`  ${name.padEnd(width)}  ${String(exported ?? '-').padStart(7)}  ${String(imported ?? '-').padStart(7)}${ok ? '' : '   <-- differs'}`);
  };
  console.log(`  ${'table'.padEnd(width)}  ${'export'.padStart(7)}  ${'import'.padStart(7)}`);
  for (const n of names) line(n, Array.isArray(data.tables[n]) ? data.tables[n].length : undefined, answer.counts[n]);
  const open = (data.tables.requests ?? []).filter((r) => r.status === 'open' || r.status === 'claimed').length;
  line('open requests', open, answer.openRequests);
  return { same, open };
}

function report(exported, answer) {
  console.log(`dump: ${exported.bytes} bytes (${(exported.bytes / 1024).toFixed(1)} KB), exported ${new Date(exported.data.exportedAt).toISOString()}, anvil says retired: ${exported.data.retired}`);
  const { same, open } = compare(exported.data, answer);
  console.log(`settings copied: ${answer.settings.copied.join(', ') || 'none'}`);
  console.log(`settings skipped: ${answer.settings.skipped.join(', ') || 'none'}`);
  return { same, open };
}

async function clearOf(muster, server) {
  await call(muster, keyFrom('MUSTER_MIGRATE_KEY'), 'POST', `/api/craft/admin/clear/${server}`, { what: 'muster’s clear' });
  console.log(`cleared ${server} at ${muster}`);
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
    const { json } = await anvilCall('GET', '/api/admin/guilds', 'anvil’s servers');
    const list = Array.isArray(json) ? json : json?.guilds;
    if (!Array.isArray(list)) fail('anvil’s list of servers came back in a form this doesn’t know.');
    for (const g of list) console.log(`${g.id}\t${g.name}`);
    break;
  }
  case 'retire':
  case 'unretire': {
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
    await clearOf(originOf(flags.to, '--to'), server);
    break;
  }
  case 'rehearse': {
    if (!flags.to) fail('rehearse needs --to <preview origin>.');
    const muster = originOf(flags.to, '--to');
    if (muster === MUSTER) fail('rehearse imports without a board and leaves the server filled: not into the live muster.');
    const exported = await exportOf(server);
    const answer = await importInto(muster, server, exported.text, false);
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
    const exported = await exportOf(server);
    if (exported.data.retired !== true) fail(`anvil hasn’t retired ${server}, so its data could still change. Run retire first.`);
    const answer = await importInto(muster, server, exported.text, true);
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
    fail('Commands: guilds, rehearse, retire, unretire, move, board-down, commands-clear, clear. See the top of scripts/crafting/migrate.mjs.');
}
