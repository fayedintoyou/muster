// Browser runs take turns. One Mac runs every agent and the CI runners, and several browser suites at once
// make tests time out and be run again. The room's runs already queue (its scripts/turns.mjs, two at a time);
// this joins the same queue, so runs here and there count each other. The files are the room's format: a
// change to it there needs the same change here.
//
//   BROWSER_TURNS=0   this run does not wait (it is still counted)
//
// CI is counted and never waits. Nothing here may stop work for good: a run waits 20 minutes at most, a turn
// whose process has gone is freed, and if the files can't be used the run starts without a turn.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DIR = process.env.ROOM_TEST_TURN_DIR || '/tmp/room-turns';
const SLOTS = 2;
const WAIT = 20 * 60_000;
const STALE = 45 * 60_000;

const pause = ms => new Promise(next => setTimeout(next, ms));
const say = line => process.stderr.write(`[turn] ${line}\n`);
const startOf = pid => spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 10_000, env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } }).stdout?.trim();
const remove = file => { try { rmSync(file, { force: true }); } catch {} };
const alive = ({ pid, started }) => {
  if (!(pid > 0)) return false;
  try { process.kill(pid, 0); } catch (error) { if (error.code !== 'EPERM') return false; }
  // A number is handed out again: the same one started at another time is another process.
  const now = started && startOf(pid);
  return !now || now === started;
};

// One run at a time looks at the turns: the lock is a folder with a file in it, moved into place whole.
async function alone(look) {
  const lock = join(DIR, 'lock'), mine = `${process.pid}-${randomBytes(4).toString('hex')}`, draft = `${lock}-${mine}`;
  mkdirSync(draft);
  writeFileSync(join(draft, mine), '');
  for (const until = Date.now() + 60_000; ;) {
    // Its time is when it was taken, not when the wait for it began: an old one is taken for abandoned.
    try { const now = new Date(); utimesSync(draft, now, now); renameSync(draft, lock); break; } catch (error) {
      if (!['ENOTEMPTY', 'EEXIST'].includes(error.code) || Date.now() > until) { rmSync(draft, { recursive: true, force: true }); throw error; }
      // Held for a moment at most: an old one was left by a run that was killed while looking.
      try { if (Date.now() - statSync(lock).mtimeMs > 30_000) for (const name of readdirSync(lock)) rmSync(join(lock, name), { force: true }); } catch {}
      await pause(20 + Math.random() * 60);
    }
  }
  try { return look(); } finally { try { rmSync(join(lock, mine), { force: true }); rmdirSync(lock); } catch {} }
}

const entries = kind => readdirSync(DIR).filter(name => name.startsWith(`${kind}-`) && name.endsWith('.json')).flatMap(name => {
  try {
    const entry = { ...JSON.parse(readFileSync(join(DIR, name), 'utf8')), name };
    const over = kind === 'turn' ? Date.now() - entry.since > STALE : Date.now() > entry.deadline + 60_000;
    if (alive(entry) && !over) return [entry];
  } catch { return []; }
  remove(join(DIR, name));
  return [];
});

/** Waits for a turn and holds it until the process ends, or until the function it returns is called. */
export async function takeTurn(command = process.argv.slice(1).join(' ').slice(-120)) {
  // Only the Mac is shared; what a run holding a turn starts takes none of its own; and a session at the keyboard
  // (--ui, --debug) is open for as long as someone likes.
  if (process.platform !== 'darwin' || process.env.ROOM_TEST_TURN || process.argv.some(arg => /^--(ui|ui-host|ui-port|debug)(=|$)/.test(arg))) return () => {};
  const ci = process.env.GITHUB_ACTIONS === 'true', since = Date.now(), deadline = since + WAIT;
  const id = `${process.pid}-${randomBytes(4).toString('hex')}.json`, turn = join(DIR, `turn-${id}`), ticket = join(DIR, `wait-${id}`);
  const release = () => {
    for (const file of [turn, ticket]) remove(file);
    if (process.env.ROOM_TEST_TURN === turn) delete process.env.ROOM_TEST_TURN;
  };
  process.once('exit', release);
  try {
    mkdirSync(DIR, { recursive: true });
    const started = startOf(process.pid);
    const write = (file, at) => { writeFileSync(`${file}.new`, JSON.stringify({ pid: process.pid, started, checkout: process.cwd(), command, ci, since: at, deadline })); renameSync(`${file}.new`, file); };
    for (let said = 0; ;) {
      const holders = await alone(() => {
        const held = entries('turn'), waiting = entries('wait').filter(each => each.name !== `wait-${id}` && (each.ci || each.since < since));
        if (ci || process.env.BROWSER_TURNS === '0' || Date.now() >= deadline || held.length + waiting.length < SLOTS) {
          write(turn, Date.now());
          remove(ticket);
          return null;
        }
        write(ticket, since);
        return held;
      });
      if (!holders) break;
      if (Date.now() - said > 60_000) {
        say(`queued for a turn, not hung: this starts when one is free, or anyway after 20 min (BROWSER_TURNS=0 to skip).${holders.map(each => `\n  held by ${each.ci ? 'CI, ' : ''}${each.checkout}: ${each.command}`).join('')}`);
        said = Date.now();
      }
      await pause(500);
    }
    process.env.ROOM_TEST_TURN = turn;
  } catch (error) {
    say(`could not take a turn in ${DIR} (${error.message}); starting without one.`);
    release();
    // So that what this run starts doesn't queue one by one instead.
    process.env.ROOM_TEST_TURN = 'none';
    return () => {};
  }
  return release;
}

// Playwright's globalSetup: what it returns runs once the tests have ended.
export default () => takeTurn();
