// The raid's view of one fight: what the boss did and what it cost the group, who died to what, what the group
// brought, and how the kill stands beside other guilds'. Pure: no React, DOM or Worker APIs.
// The plan is docs/logs-deeper.md ("The raid's view"). Warcraft Logs' tables are reduced here, step by step, to
// derived values (a `RaidSheet`); the sheet is read beside a reference into the `RaidView` the page shows.
// No per-player output figure belongs anywhere in this file.

import { consumableMeta, isRaidDebuff } from './catalog.ts';
import { noteFor, type EncounterNotes } from './encounters.ts';
import { momentOf, momentText, type Moment } from './ending.ts';
import { plainName } from './names.ts';

export type MechanicKind = 'avoidable' | 'unavoidable' | 'tank' | 'interrupt' | 'dispel' | 'adds' | 'position' | 'swap' | 'enrage';

/** One hand-kept line of `encounters.json`: what a guide says an ability asks of the raid. */
export interface MechanicNote {
  ability: string;
  ids?: number[];
  kind: MechanicKind;
  response: string;
}

export interface Death {
  /** ms from the pull. */
  at: number;
  /** Actor id in this report, for a link to the player's comparison, and the name as the report has it. */
  actor: number;
  name: string;
  /** The killing blow's ability, null when the log names none. */
  by: string | null;
  kind?: MechanicKind;
  /** The largest hits in the five seconds before, largest first, at most three. */
  hits: { ability: string; amount: number }[];
  /** Set on a view: a second entry for a player who had just died, with no cause (a priest's Spirit of Redemption ending). */
  echo?: true;
}

export interface MechanicRow {
  ability: string;
  note?: MechanicNote;
  /** The raid's damage a minute from it and how many players it hit (never who, never one player's share). */
  perMinute: number;
  playersHit: number;
  /** Its share of everything the raid took, 0 to 1. */
  share: number;
  /** The reference kills' median damage a minute, and how many of them took any; null with no reference. */
  reference: { perMinute: number; had: number; of: number } | null;
  finding: boolean;
}

export interface Standing {
  /** Kills only. Warcraft Logs' own percentile over every logged kill, when the report's rankings carry it. */
  speed: { percent: number; of: number } | null;
  /** The 50 fastest kills: their fastest, median and slowest length in seconds, and medians of the rest. */
  fastest: { count: number; seconds: [min: number, median: number, max: number]; deaths: number; tanks: number; healers: number } | null;
  /** `damageTaken` is the report rankings' figure excluding tanks, shown and not compared. `deaths` is null when no table gave it. */
  ours: { seconds: number; deaths: number | null; damageTaken: number | null; tanks: number; healers: number };
}

export interface Pull {
  fight: number;
  kill: boolean;
  seconds: number;
  /** The boss's health at the end, 0 for a kill, null when the report gives none. */
  bossPercent: number | null;
}

export interface Prep {
  slot: 'flask' | 'elixir' | 'food';
  had: number;
  of: number;
  /** Who did not, in the report's own order (never by any figure). */
  without: { actor: number; name: string }[];
}

/** What `/api/logs/<guild>/<key>/<report>/<fight>` answers once the fight is read. */
export interface RaidView {
  night: { code: string; start: number };
  fight: { id: number; name: string; encounter: number; kill: boolean; seconds: number; bossPercent: number | null };
  standing: Standing;
  pulls: Pull[];
  /** Boss health as [ms from the pull, percent], one sample a percent at most. */
  health: [ms: number, percent: number][];
  /** The boss's casts drawn on the chart: an ability and its times in ms from the pull. */
  bossCasts: { ability: string; note?: MechanicNote; times: number[] }[];
  mechanics: MechanicRow[];
  deaths: Death[];
  /** The ten seconds that held the most deaths, when they held enough of the raid to say so (ending.ts). */
  moment: Moment | null;
  /** Dispels and interrupts by ability: how many here, and the reference kills' median a minute. */
  handled: { type: 'dispel' | 'interrupt'; ability: string; note?: MechanicNote; count: number; /** A minute, here. */ perMinute: number; reference: number | null }[];
  prep: Prep[];
  /** Debuffs on the boss the simulator's raid list names: uptime here (0 to 1) and the reference kills' median. */
  debuffs: { name: string; uptime: number; reference: number | null; /** How many of the reference kills had it up at all. */ others: number }[];
  /** The guides the notes came from, empty when this boss has none yet. */
  sources: { label: string; url: string }[];
  /** Parts that could not be read, in words; a part named here is absent above, never zero. */
  unavailable: string[];
  /** The reference kills read in detail, for links. */
  reference: { guild: string; report: string; fight: number; seconds: number }[];
  words: { headline: string; standing: string[]; findings: string[]; bundle: string };
}

// ---------- what is kept ----------

/** Raid sheets and references carry this, so their shape can change without touching `FACTS_VERSION`. */
export const RAID_VERSION = 2;

/** The kills a boss's reference is read from in detail, and how many it is kept as a week for. */
export const REFERENCE_KILLS = 3;
/** How far down the 50 fastest kills the reference looks for ones whose reports can be read. */
export const REFERENCE_CANDIDATES = 10;

/** A boss ability's damage to the raid. `source` says who the log gives as the cause: an enemy, or a player (a rune,
 *  a sapper charge, a debuff the log attributes to whoever carries it). */
export interface TakenRow {
  ability: string;
  id: number;
  total: number;
  /** Hits and ticks. */
  hits: number;
  /** Players it hit. */
  players: number;
  source: 'enemy' | 'player';
}
export interface HandledRow {
  type: 'dispel' | 'interrupt';
  ability: string;
  count: number;
}
export interface DebuffUptime {
  name: string;
  /** 0 to 1, of the fight. */
  uptime: number;
}
/** One player's preparation at the pull: whether a flask, an elixir and food were up over the first second. */
export interface PrepRead {
  actor: number;
  name: string;
  flask: boolean;
  elixir: boolean;
  food: boolean;
}
/** What Warcraft Logs' rankings say of this kill; null when there is nothing for it (a wipe, or not in yet). */
export interface Ranking {
  speed: { percent: number; of: number } | null;
  deaths: number | null;
  damageTaken: number | null;
  tanks: number | null;
  healers: number | null;
}
export interface BossCast {
  ability: string;
  times: number[];
}

/** Everything derived from one fight. A field that is absent was not read: it is never filled with a zero. */
export interface RaidSheet {
  version: number;
  seconds: number;
  kill: boolean;
  bossPercent: number | null;
  /** The fight's lineup by role. */
  roles: { tanks: number; healers: number; dps: number };
  taken?: TakenRow[];
  /** All damage the raid took, from every row (including rows left out of the mechanics). */
  totalTaken?: number;
  deaths?: Death[];
  handled?: HandledRow[];
  debuffs?: DebuffUptime[];
  ranking?: Ranking | null;
  health?: [number, number][];
  /** Boss health lines beyond the first, when the fight has more than one `Boss` series. */
  extraBosses?: number;
  casts?: BossCast[];
  /** Why the casts are absent when the answer was read but not complete. */
  castsWhy?: 'incomplete';
  prep?: PrepRead[];
  /** How many players' buffs were asked for. */
  prepAsked?: number;
}

/** Whether every part a raid view reads was read. A sheet that lacks one is kept an hour and read again, not kept for good. */
export function sheetComplete(s: RaidSheet): boolean {
  return !!s.taken && !!s.deaths && !!s.handled && !!s.debuffs && s.ranking !== undefined && !!s.health && (!!s.casts || !!s.castsWhy) && !!s.prep?.length && s.prep.length >= (s.prepAsked ?? 0);
}

/** One of the other guilds' kills read in detail. */
export interface RefKill {
  guild: string;
  report: string;
  fight: number;
  seconds: number;
  taken: TakenRow[];
  totalTaken: number;
  handled: HandledRow[];
  debuffs: DebuffUptime[];
}
/** The other guilds' kills of one boss: the 50 fastest in brief, and the first readable few in detail. */
export interface RaidReference {
  version: number;
  rows: RankRow[];
  kills: RefKill[];
}
export interface RankRow {
  seconds: number;
  deaths: number;
  tanks: number;
  healers: number;
}
/** A fast kill whose report may be read in detail; `start` is ms from the report's start. */
export interface Candidate {
  guild: string;
  code: string;
  fight: number;
  start: number;
  seconds: number;
}

/** A raid job half-read: the sheet so far, who is still to be asked about, and how far down them it is. */
export interface RaidProgress {
  step: 1 | 2 | 3 | 4;
  sheet: RaidSheet;
  asked: { actor: number; name: string }[];
  done: number;
}
/** A reference half-read: the 50 in brief, the candidates, the one being read and the kills read so far. */
export interface RefProgress {
  version: number;
  rows: RankRow[];
  candidates: Candidate[];
  cursor: number;
  stage: 0 | 1;
  /** The candidate's damage taken, once read, while its other tables are. */
  part?: { taken: TakenRow[]; totalTaken: number };
  kills: RefKill[];
}

// ---------- reading Warcraft Logs' answers ----------

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const str = (v: unknown): v is string => typeof v === 'string';
const REPORT_CODE = /^[A-Za-z0-9]{8,24}$/;

/** A table or event answer is JSON, sometimes handed over as text. */
function json(v: unknown): unknown {
  if (!str(v)) return v;
  try {
    return JSON.parse(v);
  } catch {
    return undefined;
  }
}
function at(from: unknown, ...path: string[]): unknown {
  let v = json(from);
  for (const key of path) {
    if (!isObj(v)) return undefined;
    v = json(v[key]);
  }
  return v;
}
const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** The median, the mean of the two middle values for an even count; NaN with none. */
export function median(values: readonly number[]): number {
  const v = [...values].sort((a, b) => a - b);
  if (!v.length) return NaN;
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2;
}

const ENEMY = new Set(['Boss', 'NPC']);
const NOT_A_PLAYER = new Set(['Boss', 'NPC', 'Pet']);

/** Who the log gives as the cause of a damage row: its actor's type, else its sources' types, where an enemy among them makes it
 *  an enemy's (a debuff an enemy put on players is split among the players it hit). */
function sourceOf(e: Obj): TakenRow['source'] | undefined {
  if (str(e.actorType) && e.actorType) return ENEMY.has(e.actorType) ? 'enemy' : 'player';
  const types = Array.isArray(e.sources) ? e.sources.map((s) => (isObj(s) ? s.type : undefined)).filter(str) : [];
  if (types.some((t) => ENEMY.has(t))) return 'enemy';
  return types.length ? 'player' : undefined;
}

/** `table(dataType: DamageTaken, viewBy: Ability)`: one row a damaging ability, rows of one name merged (players hit are the
 *  union of their targets), largest first. Undefined when it is not that shape. */
export function reduceTaken(table: unknown): { rows: TakenRow[]; total: number } | undefined {
  const entries = at(table, 'data', 'entries');
  if (!Array.isArray(entries)) return undefined;
  const merged = new Map<string, TakenRow & { hit: Set<string> }>();
  let total = 0;
  for (const e of entries) {
    if (!isObj(e) || !str(e.name) || !num(e.total) || e.total < 0) return undefined;
    total += e.total;
    const source = sourceOf(e);
    if (e.total === 0 || !source) continue;
    const hits = (num(e.hitCount) ? e.hitCount : 0) + (num(e.tickCount) ? e.tickCount : 0);
    const names = (Array.isArray(e.targets) ? e.targets : []).filter((t): t is Obj => isObj(t) && str(t.name) && !(str(t.type) && NOT_A_PLAYER.has(t.type))).map((t) => t.name as string);
    const ability = plainName(e.name); // ranks of one ability are one row, so its players are counted once
    const row = merged.get(ability);
    if (row) {
      if (e.total > row.total) row.id = num(e.guid) ? e.guid : row.id;
      row.total += e.total;
      row.hits += hits;
      names.forEach((n) => row.hit.add(n));
      if (source === 'enemy') row.source = 'enemy';
    } else merged.set(ability, { ability, id: num(e.guid) ? e.guid : 0, total: e.total, hits, players: 0, source, hit: new Set(names) });
  }
  const rows = [...merged.values()]
    .map(({ hit, ...r }) => ({ ...r, players: hit.size }))
    .sort((a, b) => b.total - a.total || byName(a.ability, b.ability))
    .slice(0, 30);
  return { rows, total };
}

/** Rows of one ability added together, its ranks too (and a sheet kept before names were merged may have two of one name). */
function mergeTaken(rows: readonly TakenRow[]): TakenRow[] {
  const by = new Map<string, TakenRow>();
  for (const r of rows) {
    const ability = plainName(r.ability);
    const row = by.get(ability);
    if (!row) by.set(ability, { ...r, ability });
    else {
      if (r.total > row.total) row.id = r.id;
      row.total += r.total;
      row.hits += r.hits;
      row.players = Math.max(row.players, r.players);
      if (r.source === 'enemy') row.source = 'enemy';
    }
  }
  return [...by.values()];
}

/** `table(dataType: Deaths)`: each death of someone in the lineup, by time. Times are on the report's clock; `start` is the fight's. */
export function reduceDeaths(table: unknown, start: number, lineup: readonly { id: number; name: string }[]): Death[] | undefined {
  const entries = at(table, 'data', 'entries');
  if (!Array.isArray(entries)) return undefined;
  const names = new Map(lineup.map((p) => [p.id, p.name]));
  const out: Death[] = [];
  for (const e of entries) {
    if (!isObj(e) || !num(e.timestamp) || !num(e.id) || !str(e.name)) return undefined;
    if (names.size && !names.has(e.id)) continue; // a pet, or someone not in this fight
    const hits = (Array.isArray(e.events) ? e.events : [])
      .filter((x): x is Obj => isObj(x) && x.type === 'damage' && num(x.timestamp) && num(x.amount) && isObj(x.ability) && str(x.ability.name))
      .filter((x) => (x.timestamp as number) <= (e.timestamp as number) && (x.timestamp as number) >= (e.timestamp as number) - 5000)
      .map((x) => ({ ability: (x.ability as Obj).name as string, amount: x.amount as number }))
      .sort((a, b) => b.amount - a.amount || byName(a.ability, b.ability))
      .slice(0, 3);
    const by = isObj(e.killingBlow) && str(e.killingBlow.name) && e.killingBlow.name ? e.killingBlow.name : null;
    out.push({ at: Math.max(0, e.timestamp - start), actor: e.id, name: names.get(e.id) ?? e.name, by, hits });
  }
  return out.sort((a, b) => a.at - b.at || a.actor - b.actor);
}

/** `table(dataType: Dispels)` or `Interrupts`: counts by what was dispelled or interrupted. The rows sit in a group, and each
 *  carries who did it, so its count is those players' counts added up. */
export function reduceHandled(table: unknown, type: HandledRow['type']): HandledRow[] | undefined {
  const groups = at(table, 'data', 'entries');
  if (!Array.isArray(groups)) return undefined;
  const counts = new Map<string, number>();
  const rowOf = (x: unknown) => {
    if (!isObj(x) || !str(x.name)) return;
    const count = Array.isArray(x.details)
      ? x.details.reduce((n: number, d) => n + (isObj(d) && num(d.total) ? d.total : 0), 0)
      : num(x.spellsInterrupted)
        ? x.spellsInterrupted
        : 0;
    if (count > 0) counts.set(x.name, (counts.get(x.name) ?? 0) + count);
  };
  for (const g of groups) {
    if (!isObj(g)) return undefined;
    if (Array.isArray(g.entries)) g.entries.forEach(rowOf);
    else rowOf(g);
  }
  return [...counts].map(([ability, count]) => ({ type, ability, count })).sort((a, b) => b.count - a.count || byName(a.ability, b.ability));
}

/** `table(dataType: Debuffs, hostilityType: Enemies)`: uptime of each debuff on the simulator's raid list, on the boss and its adds
 *  together, over the whole fight. Bands of one name (two ranks, two enemies) are joined so a moment counts once. */
export function reduceDebuffs(table: unknown, seconds: number): DebuffUptime[] | undefined {
  const auras = at(table, 'data', 'auras');
  if (!Array.isArray(auras) || !(seconds > 0)) return undefined;
  const spans = new Map<string, [number, number][]>();
  const fallback = new Map<string, number>();
  for (const a of auras) {
    if (!isObj(a) || !str(a.name) || !num(a.totalUptime)) return undefined;
    if (!isRaidDebuff(num(a.guid) ? a.guid : 0, a.name)) continue;
    const name = plainName(a.name); // one rank replacing another is one debuff kept up
    const list = spans.get(name) ?? [];
    // One listed without its bands says only how long it was up, so it is a floor under what the bands show.
    if (!Array.isArray(a.bands) || !a.bands.length) fallback.set(name, Math.max(fallback.get(name) ?? 0, a.totalUptime));
    if (Array.isArray(a.bands)) for (const b of a.bands) if (isObj(b) && num(b.startTime) && num(b.endTime) && b.endTime > b.startTime) list.push([b.startTime, b.endTime]);
    spans.set(name, list);
  }
  const out: DebuffUptime[] = [];
  for (const [name, list] of spans) {
    let up = 0;
    let end = -Infinity;
    for (const [from, to] of list.sort((x, y) => x[0] - y[0])) {
      const start = Math.max(from, end);
      if (to > start) up += to - start;
      end = Math.max(end, to);
    }
    const ms = Math.max(up, fallback.get(name) ?? 0);
    const uptime = Math.min(1, ms / (seconds * 1000));
    if (uptime > 0) out.push({ name, uptime });
  }
  return out.sort((a, b) => byName(a.name, b.name));
}

/** `rankings(fightIDs)` on a report: Warcraft Logs' own reading of the fight. Null for no rows, undefined for another shape. */
export function reduceRanking(rankings: unknown, fight: number): Ranking | null | undefined {
  const rows = at(rankings, 'data');
  if (!Array.isArray(rows)) return undefined;
  const row = rows.find((r): r is Obj => isObj(r) && r.fightID === fight);
  if (!row) return null;
  const speed = isObj(row.speed) && num(row.speed.rankPercent) && num(row.speed.totalParses) && row.speed.totalParses > 0
    ? { percent: Math.round(row.speed.rankPercent), of: row.speed.totalParses }
    : null;
  const count = (role: string) => {
    const group = at(row, 'roles', role, 'characters');
    return Array.isArray(group) ? group.length : null;
  };
  return {
    speed,
    deaths: num(row.deaths) ? row.deaths : null,
    damageTaken: num(row.damageTakenExcludingTanks) ? row.damageTakenExcludingTanks : null,
    tanks: count('tanks'),
    healers: count('healers'),
  };
}

/** The boss's health graph (`graph(dataType: Resources, hostilityType: Enemies, abilityID: 1000)`): [timestamp, percent] pairs on
 *  the report's clock, thinned to the first sample at each whole percent, and always the first and the last. `bosses` is how many
 *  `Boss` series the fight has; the first is read. */
export function reduceHealth(graph: unknown, start: number, seconds: number): { health: [number, number][]; bosses: number } | undefined {
  const series = at(graph, 'data', 'series');
  if (!Array.isArray(series)) return undefined;
  const bosses = series.filter((s): s is Obj => isObj(s) && s.type === 'Boss' && Array.isArray(s.data));
  const boss = bosses[0];
  if (!boss) return undefined;
  const out: [number, number][] = [];
  let last: [number, number] | undefined;
  let kept = true;
  for (const p of boss.data as unknown[]) {
    if (!Array.isArray(p) || !num(p[0]) || !num(p[1])) return undefined;
    const sample: [number, number] = [Math.min(Math.max(0, p[0] - start), seconds * 1000 + 1000), Math.round(Math.min(100, Math.max(0, p[1])))];
    kept = !last || sample[1] !== last[1];
    if (kept) out.push(sample);
    last = sample;
  }
  if (last && !kept) out.push(last);
  return out.length ? { health: out, bosses: bosses.length } : undefined;
}

/** The boss's casts by ability: the enemies' cast events, named through the enemies' Casts table (which tells the boss from its
 *  adds by its type). An incomplete page of events says so, and draws nothing. */
export function reduceBossCasts(events: unknown, enemies: unknown, start: number): { casts: BossCast[] } | { why: 'incomplete' | 'unreadable' } {
  const list = at(enemies, 'data', 'entries');
  const page = json(events);
  if (!Array.isArray(list) || !isObj(page) || !Array.isArray(page.data)) return { why: 'unreadable' };
  if (page.nextPageTimestamp !== null && page.nextPageTimestamp !== undefined) return { why: 'incomplete' };
  const names = new Map<number, string>(); // spell id -> name, over the boss actors
  const bosses = new Set<number>();
  for (const e of list) {
    if (!isObj(e) || e.type !== 'Boss' || !num(e.id)) continue;
    bosses.add(e.id);
    for (const a of Array.isArray(e.abilities) ? e.abilities : []) if (isObj(a) && num(a.guid) && str(a.name)) names.set(a.guid, a.name);
  }
  if (!bosses.size) return { why: 'unreadable' };
  const times = new Map<string, number[]>();
  for (const e of page.data) {
    if (!isObj(e) || e.type !== 'cast' || !num(e.sourceID) || !bosses.has(e.sourceID) || !num(e.timestamp) || !num(e.abilityGameID)) continue;
    const name = names.get(e.abilityGameID);
    if (!name) continue;
    const t = times.get(name) ?? [];
    t.push(Math.max(0, e.timestamp - start));
    times.set(name, t);
  }
  const casts = [...times].map(([ability, t]) => ({ ability, times: t.sort((a, b) => a - b) }));
  return { casts: casts.sort((a, b) => b.times.length - a.times.length || byName(a.ability, b.ability)).slice(0, 20) };
}

/** One player's `Buffs` table: whether a flask, an elixir and food were up at the end of the fight's first second. A buff already up
 *  at the pull can have a band that starts a millisecond after it, so the test is a band that spans that second's end, or the
 *  fight's if it is shorter. `pull` and `end` are the fight's start and end on the report's clock. */
export function reduceBuffs(table: unknown, pull: number, end: number = Infinity): Pick<PrepRead, 'flask' | 'elixir' | 'food'> | undefined {
  const auras = at(table, 'data', 'auras');
  if (!Array.isArray(auras)) return undefined;
  const second = pull + 1000;
  const up = { flask: false, elixir: false, food: false };
  for (const a of auras) {
    if (!isObj(a) || !str(a.name) || !Array.isArray(a.bands)) return undefined;
    const covers = a.bands.some((b) => isObj(b) && num(b.startTime) && num(b.endTime) && b.startTime <= second && b.endTime >= Math.min(second, end));
    if (!covers) continue;
    const slot = consumableMeta(num(a.guid) ? [a.guid] : [], a.name)?.slot;
    if (slot === 'flask' || slot === 'elixir' || slot === 'food') up[slot] = true;
  }
  return up;
}

/** `fightRankings(metric: speed)` for a boss: the 50 kills in brief, and the first few whose reports could be read in detail. */
export function reduceRefRows(rankings: unknown): { rows: RankRow[]; candidates: Candidate[] } | undefined {
  const list = at(rankings, 'rankings');
  if (!Array.isArray(list)) return undefined;
  const rows: RankRow[] = [];
  const candidates: Candidate[] = [];
  for (const r of list) {
    if (!isObj(r) || !num(r.duration) || r.duration <= 0) continue;
    const seconds = r.duration / 1000;
    if (num(r.deaths) && num(r.tanks) && num(r.healers)) rows.push({ seconds, deaths: r.deaths, tanks: r.tanks, healers: r.healers });
    const rep = isObj(r.report) ? r.report : undefined;
    if (rep && str(rep.code) && REPORT_CODE.test(rep.code) && num(rep.fightID) && num(rep.startTime) && num(r.startTime) && candidates.length < REFERENCE_CANDIDATES) {
      candidates.push({ guild: isObj(r.guild) && str(r.guild.name) ? r.guild.name : '', code: rep.code, fight: rep.fightID, start: r.startTime - rep.startTime, seconds });
    }
  }
  // A boss nobody has killed has no rankings: a valid answer, empty. A list that held entries but none readable is another shape.
  return list.length && !rows.length ? undefined : { rows, candidates };
}

// ---------- the view ----------

export interface RaidInput {
  night: { code: string; start: number };
  fight: { id: number; name: string; encounter: number; kill: boolean; seconds: number; bossPercent: number | null };
  sheet: RaidSheet;
  /** Undefined when the other guilds' kills could not be read at all. */
  reference: RaidReference | undefined;
  pulls: Pull[];
  notes: EncounterNotes | undefined;
}

/** The fights of one boss in a report, in the report's order. */
export function pullsOf(
  fights: readonly { id: number; encounterID: number; kill: boolean; start: number; end: number; bossPercentage: number | null }[],
  encounter: number,
): Pull[] {
  return fights
    .filter((f) => f.encounterID === encounter)
    .map((f) => ({ fight: f.id, kill: f.kill, seconds: (f.end - f.start) / 1000, bossPercent: f.kill ? 0 : f.bossPercentage }));
}

const MAX_LANES = 8;
const TOP_CASTS = 5;
/** A finding needs the raid to take at least this many times what the reference kills' median did, and this share of everything taken. */
export const FINDING_RATIO = 2;
export const FINDING_SHARE = 0.01;
/** A finding needs at least this many of the reference kills to have taken any. */
export const FINDING_MIN_HAD = 2;

/** Deaths: a finding when ours are at least the fastest kills' median plus this many. */
export const DEATHS_OVER_MEDIAN = 3;
/** A mechanic no guide calls avoidable is raised when it cost this many times the reference kills' median a minute, with at least
 *  `COSTLY_MIN_HAD` of them having taken any, and this share of everything the raid took. */
export const COSTLY_RATIO = 1.5;
export const COSTLY_MIN_HAD = 2;
export const COSTLY_SHARE = 0.1;
/** A boss debuff is raised when the reference kills' median is at least this much and ours is at least `DEBUFF_SHORTFALL` under it. */
export const DEBUFF_REFERENCE_MIN = 0.9;
export const DEBUFF_SHORTFALL = 0.2;
/** Preparation is raised for a slot when under this share of the raid had it at the pull. */
export const PREP_MIN_SHARE = 0.5;
/** Findings from the reference kills on a wipe need the fight to have run this long: an opening cast over 15 s is not a rate. */
export const MIN_WIPE_SECONDS = 60;
/** A debuff finding needs at least this many of the reference kills to have had it up at all. */
export const DEBUFF_MIN_KILLS = 2;
const EPS = 1e-9;

/** A share of the fight as the page prints it: never "0%" for something that was up. */
export const uptimeText = (share: number) => (share > 0 && Math.round(share * 100) === 0 ? 'under 1%' : `${Math.round(share * 100)}%`);

/** A second death entry for a player within this long of their last, with no killing blow and no hits: a priest's Spirit of
 *  Redemption ending, not a second death. It is shown, muted, and left out of every count of our deaths on the page. */
const ECHO_WITHIN_MS = 20_000;
export function echoes(deaths: readonly Death[]): boolean[] {
  return deaths.map((d, i) => d.by === null && d.hits.length === 0 && deaths.slice(0, i).some((p) => p.actor === d.actor && d.at - p.at >= 0 && d.at - p.at <= ECHO_WITHIN_MS));
}

/** A rate a minute; none for a fight with no length. */
const rate = (n: number, seconds: number) => (seconds > 0 ? n / (seconds / 60) : 0);
const perMinuteOf = (rows: readonly TakenRow[], ability: string, seconds: number) =>
  rate(rows.filter((r) => plainName(r.ability) === ability).reduce((n, r) => n + r.total, 0), seconds);

/** Counts of dispels and interrupts by type and ability, ranks added together. */
function handledCounts(rows: readonly HandledRow[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const h of rows) {
    const key = `${h.type}/${plainName(h.ability)}`;
    out.set(key, (out.get(key) ?? 0) + h.count);
  }
  return out;
}

/** Debuff uptimes by name. Two ranks in one sheet keep the larger: only uptimes are kept, so they can't be added. */
function uptimes(rows: readonly DebuffUptime[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const d of rows) out.set(plainName(d.name), Math.max(out.get(plainName(d.name)) ?? 0, d.uptime));
  return out;
}

/** The boss's casts by ability, ranks together, the most cast first. */
function joinedCasts(casts: readonly BossCast[]): BossCast[] {
  const by = new Map<string, number[]>();
  for (const c of casts) by.set(plainName(c.ability), [...(by.get(plainName(c.ability)) ?? []), ...c.times]);
  return [...by]
    .map(([ability, times]) => ({ ability, times: times.sort((a, b) => a - b) }))
    .sort((a, b) => b.times.length - a.times.length || byName(a.ability, b.ability));
}

export function buildRaidView(input: RaidInput): RaidView {
  const { sheet, reference, notes, fight } = input;
  const kills = reference?.kills ?? [];
  const unavailable: string[] = [];
  const noteOf = (ability: string, id?: number) => noteFor(notes, ability, id);

  // Standing: kills only, beside the 50 fastest and Warcraft Logs' own percentile.
  const ranking = sheet.ranking ?? null;
  const rows = fight.kill ? (reference?.rows ?? []) : [];
  // One number for our deaths wherever it is stated: the entries that are not echoes when the deaths were read, else the report's
  // own rankings figure.
  const ourDeaths = sheet.deaths ? sheet.deaths.length - echoes(sheet.deaths).filter(Boolean).length : (ranking?.deaths ?? null);
  const standing: Standing = {
    speed: fight.kill ? (ranking?.speed ?? null) : null,
    fastest: rows.length
      ? {
          count: rows.length,
          seconds: [Math.min(...rows.map((r) => r.seconds)), median(rows.map((r) => r.seconds)), Math.max(...rows.map((r) => r.seconds))],
          deaths: median(rows.map((r) => r.deaths)),
          tanks: median(rows.map((r) => r.tanks)),
          healers: median(rows.map((r) => r.healers)),
        }
      : null,
    ours: {
      seconds: sheet.seconds,
      deaths: ourDeaths,
      damageTaken: fight.kill ? (ranking?.damageTaken ?? null) : null,
      tanks: ranking?.tanks ?? sheet.roles.tanks,
      healers: ranking?.healers ?? sheet.roles.healers,
    },
  };
  if (!reference) unavailable.push('Other guilds’ kills of this boss couldn’t be read.');
  else if (reference.rows.length === 0 && kills.length === 0) unavailable.push('No kills of this boss are logged yet.');
  else if (kills.length < REFERENCE_KILLS) unavailable.push(kills.length ? `Only ${kills.length} of the fastest kills could be read in detail.` : 'None of the fastest kills could be read in detail.');
  if (fight.kill && sheet.ranking === undefined) unavailable.push('Warcraft Logs’ own ranking of this kill couldn’t be read.');

  // Mechanics: what the boss's abilities did to the raid, beside the reference kills.
  let mechanics: MechanicRow[] = [];
  if (!sheet.taken) unavailable.push('What the boss hit the raid with couldn’t be read.');
  else {
    const total = sheet.totalTaken ?? 0;
    mechanics = mergeTaken(sheet.taken)
      .filter((r) => r.source === 'enemy' || noteOf(r.ability, r.id)) // a player-sourced row is a rune or a charge, unless a guide names it
      .map((r) => {
        const note = noteOf(r.ability, r.id);
        const perMinute = rate(r.total, sheet.seconds);
        const refs = kills.map((k) => perMinuteOf(k.taken, r.ability, k.seconds));
        const had = refs.filter((x) => x > 0).length;
        const ref = kills.length ? { perMinute: median(refs), had, of: kills.length } : null;
        const finding =
          fight.kill && note?.kind === 'avoidable' && !!ref && ref.had >= FINDING_MIN_HAD && perMinute >= FINDING_RATIO * ref.perMinute && r.total >= FINDING_SHARE * total;
        return { ability: r.ability, ...(note ? { note } : {}), perMinute, playersHit: r.players, share: total > 0 ? r.total / total : 0, reference: ref, finding };
      })
      .sort((a, b) => b.perMinute - a.perMinute || byName(a.ability, b.ability));
  }

  // Deaths, with the mechanic's kind where a guide names the killing ability.
  let deaths: Death[] = [];
  if (!sheet.deaths) unavailable.push('Deaths couldn’t be read.');
  else {
    const echo = echoes(sheet.deaths);
    deaths = sheet.deaths.map((d, i) => {
      const by = d.by && plainName(d.by);
      const note = by ? noteOf(by) : undefined;
      const hits = d.hits.map((h) => ({ ...h, ability: plainName(h.ability) }));
      return { ...d, by, hits, ...(note ? { kind: note.kind } : {}), ...(echo[i] ? { echo: true as const } : {}) };
    });
  }

  // Dispels and interrupts, beside the reference kills' median a minute.
  let handled: RaidView['handled'] = [];
  if (!sheet.handled) unavailable.push('Dispels and interrupts couldn’t be read.');
  else {
    const mine = handledCounts(sheet.handled);
    const theirs = kills.map((k) => ({ seconds: k.seconds, counts: handledCounts(k.handled) }));
    const keys = new Set([...mine.keys(), ...theirs.flatMap((k) => [...k.counts.keys()])]);
    handled = [...keys]
      .map((key) => {
        const [type, ...rest] = key.split('/') as [HandledRow['type'], ...string[]];
        const ability = rest.join('/');
        const count = mine.get(key) ?? 0;
        return { type, ability, count, perMinute: rate(count, sheet.seconds), reference: kills.length ? median(theirs.map((k) => rate(k.counts.get(key) ?? 0, k.seconds))) : null };
      })
      .filter((h) => h.count > 0 || (h.reference ?? 0) > 0)
      .map((h) => {
        const note = noteOf(h.ability);
        return { ...h, ...(note ? { note } : {}) };
      })
      .sort((a, b) => (a.type === b.type ? 0 : a.type === 'dispel' ? -1 : 1) || b.count - a.count || byName(a.ability, b.ability));
  }

  // Debuffs on the boss from the simulator's raid list, here and in the reference kills.
  let debuffs: RaidView['debuffs'] = [];
  if (!sheet.debuffs) unavailable.push('The boss’s debuffs couldn’t be read.');
  else {
    const mine = uptimes(sheet.debuffs);
    const theirs = kills.map((k) => uptimes(k.debuffs));
    const refOf = (name: string) => median(theirs.map((m) => m.get(name) ?? 0));
    const names = new Set(mine.keys());
    for (const m of theirs) for (const name of m.keys()) if (refOf(name) > 0) names.add(name);
    const shortfall = (d: RaidView['debuffs'][number]) => (d.reference === null ? 0 : d.reference - d.uptime);
    // The ones furthest under the reference first, then the rest by name.
    debuffs = [...names]
      .sort(byName)
      .map((name) => ({ name, uptime: mine.get(name) ?? 0, reference: kills.length ? refOf(name) : null, others: theirs.filter((m) => (m.get(name) ?? 0) > 0).length }))
      .filter((d) => Math.round(d.uptime * 100) > 0 || Math.round((d.reference ?? 0) * 100) > 0) // nothing worth a row of 0%
      .sort((a, b) => Math.max(0, shortfall(b)) - Math.max(0, shortfall(a)));
  }

  // The chart: the boss's health, and its notable casts.
  // With several bosses the line is one of them, and a couple of samples of it say nothing about the fight: none is drawn.
  const unclear = !!sheet.extraBosses && !!sheet.health && sheet.health.length < 3;
  if (!sheet.health) unavailable.push('The boss’s health couldn’t be read.');
  else if (sheet.extraBosses) {
    const more = sheet.extraBosses === 1 ? 'another boss' : `${sheet.extraBosses} more bosses`;
    unavailable.push(`The fight has ${more}${unclear ? ', so no health line is drawn.' : '; only the first one’s health is drawn.'}`);
  }
  let bossCasts: RaidView['bossCasts'] = [];
  if (!sheet.casts) unavailable.push(sheet.castsWhy === 'incomplete' ? 'The boss’s casts came in more than one page, so they aren’t drawn.' : 'The boss’s casts couldn’t be read.');
  else {
    const casts = joinedCasts(sheet.casts);
    const top = new Set(casts.slice(0, TOP_CASTS).map((c) => c.ability));
    bossCasts = casts
      .filter((c) => top.has(c.ability) || noteOf(c.ability))
      .slice(0, MAX_LANES)
      .map((c) => {
        const note = noteOf(c.ability);
        return { ability: c.ability, ...(note ? { note } : {}), times: c.times };
      });
  }

  // What the group brought: counts of the players whose buffs were read.
  let prep: Prep[] = [];
  const read = sheet.prep ?? [];
  if (!read.length) unavailable.push('Preparation couldn’t be read.');
  else {
    if (sheet.prepAsked !== undefined && read.length < sheet.prepAsked) unavailable.push(`Preparation couldn’t be read for ${sheet.prepAsked - read.length} of ${sheet.prepAsked} players.`);
    prep = (['flask', 'elixir', 'food'] as const).map((slot) => ({
      slot,
      had: read.filter((p) => p[slot]).length,
      of: read.length,
      without: read.filter((p) => !p[slot]).map((p) => ({ actor: p.actor, name: p.name })),
    }));
  }

  const view: Omit<RaidView, 'words'> = {
    night: input.night,
    fight,
    standing,
    pulls: input.pulls,
    health: unclear ? [] : (sheet.health ?? []),
    bossCasts,
    mechanics,
    deaths,
    moment: momentOf(deaths.filter((d) => !d.echo), sheet.roles.tanks + sheet.roles.healers + sheet.roles.dps),
    handled,
    prep,
    debuffs,
    sources: notes?.sources ?? [],
    unavailable,
    reference: kills.map(({ guild, report, fight: f, seconds }) => ({ guild, report, fight: f, seconds })),
  };
  return { ...view, words: raidWords(view) };
}

// ---------- the words ----------

/** m:ss, whole seconds dropped: the rule the comparison page's clock uses, so a fight's length is the same on both. */
export function clock(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
const group = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const plain = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
/** A slot as a sentence has it. */
export const SLOT_PHRASE = { flask: 'a flask', elixir: 'an elixir', food: 'food' } as const;
const many = (n: number, one: string, other = `${one}s`) => `${n} ${n === 1 ? one : other}`;
/** Warcraft Logs lists no more than five of a row's targets, so five or more is only the least it can have been. */
export const playersHitText = (n: number) => (n >= 5 ? `${n} or more players hit` : `${many(n, 'player')} hit`);

/** The sentences for a view, in the order the page and the bundle use them. Templates only: the same view gives the same words. */
export function raidWords(v: Omit<RaidView, 'words'>): RaidView['words'] {
  const { fight, standing, mechanics, deaths, handled, prep, debuffs, unavailable } = v;
  const length = clock(fight.seconds * 1000);
  let headline: string;
  if (fight.kill) {
    headline = standing.speed
      ? `Killed in ${length}, faster than ${standing.speed.percent}% of ${group(standing.speed.of)} logged kills.`
      : `Killed in ${length}.`;
  } else {
    headline = fight.bossPercent === null ? `A wipe after ${length}.` : `A wipe after ${length}, with the boss at ${plain(fight.bossPercent)}%.`;
  }

  const lines: string[] = [];
  const f = standing.fastest;
  const counted = standing.ours.deaths ?? 0;
  const they = (n: number) => (n === 1 ? 'the fastest kill' : `the ${n} fastest kills`);
  const their = (n: number) => (n === 1 ? 'the fastest kill’s' : `the ${n} fastest kills’`);
  const rated = fight.kill || fight.seconds >= MIN_WIPE_SECONDS;

  const deathsFinding = fight.kill && !!f && standing.ours.deaths !== null && counted >= f.deaths + DEATHS_OVER_MEDIAN;
  if (fight.kill && f) {
    lines.push(`Kill time ${length}; ${f.count === 1 ? 'the fastest logged kill ran' : `the ${f.count} fastest logged kills ran`} ${clock(f.seconds[0] * 1000)} to ${clock(f.seconds[2] * 1000)}, median ${clock(f.seconds[1] * 1000)}.`);
    // A finding says the same as its line with more, so it replaces the line when it is raised.
    if (standing.ours.deaths !== null && !deathsFinding) lines.push(`${many(counted, 'death')}; the median of ${f.count === 1 ? 'that kill' : 'those kills'} was ${plain(f.deaths)}.`);
    lines.push(`${many(standing.ours.tanks, 'tank')} and ${many(standing.ours.healers, 'healer')}; the median of ${f.count === 1 ? 'that kill' : 'those kills'} was ${plain(f.tanks)} and ${plain(f.healers)}.`);
  }

  // Findings, in the order a raid leader would raise them. Kills only for the deaths finding; the rest wherever the reference
  // exists.
  const findings: string[] = [];
  // A wipe starts with the moment that held most of its deaths.
  if (!fight.kill && v.moment) findings.push(`${momentText(v.moment)}.`);
  const firstDeath = deaths.find((d) => !d.echo);
  if (deathsFinding && f) {
    const first = firstDeath ? ` The first was at ${clock(firstDeath.at)}${firstDeath.by ? `, to ${firstDeath.by}` : ''}.` : '';
    findings.push(`${many(counted, 'death')}; ${f.count === 1 ? `${they(f.count)} had ${plain(f.deaths)}` : `${their(f.count)} median was ${plain(f.deaths)}`}.${first}`);
  }
  for (const m of mechanics.filter((x) => x.finding)) {
    const r = m.reference!;
    findings.push(
      `${m.ability}: the raid took ${group(m.perMinute)} damage a minute from it; the fastest kills a median of ${group(r.perMinute)} (${r.had} of ${r.of} took any). A guide calls it avoidable: ${m.note!.response}`,
    );
  }
  const avoidable = deaths.filter((d) => d.kind === 'avoidable' && !d.echo);
  if (avoidable.length) {
    const to = new Intl.ListFormat('en-GB').format(new Set(avoidable.map((d) => d.by!)));
    const who = counted === 1 ? 'The death was' : `${avoidable.length} of the ${counted} deaths ${avoidable.length === 1 ? 'was' : 'were'}`;
    findings.push(`${who} to ${to}, which a guide calls avoidable.`);
  }
  for (const m of rated ? mechanics : []) {
    const r = m.reference;
    if (m.note?.kind === 'avoidable' || !r || r.had < COSTLY_MIN_HAD || m.perMinute < COSTLY_RATIO * r.perMinute - EPS || m.share < COSTLY_SHARE - EPS) continue;
    findings.push(`${m.ability} did ${group(m.perMinute)} damage a minute; median ${group(r.perMinute)} on ${r.of} of the fastest kills.`);
  }
  for (const d of rated ? debuffs : []) {
    // Never up here is left to the table: the raid may have nobody who can put it up.
    if (d.uptime === 0 || d.reference === null || d.others < DEBUFF_MIN_KILLS || d.reference < DEBUFF_REFERENCE_MIN - EPS || d.reference - d.uptime < DEBUFF_SHORTFALL - EPS) continue;
    findings.push(`${d.name} was up ${uptimeText(d.uptime)} of the fight; ${Math.round(d.reference * 100)}% on the fastest kills.`);
  }
  for (const p of prep) {
    if (p.of > 0 && p.had < p.of * PREP_MIN_SHARE) findings.push(`${p.had} of ${p.of} had ${SLOT_PHRASE[p.slot]} at the pull.`);
  }

  const bundle: string[] = [`${fight.name}: ${headline}`, ...findings, ...lines];
  const real = deaths.filter((d) => !d.echo);
  if (real.length) bundle.push(`Deaths (${real.length}): ${real.map((d) => `${clock(d.at)} ${d.name}${d.by ? `, ${d.by}` : ''}`).join('; ')}.`);
  if (mechanics.length) {
    bundle.push(
      `Boss damage a minute: ${mechanics
        .map((m) => `${m.ability} ${group(m.perMinute)}, ${playersHitText(m.playersHit)}${m.reference ? `, fastest kills ${group(m.reference.perMinute)}` : ''}${m.note ? `, ${m.note.kind}` : ''}`)
        .join('; ')}.`,
    );
  }
  for (const type of ['dispel', 'interrupt'] as const) {
    const rows = handled.filter((h) => h.type === type && h.count > 0);
    if (rows.length) bundle.push(`${type === 'dispel' ? 'Dispels' : 'Interrupts'}: ${rows.map((h) => `${h.ability} ${h.count}`).join('; ')}.`);
  }
  if (prep.length) bundle.push(`At the pull: ${prep.map((p) => `${p.slot} ${p.had} of ${p.of}`).join('; ')}.`);
  if (debuffs.length) bundle.push(`Debuffs on the boss: ${debuffs.map((d) => `${d.name} ${uptimeText(d.uptime)}`).join('; ')}.`);
  bundle.push(...unavailable);

  return { headline, standing: lines, findings, bundle: bundle.join('\n') };
}
