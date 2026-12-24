import { addSamples, compact, startReplay, type ReplayStep } from '../../src/core/logs/replay';
import { replayQuery } from '../../src/core/logs/queries';
import { healingReview } from '../../src/core/logs/healing';
import { guided, phases, targets, reconcileSegments, type Marker, type TargetAnswer } from '../../src/core/logs/targets';
import { choices, type Choices, type GearPage } from '../../src/core/logs/gear';
import { buildEvidence } from '../../src/core/logs/evidence';
import { readCastPage } from '../../src/core/logs/presses';
import { investigate } from '../../src/core/logs/windfury';
import { buildFacts, MalformedAnswerError } from '../../src/core/logs/facts';
import { parsePlayerDetails, type Actor, type PlayerInfo } from '../../src/core/logs/players';
import {
  BOSS_CASTS,
  targetTables,
  GEAR_SUMMARY,
  GEAR_RANKINGS,
  PLAYER_DETAILS,
  RANKINGS,
  REPORT,
  REPORT_LIST,
  SHEET_DAMAGE,
  SHEET_HEALING,
  groupSheets,
  pressEvents,
  rankingMetric,
  reportActors,
  reportZones,
} from '../../src/core/logs/queries';
import { FOREVER_RAID_ZONES } from '../../src/core/logs/zones';
import { RAID_BOSS, RAID_REF, raidBuffs as buffsQuery, raidHandled as handledQuery, raidTaken as takenQuery } from '../../src/core/logs/queries';
import {
  reduceBossCasts, reduceBuffs, reduceDeaths, reduceDebuffs, reduceHandled, reduceHealth, reduceRanking, reduceRefRows, reduceTaken,
  type Candidate, type PrepRead, type RaidSheet, type RankRow, type TakenRow,
} from '../../src/core/logs/raid';
import type { FactSheet, FightTimes, Metric, Role, Tables } from '../../src/core/logs/types';
import { SUBREQUEST_CAP } from '../../src/core/outbox';

// The one door to Warcraft Logs. Only `LogsObject`'s alarm opens it (worker/logs/object.ts), and every request
// goes through `Wcl.call`, which counts it on the run's meter and reads the hour's points off the answer. The
// token and the secret never leave this file: errors carry a kind and a status, nothing else.

/** What went wrong, in the terms of the plan's failure table. */
export type FailureKind =
  /** A 5xx, a timeout, a network error: try again later. */
  | 'transient'
  /** Refused for points (429, or its GraphQL error): wait for the reset. */
  | 'points'
  /** A 401 twice running, or a refused token request: every job waits. */
  | 'unauthorised'
  /** An answer in the wrong shape, or a report that can't be read: the job is dropped. */
  | 'malformed'
  /** The run has no fetches left (a bug if it happens: jobs are only started with room). */
  | 'out-of-fetches';

export class WclError extends Error {
  constructor(
    readonly kind: FailureKind,
    message: string,
    /** Seconds, from a Retry-After header. */
    readonly retryAfter?: number,
  ) {
    super(message);
    this.name = 'WclError';
  }
}

export interface Rate {
  limitPerHour: number;
  pointsSpentThisHour: number;
  /** Seconds until the hour's points reset. */
  pointsResetIn: number;
}

export interface Token {
  token: string;
  /** Epoch ms. */
  expires: number;
}

/** Where the token is kept between runs. */
export interface TokenStore {
  read(): Token | undefined;
  write(token: Token | undefined): void;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 15_000;
/** How far down the ranking a group looks for readable players: the 20th. */
export const MAX_RANKED = 20;
const REPORT_CODE = /^[A-Za-z0-9]{8,24}$/;

export interface ListedReport {
  code: string;
  title: string;
  start: number;
  end: number;
  zoneId: number;
  zoneName: string;
}
export interface Fight {
  id: number;
  name: string;
  encounterID: number;
  kill: boolean;
  start: number;
  end: number;
  bossPercentage: number | null;
  /** Actor ids of the players in this fight (`friendlyPlayers`). */
  players: number[];
}
export interface NightRead extends ListedReport {
  fights: Fight[];
  /** In the report's own order of players. */
  players: PlayerInfo[];
}
export interface Ranked {
  name: string;
  server: string | undefined;
  code: string;
  fight: number;
  /** ms from the start of that report, and the fight's length. */
  start: number;
  duration: number;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const bad = (what: string) => new WclError('malformed', `unexpected answer: ${what}`);
const asObject = (v: unknown): unknown => {
  if (typeof v !== 'string') return v;
  try {
    return JSON.parse(v);
  } catch {
    throw bad('a table that is not JSON');
  }
};

export class Wcl {
  /** Fetches made so far (the token's included): the free plan allows 50 an invocation, a run keeps to SUBREQUEST_CAP. */
  fetches = 0;
  /** The newest points reading in an answer this run. */
  rate: Rate | undefined;
  /** Whether the latest answer carried GraphQL errors beside its data (a part, or a whole report, that came back null). */
  errored = false;
  /** What those errors said, in one string. */
  errorText = '';

  constructor(
    private readonly env: Env,
    private readonly tokens: TokenStore,
    private readonly now: () => number = Date.now,
  ) {}

  // ---------- the transport ----------

  private async send(url: string, init: RequestInit): Promise<Response> {
    if (this.fetches >= SUBREQUEST_CAP) throw new WclError('out-of-fetches', 'no fetches left in this run');
    this.fetches++;
    try {
      return await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new WclError('transient', 'no answer from Warcraft Logs');
    }
  }

  /** A token with more than a day left: the kept one, or a new one by client credentials. */
  private async bearer(forceNew: boolean): Promise<string> {
    const kept = this.tokens.read();
    if (!forceNew && kept && kept.expires - this.now() > DAY_MS) return kept.token;
    const id = this.env.WCL_CLIENT_ID;
    const secret = this.env.WCL_CLIENT_SECRET;
    if (!id || !secret) throw new WclError('unauthorised', 'no client set up');
    const res = await this.send(`${this.env.WCL_ORIGIN}/oauth/token`, {
      method: 'POST',
      headers: { authorization: `Basic ${btoa(`${id}:${secret}`)}`, 'content-type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials',
    });
    if (res.status === 400 || res.status === 401 || res.status === 403) throw new WclError('unauthorised', `token refused (${res.status})`);
    if (res.status === 429) throw new WclError('points', 'token request limited', retryAfter(res));
    if (!res.ok) throw new WclError(res.status >= 500 || res.status === 408 ? 'transient' : 'malformed', `token request answered ${res.status}`);
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw bad('the token answer');
    }
    const token = isObject(body) ? body.access_token : undefined;
    const lasts = isObject(body) && num(body.expires_in) ? body.expires_in : 0;
    if (typeof token !== 'string' || !token || lasts <= 0) throw bad('the token answer');
    this.tokens.write({ token, expires: this.now() + lasts * 1000 });
    return token;
  }

  /**
   * One GraphQL request. A 401 gets one new token and one more try; a second 401 is `unauthorised`. With `partial`,
   * errors beside some data are tolerated (a private report among several: its part is null).
   */
  private async call(query: string, variables: Record<string, unknown>, partial = false): Promise<Record<string, unknown>> {
    let bearer = await this.bearer(false);
    let res: Response | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      res = await this.send(`${this.env.WCL_ORIGIN}/api/v2/client`, {
        method: 'POST',
        headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
        body: JSON.stringify({ query, variables }),
      });
      if (res.status !== 401) break;
      if (attempt === 1) throw new WclError('unauthorised', 'refused twice');
      this.tokens.write(undefined);
      bearer = await this.bearer(true);
    }
    if (!res) throw new WclError('transient', 'no answer');
    if (res.status === 429) throw new WclError('points', 'out of points (429)', retryAfter(res));
    if (res.status >= 500 || res.status === 408) throw new WclError('transient', `Warcraft Logs answered ${res.status}`);
    if (!res.ok) throw new WclError('malformed', `Warcraft Logs answered ${res.status}`);
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw bad('not JSON');
    }
    if (!isObject(body)) throw bad('not an object');
    const data = isObject(body.data) ? body.data : undefined;
    const rate = data && isObject(data.rateLimitData) ? data.rateLimitData : undefined;
    if (rate && num(rate.limitPerHour) && num(rate.pointsSpentThisHour) && num(rate.pointsResetIn)) {
      this.rate = { limitPerHour: rate.limitPerHour, pointsSpentThisHour: rate.pointsSpentThisHour, pointsResetIn: rate.pointsResetIn };
    }
    const errors = Array.isArray(body.errors) ? (body.errors as unknown[]) : [];
    this.errored = errors.length > 0;
    // Out of points is HTTP 429, or a GraphQL error that says so. Any other error on a call for one thing is an answer
    // in the wrong shape; in a batch, an error beside data is one report that can't be read (its part is null).
    const text = errors.map((e) => (isObject(e) && typeof e.message === 'string' ? e.message : '')).join(' ');
    this.errorText = text;
    if (errors.length && /rate limit|too many requests/i.test(text)) throw new WclError('points', 'out of points (GraphQL)', rate && num(rate.pointsResetIn) ? rate.pointsResetIn : undefined);
    if (errors.length && !(partial && data)) throw bad('the query was refused');
    if (!data) throw bad('no data');
    return data;
  }

  // ---------- what the jobs ask for ----------

  /** The guild's name (for the link preview) and its latest reports. */
  async reportList(guild: number): Promise<{ name: string | undefined; reports: ListedReport[] }> {
    const data = await this.call(REPORT_LIST, { guild });
    const rows = pick(data, 'reportData', 'reports', 'data');
    if (!Array.isArray(rows)) throw bad('the report list');
    const name = pick(data, 'guildData', 'guild', 'name');
    return { name: typeof name === 'string' && name ? name : undefined, reports: rows.map(listed).filter((r): r is ListedReport => !!r) };
  }

  /** An unreadable report has no result. An empty array means no Forever bosses. */
  async raidZones(codes: string[]): Promise<Map<string, number[]>> {
    const results = new Map<string, number[]>();
    if (!codes.length) return results;
    const vars = Object.fromEntries(codes.map((code, i) => [`c${i}`, code]));
    // A rejected optional query must not take down ordinary single-zone nights.
    // Leave missing scans uncached so the next list refresh can retry them.
    let data: Record<string, unknown>;
    try {
      data = await this.call(reportZones(codes.length), vars, true);
    } catch (error) {
      if (error instanceof WclError && error.kind === 'malformed') return results;
      throw error;
    }
    const byBoss = new Map<number, number>();
    for (const id of FOREVER_RAID_ZONES) {
      const bosses = pick(data, 'worldData', 'z' + id, 'encounters');
      if (!Array.isArray(bosses) || !bosses.length) return results;
      for (const boss of bosses) if (isObject(boss) && num(boss.id)) byBoss.set(boss.id, id);
    }
    codes.forEach((code, i) => {
      const fights = pick(data, 'reportData', 'r' + i, 'fights');
      if (!Array.isArray(fights)) return;
      const zones = new Set<number>();
      for (const fight of fights) {
        const id = isObject(fight) && num(fight.encounterID) && byBoss.get(fight.encounterID);
        if (id) zones.add(id);
      }
      results.set(code, [...zones]);
    });
    return results;
  }

  /** A report's fights and its players with their specs: two requests (the players need the fights' ids). */
  async report(code: string): Promise<NightRead> {
    const head = pick(await this.call(REPORT, { code }), 'reportData', 'report');
    const base = listed(head);
    if (!isObject(head) || !base || !Array.isArray(head.fights)) throw bad('the report');
    const fights = head.fights.map(fight).filter((f): f is Fight => !!f);
    const actors = pick(head, 'masterData', 'actors');
    if (!Array.isArray(actors)) throw bad('the players');
    let players: PlayerInfo[] = [];
    if (fights.length) {
      const details = pick(await this.call(PLAYER_DETAILS, { code, fights: fights.map((f) => f.id) }), 'reportData', 'report', 'playerDetails');
      const inner = pick(asObject(details), 'data', 'playerDetails');
      if (!isObject(inner)) throw bad('the player details');
      players = inOrder(parsePlayerDetails(inner), actors);
    }
    return { ...base, fights, players };
  }

  async lineup(code: string, fight: number): Promise<PlayerInfo[]> {
    const details = pick(await this.call(PLAYER_DETAILS, { code, fights: [fight] }), 'reportData', 'report', 'playerDetails');
    const inner = pick(asObject(details), 'data', 'playerDetails');
    if (!isObject(inner)) throw bad('the fight roster');
    return parsePlayerDetails(inner, true);
  }

  /** One player's fact sheet on one fight. Throws `malformed` when the tables are not the expected shape or hold nothing. */
  async sheet(code: string, fightId: number, actor: number, times: FightTimes, role: Role, encounter: number, players: { id: number; name: string; class: string }[]): Promise<FactSheet> {
    const data = await this.call(role === 'healer' ? SHEET_HEALING : SHEET_DAMAGE, { code, fights: [fightId], actor, before: Math.max(0, times.start - 300000), pull: times.start }, true);
    const sheet = factsFrom(pick(data, 'reportData', 'report'), times, role);
    if (!sheet) throw bad('no rows for that player');
    const report = pick(data, 'reportData', 'report');
    sheet.windfury = role === 'healer' ? null : investigate(sheet, times, actor, pick(report, 'wind'), pick(report, 'melee'), players, pick(report, 'pre'));
    sheet.evidence = buildEvidence(sheet, times, actor, players, isObject(report) ? report : {});
    if (role === 'healer' && isObject(report)) sheet.evidence.healing = healingReview(report, times, actor, players, encounter, sheet.evidence);
    return sheet;
  }

  private async bossMarkers(code: string, fight: Fight): Promise<Marker[]> {
    if (!guided(fight.encounterID)) return [];
    const result = await this.call(BOSS_CASTS, { code, fight: fight.id }, true);
    const report = pick(result, 'reportData', 'report');
    const actors = pick(report, 'masterData', 'actors');
    const events = pick(report, 'events');
    if (!Array.isArray(actors) || !isObject(events) || events.nextPageTimestamp !== null || !Array.isArray(events.data)) return [];
    const boss = actors.filter((a) => a?.name === fight.name);
    if (boss.length !== 1 || !Number.isInteger(boss[0].id)) return [];
    return events.data
      .filter((e) => e?.type === 'cast' && e.sourceID === boss[0].id && num(e.timestamp))
      .map((e) => ({
        time: e.timestamp - fight.start,
        spell: e.abilityGameID,
        health:
          e.resourceActor === 1 && num(e.hitPoints) && num(e.maxHitPoints) && e.maxHitPoints > 0
            ? (100 * e.hitPoints) / e.maxHitPoints
            : null,
      }));
  }

  async targetReport(code: string, fight: Fight, actor: number): Promise<TargetAnswer> {
    const length = fight.end - fight.start;
    const { guide, parts } = phases(fight.encounterID, length, await this.bossMarkers(code, fight));
    const spans = [{ name: 'Whole fight', start: 0, end: length }, ...parts];
    const variables: Record<string, unknown> = { code, fight: fight.id, actor };
    spans.forEach((s, i) => {
      variables['start' + i] = fight.start + s.start;
      variables['end' + i] = fight.start + s.end;
    });
    const report = pick(await this.call(targetTables(spans.length), variables, true), 'reportData', 'report');
    const entries = (key: string) => pick(asObject(pick(report, key)), 'data', 'entries');
    const sections = spans.flatMap((s, i) => {
      const rows = targets(entries('player' + i), entries('raid' + i));
      if (!rows && i === 0) throw bad('damage by target');
      return rows ? [{ ...s, rows }] : [];
    });
    return sections.length === spans.length && reconcileSegments(sections)
      ? { status: 'ready', sections, guide }
      : { status: 'ready', sections: sections.slice(0, 1), guide: null };
  }

  async gearPage(encounter: number, cls: string, spec: string, role: Role, page: number): Promise<GearPage> {
    const data = await this.call(GEAR_RANKINGS, { encounter, class: cls, spec, metric: rankingMetric(role), page });
    const result = asObject(pick(data, 'worldData', 'encounter', 'characterRankings'));
    if (!isObject(result) || result.page !== page || !Array.isArray(result.rankings)) throw bad('ranked gear');
    const rows = result.rankings.slice(0, 100);
    return {
      total: rows.length,
      more: result.hasMorePages === true,
      ranked: rows.flatMap((r) => {
        const gear = isObject(r) && r.class === cls && r.spec === spec ? choices(r.gear) : null;
        return gear ? [gear] : [];
      }),
    };
  }

  async gearSummary(code: string, fight: number) {
    const data = await this.call(GEAR_SUMMARY, { code, fight });
    const groups = pick(asObject(pick(data, 'reportData', 'report', 'table')), 'data', 'playerDetails');
    if (!isObject(groups)) throw bad('fight gear');
    const result: Record<number, Choices> = {};
    for (const rows of Object.values(groups))
      if (Array.isArray(rows))
        for (const p of rows) {
          const gear = choices(p?.combatantInfo?.gear, true);
          if (gear && Number.isInteger(p.id)) result[p.id] = gear;
        }
    return result;
  }

  /** The first page of rankings for a boss, class and spec: at most the first MAX_RANKED readable entries. */
  async rankings(encounter: number, cls: string, spec: string, role: Role): Promise<Ranked[]> {
    const data = await this.call(RANKINGS, { encounter, class: cls, spec, metric: rankingMetric(role) });
    const inner = asObject(pick(data, 'worldData', 'encounter', 'characterRankings'));
    const rows = isObject(inner) ? inner.rankings : undefined;
    if (!Array.isArray(rows)) throw bad('the rankings');
    const out: Ranked[] = [];
    for (const r of rows) {
      if (!isObject(r) || r.class !== cls || r.spec !== spec || !isObject(r.report) || typeof r.name !== 'string') continue;
      const { code, fightID, startTime } = r.report;
      if (typeof code !== 'string' || !REPORT_CODE.test(code) || !num(fightID) || !num(startTime) || !num(r.startTime) || !num(r.duration)) continue;
      const server = isObject(r.server) && typeof r.server.name === 'string' ? r.server.name : undefined;
      out.push({ name: r.name, server, code, fight: fightID, start: r.startTime - startTime, duration: r.duration });
      if (out.length === MAX_RANKED) break;
    }
    return out;
  }

  /** The players of several reports (ten at most), by report code. A report that can't be read has no entry. */
  async actors(codes: readonly string[]): Promise<Map<string, Actor[]>> {
    const vars = Object.fromEntries(codes.map((c, i) => [`c${i}`, c]));
    const data = await this.call(reportActors(codes.length), vars, true);
    const out = new Map<string, Actor[]>();
    codes.forEach((code, i) => {
      const list = pick(data, 'reportData', `r${i}`, 'masterData', 'actors');
      if (!Array.isArray(list)) return;
      out.set(code, list.filter(isActor));
    });
    return out;
  }

  /** Several ranked players' sheets in one request; an entry is undefined for a player who can't be read. */
  async sheets(wanted: readonly { code: string; fight: number; actor: number; times: FightTimes }[], role: Role): Promise<(FactSheet | undefined)[]> {
    const vars: Record<string, unknown> = {};
    wanted.forEach((w, i) => Object.assign(vars, { [`c${i}`]: w.code, [`f${i}`]: w.fight, [`a${i}`]: w.actor }));
    const data = await this.call(groupSheets(wanted.length, role === 'healer' ? 'Healing' : 'DamageDone'), vars, true);
    return wanted.map((w, i) => {
      try {
        return factsFrom(pick(data, 'reportData', `s${i}`), w.times, role);
      } catch {
        return undefined; // this one can't be read: the group takes the next ranked player
      }
    });
  }

  // ---------- press order (slice 1) ----------

  /** Several ranked players' cast events, one request: each with its fight's own start and end, or undefined for a
   *  player whose page is not the whole fight, whose report can't be read, or whose answer is the wrong shape. */
  async castPages(wanted: readonly { code: string; fight: number; actor: number }[]): Promise<(ReturnType<typeof readCastPage>)[]> {
    const vars: Record<string, unknown> = {};
    wanted.forEach((w, i) => Object.assign(vars, { [`c${i}`]: w.code, [`f${i}`]: w.fight, [`a${i}`]: w.actor }));
    const data = await this.call(pressEvents(wanted.length), vars, true);
    return wanted.map((_, i) => {
      const part = pick(data, 'reportData', `p${i}`);
      return readCastPage(pick(part, 'fights'), pick(part, 'events'));
    });
  }
  // ---------- the raid's view: each method is one step of a job, one request, reduced before it returns ----------

  /** Our own report out of an answer asked for with `partial`. A report that came back null is not an empty part: it is a fault,
   *  a transient one when the answer carried errors (tried again), else a malformed one. */
  private ownReport(data: Record<string, unknown>): Record<string, unknown> {
    const report = pick(data, 'reportData', 'report');
    if (isObject(report)) return report;
    // A report that has become private, archived or deleted comes back null with an error that says so: that report will not
    // come back, so the job is dropped. Any other errored null is tried again.
    if (this.errored && !/private|archived|does not exist|doesn['’]t exist|not exist|permission/i.test(this.errorText)) throw new WclError('transient', 'the report came back empty with errors');
    throw bad('the report');
  }

  /** Step 1: what damaged the raid, by ability, and who died. */
  async raidTaken(code: string, fight: Fight, lineup: { id: number; name: string }[]): Promise<Pick<RaidSheet, 'taken' | 'totalTaken' | 'deaths'>> {
    const report = this.ownReport(await this.call(takenQuery(true), { code, fights: [fight.id] }, true));
    const taken = reduceTaken(pick(report, 'taken'));
    if (!taken) throw bad('the damage taken table');
    const deaths = reduceDeaths(pick(report, 'deaths'), fight.start, lineup);
    return { taken: taken.rows, totalTaken: taken.total, ...(deaths ? { deaths } : {}) };
  }

  /** Step 2: dispels, interrupts, the debuffs on the enemies and Warcraft Logs' reading of this fight. A part that isn't the
   *  expected shape is left out of the answer. */
  async raidHandled(code: string, fight: Fight): Promise<Pick<RaidSheet, 'handled' | 'debuffs' | 'ranking'>> {
    const report = this.ownReport(await this.call(handledQuery(true), { code, fights: [fight.id] }, true));
    const dispels = reduceHandled(pick(report, 'disp'), 'dispel');
    const interrupts = reduceHandled(pick(report, 'ints'), 'interrupt');
    const debuffs = reduceDebuffs(pick(report, 'debuffs'), (fight.end - fight.start) / 1000);
    const ranking = reduceRanking(pick(report, 'rankings'), fight.id);
    return {
      ...(dispels && interrupts ? { handled: [...dispels, ...interrupts] } : {}),
      ...(debuffs ? { debuffs } : {}),
      ...(ranking !== undefined ? { ranking } : {}),
    };
  }

  async replayPage(code: string, fight: Fight, previous?: ReplayStep): Promise<ReplayStep> {
    const from = previous?.from ?? fight.start;
    const report = this.ownReport(await this.call(replayQuery(!!previous), {
      code, fights: [fight.id], ...(previous ? { from, end: fight.end } : {}), first: !previous, well: !previous && fight.name === 'Well of Sorrow',
    }));
    const page = report.events;
    if (!isObject(page) || !Array.isArray(page.data)) throw bad('missing replay events');
    const replay = previous?.replay ?? startReplay(report, fight);
    addSamples(replay, page.data, fight);
    if (!previous) {
      for (const key of ['deaths', 'revives'] as const) {
        const life = report[key];
        if (!isObject(life) || !Array.isArray(life.data) || life.nextPageTimestamp !== null) {
          replay.incomplete = true;
        } else addSamples(replay, life.data, fight);
      }
      for (const track of replay.tracks) track.life.sort((a, b) => a[0] - b[0]);
      // Incoming hits are extra position observations. Cast pages cover the whole fight.
      const hits = report.incoming;
      if (isObject(hits) && Array.isArray(hits.data)) addSamples(replay, hits.data, fight);
    }
    if (!previous && isObject(report.casts) && Array.isArray(report.casts.data)) {
      addSamples(replay, report.casts.data, fight, true);
    }
    compact(replay);
    const next = page.nextPageTimestamp;
    const pages = (previous?.pages ?? 0) + 1;
    if (next !== null && (!num(next) || next <= from || next > fight.end || pages >= 20)) replay.incomplete = true;
    return { replay, pages, from: num(next) && !replay.incomplete ? next : 0 };
  }

  /** Step 3: the boss's health and casts. One page of events: a longer fight says so and draws no lanes. */
  async raidBoss(code: string, fight: Fight): Promise<Pick<RaidSheet, 'health' | 'extraBosses' | 'casts' | 'castsWhy'>> {
    const report = this.ownReport(await this.call(RAID_BOSS, { code, fights: [fight.id] }, true));
    const health = reduceHealth(pick(report, 'hp'), fight.start, (fight.end - fight.start) / 1000);
    const casts = reduceBossCasts(pick(report, 'casts'), pick(report, 'enemies'), fight.start);
    return {
      ...(health ? { health: health.health, ...(health.bosses > 1 ? { extraBosses: health.bosses - 1 } : {}) } : {}),
      ...('casts' in casts ? { casts: casts.casts } : casts.why === 'incomplete' ? { castsWhy: 'incomplete' as const } : {}),
    };
  }

  /** Step 4: a few players' buffs at the pull (three at most to a request). A player whose table can't be read is left out. */
  async raidBuffs(code: string, fight: Fight, who: readonly { actor: number; name: string }[]): Promise<PrepRead[]> {
    const vars: Record<string, unknown> = { code, fights: [fight.id] };
    who.forEach((p, i) => (vars[`a${i}`] = p.actor));
    const report = this.ownReport(await this.call(buffsQuery(who.length), vars, true));
    return who.flatMap((p, i) => {
      const up = reduceBuffs(pick(report, `b${i}`), fight.start, fight.end);
      return up ? [{ actor: p.actor, name: p.name, ...up }] : [];
    });
  }

  /** The 50 fastest kills of a boss (first page): each in brief, and the first few whose reports could be read in detail. */
  async fightRankings(encounter: number): Promise<{ rows: RankRow[]; candidates: Candidate[] }> {
    const data = await this.call(RAID_REF, { encounter });
    const read = reduceRefRows(pick(data, 'worldData', 'encounter', 'fightRankings'));
    if (!read) throw bad('the fastest kills');
    return read;
  }

  /** A reference kill's damage taken, asked with `partial` so a private or deleted report is `undefined`, not a failure. */
  async refTaken(c: Candidate): Promise<{ rows: TakenRow[]; total: number } | undefined> {
    const report = pick(await this.call(takenQuery(false), { code: c.code, fights: [c.fight] }, true), 'reportData', 'report');
    return report === null || report === undefined ? undefined : reduceTaken(pick(report, 'taken'));
  }

  /** The rest of a reference kill: dispels, interrupts and debuffs on the enemies. */
  async refHandled(c: Candidate): Promise<Pick<RaidSheet, 'handled' | 'debuffs'> | undefined> {
    const report = pick(await this.call(handledQuery(false), { code: c.code, fights: [c.fight] }, true), 'reportData', 'report');
    if (report === null || report === undefined) return undefined;
    const dispels = reduceHandled(pick(report, 'disp'), 'dispel');
    const interrupts = reduceHandled(pick(report, 'ints'), 'interrupt');
    const debuffs = reduceDebuffs(pick(report, 'debuffs'), c.seconds);
    return dispels && interrupts && debuffs ? { handled: [...dispels, ...interrupts], debuffs } : undefined;
  }
}

function retryAfter(res: Response): number | undefined {
  const n = Number(res.headers.get('retry-after'));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function pick(from: unknown, ...path: string[]): unknown {
  let v = from;
  for (const key of path) {
    if (!isObject(v)) return undefined;
    v = v[key];
  }
  return v;
}

function listed(r: unknown): ListedReport | undefined {
  if (!isObject(r) || typeof r.code !== 'string' || !REPORT_CODE.test(r.code) || !num(r.startTime) || !num(r.endTime)) return undefined;
  const zone = isObject(r.zone) ? r.zone : {};
  return {
    code: r.code,
    title: typeof r.title === 'string' ? r.title : '',
    start: r.startTime,
    end: r.endTime,
    zoneId: num(zone.id) ? zone.id : 0,
    zoneName: typeof zone.name === 'string' ? zone.name : '',
  };
}

function fight(f: unknown): Fight | undefined {
  if (!isObject(f) || !num(f.id) || !num(f.startTime) || !num(f.endTime)) return undefined;
  return {
    id: f.id,
    name: typeof f.name === 'string' ? f.name : '',
    encounterID: num(f.encounterID) ? f.encounterID : 0,
    kill: f.kill === true,
    start: f.startTime,
    end: f.endTime,
    bossPercentage: num(f.bossPercentage) ? f.bossPercentage : null,
    players: Array.isArray(f.friendlyPlayers) ? f.friendlyPlayers.filter(num) : [],
  };
}

const isActor = (a: unknown): a is Actor =>
  isObject(a) && num(a.id) && typeof a.name === 'string' && typeof a.subType === 'string';

/** The report's own order of players (its actors list), each with the spec and role the details gave; players only
 *  the details know come last, in their order. */
function inOrder(details: PlayerInfo[], actors: unknown[]): PlayerInfo[] {
  const byId = new Map<number, PlayerInfo>();
  for (const p of details) if (!byId.has(p.id)) byId.set(p.id, p);
  const out: PlayerInfo[] = [];
  for (const a of actors) {
    if (!isActor(a)) continue;
    const p = byId.get(a.id);
    if (p) {
      out.push(p);
      byId.delete(a.id);
    }
  }
  return [...out, ...byId.values()];
}

/** The fact sheet from a report's three table fields; undefined when the player has no rows at all (or no report). */
function factsFrom(report: unknown, times: FightTimes, role: Role): FactSheet | undefined {
  if (!isObject(report)) return undefined;
  const casts = pick(report, 'casts', 'data', 'entries');
  const output = pick(report, 'output', 'data', 'entries');
  const auras = pick(report, 'buffs', 'data', 'auras');
  if (!Array.isArray(casts) || !Array.isArray(output) || !Array.isArray(auras)) throw bad('the tables');
  if (!casts.length && !output.length && !auras.length) return undefined;
  const tables = { casts: { entries: casts }, output: { entries: output }, buffs: { auras } } as unknown as Tables;
  const metric: Metric = role === 'healer' ? 'healing' : 'damage';
  try {
    return buildFacts(tables, times, role, metric);
  } catch (e) {
    // MalformedAnswerError from slice 1, or a row that isn't an object: the answer is in the wrong shape.
    throw bad(e instanceof MalformedAnswerError ? e.message : 'a table row');
  }
}
