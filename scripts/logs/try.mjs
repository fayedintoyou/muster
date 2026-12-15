// Trial of the logs comparison on one real fight, with the real Warcraft Logs client. Nothing is written to disk.
//
//   WCL_TOKEN=<bearer token> node scripts/logs/try.mjs <report code> <fight id> <full player name>
//   (or WCL_CLIENT_ID and WCL_CLIENT_SECRET, for a client-credentials token)
//
// It finds the player's class, spec and role, fetches their sheet and the first ten ranked players' sheets for
// the same boss, class and spec, then prints the fact sheet, the findings in words and the copy-for-chat bundle.
// About 45 points of the hour's 1,000. Set TRY_DUMP_GROUP=1 to also list every cast and buff name and id the
// group had (to build tags.json).
import { buildFacts } from '../../src/core/logs/facts.ts';
import { compare } from '../../src/core/logs/findings.ts';
import { matchActor, parsePlayerDetails } from '../../src/core/logs/players.ts';
import {
  PLAYER_DETAILS,
  RANKINGS,
  REPORT,
  SHEET_DAMAGE,
  SHEET_HEALING,
  rankingMetric,
  reportActors,
} from '../../src/core/logs/queries.ts';
import {
  copyBundle,
  describeFinding,
  describeLengths,
  describeNotCompared,
  describeRestriction,
  describeSheet,
  shortNames,
} from '../../src/core/logs/words.ts';

const ORIGIN = 'https://www.warcraftlogs.com';
const [code, fightArg, name] = process.argv.slice(2);
if (!code || !fightArg || !name) {
  console.error('usage: node scripts/logs/try.mjs <report code> <fight id> <full player name>');
  process.exit(2);
}
const fightId = Number(fightArg);
const GROUP = 10;
const MAX_TRIES = 20;

async function token() {
  if (process.env.WCL_TOKEN) return process.env.WCL_TOKEN;
  const { WCL_CLIENT_ID: id, WCL_CLIENT_SECRET: secret } = process.env;
  if (!id || !secret) throw new Error('set WCL_TOKEN, or WCL_CLIENT_ID and WCL_CLIENT_SECRET');
  const res = await fetch(`${ORIGIN}/oauth/token`, {
    method: 'POST',
    headers: { authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  });
  if (!res.ok) throw new Error(`token request answered ${res.status}`);
  return (await res.json()).access_token;
}

const bearer = await token();
let rate = null;

async function gql(query, variables, partial = false) {
  const res = await fetch(`${ORIGIN}/api/v2/client`, {
    method: 'POST',
    headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`Warcraft Logs answered ${res.status}`);
  const body = await res.json();
  if (body.data?.rateLimitData) rate = body.data.rateLimitData;
  if (body.errors?.length && !(partial && body.data)) throw new Error(body.errors.map((e) => e.message).join('; '));
  return body.data;
}

const asObject = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

/** One player's fact sheet on one fight, three tables, by actor id. `times` are ms on that report's clock. */
async function sheetFor(reportCode, fight, actor, times, role) {
  const data = await gql(role === 'healer' ? SHEET_HEALING : SHEET_DAMAGE, { code: reportCode, fights: [fight], actor, before: Math.max(0, times.start - 300000), pull: times.start });
  const r = data.reportData.report;
  const tables = { casts: r.casts.data, output: r.output.data, buffs: r.buffs.data };
  return buildFacts(tables, times, role, role === 'healer' ? 'healing' : 'damage');
}

// 1. The report: the fight's times and boss.
const report = (await gql(REPORT, { code })).reportData.report;
const fight = report.fights.find((f) => f.id === fightId);
if (!fight) throw new Error('that fight is not in the report');
if (!fight.kill) throw new Error('that fight is a wipe; only kills have rankings');

// 2. The player's class, spec, role and actor id.
const details = asObject((await gql(PLAYER_DETAILS, { code, fights: [fightId] })).reportData.report.playerDetails).data.playerDetails;
const me = parsePlayerDetails(details).find((p) => p.name === name);
if (!me) throw new Error('that player is not on the fight');
if (!me.spec) throw new Error('Warcraft Logs recorded no spec for that player');

// 3. Their sheet.
const mine = await sheetFor(code, fightId, me.id, { start: fight.startTime, end: fight.endTime }, me.role);

// 4. The first page of rankings, then the first ten readable sheets. Actor ids come ten reports at a time.
const metric = rankingMetric(me.role);
const rankings = asObject(
  (await gql(RANKINGS, { encounter: fight.encounterID, class: me.class, spec: me.spec, metric })).worldData.encounter.characterRankings,
).rankings;
const group = [];
let tried = 0;
while (group.length < GROUP && tried < Math.min(MAX_TRIES, rankings.length)) {
  const batch = rankings.slice(tried, Math.min(tried + GROUP - group.length, MAX_TRIES));
  tried += batch.length;
  const codes = [...new Set(batch.map((r) => r.report.code))];
  const vars = Object.fromEntries(codes.map((c, i) => [`c${i}`, c]));
  const answer = (await gql(reportActors(codes.length), vars, true)).reportData;
  for (const r of batch) {
    const actors = answer[`r${codes.indexOf(r.report.code)}`]?.masterData?.actors ?? [];
    const actor = matchActor(actors, r.name, me.class, r.server?.name);
    if (!actor) {
      console.error('skipped a ranked player (no matching actor in their report)');
      continue;
    }
    const start = r.startTime - r.report.startTime;
    try {
      group.push(await sheetFor(r.report.code, r.report.fightID, actor.id, { start, end: start + r.duration }, me.role));
    } catch (e) {
      console.error(`skipped a ranked player (${e.message})`);
    }
  }
}

const result = compare(mine, group);

const line = '-'.repeat(60);
console.log(`${line}\nTRIAL: ${me.class} ${me.spec} (${me.role}), ${fight.name}, ranked by ${metric}; ${group.length} of ${tried} ranked players read\n${line}`);
console.log('\nFACT SHEET\n' + describeSheet(mine));
console.log(`\n${line}\nFINDINGS (${describeLengths(result)})`);
if (result.restricted) console.log(describeRestriction(result));
for (const f of result.findings) console.log(`- [${f.kind}] ${describeFinding(f)}`);
if (!result.findings.length) console.log('- none');
console.log('\nNOT YOURS ALONE');
for (const f of result.notYoursAlone) console.log(`- [${f.kind}] ${describeFinding(f)}`);
if (!result.notYoursAlone.length) console.log('- none');
console.log('\nNOT COMPARED');
for (const r of result.notCompared) console.log(`- [${r.kind}] ${describeNotCompared(r, result.groupSize)}`);
if (!result.notCompared.length) console.log('- none');

if (process.env.TRY_DUMP_GROUP) {
  const seen = new Map();
  for (const s of [mine, ...group]) {
    for (const b of s.buffs) seen.set(`buff\t${b.name}\t${b.ids.join(',')}`, 1);
    for (const c of s.casts) seen.set(`cast\t${c.name}\t${c.ids.join(',')}`, 1);
  }
  console.log(`\n${line}\nEVERY ROW SEEN (type, name, ids)`);
  for (const k of [...seen.keys()].sort()) console.log(k);
}
if (process.env.TRY_DUMP_ROWS) {
  console.log(`\n${line}\nALL COMPARED ROWS`);
  for (const r of result.rows) console.log(`${r.type}\t${r.kind}\t${r.name}\tyou ${r.player.toFixed(3)}\tmedian ${r.median.toFixed(3)}\thad ${r.had}`);
}

console.log(`\n${line}\nCOPY FOR CHAT\n${line}\n${copyBundle(mine, result, { playerFull: name, player: shortNames(name, null).player, class: me.class, spec: me.spec, boss: fight.name, rankedBy: metric === 'hps' ? 'healing per second' : 'damage per second' })}`);
if (rate) console.log(`\n${line}\nPoints spent this hour: ${rate.pointsSpentThisHour} of ${rate.limitPerHour} (resets in ${rate.pointsResetIn} s)`);
