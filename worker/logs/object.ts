import type { Replay, ReplayStep } from '../../src/core/logs/replay';
import { rankChecks, windowText } from '../../src/core/logs/healing';
import { consumableMeta, specGuide } from '../../src/core/logs/catalog';
import { resourceReview, type PracticeSummary, type ResourceReport } from '../../src/core/logs/resources';
import { playChecks } from '../../src/core/logs/coaching';
import { preparationReview } from '../../src/core/logs/preparation';
import type { TargetAnswer } from '../../src/core/logs/targets';
import type { GearAnswer, GearPage, Choices } from '../../src/core/logs/gear';
import { EVIDENCE_VERSION, describeSources, evidenceText, type Evidence, type Detail } from '../../src/core/logs/evidence';
import { windText } from '../../src/core/logs/windfury';
import { DurableObject } from 'cloudflare:workers';
import { FACTS_VERSION, plainSheet } from '../../src/core/logs/facts';
import { compare } from '../../src/core/logs/findings';
import { resolveSpec, matchActor, type PlayerInfo } from '../../src/core/logs/players';
import { raidLabel } from '../../src/core/logs/zones';
import { rankingMetric } from '../../src/core/logs/queries';
import type { Comparison, FactSheet, Role } from '../../src/core/logs/types';
import { buildPresses, castNames, describePresses, type Presses, type PressesView } from '../../src/core/logs/presses';
import { sinceLast, type Since } from '../../src/core/logs/since';
import { encounterNotes } from '../../src/core/logs/encounters';
import { ownBefore, raiderNight, reviewNight, wantedFights, type NightIn, type NightReview, type RaiderNight } from '../../src/core/logs/night';
import {
  RAID_VERSION, REFERENCE_KILLS, buildRaidView, pullsOf, sheetComplete,
  type RaidProgress, type RaidReference, type RaidSheet, type RaidView, type RefProgress,
} from '../../src/core/logs/raid';
import {
  copyBundle,
  describeFinding,
  describeHeadline,
  describeLead,
  describeLengths,
  describeNotCompared,
  describeRestriction,
  describeSheet,
  shortNames,
} from '../../src/core/logs/words';
import { AUTH_HOLD_MS, SUBREQUEST_CAP } from '../../src/core/outbox';
import { MAX_RANKED, Wcl, WclError, type Fight, type ListedReport, type Ranked, type Rate, type Token } from './wcl';

// One object per Warcraft Logs guild id. Its SQLite storage holds what was read from Warcraft Logs (only fact
// sheets, never raw answers), the hour's points as last read, the token, and the queue of jobs.
//
// Only the alarm fetches from Warcraft Logs. A request reads what is kept and adds a job for what isn't (one job
// per key, however many ask), then wakes the alarm; it never waits on Warcraft Logs. Each request method runs its
// reads and writes with no await between them, so two people asking at once make one job, and the alarm's own
// awaits (on fetches) are followed by one synchronous commit that doesn't assume the queue is as it was.

export type Wanted = 'reports' | 'report' | 'sheet' | 'group' | 'gear' | 'equipment' | 'targets' | 'presses' | 'raid' | 'raidref' | 'replay';

export type Waiting = {
  status: 'waiting';
  /** What is being fetched for this request. */
  waiting: Wanted[];
  message: string;
  /** `budget`: the hour's points are why, and `resetAt` says when they reset. `down`: Warcraft Logs isn't answering. */
  why?: 'budget' | 'down';
  resetAt?: number;
  retryAt?: number;
};
export type NotSetUp = { status: 'not-set-up'; message: string };
export type Refused = { status: 'refused'; code: 404 | 422; message: string };
export type Unreadable = { status: 'unreadable'; message: string };
type Other = Waiting | NotSetUp | Refused | Unreadable;

export type Night = ListedReport;
export type NightsAnswer = { status: 'ready'; guild: string | null; refreshing: boolean; nights: Night[] } | Other;

export interface PlayerView {
  id: number;
  name: string;
  class: string;
  spec: string | null;
  role: Role;
}
export interface FightView extends Omit<Fight, 'players'> {
  /** For a kill, who was in it: names, classes, specs and roles in the report's own order, no numbers and no sorting.
   *  A wipe lists none (wipes can't be compared). */
  players: PlayerView[];
}
export interface NightView extends ListedReport {
  /** The report's fights in its own order (wipes included, not selectable). */
  fights: FightView[];
}
/** What is kept of a report: its fights with the actor ids present in each, and everyone on the night. */
interface Kept extends ListedReport {
  fights: Fight[];
  players: PlayerView[];
  fresh: boolean;
}
export type NightAnswer = { status: 'ready'; night: NightView } | Other;
/** How much of a night's reading is in, and whether the rest is on its way (docs/logs-night.md). */
export interface NightReading {
  /** Fights whose raid sheet is in, of the boss fights that night. */
  read: { done: number; of: number };
  /** More is being fetched: the page asks again. */
  refreshing: boolean;
  /** When the hour's points are why the rest waits: when they reset. */
  resetAt?: number;
  /** When the queue next runs, if something holds it up: there is nothing new to ask for until then. */
  nextAt?: number;
}
export type ReviewAnswer = ({ status: 'ready'; review: NightReview } & NightReading) | Other;
export type SinceAnswer = { status: 'ready'; since: Since } | Other;
export type RaiderAnswer = ({ status: 'ready'; raider: RaiderNight } & NightReading) | Other;

export interface ComparisonView {
  resources?: Omit<ResourceReport, 'points'>;
  specNote?: string;
  fight: { id: number; name: string; seconds: number };
  /** The player's full character name, and the first words the page and the words use ("Ana"; the full name when it clashes with the picked player's). */
  player: { name: string; class: string; spec: string; role: Role };
  names: { player: string; picked: string | null };
  /** When the night began, ms: the page says which night this is. */
  night: { start: number };
  /** The group the figures come from: names and where to read their reports. */
  group: { index: number; name: string; report: string; fight: number; seconds: number }[];
  picked: number | null;
  comparison: Comparison;
  evidence: Evidence;
  details: Detail[];
  windfury: FactSheet['windfury'];
  words: {
    headline: string;
    lead: string;
    lengths: string;
    restriction: string;
    findings: string[];
    notYoursAlone: string[];
    notCompared: string[];
    sheet: string;
    bundle: string;
  };
}
export type ComparisonAnswer = ({ status: 'ready' } & ComparisonView) | Other;
export type PressesAnswer = ({ status: 'ready' } & PressesView) | Other;
export type RaidAnswer = ({ status: 'ready' } & RaidView) | Other;

type JobKind = Wanted;
interface JobRow extends Record<string, SqlStorageValue> {
  id: number;
  key: string;
  kind: JobKind;
  args: string;
  added: number;
  tries: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY_MS = 24 * HOUR;
/** The guild's report list, and a report or a sheet from a report still running, are kept this long. */
const FRESH_MS = 10 * MINUTE;
/** A report that ended this long ago can no longer change: what was read from it is kept for good. */
const FINAL_AFTER_MS = 6 * HOUR;
const GROUP_TTL_MS = 7 * DAY_MS;
const SHORT_GROUP_TTL_MS = HOUR;
/** A group needs this many readable players to be used; fewer is "not enough ranked kills to compare". */
const MIN_GROUP = 7;
const GROUP_SIZE = 10;
/** A run takes a job only while the hour's points spent plus the job's cost stay within this. */
const POINTS_RULE = 900;
/** A job a night's page asked for ahead of anyone opening it (`later` in its args) runs only while the hour is under this, so
 *  opening a night never spends what a raider's own comparison needs. */
const LATER_POINTS_RULE = 600;
/** How long a `later` job may wait. It goes quietly: nobody was told to wait for it, and the next visit asks again. */
const LATER_MAX_AGE_MS = DAY_MS;
/** Earlier nights read for "last time", latest first. */
const EARLIER_NIGHTS = 8;
// `presses`, `raid` and `raidref` are done in steps like a group: these are a whole job's estimate, and `costOf` gives a step's.
// A raid is 2 + 6 + 3 + a point a player (31 for 20 players); a reference is 2 + 5 for each of three kills (17).
const COST: Record<JobKind, number> = { reports: 24, report: 3, sheet: 28, group: 41, gear: 5, equipment: 2, targets: 12, presses: 15, raid: 31, raidref: 17, replay: 9 };
/** A group's first step: the rankings (1) and the first ten ranked players' reports' actors (about 10). */
const GROUP_FIRST_STEP_POINTS = 11;
/** Sheets read in one alarm run: four sheets' parsing and fact-building was most of 15 ms of CPU, and a run gets 10. */
const GROUP_SHEET_BATCH = 3;
/** Fetches a run's job can take at most (a group is a step a run), with two for a new token: a job starts only when they still fit under the cap. */
const WORST_FETCHES: Record<JobKind, number> = { reports: 4, report: 4, sheet: 4, group: 4, gear: 4, equipment: 4, targets: 6, presses: 4, raid: 4, raidref: 4, replay: 4 };
/** Waits after Warcraft Logs fails to answer: 10 s, 30 s, 2 min, then 10 min each time. */
const RETRY_MS = [10_000, 30_000, 2 * MINUTE, 10 * MINUTE];
/** A job that has failed to get an answer this many times is dropped. */
const MAX_TRIES = 8;
/** A job still queued after this long is dropped (held jobs, a budget that never frees). */
const MAX_JOB_AGE_MS = 2 * HOUR;
/** What a dropped job is remembered as, so asking again doesn't queue it again at once. */
const FAIL_MEMORY_MS = 5 * MINUTE;
/** With no reset time from Warcraft Logs, a refusal for points waits this long. */
const UNKNOWN_RESET_MS = 10 * MINUTE;

const WORDS: Record<Wanted, string> = {
  targets: 'Reading damage by target and checking phase markers.',
  presses: 'Reading when the ranked players cast each ability.',
  replay: 'Reading movement from Warcraft Logs.',
  raid: 'Reading the raid’s side of this fight.',
  raidref: 'Reading other guilds’ kills of this boss.',
  gear: 'Reading ranked gear and weapon buffs.',
  equipment: 'Reading equipment for this kill.',
  reports: 'Reading the guild’s reports.',
  report: 'Reading that night.',
  sheet: 'Checking the player’s spec and casts on this kill.',
  group: 'Fetching ten ranked kills to compare with.',
};
const COULD_NOT: Record<Wanted, string> = {
  targets: 'Target damage is unavailable for this kill.',
  presses: 'The ranked players’ casts couldn’t be read.',
  replay: 'Warcraft Logs couldn’t supply this replay.',
  raid: 'That fight couldn’t be read from Warcraft Logs.',
  raidref: 'Other guilds’ kills of this boss couldn’t be read.',
  gear: 'Ranked gear is unavailable right now.',
  equipment: 'Equipment is unavailable for this kill.',
  reports: 'The guild’s reports couldn’t be read.',
  report: 'That night couldn’t be read from Warcraft Logs.',
  sheet: 'That comparison couldn’t be read from Warcraft Logs.',
  group: 'That comparison couldn’t be read from Warcraft Logs.',
};
const GAVE_UP = 'Warcraft Logs didn’t answer. Try again later.';

export class LogsObject extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS report_list (
        code TEXT PRIMARY KEY, pos INTEGER NOT NULL, title TEXT NOT NULL, started INTEGER NOT NULL, ended INTEGER NOT NULL,
        zone_id INTEGER NOT NULL, zone_name TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS reports (
        code TEXT PRIMARY KEY, title TEXT NOT NULL, started INTEGER NOT NULL, ended INTEGER NOT NULL, zone_id INTEGER NOT NULL,
        zone_name TEXT NOT NULL, fights TEXT NOT NULL, players TEXT NOT NULL, fetched INTEGER NOT NULL, final INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sheets (
        code TEXT NOT NULL, fight INTEGER NOT NULL, actor INTEGER NOT NULL, facts TEXT NOT NULL, version INTEGER NOT NULL,
        fetched INTEGER NOT NULL, final INTEGER NOT NULL, PRIMARY KEY (code, fight, actor)
      );
      CREATE TABLE IF NOT EXISTS ranked_groups (
        key TEXT PRIMARY KEY, members TEXT NOT NULL, version INTEGER NOT NULL, fetched INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS gear_cache (key TEXT PRIMARY KEY, value TEXT NOT NULL, fetched INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS group_progress (key TEXT PRIMARY KEY, state TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS kept (key TEXT PRIMARY KEY, value TEXT NOT NULL, fetched INTEGER NOT NULL, until INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, args TEXT NOT NULL,
        added INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS failed (key TEXT PRIMARY KEY, kind TEXT NOT NULL, why TEXT NOT NULL, at INTEGER NOT NULL);
    `);
  }

  private get sql() {
    return this.ctx.storage.sql;
  }

  // ---------- small stores: settings, token, the points reading ----------

  private setting(name: string): string | undefined {
    return this.sql.exec<{ value: string }>('SELECT value FROM settings WHERE name = ?', name).toArray()[0]?.value;
  }
  private numSetting(name: string): number {
    return Number(this.setting(name) ?? 0);
  }
  private setSetting(name: string, value: string | number) {
    this.sql.exec('INSERT OR REPLACE INTO settings (name, value) VALUES (?, ?)', name, String(value));
  }
  private unset(...names: string[]) {
    for (const n of names) this.sql.exec('DELETE FROM settings WHERE name = ?', n);
  }

  private readonly tokens = {
    read: (): Token | undefined => {
      const token = this.setting('token');
      return token ? { token, expires: this.numSetting('token_expires') } : undefined;
    },
    write: (t: Token | undefined) => {
      if (t) {
        this.setSetting('token', t.token);
        this.setSetting('token_expires', t.expires);
      } else this.unset('token', 'token_expires');
    },
  };

  /** CRAFT_TIME_SCALE's counterpart: only the end-to-end run sets WCL_WAIT_SPEED, to shorten the retry and hold waits. */
  private wait(ms: number): number {
    const speed = Number(this.env.WCL_WAIT_SPEED ?? 1);
    return Math.max(1, Math.ceil(ms / (speed > 0 ? speed : 1)));
  }

  /** The hour's points as last read, with when they reset; undefined (unknown) once that time has passed. */
  private reading(now: number): { spent: number; resetAt: number } | undefined {
    const resetAt = this.numSetting('rate_reset_at');
    if (!resetAt || now >= resetAt) return undefined;
    return { spent: this.numSetting('rate_spent'), resetAt };
  }

  private noteRate(rate: Rate, now: number) {
    this.setSetting('rate_spent', rate.pointsSpentThisHour);
    this.setSetting('rate_reset_at', Math.ceil(now + rate.pointsResetIn * 1000));
  }

  /** Whether the job's cost fits the points rule. An unknown reading allows one job per run, to find out. */
  private affords(job: JobRow, now: number): boolean {
    return this.budgetResetFor(job, now) === undefined;
  }

  /** When the points free up for the job at the head of the queue, if they are why it waits. */
  private budgetResetFor(job: JobRow, now: number): number | undefined {
    const r = this.reading(now);
    return r && r.spent + this.costOf(job) > (isLater(job) ? LATER_POINTS_RULE : POINTS_RULE) ? r.resetAt : undefined;
  }

  // ---------- the queue ----------

  /** The next job: the oldest somebody is waiting for, else the oldest `later` one. Everything that asks what the queue will do
   *  next (the run, the next alarm, why a request waits) asks this. */
  private head(): JobRow | undefined {
    return this.sql.exec<JobRow>("SELECT * FROM jobs ORDER BY COALESCE(json_extract(args, '$.later'), 0), id LIMIT 1").toArray()[0];
  }

  /** Adds a job unless one with this key is already queued. A `later` one somebody now waits for stops being `later`, in place,
   *  so what it has read so far is kept. */
  private addJob(kind: JobKind, key: string, args: object, now: number): void {
    this.sql.exec('INSERT OR IGNORE INTO jobs (key, kind, args, added) VALUES (?, ?, ?, ?)', key, kind, JSON.stringify(args), now);
    if (!('later' in args)) {
      this.sql.exec("UPDATE jobs SET args = json_remove(args, '$.later'), added = ? WHERE key = ? AND json_extract(args, '$.later') IS NOT NULL", now, key);
    }
  }

  /** Whether the job is still one nobody waits for. Read again after a fetch: a request may have asked for it meanwhile. */
  private stillLater(id: number): boolean {
    const job = this.sql.exec<JobRow>('SELECT * FROM jobs WHERE id = ?', id).toArray()[0];
    return !!job && isLater(job);
  }

  private recentFailure(key: string, now: number): string | undefined {
    return this.sql.exec<{ why: string }>('SELECT why FROM failed WHERE key = ? AND at > ?', key, now - FAIL_MEMORY_MS).toArray()[0]?.why;
  }

  private drop(job: Pick<JobRow, 'id' | 'key' | 'kind'>, why: string, now: number) {
    this.sql.exec('DELETE FROM jobs WHERE id = ?', job.id);
    this.sql.exec('DELETE FROM group_progress WHERE key = ?', job.key);
    this.unset('down_tries'); // the next job starts the waits again from the shortest
    this.sql.exec('INSERT OR REPLACE INTO failed (key, kind, why, at) VALUES (?, ?, ?, ?)', job.key, job.kind, why, now);
  }

  /** When the alarm should next run, from what is stored: now if a job can run, the hold, the retry or the points'
   *  reset if one of those is why the head of the queue waits, none with an empty queue. */
  private nextAlarm(now: number): number | undefined {
    const job = this.head();
    if (!job) return undefined;
    const at = Math.max(now, this.numSetting('held_until'), this.numSetting('down_until'), this.budgetResetFor(job, now) ?? 0);
    return Math.ceil(at);
  }

  /** Makes sure the alarm will run when the queue next can. Always the last thing a request does (it awaits). */
  private async wake(at: number | undefined) {
    if (at === undefined) return;
    const current = await this.ctx.storage.getAlarm();
    if (current === null || at < current || current < Date.now()) await this.ctx.storage.setAlarm(at);
  }

  // ---------- what a request answers while it waits ----------

  /** The answer for a request that is waiting on `pending` jobs, saying why when the budget or Warcraft Logs is. */
  private waitingAnswer(pending: Wanted[], now: number): Waiting | NotSetUp {
    if (now < this.numSetting('held_until')) return { status: 'not-set-up', message: 'Logs aren’t set up yet.' };
    const head = this.head();
    const resetAt = head ? this.budgetResetFor(head, now) : undefined;
    const base = { status: 'waiting' as const, waiting: pending };
    if (resetAt !== undefined) {
      return { ...base, message: 'Warcraft Logs’ allowance for this hour is used up; this carries on when it resets.', why: 'budget', resetAt };
    }
    const retryAt = this.numSetting('down_until');
    if (this.numSetting('down_tries') > 0 && retryAt > now) {
      return { ...base, message: 'Warcraft Logs isn’t answering; trying again shortly.', why: 'down', retryAt };
    }
    return { ...base, message: WORDS[pending[0]!] };
  }

  /** Asks for a job and says whether the request must wait for it (false: it failed lately, so say that instead). */
  private ask(kind: JobKind, key: string, args: object, now: number, pending: Wanted[]): string | undefined {
    const failure = this.recentFailure(key, now);
    if (failure) return failure;
    this.addJob(kind, key, args, now);
    pending.push(kind);
    return undefined;
  }

  private async finish(pending: Wanted[], failure: string | undefined, now: number): Promise<Other> {
    if (failure) return { status: 'unreadable', message: failure };
    const answer = this.waitingAnswer(pending, now);
    const next = this.nextAlarm(now);
    await this.wake(next);
    return answer;
  }

  // ---------- kept data ----------

  private keptList(): ListedReport[] {
    return this.sql
      .exec<{ code: string; title: string; started: number; ended: number; zone_id: number; zone_name: string }>('SELECT * FROM report_list ORDER BY pos')
      .toArray()
      .map((r) => ({ code: r.code, title: r.title, start: r.started, end: r.ended, zoneId: r.zone_id, zoneName: r.zone_name }));
  }

  private keptReport(code: string, now: number): Kept | undefined {
    const r = this.sql
      .exec<{ code: string; title: string; started: number; ended: number; zone_id: number; zone_name: string; fights: string; players: string; fetched: number; final: number }>(
        'SELECT * FROM reports WHERE code = ?',
        code,
      )
      .toArray()[0];
    if (!r) return undefined;
    const players = (JSON.parse(r.players) as PlayerInfo[]).map((p) => ({ id: p.id, name: p.name, class: p.class, spec: p.spec ?? null, role: p.role }));
    return {
      code: r.code,
      title: r.title,
      start: r.started,
      end: r.ended,
      zoneId: r.zone_id,
      zoneName: r.zone_name,
      fights: JSON.parse(r.fights) as Fight[],
      players,
      fresh: !!r.final || now - r.fetched < FRESH_MS,
    };
  }

  private keptSheet(code: string, fight: number, actor: number, now: number): FactSheet | undefined {
    const r = this.sql
      .exec<{ facts: string; version: number; fetched: number; final: number }>('SELECT * FROM sheets WHERE code = ? AND fight = ? AND actor = ?', code, fight, actor)
      .toArray()[0];
    if (!r || r.version !== FACTS_VERSION || !(r.final || now - r.fetched < FRESH_MS)) return undefined;
    const sheet = JSON.parse(r.facts) as FactSheet;
    if (sheet.role === 'healer' && !sheet.evidence?.healing) return undefined;
    return sheet.fightSpec !== undefined && sheet.evidence?.version === EVIDENCE_VERSION ? sheet : undefined;
  }

  private keptGroup(key: string, now: number): { members: Member[]; fetched: number } | undefined {
    const r = this.sql.exec<{ members: string; version: number; fetched: number }>('SELECT * FROM ranked_groups WHERE key = ?', key).toArray()[0];
    if (!r || r.version !== FACTS_VERSION || now - r.fetched >= GROUP_TTL_MS) return undefined;
    const members = JSON.parse(r.members) as Member[];
    // Too few to compare with: kept an hour only, so a passing fault upstream can't lock a spec out for a week.
    return members.length < MIN_GROUP && now - r.fetched >= SHORT_GROUP_TTL_MS ? undefined : { members, fetched: r.fetched };
  }

  /** Derived values kept under a key until a time (`FOREVER` for a finished report's). Unlike `gear_cache`, not swept daily. */
  protected keptValue<T>(key: string, now: number): { value: T; fetched: number } | undefined {
    const r = this.sql.exec<{ value: string; fetched: number }>('SELECT value, fetched FROM kept WHERE key = ? AND until > ?', key, now).toArray()[0];
    return r ? { value: JSON.parse(r.value) as T, fetched: r.fetched } : undefined;
  }
  protected keep(key: string, value: unknown, until: number, now: number) {
    this.sql.exec('INSERT OR REPLACE INTO kept VALUES (?, ?, ?, ?)', key, JSON.stringify(value), now, until);
  }
  /** A stepped job's progress, in the table a group's is in; `commit` and `drop` clear it with the job. */
  protected stepProgress<T>(key: string): T | undefined {
    const r = this.sql.exec<{ state: string }>('SELECT state FROM group_progress WHERE key = ?', key).toArray()[0];
    return r ? (JSON.parse(r.state) as T) : undefined;
  }
  protected saveStep(key: string, state: unknown) {
    this.sql.exec('INSERT OR REPLACE INTO group_progress (key, state) VALUES (?, ?)', key, JSON.stringify(state));
  }

  // ---------- requests ----------

  /** The nights list. Served as kept even when old; an old (or no) list is read again, by the alarm. */
  async nights(guild: number): Promise<NightsAnswer> {
    const now = Date.now();
    const listedAt = this.numSetting('list_at');
    const pending: Wanted[] = [];
    const failure = now - listedAt >= FRESH_MS ? this.ask('reports', 'reports', { guild }, now, pending) : undefined;
    if (listedAt) {
      const answer: NightsAnswer = { status: 'ready', guild: this.setting('guild_name') ?? null, refreshing: pending.length > 0, nights: this.keptList() };
      await this.wake(this.nextAlarm(now));
      return answer;
    }
    return this.finish(pending, failure, now);
  }

  /** One night: its fights and players. The report must be in the guild's kept list. */
  async night(guild: number, code: string): Promise<NightAnswer> {
    const now = Date.now();
    const pending: Wanted[] = [];
    const gate = this.inList(guild, code, now, pending);
    if (gate !== 'in') return 'wait' in gate ? this.finish(pending, gate.wait, now) : gate;
    const kept = this.keptReport(code, now);
    if (kept?.fresh) {
      const { fresh: _fresh, players, fights, ...head } = kept;
      const view = fights.map(({ players: present, ...fight }) => ({
        ...fight,
        players: fight.kill ? players.filter((p) => present.includes(p.id)) : [],
      }));
      const label = this.keptList().find(r => r.code === code)?.zoneName;
      return { status: 'ready', night: { ...head, zoneName: label ?? head.zoneName, fights: view } };
    }
    const failure = this.ask('report', `report/${code}`, { code }, now, pending);
    return this.finish(pending, failure, now);
  }

  /**
   * A night read as a whole (docs/logs-night.md), or one raider's part in it. Ready as soon as the report is kept, with the
   * fights read so far; what is missing is asked for as `later` jobs, which give way to anything somebody is waiting for.
   */
  async review(guild: number, code: string, raider: number | null): Promise<ReviewAnswer | RaiderAnswer> {
    const now = Date.now();
    const pending: Wanted[] = [];
    const gate = this.inList(guild, code, now, pending);
    if (gate !== 'in') return 'wait' in gate ? this.finish(pending, gate.wait, now) : gate;
    const report = this.keptReport(code, now);
    // A raid still running is read again every ten minutes; the page keeps what it has while that happens.
    const failure = report?.fresh ? undefined : this.ask('report', `report/${code}`, { code }, now, pending);
    if (!report) return this.finish(pending, failure, now);
    if (raider !== null && !report.players.some((p) => p.id === raider)) return { status: 'refused', code: 404, message: 'That player wasn’t on that night.' };

    const later = (kind: JobKind, key: string, args: object) => void this.ask(kind, key, { ...args, later: 1 }, now, pending);
    const sheets = new Map<number, RaidSheet>();
    const references = new Map<number, RaidReference>();
    const fights = wantedFights(report.fights);
    for (const f of fights) {
      const sheet = this.keptRaid(code, f.id, now) ?? (f.kill ? undefined : this.keptBrief(code, f.id, now)?.sheet);
      if (sheet) sheets.set(f.id, sheet);
      else later('raid', `raid/${code}/${f.id}`, { code, fight: f.id });
    }
    const { kept: earlier, unread } = this.earlierNights(report.start, now);
    for (const r of unread) later('report', `report/${r}`, { code: r });
    if (raider === null) {
      for (const encounter of new Set(fights.filter((f) => f.kill).map((f) => f.encounterID))) {
        const reference = this.keptRef(encounter, now);
        if (reference) references.set(encounter, reference);
        else later('raidref', `raidref/${encounter}`, { encounter });
      }
    }
    const input: NightIn = { code, start: report.start, fights: report.fights, players: report.players, sheets, references, earlier };
    const head = pending.length ? this.head() : undefined;
    const resetAt = head && this.budgetResetFor(head, now);
    const nextAt = head && this.nextAlarm(now);
    const reading: NightReading = { read: { done: sheets.size, of: fights.length }, refreshing: pending.length > 0, ...(resetAt ? { resetAt } : {}), ...(nextAt !== undefined && nextAt > now ? { nextAt } : {}) };
    if (raider === null) {
      const review = reviewNight(input);
      await this.wake(this.nextAlarm(now));
      return { status: 'ready', review, ...reading };
    }
    const mine = raiderNight(input, raider);
    await this.wake(this.nextAlarm(now));
    return mine ? { status: 'ready', raider: mine, ...reading } : { status: 'refused', code: 404, message: 'That player was on no boss fight that night.' };
  }

  /** Whether the report is one of the guild's. With no list kept yet, asks for it (and waits); never for an unknown code. */
  private inList(guild: number, code: string, now: number, pending: Wanted[]): 'in' | { wait: string | undefined } | Refused {
    if (!this.numSetting('list_at')) return { wait: this.ask('reports', 'reports', { guild }, now, pending) };
    const known = this.sql.exec('SELECT 1 FROM report_list WHERE code = ?', code).toArray().length > 0;
    return known ? 'in' : { status: 'refused', code: 404, message: 'That report isn’t one of this guild’s.' };
  }

  /** One player on one kill, compared with the first ten ranked players of their class and spec, or with one of them. */
  async comparison(
    guild: number,
    code: string,
    fightId: number,
    actor: number,
    pick: number | null,
    gear = false,
    targets = false,
    presses = false,
    practice?: 'cached' | 'ranked',
  ): Promise<ComparisonAnswer | GearAnswer | TargetAnswer | PressesAnswer | PracticeSummary> {
    const now = Date.now();
    const pending: Wanted[] = [];
    const gate = this.inList(guild, code, now, pending);
    if (gate !== 'in') return 'wait' in gate ? this.finish(pending, gate.wait, now) : gate;
    const report = this.keptReport(code, now);
    if (!report?.fresh) return this.finish(pending, this.ask('report', `report/${code}`, { code }, now, pending), now);

    const fight = report.fights.find((f) => f.id === fightId);
    if (!fight) return { status: 'refused', code: 404, message: 'That fight isn’t in this report.' };
    if (!fight.kill || fight.encounterID <= 0) return { status: 'refused', code: 422, message: 'Only kills can be compared: the rankings are of kills.' };
    // Only a player who was in this fight: nobody who sat it out costs points.
    const listed = fight.players.includes(actor) ? report.players.find((p) => p.id === actor) : undefined;
    if (!listed) return { status: 'refused', code: 404, message: 'That player wasn’t in that fight.' };

    if (targets) {
      const key = `targets/${code}/${fightId}/${actor}`;
      const cached = this.sql
        .exec<{ value: string }>('SELECT value FROM gear_cache WHERE key=? AND fetched>?', key, now - DAY_MS)
        .toArray()[0];
      if (cached) return JSON.parse(cached.value) as TargetAnswer;
      return this.finish(pending, this.ask('targets', key, { code, fight: fightId, actor }, now, pending), now);
    }

    // Gear, individual picks and the full comparison must all use this kill's build.
    const kept = this.keptSheet(code, fightId, actor, now);
    if (!kept) return this.finish(pending, this.ask('sheet', `sheet/${code}/${fightId}/${actor}`, { code, fight: fightId, actor }, now, pending), now);
    // Every reading below is of a sheet with its ranks joined, so the page's names agree; only the rank check reads them as kept.
    const sheet = plainSheet(kept);
    const { spec, note } = resolveSpec(listed.class, sheet.fightSpec ?? null, sheet.casts);
    if (!spec) return { status: 'refused', code: 422, message: `${note ?? `Couldn’t confirm ${listed.name}’s spec on this kill.`} No rotation or gear advice is shown.` };
    const player = { ...listed, role: sheet.role, spec };
    const difference = spec !== sheet.fightSpec
      ? `Using ${spec} for this kill based on the casts.`
      : listed.spec && listed.spec !== spec
        ? `The report lists ${listed.spec} most often. This kill is ${spec}.`
        : undefined;
    const specNote = difference
      ? [difference, note, `Comparing only with ${spec} ${player.class} kills.`].filter(Boolean).join(' ')
      : undefined;

    if (gear) {
      const key = `gear3/${fight.encounterID}/${player.class}/${player.spec}/${player.role}`;
      const ownKey = `equipment2/${code}/${fightId}`;
      const cache = (key: string) =>
        this.sql
          .exec<{ value: string; fetched: number }>('SELECT value,fetched FROM gear_cache WHERE key=? AND fetched>?', key, now - DAY_MS)
          .toArray()[0];
      const own = cache(ownKey);
      const sample = cache(key);
      if (!own) return this.finish(pending, this.ask('equipment', ownKey, { code, fight: fightId }, now, pending), now);
      if (!sample)
        return this.finish(
          pending,
          this.ask('gear', key, { encounter: fight.encounterID, cls: player.class, spec: player.spec, role: player.role }, now, pending),
          now,
        );
      const players = JSON.parse(own.value) as Record<number, Choices>;
      const { total, ranked } = JSON.parse(sample.value) as GearPage;
      return { status: 'ready', player: players[actor] ?? null, ranked, total, fetched: sample.fetched };
    }

    const groupKey = `group3/${fight.encounterID}/${player.class}/${player.spec}/${player.role}`;
    const group = this.keptGroup(groupKey, now);
    const members = group?.members.map((m) => ({ ...m, sheet: plainSheet(m.sheet) }));
    // Inspect one kill per request. A second, explicit pass can request missing groups.
    if (practice && (members || practice === 'cached')) {
      const resources = resourceReview(player.class, spec, sheet, sheet.evidence!);
      const topics = resources?.notes.filter(note => note.review).map(note => note.title) ?? [];
      const core = specGuide(player.class, spec)?.core ?? [];
      const pace = sheet.casts.filter(c => core.includes(c.name)).sort((a,b) => b.casts - a.casts).slice(0, 2)
        .map(c => c.name + ' ' + c.perMinute.toFixed(1) + '/min');
      for (const buff of sheet.buffs) {
        if (buff.uptime < 1 - 1e-9 && consumableMeta(buff.ids, buff.name)?.mode === 'persistent')
          topics.push(buff.name + ' · partial coverage');
      }
      const ranked = !!members && members.length >= MIN_GROUP;
      if (ranked) {
        const peers = members.map(m => m.sheet);
        const comparison = compare(sheet, peers, { class: player.class, spec });
        for (const check of playChecks(comparison, describeSources(sheet, peers), sheet.evidence)) {
          topics.push(check.name + ' · ' + check.label);
        }
        for (const issue of preparationReview(comparison).issues) {
          topics.push(issue.row.name + (issue.state === 'partial' ? ' · partial coverage' : ' · not seen'));
        }
      }
      return { status: 'ready', spec, role: sheet.role, seconds: sheet.fightSeconds, ranked,
        stats: [...pace, ...(resources?.stats ?? [])], topics: [...new Set(topics)] };
    }
    if (!group || !members) {
      const failure = this.ask('group', groupKey, { encounter: fight.encounterID, class: player.class, spec: player.spec, role: player.role }, now, pending);
      return this.finish(pending, failure, now);
    }
    if (members.length < MIN_GROUP) return {
      status: 'refused', code: 422,
      message: `Only ${members.length} readable ranked kills for ${spec} ${player.class} on ${fight.name}. We need ${MIN_GROUP} of the same spec to offer guidance.`,
    };
    if (pick !== null && pick >= members.length) return { status: 'refused', code: 404, message: 'There is no such player in the comparison group.' };
    if (presses) return this.pressesAnswer({ groupKey, fetched: group.fetched, members, sheet, player, fight, pick, now, pending });
    const against = pick === null ? members.map((m) => m.sheet) : [members[pick]!.sheet];
    const evidence = sheet.evidence!;
    const healing = evidence.healing;
    if (healing && player.class === 'Paladin' && spec === 'Holy') healing.ranks = rankChecks(kept, group.members.map(m => m.sheet));
    const resources = resourceReview(player.class, spec, sheet, evidence);
    const details = describeSources(sheet, against);
    const result = compare(sheet, against, { picked: pick !== null, class: player.class, spec: player.spec });
    const pickedMember = pick === null ? null : members[pick]!;
    const names = shortNames(player.name, pickedMember?.name ?? null);
    return {
      status: 'ready',
      specNote,
      fight: { id: fight.id, name: fight.name, seconds: sheet.fightSeconds },
      player: { name: player.name, class: player.class, spec: player.spec, role: player.role },
      names,
      night: { start: report.start },
      group: members.map((m, index) => ({ index, name: m.name, report: m.code, fight: m.fight, seconds: m.sheet.fightSeconds })),
      picked: pick,
      comparison: result,
      evidence, details,
      ...(resources ? { resources: { kind: resources.kind, stats: resources.stats, notes: resources.notes, cycles: resources.cycles } } : {}),
      windfury: sheet.windfury,
      words: {
        headline: describeHeadline(result, names.picked),
        lead: describeLead(result),
        lengths: describeLengths(result, names.picked),
        restriction: describeRestriction(result),
        findings: result.findings.map((f) => describeFinding(f, names.picked)),
        notYoursAlone: result.notYoursAlone.map((f) => describeFinding(f, names.picked)),
        notCompared: result.notCompared.map((r) => describeNotCompared(r, result.groupSize, names.picked)),
        sheet: describeSheet(sheet),
        bundle: copyBundle(sheet, result, {
          playerFull: player.name,
          player: names.player,
          class: player.class,
          spec: player.spec,
          boss: fight.name,
          ...(pickedMember ? { picked: { full: pickedMember.name, short: names.picked! } } : {}),
          rankedBy: rankingMetric(player.role) === 'hps' ? 'healing per second' : 'damage per second',
        }) + (specNote ? '\n' + specNote : '') + (sheet.windfury ? '\n\n' + windText(sheet.windfury) : '') + '\n\n' + evidenceText(evidence, details)
          + (healing ? ['','Healing review', ...healing.ranks.map(r => r.text), healing.unavailable ?? '', ...healing.windows.flatMap(windowText)].join('\n') : '')
          + (resources ? ['','Resource review', ...resources.stats, ...resources.notes.map(n => n.title + ' · ' + n.detail)].join('\n') : ''),
      },
    };
  }

  /** One raider's kill beside their own kill of that boss on an earlier night: two sheets, and no ranked group. The page names
   *  the night, so an answer is always about the date beside it, however many earlier nights are read meanwhile. */
  async since(guild: number, code: string, fightId: number, actor: number, earlier: string): Promise<SinceAnswer> {
    const now = Date.now();
    const pending: Wanted[] = [];
    const gate = this.inList(guild, code, now, pending);
    if (gate !== 'in') return 'wait' in gate ? this.finish(pending, gate.wait, now) : gate;
    const report = this.keptReport(code, now);
    if (!report?.fresh) return this.finish(pending, this.ask('report', `report/${code}`, { code }, now, pending), now);
    const fight = report.fights.find((f) => f.id === fightId);
    const listed = fight?.kill && fight.encounterID > 0 && fight.players.includes(actor) ? report.players.find((p) => p.id === actor) : undefined;
    if (!fight || !listed) return { status: 'refused', code: 404, message: 'That player wasn’t in that kill.' };
    const before = ownBefore({ earlier: this.earlierNights(report.start, now).kept.filter((r) => r.code === earlier) }, fight.encounterID, listed);
    if (!before) return { status: 'refused', code: 404, message: 'No earlier kill of theirs is in the guild’s logs.' };
    // One log may write spell ranks and the other not: both are read without them.
    const [mine, then] = [this.keptSheet(code, fightId, actor, now), this.keptSheet(before.code, before.fight, before.actor, now)].map((s) => s && plainSheet(s));
    if (!mine || !then) {
      const missing = [...(mine ? [] : [{ code, fight: fightId, actor }]), ...(then ? [] : [{ code: before.code, fight: before.fight, actor: before.actor }])];
      const key = (s: { code: string; fight: number; actor: number }) => `sheet/${s.code}/${s.fight}/${s.actor}`;
      // If either can't be read there is nothing to compare, so the other isn't asked for.
      const failure = missing.map((s) => this.recentFailure(key(s), now)).find(Boolean);
      if (!failure) for (const s of missing) this.ask('sheet', key(s), s, now, pending);
      return this.finish(pending, failure, now);
    }
    const spec = resolveSpec(listed.class, mine.fightSpec ?? null, mine.casts).spec;
    const old = resolveSpec(listed.class, then.fightSpec ?? null, then.casts).spec;
    if (!spec || !old) return { status: 'refused', code: 422, message: 'Their spec isn’t clear on one of the two kills.' };
    if (spec !== old || mine.role !== then.role) return { status: 'refused', code: 422, message: `They played ${old} then and ${spec} now, so the two don’t compare.` };
    return { status: 'ready', since: sinceLast(mine, then, { class: listed.class, spec, role: mine.role }) };
  }

  /** The guild's nights before a time, latest first: the ones kept, and the codes of those never read. */
  private earlierNights(start: number, now: number): { kept: Kept[]; unread: string[] } {
    const out: { kept: Kept[]; unread: string[] } = { kept: [], unread: [] };
    for (const r of this.keptList().filter((r) => r.start < start).sort((a, b) => b.start - a.start).slice(0, EARLIER_NIGHTS)) {
      const kept = this.keptReport(r.code, now);
      if (kept) out.kept.push(kept);
      else out.unread.push(r.code);
    }
    return out;
  }

  /** The guild's name for the page's link preview. With no list read yet, asks for it (one point, once). */
  async pageName(guild: number): Promise<string | null> {
    const now = Date.now();
    if (!this.numSetting('list_at') && !this.recentFailure('reports', now)) {
      this.addJob('reports', 'reports', { guild }, now);
      await this.wake(this.nextAlarm(now));
    }
    return this.setting('guild_name') ?? null;
  }

  // ---------- the alarm: the only place that fetches ----------

  async alarm(): Promise<void> {
    const wcl = new Wcl(this.env, this.tokens);
    try {
      await this.run(wcl);
    } catch (e) {
      console.error('logs run failed', e instanceof Error ? e.name : 'error');
    } finally {
      // Worked out from what is stored, in one synchronous turn, and set outright (a request may have added a job).
      const next = this.nextAlarm(Date.now());
      if (next === undefined) await this.ctx.storage.deleteAlarm();
      else await this.ctx.storage.setAlarm(next);
    }
  }

  private async run(wcl: Wcl) {
    if (!this.env.WCL_CLIENT_SECRET) {
      this.sql.exec('DELETE FROM jobs');
      this.sql.exec('DELETE FROM group_progress');
      return;
    }
    this.expire(Date.now());
    // One job a run: the free plan gives an invocation 10 ms of CPU, and a group's parsing and fact-building alone
    // is most of that. The next alarm is set for now if jobs remain and the budget allows (nextAlarm).
    const now = Date.now();
    if (now < this.numSetting('held_until') || now < this.numSetting('down_until')) return;
    const job = this.head();
    if (!job) return;
    if (wcl.fetches + WORST_FETCHES[job.kind] > SUBREQUEST_CAP) return;
    if (!this.affords(job, now)) return;
    await this.execute(job, wcl);
  }

  /** Housekeeping at the start of a run: old groups, old failures, and jobs that have waited too long. */
  private expire(now: number) {
    this.sql.exec('DELETE FROM gear_cache WHERE fetched < ?', now - DAY_MS);
    this.sql.exec('DELETE FROM kept WHERE until <= ?', now);
    this.sql.exec('DELETE FROM ranked_groups WHERE fetched < ?', now - GROUP_TTL_MS);
    this.sql.exec('DELETE FROM failed WHERE at < ?', now - FAIL_MEMORY_MS);
    for (const job of this.sql.exec<JobRow>('SELECT * FROM jobs WHERE added < ?', now - MAX_JOB_AGE_MS).toArray()) {
      if (!isLater(job)) this.drop(job, GAVE_UP, now);
      else if (job.added < now - LATER_MAX_AGE_MS) {
        this.sql.exec('DELETE FROM jobs WHERE id = ?', job.id);
        this.sql.exec('DELETE FROM group_progress WHERE key = ?', job.key);
      }
    }
  }

  /** Runs one job. True when the run should stop (Warcraft Logs is down, out of points or refusing us). */
  private async execute(job: JobRow, wcl: Wcl): Promise<boolean> {
    try {
      const args = JSON.parse(job.args) as Record<string, unknown>;
      switch (job.kind) {
        case 'targets': {
          const code = String(args.code);
          const fight = this.keptReport(code, Date.now())?.fights.find((f) => f.id === args.fight);
          if (!fight) throw new WclError('malformed', 'missing target fight');
          const result = await wcl.targetReport(code, fight, Number(args.actor));
          this.commit(job, () =>
            this.sql.exec('INSERT OR REPLACE INTO gear_cache VALUES (?,?,?)', job.key, JSON.stringify(result), Date.now()),
          );
          break;
        }
        case 'equipment':
        case 'gear':
          await this.readGear(job, wcl, args);
          break;
        case 'reports':
          await this.readList(wcl, Number(args.guild), job);
          break;
        case 'report':
          await this.readReport(wcl, String(args.code), job);
          break;
        case 'sheet':
          await this.readSheet(wcl, String(args.code), Number(args.fight), Number(args.actor), job);
          break;
        case 'group':
          await this.readGroup(wcl, Number(args.encounter), String(args.class), String(args.spec), args.role as Role, job);
          break;
        case 'presses':
          await this.readPresses(wcl, job, args);
          break;
        case 'replay': {
          const code = String(args.code);
          const report = this.keptReport(code, Date.now());
          const fight = report?.fights.find(f => f.id === args.fight);
          if (!report || !fight) throw new WclError('malformed', 'missing replay fight');
          const step = await wcl.replayPage(code, fight, this.stepProgress<ReplayStep>(job.key));
          if (JSON.stringify(step).length > 400_000) throw new WclError('malformed', 'oversize replay');
          if (step.from) this.saveStep(job.key, step);
          else {
            const now = Date.now();
            const ttl = now - report.end > FINAL_AFTER_MS ? DAY_MS : FRESH_MS;
            this.commit(job, () => this.keep(job.key, step.replay, now + ttl, now));
          }
          break;
        }
        case 'raid':
        case 'raidref':
          await this.readRaid(wcl, job, args);
          break;
      }
      this.unset('down_tries', 'down_until');
      return false;
    } catch (e) {
      return this.failed(job, e, wcl);
    } finally {
      if (wcl.rate) {
        this.noteRate(wcl.rate, Date.now());
        wcl.rate = undefined;
      }
    }
  }

  /** The failure table. Returns true when the run must stop. */
  private failed(job: JobRow, e: unknown, wcl: Wcl): boolean {
    const now = Date.now();
    if (!(e instanceof WclError)) {
      // A bug or a job whose arguments are not what they should be: dropped, so it can't come round forever.
      console.error('logs job failed', job.kind, e instanceof Error ? e.name : 'error');
      this.drop(job, COULD_NOT[job.kind], now);
      return false;
    }
    switch (e.kind) {
      case 'transient': {
        const tries = this.numSetting('down_tries') + 1;
        this.setSetting('down_tries', tries);
        this.setSetting('down_until', now + this.wait(RETRY_MS[Math.min(tries - 1, RETRY_MS.length - 1)]!));
        if (job.tries + 1 >= MAX_TRIES) this.drop(job, GAVE_UP, now);
        else this.sql.exec('UPDATE jobs SET tries = tries + 1 WHERE id = ?', job.id);
        return true;
      }
      case 'points': {
        // The job stays. Its reading is "all spent" until the reset Warcraft Logs named, or a guess.
        const known = this.reading(now)?.resetAt;
        const resetAt = e.retryAfter ? now + e.retryAfter * 1000 : (known ?? now + UNKNOWN_RESET_MS);
        this.setSetting('rate_spent', 1000);
        this.setSetting('rate_reset_at', Math.ceil(resetAt));
        wcl.rate = undefined;
        return true;
      }
      case 'unauthorised':
        // Every job waits: the secret is wrong or has been taken away. Tried again after the hold.
        this.setSetting('held_until', now + this.wait(AUTH_HOLD_MS));
        return true;
      case 'out-of-fetches':
        return true;
      case 'malformed':
        console.error('logs job dropped', job.kind, e.message);
        this.drop(job, COULD_NOT[job.kind], now);
        return false;
    }
  }

  private commit(job: JobRow, write: () => void) {
    this.ctx.storage.transactionSync(() => {
      write();
      this.sql.exec('DELETE FROM jobs WHERE id = ?', job.id);
      this.sql.exec('DELETE FROM group_progress WHERE key = ?', job.key);
    });
  }

  // One page per alarm keeps the two large rankings responses in separate CPU budgets.
  private async readGear(job: JobRow, wcl: Wcl, args: Record<string, unknown>) {
    const save = (value: unknown) =>
      this.commit(job, () => this.sql.exec('INSERT OR REPLACE INTO gear_cache VALUES (?,?,?)', job.key, JSON.stringify(value), Date.now()));
    if (job.kind === 'equipment') return save(await wcl.gearSummary(String(args.code), Number(args.fight)));
    const first = args.first as GearPage | undefined;
    const page = await wcl.gearPage(Number(args.encounter), String(args.cls), String(args.spec), args.role as Role, first ? 2 : 1);
    if (first) return save({ total: first.total + page.total, ranked: [...first.ranked, ...page.ranked] });
    if (!page.more) return save(page);
    this.sql.exec('UPDATE jobs SET args=?,tries=0 WHERE id=?', JSON.stringify({ ...args, first: page }), job.id);
  }

  private async readList(wcl: Wcl, guild: number, job: JobRow) {
    const { name, reports: latest } = await wcl.reportList(guild);
    const now = Date.now();
    // Reuse only scans made after a report settled. Replace the map on each refresh
    // to bound it to this guild's latest 20 reports, including non-raid nights.
    type Scan = { end: number; zones: number[] };
    const previous = new Map<string, Scan>(JSON.parse(this.setting('raid_zones') ?? '[]'));
    const missing = latest.filter(r => previous.get(r.code)?.end !== r.end);
    const found = await wcl.raidZones(missing.map(r => r.code));
    const settled = new Map<string, Scan>();
    const reports: ListedReport[] = [];
    for (const r of latest) {
      const old = previous.get(r.code);
      const zones = old?.end === r.end ? old.zones : found.get(r.code);
      if (zones && now - r.end > FINAL_AFTER_MS) settled.set(r.code, { end: r.end, zones });
      const zoneName = raidLabel(r, zones ?? []);
      if (zoneName) reports.push({ ...r, zoneName });
    }
    this.commit(job, () => {
      this.setSetting('raid_zones', JSON.stringify([...settled]));
      this.sql.exec('DELETE FROM report_list');
      reports.forEach((r, pos) =>
        this.sql.exec('INSERT OR REPLACE INTO report_list VALUES (?, ?, ?, ?, ?, ?, ?)', r.code, pos, r.title, r.start, r.end, r.zoneId, r.zoneName),
      );
      this.setSetting('list_at', now);
      if (name) this.setSetting('guild_name', name);
    });
  }

  private async readReport(wcl: Wcl, code: string, job: JobRow) {
    const r = await wcl.report(code);
    const now = Date.now();
    this.commit(job, () =>
      this.sql.exec(
        'INSERT OR REPLACE INTO reports VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        r.code, r.title, r.start, r.end, r.zoneId, r.zoneName, JSON.stringify(r.fights), JSON.stringify(r.players), now, now - r.end > FINAL_AFTER_MS ? 1 : 0,
      ),
    );
  }

  private async readSheet(wcl: Wcl, code: string, fightId: number, actor: number, job: JobRow) {
    // Report-wide roles and specs can change between bosses.
    const kept = this.keptReport(code, Date.now());
    const fight = kept?.fights.find((f) => f.id === fightId);
    const player = kept?.players.find((p) => p.id === actor);
    if (!kept || !fight || !player) throw new WclError('malformed', 'the report this sheet is for is not kept');
    const key = `lineup/${code}/${fightId}`;
    const ttl = Date.now() - kept.end > FINAL_AFTER_MS ? DAY_MS : FRESH_MS;
    const cached = this.sql.exec<{ value: string }>('SELECT value FROM gear_cache WHERE key=? AND fetched>?', key, Date.now() - ttl).toArray()[0];
    const lineup: PlayerInfo[] = cached ? JSON.parse(cached.value) : await wcl.lineup(code, fightId);
    if (!cached) this.sql.exec('INSERT OR REPLACE INTO gear_cache VALUES (?,?,?)', key, JSON.stringify(lineup), Date.now());
    const matches = lineup.filter((p) => p.id === actor && p.class === player.class);
    const current = matches.length === 1 ? matches[0] : undefined;
    const sheet = await wcl.sheet(code, fightId, actor, { start: fight.start, end: fight.end }, current?.role ?? player.role, fight.encounterID,
      kept.players.filter((p) => fight.players.includes(p.id)));
    sheet.fightSpec = current?.spec ?? null;
    const now = Date.now();
    this.commit(job, () =>
      this.sql.exec(
        'INSERT OR REPLACE INTO sheets VALUES (?, ?, ?, ?, ?, ?, ?)',
        code, fightId, actor, JSON.stringify(sheet), sheet.version, now, now - kept.end > FINAL_AFTER_MS ? 1 : 0,
      ),
    );
  }

  /** Where a group's next step is: the candidates' actors (and, first, the rankings), or a batch of sheets. */
  private groupProgress(key: string): Progress | undefined {
    const r = this.sql.exec<{ state: string }>('SELECT state FROM group_progress WHERE key = ?', key).toArray()[0];
    if (!r) return undefined;
    const p = JSON.parse(r.state) as Progress;
    // Sheets read before a change to the fact sheet's shape are thrown away: the group starts again.
    return p.members.every((m) => m.sheet.version === FACTS_VERSION) ? p : undefined;
  }

  /** The ranked players the next actors step asks about: as many as the group still lacks, from the cursor on. */
  private nextCandidates(p: Progress): Ranked[] {
    const room = GROUP_SIZE - p.members.length - p.queue.length;
    return p.ranked.slice(p.cursor, p.cursor + Math.max(0, room));
  }

  /** The points of the job's next step: a whole job for the small ones; for a group, this step's. */
  private costOf(job: JobRow): number {
    if (job.kind === 'presses') return this.pressesStepCost(job);
    if (job.kind === 'raid' || job.kind === 'raidref') return this.raidStepCost(job);
    if (job.kind !== 'group') return COST[job.kind];
    const p = this.groupProgress(job.key);
    if (!p) return GROUP_FIRST_STEP_POINTS; // the rankings, and the first ten ranked players' actors
    if (p.queue.length) return 3 * Math.min(GROUP_SHEET_BATCH, p.queue.length);
    return new Set(this.nextCandidates(p).map((r) => r.code)).size; // a replacement round's actors
  }

  /**
   * A group, one step per alarm run (a run that parsed all of it used 15 ms of CPU; the free plan gives 10):
   *  - the first step reads the rankings and the first ten ranked players' actors in one request;
   *  - then one batch of GROUP_SHEET_BATCH sheets per run;
   *  - a ranked player who can't be matched or read is replaced by the next, down to the 20th: the actors of the
   *    replacements are one more step, their sheets later steps like the rest.
   * Progress is kept in `group_progress`, written with each step's results. When ten are read, or the ranked players
   * run out, the group is kept whole and the job and its progress go. A failed step is tried again, not the group.
   */
  private async readGroup(wcl: Wcl, encounter: number, cls: string, spec: string, role: Role, job: JobRow) {
    let p = this.groupProgress(job.key);
    if (!p) p = { ranked: await wcl.rankings(encounter, cls, spec, role), cursor: 0, queue: [], members: [] };
    if (p.queue.length) {
      const batch = p.queue.slice(0, GROUP_SHEET_BATCH);
      const sheets = await wcl.sheets(
        batch.map(({ r, actor }) => ({ code: r.code, fight: r.fight, actor, times: { start: r.start, end: r.start + r.duration } })),
        role,
      );
      batch.forEach(({ r }, n) => {
        const sheet = sheets[n];
        if (sheet && resolveSpec(cls, spec, sheet.casts).spec === spec) p.members.push({ name: r.name, code: r.code, fight: r.fight, actor: batch[n]!.actor, sheet });
      });
      p.queue.splice(0, batch.length);
    } else {
      const take = this.nextCandidates(p);
      if (take.length) {
        const actors = await wcl.actors([...new Set(take.map((r) => r.code))]);
        for (const r of take) {
          const a = matchActor(actors.get(r.code) ?? [], r.name, cls, r.server);
          if (a) p.queue.push({ r, actor: a.id });
        }
        p.cursor += take.length;
      }
    }
    const done = p.members.length >= GROUP_SIZE || (!p.queue.length && p.cursor >= Math.min(p.ranked.length, MAX_RANKED));
    const now = Date.now();
    if (done) {
      this.commit(job, () =>
        this.sql.exec('INSERT OR REPLACE INTO ranked_groups VALUES (?, ?, ?, ?)', job.key, JSON.stringify(p.members), FACTS_VERSION, now),
      );
    } else {
      this.sql.exec('INSERT OR REPLACE INTO group_progress (key, state) VALUES (?, ?)', job.key, JSON.stringify(p));
    }
  }

  // ---------- press order (slice 1 owns everything from here to the next rule) ----------

  /** `?presses=1`: the player's and the ranked members' casts, read beside each other. See docs/logs-deeper.md.
   *  Asks for the `presses` job once, under the group's key and the time the group was fetched, so a group chosen
   *  again asks again; what is kept is the members' casts, and the view is worked out from them on each request. */
  private async pressesAnswer(q: {
    groupKey: string;
    fetched: number;
    members: Member[];
    sheet: FactSheet;
    player: { name: string; class: string; spec: string; role: Role };
    fight: Fight;
    pick: number | null;
    now: number;
    pending: Wanted[];
  }): Promise<PressesAnswer> {
    const key = pressesKey(q.groupKey, q.fetched);
    const kept = this.keptValue<KeptPresses>(key, q.now)?.value;
    if (!kept) {
      const args = { group: q.groupKey, fetched: q.fetched, class: q.player.class };
      return this.finish(q.pending, this.ask('presses', key, args, q.now, q.pending), q.now);
    }
    const read = kept.done.filter((d) => q.members[d.index]);
    if (!read.length) return { status: 'unreadable', message: COULD_NOT.presses };
    if (q.pick !== null && !read.some((d) => d.index === q.pick)) {
      return { status: 'refused', code: 404, message: 'That player’s casts couldn’t be read.' };
    }
    const picked = q.pick === null ? null : q.members[q.pick]!;
    return {
      status: 'ready',
      ...describePresses({
        class: q.player.class,
        spec: q.player.spec,
        role: q.player.role,
        player: q.sheet,
        members: read.map((d) => ({ index: d.index, name: q.members[d.index]!.name, presses: d.presses, sheet: q.members[d.index]!.sheet })),
        unread: kept.unread,
        picked: q.pick,
        names: shortNames(q.player.name, picked?.name ?? null),
      }),
    };
  }

  /** The points of the presses job's next step: the reports' player lists for members an older group kept no actor
   *  for (a point a report), else a batch of cast events. */
  private pressesStepCost(job: JobRow): number {
    const p = this.stepProgress<PressProgress>(job.key);
    const legacy = p
      ? p.resolved ? [] : p.members.filter((m) => m.legacy)
      : (this.keptGroup(String((JSON.parse(job.args) as { group?: unknown }).group), Date.now())?.members.filter((m) => m.actor === undefined) ?? []);
    const codes = new Set(legacy.map((m) => m.code)).size;
    return codes || PRESS_BATCH_POINTS;
  }

  /**
   * The presses job, one fetch step a run (progress is kept in `group_progress` with the job):
   *  - the first run snapshots the kept group's members and fetched time, so a group chosen again mid-job is never
   *    mixed in;
   *  - members an older group kept no actor id for are matched again by name and class from their reports' player
   *    lists, one request; one matched by none or by more than one is left out;
   *  - then PRESS_BATCH members' cast events a request. A member whose page isn't the whole fight, or whose report
   *    can't be read, is left out and counted.
   * Every step moves on or throws, and a thrown step is the job's try, so the job can't come round forever.
   */
  private async readPresses(wcl: Wcl, job: JobRow, args: Record<string, unknown>): Promise<void> {
    let p = this.stepProgress<PressProgress>(job.key);
    if (!p) {
      const group = this.keptGroup(String(args.group), Date.now());
      if (!group) throw new WclError('malformed', 'the group these casts are for is not kept');
      // The group was chosen again after this job was asked for: what it asked about is gone, and the next request asks
      // under the new group's time. Leave quietly (no failure to remember) rather than read the new group twice.
      if (group.fetched !== Number(args.fetched)) return this.commit(job, () => {});
      p = {
        group: String(args.group),
        fetched: group.fetched,
        class: String(args.class),
        members: group.members.map((m) => ({ name: m.name, code: m.code, fight: m.fight, actor: m.actor ?? null, legacy: m.actor === undefined, ids: [...castNames(m.sheet)] })),
        resolved: false,
        next: 0,
        done: [],
        unread: 0,
      };
      this.saveStep(job.key, p);
    }
    if (!p.resolved) {
      const legacy = p.members.filter((m) => m.legacy);
      if (legacy.length) {
        const actors = await wcl.actors([...new Set(legacy.map((m) => m.code))]);
        for (const m of legacy) {
          const list = actors.get(m.code) ?? [];
          const found = matchActor(list, m.name, p.class);
          // Matched by more than one: the same name and class twice in one report. Nobody is guessed.
          const twice = found && matchActor(list.filter((a) => a.id !== found.id), m.name, p.class);
          m.actor = found && !twice ? found.id : null;
        }
        p.resolved = true;
        this.saveStep(job.key, p);
        return;
      }
      p.resolved = true;
    }
    const batch: { i: number; m: PressProgress['members'][number] }[] = [];
    let i = p.next;
    for (; i < p.members.length && batch.length < PRESS_BATCH; i++) {
      const m = p.members[i]!;
      if (m.actor === null) p.unread++;
      else batch.push({ i, m });
    }
    if (batch.length) {
      const pages = await wcl.castPages(batch.map(({ m }) => ({ code: m.code, fight: m.fight, actor: m.actor! })));
      batch.forEach(({ i: index, m }, n) => {
        const page = pages[n];
        const presses = page && buildPresses(page.events, page.start, page.end, new Map(m.ids));
        if (presses) p.done.push({ index, presses });
        else p.unread++;
      });
    }
    p.next = i;
    if (p.next < p.members.length) return this.saveStep(job.key, p);
    // Fewer readable than a group needs: kept an hour only, so a passing fault can't hide the chart for a week.
    const now = Date.now();
    const done = p.done;
    const unread = p.unread;
    const until = now + (done.length >= MIN_GROUP ? GROUP_TTL_MS : SHORT_GROUP_TTL_MS);
    this.commit(job, () => this.keep(pressesKey(p.group, p.fetched), { done, unread } satisfies KeptPresses, until, now));
  }

  // ---------- the raid's view (slice 2 owns everything from here to the end of the class) ----------

  /** A finished report's sheets are kept for good: a time no clock reaches. */
  private static readonly RAID_FOREVER = Number.MAX_SAFE_INTEGER;
  /** Players' buffs asked for in one request: a request a run, and three tables is as much as a run parses. */
  private static readonly RAID_BUFF_BATCH = 3;

  /** A fight's sheet. One from a report that can still change is kept a day for the night's reading; `within` asks for a newer. */
  private keptRaid(code: string, fight: number, now: number, within = Infinity): RaidSheet | undefined {
    const r = this.keptValue<RaidSheet>(`raid/${code}/${fight}`, now);
    return r && r.value.version === RAID_VERSION && now - r.fetched < within ? r.value : undefined;
  }
  /** A wipe read short for the night's page: the job's progress up to the players' buffs. It is not a sheet and has its own key,
   *  so the raid's view can't take it for one; the fight's full job starts from it. */
  private keptBrief(code: string, fight: number, now: number): RaidProgress | undefined {
    const r = this.keptValue<RaidProgress>(`raidbrief/${code}/${fight}`, now);
    return r && r.value.sheet.version === RAID_VERSION ? r.value : undefined;
  }
  private keptRef(encounter: number, now: number): RaidReference | undefined {
    const r = this.keptValue<RaidReference>(`raidref/${encounter}`, now);
    return r && r.value.version === RAID_VERSION ? r.value : undefined;
  }

  /** One fight read as a group, kill or wipe. Reads what is kept and queues what is missing; never waits on Warcraft Logs.
   *  The fight is checked against the kept report before anything is queued. See docs/logs-deeper.md. */
  async raid(guild: number, code: string, fightId: number, replay = false): Promise<RaidAnswer | ({ status: 'ready'; replay: Replay; players: PlayerView[]; fight: Fight; pulls: RaidView['pulls']; start: number })> {
    const now = Date.now();
    const pending: Wanted[] = [];
    const gate = this.inList(guild, code, now, pending);
    if (gate !== 'in') return 'wait' in gate ? this.finish(pending, gate.wait, now) : gate;
    const report = this.keptReport(code, now);
    if (!report?.fresh) return this.finish(pending, this.ask('report', `report/${code}`, { code }, now, pending), now);
    const fight = report.fights.find((f) => f.id === fightId);
    if (!fight) return { status: 'refused', code: 404, message: 'That fight isn’t in this report.' };
    if (fight.encounterID <= 0) return { status: 'refused', code: 422, message: 'Only boss fights have a raid view.' };
    if (!(fight.end > fight.start)) return { status: 'refused', code: 422, message: 'That fight has no length.' };

    if (replay) {
      const key = `replay/2/${code}/${fightId}`;
      const cached = this.keptValue<Replay>(key, now);
      if (!cached) return this.finish(pending, this.ask('replay', key, { code, fight: fightId }, now, pending), now);
      return { status: 'ready', replay: cached.value, fight, start: report.start,
        players: report.players.filter(p => fight.players.includes(p.id)),
        pulls: pullsOf(report.fights, fight.encounterID) };
    }
    const sheet = this.keptRaid(code, fightId, now, now - report.end > FINAL_AFTER_MS ? Infinity : FRESH_MS);
    const reference = this.keptRef(fight.encounterID, now);
    const failure = sheet ? undefined : this.ask('raid', `raid/${code}/${fightId}`, { code, fight: fightId }, now, pending);
    // A fight that failed lately is answered as that, and queues nothing else.
    if (failure) return { status: 'unreadable', message: failure };
    // A reference that failed lately is not waited for: the view says that other guilds' kills could not be read.
    if (!reference) this.ask('raidref', `raidref/${fight.encounterID}`, { encounter: fight.encounterID }, now, pending);
    if (!sheet || pending.length) return this.finish(pending, undefined, now);
    return {
      status: 'ready',
      ...buildRaidView({
        night: { code, start: report.start },
        fight: { id: fight.id, name: fight.name, encounter: fight.encounterID, kill: fight.kill, seconds: sheet.seconds, bossPercent: sheet.bossPercent },
        sheet,
        reference,
        pulls: pullsOf(report.fights, fight.encounterID),
        notes: encounterNotes(fight.encounterID),
      }),
    };
  }

  /** Where a fight's raid job is: its own progress, else (once the report can't change) what a short read of a wipe left. The
   *  points and the run both ask this, so a step costs what it was counted as. */
  private raidProgress(key: string, code: string, fight: number, now: number): RaidProgress | undefined {
    const p = this.stepProgress<RaidProgress>(key);
    if (p && p.sheet.version === RAID_VERSION) return p;
    const report = this.keptReport(code, now);
    return report && now - report.end > FINAL_AFTER_MS ? this.keptBrief(code, fight, now) : undefined;
  }

  /** The points of a raid job's next step. A raid is four steps (the tables, the dispels and ranking, the boss, then each
   *  player's buffs a batch at a time); a reference is the rankings, then two requests for each kill read in detail. */
  private raidStepCost(job: JobRow): number {
    if (job.kind === 'raidref') {
      const p = this.stepProgress<RefProgress>(job.key);
      return !p || p.version !== RAID_VERSION ? 2 : p.stage === 0 ? 2 : 3;
    }
    const { code, fight } = JSON.parse(job.args) as { code: string; fight: number };
    const p = this.raidProgress(job.key, code, fight, Date.now());
    if (!p) return 2;
    return p.step === 1 ? 6 : p.step === 2 ? 3 : Math.min(LogsObject.RAID_BUFF_BATCH, p.asked.length - p.done);
  }

  /** Who was in the fight, in the report's order, with the roles the fight's own lineup gave where that is still kept. */
  private raidLineup(report: Kept, fight: Fight, now: number): { id: number; name: string; role: Role }[] {
    const cached = this.sql
      .exec<{ value: string }>('SELECT value FROM gear_cache WHERE key=? AND fetched>?', `lineup/${report.code}/${fight.id}`, now - DAY_MS)
      .toArray()[0];
    const roles = new Map((cached ? (JSON.parse(cached.value) as PlayerInfo[]) : []).map((p) => [p.id, p.role]));
    return report.players.filter((p) => fight.players.includes(p.id)).map((p) => ({ id: p.id, name: p.name, role: roles.get(p.id) ?? p.role }));
  }

  /** One step of a `raid` or `raidref` job. Each step is one request, reduced to derived values before it is saved to the
   *  job's progress; the last step keeps the result and clears the progress. */
  private async readRaid(wcl: Wcl, job: JobRow, args: Record<string, unknown>): Promise<void> {
    if (job.kind === 'raidref') return this.readRef(wcl, job, args);
    const code = String(args.code);
    const now = Date.now();
    const report = this.keptReport(code, now);
    const fight = report?.fights.find((f) => f.id === Number(args.fight));
    if (!report || !fight || fight.encounterID <= 0) throw new WclError('malformed', 'the fight this reading is for is not kept');

    const p = this.raidProgress(job.key, code, fight.id, now);
    const settled = now - report.end > FINAL_AFTER_MS;
    if (!p) {
      const lineup = this.raidLineup(report, fight, now);
      const got = await wcl.raidTaken(code, fight, lineup);
      const roles = { tanks: 0, healers: 0, dps: 0 };
      for (const m of lineup) roles[m.role === 'tank' ? 'tanks' : m.role === 'healer' ? 'healers' : 'dps']++;
      this.saveStep(job.key, {
        step: 1,
        sheet: { version: RAID_VERSION, seconds: (fight.end - fight.start) / 1000, kill: fight.kill, bossPercent: fight.kill ? 0 : fight.bossPercentage, roles, ...got },
        asked: lineup.map((m) => ({ actor: m.id, name: m.name })),
        done: 0,
      } satisfies RaidProgress);
      return;
    }
    const next: RaidProgress = { ...p, sheet: { ...p.sheet } };
    if (p.step === 1) {
      Object.assign(next.sheet, await wcl.raidHandled(code, fight));
      next.step = 2;
    } else if (p.step === 2) {
      Object.assign(next.sheet, await wcl.raidBoss(code, fight));
      next.step = 3;
    } else {
      const batch = p.asked.slice(p.done, p.done + LogsObject.RAID_BUFF_BATCH);
      const reads = batch.length ? await wcl.raidBuffs(code, fight, batch) : [];
      next.sheet.prep = [...(p.sheet.prep ?? []), ...reads];
      next.sheet.prepAsked = p.asked.length;
      next.step = 4;
      next.done = p.done + batch.length;
    }
    if (next.step >= 3 && next.done >= next.asked.length) {
      const kept = Date.now();
      // Kept for good once the report is old, unless a part is missing: then an hour, and it is read again.
      const whole = kept - report.end > FINAL_AFTER_MS ? LogsObject.RAID_FOREVER : kept + DAY_MS;
      const until = sheetComplete(next.sheet) ? whole : Math.min(whole, kept + HOUR);
      this.commit(job, () => {
        this.keep(`raid/${code}/${fight.id}`, next.sheet, until, kept);
        this.sql.exec('DELETE FROM kept WHERE key = ?', `raidbrief/${code}/${fight.id}`);
      });
    } else if (next.step === 3 && next.done === 0 && !fight.kill && this.stillLater(job.id)) {
      const kept = Date.now();
      this.commit(job, () => this.keep(`raidbrief/${code}/${fight.id}`, next, settled ? LogsObject.RAID_FOREVER : kept + DAY_MS, kept));
    } else this.saveStep(job.key, next);
  }

  /** A boss's reference: the 50 fastest kills in brief, then the first few whose reports can be read, a request each for
   *  their damage taken and for their dispels, interrupts and debuffs. A report that can't be read (private, deleted, or in
   *  another shape) moves the cursor to the next of the first ten, so no kill can hold the job. */
  private async readRef(wcl: Wcl, job: JobRow, args: Record<string, unknown>): Promise<void> {
    const encounter = Number(args.encounter);
    if (!(encounter > 0)) throw new WclError('malformed', 'no boss for this reference');
    let p = this.stepProgress<RefProgress>(job.key);
    if (p && p.version !== RAID_VERSION) p = undefined;
    if (!p) {
      const { rows, candidates } = await wcl.fightRankings(encounter);
      p = { version: RAID_VERSION, rows, candidates, cursor: 0, stage: 0, kills: [] };
    } else {
      const c = p.candidates[p.cursor]!;
      const skip = () => {
        p!.cursor++;
        p!.stage = 0;
        delete p!.part;
      };
      try {
        if (p.stage === 0) {
          const taken = await wcl.refTaken(c);
          if (taken) {
            p.part = { taken: taken.rows, totalTaken: taken.total };
            p.stage = 1;
          } else skip();
        } else {
          const rest = await wcl.refHandled(c);
          if (rest?.handled && rest.debuffs && p.part) {
            p.kills.push({ guild: c.guild, report: c.code, fight: c.fight, seconds: c.seconds, ...p.part, handled: rest.handled, debuffs: rest.debuffs });
            p.cursor++;
            p.stage = 0;
            delete p.part;
          } else skip();
        }
      } catch (e) {
        if (!(e instanceof WclError) || e.kind !== 'malformed') throw e;
        skip();
      }
    }
    if (p.kills.length >= REFERENCE_KILLS || p.cursor >= p.candidates.length) {
      const now = Date.now();
      const whole: RaidReference = { version: RAID_VERSION, rows: p.rows, kills: p.kills };
      const until = now + (p.kills.length < REFERENCE_KILLS ? SHORT_GROUP_TTL_MS : GROUP_TTL_MS);
      this.commit(job, () => this.keep(`raidref/${encounter}`, whole, until, now));
    } else this.saveStep(job.key, p);
  }
}

/** Whether a job was asked for ahead of anyone opening what it reads. */
const isLater = (job: Pick<JobRow, 'args'>): boolean => (JSON.parse(job.args) as { later?: unknown }).later === 1;

/** A group half-read: the ranked players, how far down them the actors have been asked about, the matched ones whose
 *  sheets are still to read, and the sheets read so far. */
interface Progress {
  ranked: Ranked[];
  cursor: number;
  queue: { r: Ranked; actor: number }[];
  members: Member[];
}

/** One of a group's ranked players: who, where to read their report, and their fact sheet. `actor` is on groups read
 *  since press order was added; an older group's members lack it and are matched again when presses are read. */
interface Member {
  name: string;
  code: string;
  fight: number;
  actor?: number;
  sheet: FactSheet;
}

// ---------- press order's kept values and progress ----------

/** Members' cast events read in one request. */
const PRESS_BATCH = 2;
/** What a batch of cast events costs (the plan's figure: two members a request). */
const PRESS_BATCH_POINTS = 2;
const pressesKey = (group: string, fetched: number) => `presses/${group}/${fetched}`;

/** What is kept for a group: each readable member's casts by their index in the group, and how many were left out. */
interface KeptPresses {
  done: { index: number; presses: Presses }[];
  unread: number;
}

/** A presses job half-read: the group as it was when the job started, and how far down it the casts have been read. */
interface PressProgress {
  group: string;
  fetched: number;
  class: string;
  members: { name: string; code: string; fight: number; actor: number | null; legacy: boolean; ids: [number, string][] }[];
  /** Whether the legacy members' actors have been asked for. */
  resolved: boolean;
  next: number;
  done: KeptPresses['done'];
  unread: number;
}
