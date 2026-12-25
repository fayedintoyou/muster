// A whole night read at once: a line a boss, what kept happening, what changed since the last time, and one raider's own
// night (docs/logs-night.md). Pure: no React, DOM or Worker APIs. It reads the raid sheets the raid's view keeps, so it
// costs nothing more, and a fight whose sheet isn't in is said to be unread, never taken for a clean one.
// Nothing here is a figure of one person's output, and nobody is ordered by anything: names come in the report's order.

import { LEAD_SECONDS, inMoment, lineupOf, momentOf, momentText, mostCommon, realDeaths, survived, wallOf, words, type Moment } from './ending.ts';
import { encounterNotes, noteFor } from './encounters.ts';
import { plainName } from './names.ts';
import { clock, pullsOf, uptimeText, type Death, type Pull, type RaidReference, type RaidSheet } from './raid.ts';

/** A boss debuff is a job for next time when the fastest kills had it up this much and ours was this far under it, on this many kills. */
export const JOB_REFERENCE = 0.9;
export const JOB_SHORTFALL = 0.2;
export const JOB_MIN_KILLS = 3;
/** An avoidable ability is raised when it killed on this many bosses, or this many times. */
export const AVOIDABLE_BOSSES = 2;
export const AVOIDABLE_DEATHS = 3;
/** Preparation is raised when over this share of the raid lacked it on at least half the kills read. */
export const PREP_LACK = 1 / 3;
export const PREP_MIN_KILLS = 2;
/** A raider's missing consumables count as a habit on this many kills, and this share of those read. */
export const HABIT_MIN_KILLS = 3;
export const HABIT_SHARE = 0.6;
/** A death this close to a kill's end is listed, never counted as a habit. */
export const LAST_SECONDS_MS = 5000;
export const MAX_NEXT = 3;

interface FightIn {
  id: number;
  name: string;
  encounterID: number;
  kill: boolean;
  start: number;
  end: number;
  bossPercentage: number | null;
  /** Actor ids present. */
  players: number[];
}
interface PlayerIn {
  id: number;
  name: string;
  class: string;
}
export interface NightIn {
  code: string;
  start: number;
  fights: FightIn[];
  players: PlayerIn[];
  /** Raid sheets by fight, as many as are in. */
  sheets: ReadonlyMap<number, RaidSheet>;
  /** Other guilds' kills by encounter, as many as are in. */
  references: ReadonlyMap<number, RaidReference>;
  /** The guild's earlier nights, latest first: their fights and players only. */
  earlier: { code: string; start: number; fights: FightIn[]; players: PlayerIn[] }[];
}

/** Where a line leads: the replay of a fight, from a moment when it is about one. */
export interface Spot {
  fight: number;
  /** Seconds from the pull. */
  t?: number;
}
export interface Line {
  text: string;
  spot?: Spot;
}
/** The same boss on an earlier night. */
export interface Before {
  code: string;
  start: number;
  fight: number;
  seconds: number;
  /** Pulls that night, the kill included. */
  pulls: number;
  size: number;
}
export interface NightBoss {
  encounter: number;
  name: string;
  /** The kill, else the last wipe. */
  fight: number;
  kill: boolean;
  seconds: number;
  pulls: Pull[];
  size: number;
  lines: Line[];
  before: Before | null;
  /** Pulls whose raid sheet is in. */
  read: number;
}
export interface NextItem {
  kind: 'boss' | 'debuff' | 'avoidable' | 'prep';
  title: string;
  text: string;
  spot?: Spot;
}
export interface NightReview {
  headline: string;
  bosses: NightBoss[];
  next: NextItem[];
  /** Words for the guild's channel: no person is named. */
  share: string;
  /** Everyone who was on a boss fight, in the report's own order. */
  raiders: PlayerIn[];
}

export interface RaiderKill {
  fight: number;
  encounter: number;
  name: string;
  seconds: number;
  /** Whether the raid sheet is in; without it nothing below is known. */
  read: boolean;
  death: { at: number; by: string | null; text: string; guide?: string } | null;
  lacked: string | null;
  before: Pick<Before, 'code' | 'start' | 'fight' | 'seconds'> & { actor: number } | null;
}
export interface RaiderNight {
  player: PlayerIn;
  kills: RaiderKill[];
  /** Kills whose raid sheet is in. */
  read: number;
  one: { text: string; detail?: string; spot?: Spot } | null;
}

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const many = (n: number, one: string, other = `${one}s`) => `${n} ${n === 1 ? one : other}`;
const percent = (p: number) => `${Math.round(p)}%`;
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const list = (names: readonly string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
const NO_DEATHS = 'No deaths.';
const from = (ms: number) => Math.max(0, Math.floor(ms / 1000) - LEAD_SECONDS);

const bossFights = (fights: readonly FightIn[]) => fights.filter((f) => f.encounterID > 0 && f.end > f.start);

/** The fights a night's reading wants a raid sheet for. */
export const wantedFights = (fights: readonly FightIn[]): FightIn[] => bossFights(fights);

function beforeOf(input: NightIn, encounter: number): Before | null {
  for (const night of input.earlier) {
    const fights = bossFights(night.fights).filter((f) => f.encounterID === encounter);
    const kill = fights.find((f) => f.kill);
    if (kill) return { code: night.code, start: night.start, fight: kill.id, seconds: (kill.end - kill.start) / 1000, pulls: fights.indexOf(kill) + 1, size: kill.players.length };
  }
  return null;
}

/** "Ancient of Decay: no deaths." for a kill: how many died and what killed most of them. */
function killLine(fight: FightIn, sheet: RaidSheet): Line {
  if (!sheet.deaths) return { text: 'Deaths couldn’t be read.' };
  const deaths = realDeaths(sheet);
  if (!deaths.length) return { text: NO_DEATHS };
  const first = deaths[0]!;
  const spot = { fight: fight.id, t: from(first.at) };
  const moment = momentOf(deaths, lineupOf(sheet));
  if (moment) return { text: `${momentText(moment)}.`, spot: { fight: fight.id, t: from(moment.at) } };
  if (deaths.length === 1) return { text: `One death, at ${clock(first.at)}${first.by ? ` to ${plainName(first.by)}` : ''}.`, spot };
  const top = mostCommon(deaths.map((d) => d.by));
  return { text: `${many(deaths.length, 'death')}${top && top.count > 1 ? `, ${top.count < deaths.length ? top.count : deaths.length === 2 ? 'both' : 'all'} to ${top.name}` : ''}. The first was at ${clock(first.at)}.`, spot };
}

const ordinal = (n: number) => ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth', 'Ninth', 'Tenth'][n] ?? `Pull ${n + 1}:`;

/** The latest wipe with a moment, and how the pull after it met the same ability. */
function wipeLine(fights: readonly FightIn[], sheets: NightIn['sheets']): { line: Line; moment: Moment; fight: FightIn } | null {
  for (let i = fights.length - 1; i >= 0; i--) {
    const f = fights[i]!;
    const sheet = sheets.get(f.id);
    if (f.kill || !sheet?.deaths) continue;
    const moment = momentOf(realDeaths(sheet), lineupOf(sheet));
    if (!moment) continue;
    const next = fights[i + 1];
    const after = next && moment.by !== null ? sheets.get(next.id) : undefined;
    const at = after?.deaths ? survived(moment.by!, { deaths: realDeaths(after), casts: after.casts }) : null;
    const name = ordinal(i);
    const lead = name.endsWith(':') ? `${name} ` : fights.length > 1 ? `${name} pull: ` : '';
    return { line: { text: `${lead}${momentText(moment)}.${at === null ? '' : ` Next pull it came at ${clock(at)} and nobody died to it.`}`, spot: { fight: f.id, t: from(moment.at) } }, moment, fight: f };
  }
  return null;
}

const wallText = (w: { count: number; low: number; high: number }) =>
  `${upper(words(w.count))} pulls ended with the boss ${percent(w.low) === percent(w.high) ? `at ${percent(w.low)}` : `between ${percent(w.low)} and ${percent(w.high)}`}.`;

export function reviewNight(input: NightIn): NightReview {
  const fights = bossFights(input.fights);
  const order = [...new Set(fights.map((f) => f.encounterID))];
  const next: NextItem[] = [];
  const bosses = order.map((encounter): NightBoss => {
    const mine = fights.filter((f) => f.encounterID === encounter);
    const kill = mine.find((f) => f.kill);
    const shown = kill ?? mine[mine.length - 1]!;
    const pulls = pullsOf(mine, encounter);
    const read = mine.filter((f) => input.sheets.has(f.id));
    const wall = read.length ? wallOf(pulls, read.some((f) => !!input.sheets.get(f.id)!.extraBosses)) : null;
    const wipe = wipeLine(mine, input.sheets);
    const lines: Line[] = [];
    if (wall) lines.push({ text: wallText(wall) });
    if (wipe) lines.push(wipe.line);
    const sheet = kill && input.sheets.get(kill.id);
    if (kill && sheet) lines.push(killLine(kill, sheet));
    if (!kill && (wall || wipe)) {
      next.push({ kind: 'boss', title: shown.name, text: [wall && wallText(wall), wipe && wipe.line.text].filter(Boolean).join(' '), ...(wipe?.line.spot ? { spot: wipe.line.spot } : {}) });
    }
    return {
      encounter, name: shown.name, fight: shown.id, kill: !!kill, seconds: (shown.end - shown.start) / 1000, pulls, size: shown.players.length,
      lines, before: kill ? beforeOf(input, encounter) : null, read: read.length,
    };
  });

  const kills = fights.filter((f) => f.kill && input.sheets.has(f.id)).map((f) => ({ f, sheet: input.sheets.get(f.id)! }));
  next.push(...debuffJobs(input, kills), ...avoidableDeaths(input, fights), ...prepGaps(kills));

  const downed = bosses.filter((b) => b.kill).length;
  const wipes = fights.filter((f) => !f.kill).length;
  const headline = [downed ? `${many(downed, 'boss', 'bosses')} down` : 'No kills', wipes ? many(wipes, 'wipe') : 'no wipes'].join(', ') + '.';
  const seen = new Set(fights.flatMap((f) => f.players));
  const top = next.slice(0, MAX_NEXT);
  return { headline, bosses, next: top, share: shareText(headline, bosses, top), raiders: input.players.filter((p) => seen.has(p.id)).map(({ id, name, class: cls }) => ({ id, name, class: cls })) };
}

type KillRead = { f: FightIn; sheet: RaidSheet };

/** Debuffs the fastest kills kept up and ours didn't, on three kills or more. The job is named, never who has it. */
function debuffJobs(input: NightIn, kills: readonly KillRead[]): NextItem[] {
  const up = (rows: readonly { name: string; uptime: number }[], name: string) => Math.max(0, ...rows.filter((d) => plainName(d.name) === name).map((d) => d.uptime));
  const names = new Set(kills.flatMap(({ sheet }) => (sheet.debuffs ?? []).filter((d) => d.uptime > 0).map((d) => plainName(d.name))));
  const jobs: (NextItem & { count: number; gap: number })[] = [];
  for (const name of names) {
    const short = kills.flatMap(({ f, sheet }) => {
      const refs = input.references.get(f.encounterID)?.kills ?? [];
      if (!sheet.debuffs || sheet.extraBosses || refs.length < 2) return [];
      const theirs = refs.map((k) => up(k.debuffs, name)).sort((a, b) => a - b);
      const mid = theirs.length % 2 ? theirs[theirs.length >> 1]! : (theirs[theirs.length / 2 - 1]! + theirs[theirs.length / 2]!) / 2;
      const ours = up(sheet.debuffs, name);
      return mid >= JOB_REFERENCE && mid - ours >= JOB_SHORTFALL ? [{ ours, mid, f }] : [];
    });
    if (short.length < JOB_MIN_KILLS) continue;
    const ours = short.map((s) => s.ours).sort((a, b) => a - b);
    const mids = short.map((s) => s.mid).sort((a, b) => a - b);
    const span = (v: number[]) => (uptimeText(v[0]!) === uptimeText(v[v.length - 1]!) ? uptimeText(v[0]!) : `${uptimeText(v[0]!)} to ${uptimeText(v[v.length - 1]!)}`);
    jobs.push({ kind: 'debuff', title: name, count: short.length, gap: short.reduce((n, s) => n + s.mid - s.ours, 0),
      text: `Up ${span(ours)} of the fight on ${short.length} kills. The fastest kills had it up ${span(mids)}.` });
  }
  return jobs.sort((a, b) => b.count - a.count || b.gap - a.gap || byName(a.title, b.title)).slice(0, 1).map(({ kind, title, text }) => ({ kind, title, text }));
}

/** An ability a guide calls avoidable that killed again and again. */
function avoidableDeaths(input: NightIn, fights: readonly FightIn[]): NextItem[] {
  const by = new Map<string, { count: number; bosses: Set<string>; response: string; spot: Spot }>();
  for (const f of fights) {
    const notes = encounterNotes(f.encounterID);
    const sheet = input.sheets.get(f.id);
    if (!notes || !sheet) continue;
    for (const d of realDeaths(sheet)) {
      const note = d.by ? noteFor(notes, d.by) ?? noteFor(notes, plainName(d.by)) : undefined;
      if (note?.kind !== 'avoidable') continue;
      const name = plainName(d.by!);
      const row = by.get(name) ?? { count: 0, bosses: new Set<string>(), response: note.response, spot: { fight: f.id, t: from(d.at) } };
      row.count++;
      row.bosses.add(f.name);
      by.set(name, row);
    }
  }
  return [...by]
    .filter(([, r]) => r.bosses.size >= AVOIDABLE_BOSSES || r.count >= AVOIDABLE_DEATHS)
    .sort((a, b) => b[1].count - a[1].count || byName(a[0], b[0]))
    .slice(0, 1)
    .map(([title, r]) => ({ kind: 'avoidable' as const, title, text: `${many(r.count, 'death')} on ${list([...r.bosses])}. ${r.response}`, spot: r.spot }));
}

/** Consumables a large part of the raid lacked on at least half the kills read. */
function prepGaps(kills: readonly KillRead[]): NextItem[] {
  // Only kills whose every player was read: a share of a few is not a share of the raid.
  const read = kills.filter(({ sheet }) => sheet.prep?.length && sheet.prep.length >= lineupOf(sheet));
  const gap = (lacks: (p: NonNullable<RaidSheet['prep']>[number]) => boolean) => {
    const rows = read.map(({ sheet }) => ({ n: sheet.prep!.filter(lacks).length, of: sheet.prep!.length })).filter((r) => r.n > r.of * PREP_LACK);
    return read.length >= PREP_MIN_KILLS && rows.length >= read.length / 2 ? { kills: rows.length, share: rows.reduce((n, r) => n + r.n / r.of, 0) / rows.length } : null;
  };
  const tell = (title: string, what: string, g: ReturnType<typeof gap>): NextItem[] =>
    g ? [{ kind: 'prep', title, text: `About ${percent(g.share * 100)} of the raid had ${what} recorded at the pull on ${g.kills} of the ${read.length} kills read.` }] : [];
  return [...tell('Flasks and elixirs', 'neither', gap((p) => !p.flask && !p.elixir)), ...tell('Food', 'none', gap((p) => !p.food))];
}

/** "Bandalar" for "Bandalar, Summit Guardian": a list of bosses has commas of its own. */
const short = (boss: string) => boss.split(',')[0]!;

function shareText(headline: string, bosses: readonly NightBoss[], next: readonly NextItem[]): string {
  const clean = bosses.filter((b) => b.kill && b.pulls.length === 1 && b.read === 1 && b.lines[0]?.text === NO_DEATHS);
  const faster = bosses.filter((b) => b.before && b.before.size === b.size && b.seconds < b.before.seconds - 1).sort((a, b) => b.before!.seconds - b.seconds - (a.before!.seconds - a.seconds))[0];
  const first = next[0];
  return [
    headline.replace(/\.$/, ''),
    clean.length ? `nobody died on ${list(clean.map((b) => short(b.name)))}` : '',
    faster ? `${short(faster.name)} took ${clock(faster.seconds * 1000)}, down from ${clock(faster.before!.seconds * 1000)}` : '',
    first ? (first.kind === 'boss' ? `still to kill: ${short(first.title)}. ${first.text}` : `for next time, ${first.title}: ${first.text.charAt(0).toLowerCase()}${first.text.slice(1)}`) : '',
  ]
    .filter(Boolean)
    .join('\n');
}

// ---------- one raider ----------

/** One raider's kills that night, and the one thing that repeated. Undefined when they were on no boss kill or wipe. */
export function raiderNight(input: NightIn, actor: number): RaiderNight | undefined {
  const player = input.players.find((p) => p.id === actor);
  const present = bossFights(input.fights).filter((f) => f.players.includes(actor));
  if (!player || !present.length) return undefined;
  const habits: { f: FightIn; d: Death }[] = [];
  let read = 0;
  let noDrink = 0;
  let noFood = 0;
  let prepRead = 0;
  const kills = present.filter((f) => f.kill).map((f): RaiderKill => {
    const sheet = input.sheets.get(f.id);
    const row: RaiderKill = { fight: f.id, encounter: f.encounterID, name: f.name, seconds: (f.end - f.start) / 1000, read: !!sheet?.deaths, death: null, lacked: null, before: ownBefore(input, f.encounterID, player) };
    if (!sheet) return row;
    if (sheet.deaths) {
      read++;
      const all = realDeaths(sheet);
      const d = all.find((x) => x.actor === actor);
      if (d) {
        const by = d.by ? plainName(d.by) : null;
        const notes = encounterNotes(f.encounterID);
        const note = d.by ? noteFor(notes, d.by) ?? noteFor(notes, by!) : undefined;
        row.death = { at: d.at, by, text: `Died at ${clock(d.at)}${by ? ` to ${by}` : ''}.`, ...(note ? { guide: note.response } : {}) };
        if (d.by && !inMoment(d, all, lineupOf(sheet)) && d.at < f.end - f.start - LAST_SECONDS_MS) habits.push({ f, d });
      }
    }
    const prep = sheet.prep?.find((p) => p.actor === actor);
    if (prep) {
      prepRead++;
      const drink = !prep.flask && !prep.elixir;
      if (drink) noDrink++;
      if (!prep.food) noFood++;
      const lacked = [drink && 'flask or elixir', !prep.food && 'food'].filter(Boolean) as string[];
      row.lacked = lacked.length ? `No ${lacked.join(', no ')} recorded at the pull.` : null;
    }
    return row;
  });
  return { player: { id: player.id, name: player.name, class: player.class }, kills, read, one: oneThing(habits, { noDrink, noFood, prepRead }) };
}

function oneThing(habits: readonly { f: FightIn; d: Death }[], prep: { noDrink: number; noFood: number; prepRead: number }): RaiderNight['one'] {
  const top = mostCommon(habits.map((h) => (h.d.by === 'Melee' ? null : h.d.by)));
  const spot = (h: { f: FightIn; d: Death }): Spot => ({ fight: h.f.id, t: from(h.d.at) });
  if (top && top.count >= 2) {
    const same = habits.filter((h) => h.d.by && plainName(h.d.by) === top.name);
    return { text: `${top.name} was the killing blow on ${list(same.map((h) => h.f.name))}.`, spot: spot(same[0]!) };
  }
  if (habits.length >= 2) return { text: `Died on ${habits.length} kills: ${list(habits.map((h) => `${h.f.name} at ${clock(h.d.at)}`))}.`, spot: spot(habits[0]!) };
  const often = (n: number) => n >= HABIT_MIN_KILLS && n >= prep.prepRead * HABIT_SHARE;
  if (often(prep.noDrink)) return { text: `No flask or elixir recorded at the pull on ${prep.noDrink} of ${prep.prepRead} kills.` };
  if (often(prep.noFood)) return { text: `No food recorded at the pull on ${prep.noFood} of ${prep.prepRead} kills.` };
  return null;
}

/** The raider's own latest earlier kill of a boss: the one player of that name and class who was in it. */
export function ownBefore(input: Pick<NightIn, 'earlier'>, encounter: number, player: Pick<PlayerIn, 'name' | 'class'>): RaiderKill['before'] {
  for (const night of input.earlier) {
    for (const kill of bossFights(night.fights).filter((f) => f.kill && f.encounterID === encounter).reverse()) {
      const same = night.players.filter((p) => p.name === player.name && p.class === player.class && kill.players.includes(p.id));
      if (same.length === 1) return { code: night.code, start: night.start, fight: kill.id, seconds: (kill.end - kill.start) / 1000, actor: same[0]!.id };
    }
  }
  return null;
}
