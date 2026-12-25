// Press order: when each button was cast in a kill, for one player and for the ranked members of their group, and what
// can honestly be read from laying them side by side. Pure: no React, DOM or Worker APIs.
// The plan is docs/logs-deeper.md ("Press order"). These shapes are the contract the Worker and the page share.
//
// A cast is shown where it *finished* (Warcraft Logs' `cast` event), so a spell with a cast time lands later than the
// button went down, and anything pressed before the pull is not there. The page says so once. Nothing here claims an
// ability was available: the lines say what was cast and when.

import { consumableMeta, gearMeta, specGuide, type SpecGuide } from './catalog.ts';
import { plainSheet, rankless } from './facts.ts';
import { gate, median, TAGS } from './findings.ts';
import type { FactSheet, Role, Span } from './types.ts';
import { clock } from './windfury.ts';

// First guesses, to be set on real kills (the plan's thresholds, named so a change is one line).
/** The opener is this many casts... */
export const OPENER_CASTS = 8;
/** ...in this many ms from the pull. */
export const OPENER_WINDOW_MS = 20_000;
/** A cooldown is a finding when first cast this much later than the members' median... */
export const COOLDOWN_LATE_MS = 20_000;
/** ...and later than this share of the player's own fight. */
export const COOLDOWN_LATE_SHARE = 0.15;
/** Cadence looks at abilities cast at least this many times (by the player, and by each member counted)... */
export const CADENCE_MIN_CASTS = 5;
/** ...and is a finding when the player's median gap is at least this much longer than the members'... */
export const CADENCE_LONGER_SHARE = 0.25;
/** ...and at least this many ms longer. */
export const CADENCE_LONGER_MS = 1500;
/** The chart draws at most this many ability lanes; the rest are counted. */
export const MAX_LANES = 12;
/** A buff with no cast of its own gets a lane only if it was not up for nearly the whole fight (a stance or an armor). */
export const ALWAYS_UP_SHARE = 0.9;
/** A cast ability beyond the guide's lists needs this many casts from one side to get a lane. */
export const OTHER_LANE_CASTS = 2;

/** Racial abilities: shifted by race, so they are left out of an opener and out of cooldown timing. The Forever ones
 *  (Elune's Light, Eureka, Read Leyline and Skysight, Shatter Curse) are the ones the WoWSims Forever `racials.go`
 *  registers by hand. */
export const RACIALS: readonly string[] = [
  'Arcane Torrent',
  'Berserking',
  'Blood Fury',
  'Cannibalize',
  'Elune’s Light',
  "Elune's Light",
  'Escape Artist',
  'Eureka',
  'Eureka!',
  'Every Man for Himself',
  'Gift of the Naaru',
  'Mana Tap',
  'Perception',
  'Read Leyline',
  'Shadowmeld',
  'Shatter Curse',
  'Skysight',
  'Stoneform',
  'Will of the Forsaken',
  'War Stomp',
];

/** In a guide's `cooldowns` but not damage: defensives, resets, and mana, energy or rage returns. Timing one of these
 *  against a damage dealer's fight would read as a fault where there is none. */
export const NOT_OFFENSIVE: readonly string[] = [
  'Barkskin',
  'Bloodrage',
  'Berserker Rage',
  'Cold Snap',
  'Dark Sacrifice',
  'Dash',
  'Demonic Sacrifice',
  'Deterrence',
  'Divine Protection',
  'Divine Shield',
  'Divine Spirit',
  'Enrage',
  'Evocation',
  'Fel Domination',
  'Frenzied Regeneration',
  'Innervate',
  'Inner Focus',
  'Last Stand',
  'Mana Tide Totem',
  'Preparation',
  'Readiness',
  'Retaliation',
  'Righteous Fury',
  'Shamanistic Rage',
  'Shield Wall',
  'Thistle Tea',
  'Vampiric Embrace',
  'Vanish',
];

/** One kill's presses: `names[i]` is an ability, `at` holds [ms from the pull, index into names], in time order. */
export interface Presses {
  seconds: number;
  names: string[];
  at: [ms: number, name: number][];
}

/** One side of the lanes chart: an ability's cast times, and a maintained buff's spans, in ms from the pull. Every
 *  side of one view has the same lanes, in the same order, a lane with no casts on a side being empty there. */
export interface Lane {
  name: string;
  presses: number[];
  spans?: Span[];
}

export interface OpenerStep {
  /** The ability most members cast at this position, null when no more than half agreed (a tie is mixed). */
  usual: string | null;
  /** The most common cast here, agreed or not (alphabetical among equals), so a mixed position can still say what led. */
  top: string;
  /** How many members cast the most common ability here, of all the members compared (one with no cast here counts
   *  against it: a position is agreed only when more than half of them chose the same). */
  agreed: number;
  of: number;
  /** What the player cast here, null when their opener was shorter. */
  player: string | null;
  /** The first position where the player differs from an agreed one (damage dealers only). */
  marked: boolean;
}

export interface CooldownTiming {
  name: string;
  /** ms from the pull of the player's first cast, null when never cast. */
  playerFirst: number | null;
  playerCount: number;
  /** Among the members who cast it. */
  medianFirst: number;
  medianCount: number;
  had: number;
  finding: boolean;
}

export interface Cadence {
  name: string;
  /** Median ms between consecutive casts; null with fewer than two casts. */
  playerGap: number | null;
  medianGap: number;
  playerCount: number;
  had: number;
  finding: boolean;
}

/** What `?presses=1` answers once the members' presses are kept. */
export interface PressesView {
  fightSeconds: number;
  /** Members whose casts were read, by their index in the comparison's `group`; the rest were unreadable. */
  members: { index: number; name: string; seconds: number; lanes: Lane[] }[];
  /** How many of the group could not be read (an incomplete or missing page). */
  unread: number;
  player: { lanes: Lane[] };
  /** Abilities either side cast that got no lane. */
  others: number;
  opener: OpenerStep[];
  cooldowns: CooldownTiming[];
  cadence: Cadence[];
  /** False for healers and tanks: the tables are shown, nothing is marked as a finding. */
  findings: boolean;
  /** Ready-made lines, as the comparison's `words` are: the finding lines only (the tables are the page's), a caveat
   *  for the cadence section, and the tables as text for "copy for chat". */
  words: { opener: string[]; cooldowns: string[]; cadence: string[]; caveat: string; bundle: string };
}

// ---------- reading Warcraft Logs' event answers ----------

/** A cast event, reduced to what is kept: ms on the report's clock and the ability. */
export interface CastEvent {
  timestamp: number;
  abilityGameID: number;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * One member's `fights { startTime endTime }` and `events(...)` answers, as the Worker gets them. Undefined when the
 * part is missing (a report that could not be read), the page is not the whole of it (`nextPageTimestamp` set, so
 * the casts would be a stretch of the fight), or the shape is wrong. Only `cast` events are kept (a cast that began
 * but was cut short is not one), in time order.
 */
export function readCastPage(fights: unknown, events: unknown): { start: number; end: number; events: CastEvent[] } | undefined {
  const fight = Array.isArray(fights) && fights.length === 1 ? fights[0] : undefined;
  if (!isObject(fight) || !finite(fight.startTime) || !finite(fight.endTime) || fight.endTime <= fight.startTime) return undefined;
  if (!isObject(events) || !Array.isArray(events.data) || events.nextPageTimestamp !== null) return undefined;
  const out: CastEvent[] = [];
  for (const e of events.data) {
    if (!isObject(e) || !finite(e.timestamp) || typeof e.type !== 'string') return undefined;
    if (e.type === 'cast' && Number.isInteger(e.abilityGameID)) out.push({ timestamp: e.timestamp, abilityGameID: e.abilityGameID as number });
  }
  out.sort((a, b) => a.timestamp - b.timestamp);
  return { start: fight.startTime, end: fight.endTime, events: out };
}

/** The ids of a fact sheet's cast rows, to their (merged) names: how a cast event is named. */
export function castNames(sheet: Pick<FactSheet, 'casts'>): Map<number, string> {
  return new Map(sheet.casts.flatMap((c) => c.ids.map((id) => [id, c.name] as const)));
}

/** Presses from (ms, ability) pairs: in time order, ties by ability name, and the names table in the order they first
 *  appear in that order, so the same events give the same presses whatever order they were read in. */
function pressesFrom(seconds: number, pairs: [ms: number, name: string][]): Presses | undefined {
  if (!pairs.length) return undefined;
  const sorted = [...pairs].sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  const names: string[] = [];
  const at: Presses['at'] = sorted.map(([ms, name]) => {
    let i = names.indexOf(name);
    if (i < 0) i = names.push(name) - 1;
    return [ms, i];
  });
  return { seconds, names, at };
}

/** A member's kept presses. An event whose ability is in no cast row of the sheet is dropped, and so is one outside
 *  the fight. Undefined when nothing is left: a member with no casts at all is unread, never a row of zeros. */
export function buildPresses(events: readonly CastEvent[], start: number, end: number, names: ReadonlyMap<number, string>): Presses | undefined {
  const pairs: [number, string][] = [];
  for (const e of events) {
    const name = names.get(e.abilityGameID);
    if (name !== undefined && e.timestamp >= start && e.timestamp <= end) pairs.push([e.timestamp - start, name]);
  }
  return pressesFrom((end - start) / 1000, pairs);
}

/** The guild player's presses, from the casts their sheet's evidence already keeps. */
export function playerPresses(sheet: FactSheet): Presses | undefined {
  const actions = sheet.evidence?.actions;
  if (!actions) return undefined;
  return pressesFrom(
    sheet.fightSeconds,
    actions.flatMap((a) => (a.name === 'Melee' ? [] : a.times.map((t) => [t, a.name] as [number, string]))),
  );
}

// ---------- reading the casts of one side ----------

interface Side {
  seconds: number;
  /** Cast times (ms) by ability, in time order, presses only (no consumables, gear, autos or melee). */
  casts: Map<string, number[]>;
  /** The same casts in time order. */
  order: [ms: number, name: string][];
  sheet: FactSheet;
}

/** Whether a cast row is a button the player chose. Consumables, gear, enchant and external effects, Auto Shot and
 *  melee are not. */
function isPress(name: string, ids: readonly number[], guide: SpecGuide | null): boolean {
  if (name === 'Melee') return false;
  for (const id of ids) {
    const kind = TAGS.spells[String(id)]?.kind;
    if (kind === 'auto' || kind === 'consumable' || kind === 'gear' || kind === 'external') return false;
  }
  if (consumableMeta(ids, name)) return false;
  return !gearMeta(ids, name, { guide, isCast: true });
}

function sideOf(presses: Presses, kept: FactSheet, guide: SpecGuide | null): Side {
  // Presses kept for a member carry ranked names; they are read the way the sheet is.
  const sheet = plainSheet(kept);
  const names = presses.names.map(rankless(kept));
  const ids = new Map(sheet.casts.map((c) => [c.name, c.ids] as const));
  const keep = names.map((n) => isPress(n, ids.get(n) ?? [], guide));
  const casts = new Map<string, number[]>();
  const order: Side['order'] = [];
  for (const [ms, i] of presses.at) {
    if (!keep[i]) continue;
    const name = names[i]!;
    const list = casts.get(name) ?? [];
    list.push(ms);
    casts.set(name, list);
    order.push([ms, name]);
  }
  return { seconds: presses.seconds, casts, order, sheet };
}

const gaps = (times: readonly number[]) => times.slice(1).map((t, i) => t - times[i]!);

// ---------- the view ----------

export interface PressInput {
  class: string;
  spec: string;
  role: Role;
  /** The player's fact sheet (its evidence carries their casts). */
  player: FactSheet;
  /** The members whose casts were read: their index in the group, name, kept presses and fact sheet. */
  members: { index: number; name: string; presses: Presses; sheet: FactSheet }[];
  /** Members of the group that could not be read. */
  unread: number;
  /** The index (in the group) of the member compared alone, or null for all of them. */
  picked: number | null;
  /** The first words the page and the lines use. */
  names: { player: string; picked: string | null };
}

/** The lanes both sides share: the guide's core, then its cooldowns, then anything else cast at least twice, a buff
 *  only when it was not up for nearly the whole fight; at most MAX_LANES. */
function laneNames(guide: SpecGuide | null, sides: Side[]): { names: string[]; others: number } {
  const total = new Map<string, number>();
  const most = new Map<string, number>();
  for (const s of sides)
    for (const [name, times] of s.casts) {
      total.set(name, (total.get(name) ?? 0) + times.length);
      most.set(name, Math.max(most.get(name) ?? 0, times.length));
    }
  const buffed = new Set<string>();
  for (const s of sides)
    for (const b of s.sheet.buffs) {
      const named = guide?.cooldowns.includes(b.name) || guide?.ownBuffs.includes(b.name);
      if (named && b.uptime < ALWAYS_UP_SHARE && b.spans.length) buffed.add(b.name);
    }
  const listed = [...(guide?.core ?? []), ...(guide?.cooldowns ?? [])];
  const wanted = (name: string) => total.has(name) || buffed.has(name);
  const first = [...new Set(listed)].filter(wanted);
  const rest = [...new Set([...total.keys(), ...buffed])]
    .filter((n) => !first.includes(n) && ((most.get(n) ?? 0) >= OTHER_LANE_CASTS || buffed.has(n)))
    .sort((a, b) => (total.get(b) ?? 0) - (total.get(a) ?? 0) || (a < b ? -1 : 1));
  const all = [...first, ...rest];
  return { names: all.slice(0, MAX_LANES), others: new Set([...total.keys()]).size - all.slice(0, MAX_LANES).filter((n) => total.has(n)).length };
}

function lanesOf(names: readonly string[], side: Side, guide: SpecGuide | null): Lane[] {
  return names.map((name) => {
    const lane: Lane = { name, presses: side.casts.get(name) ?? [] };
    if (guide?.cooldowns.includes(name) || guide?.ownBuffs.includes(name)) {
      const spans = side.sheet.buffs.find((b) => b.name === name)?.spans;
      if (spans?.length) lane.spans = spans.map(([a, b]) => [a, b] as const);
    }
    return lane;
  });
}

/** Position by position, what the members cast first. Racial abilities, and the defensives and mana returns of
 *  `NOT_OFFENSIVE`, are left out of every opener: they sit wherever a race, a mana bar or a pull happens to put them. */
function openers(sides: readonly Side[], player: Side, marks: boolean, thin: boolean): OpenerStep[] {
  const opener = (s: Side) =>
    s.order
      .filter(([ms, name]) => ms <= OPENER_WINDOW_MS && !RACIALS.includes(name) && !NOT_OFFENSIVE.includes(name))
      .slice(0, OPENER_CASTS)
      .map(([, name]) => name);
  const theirs = sides.map(opener);
  const mine = opener(player);
  const length = Math.max(mine.length, ...theirs.map((o) => o.length));
  const steps: OpenerStep[] = [];
  let marked = false;
  for (let i = 0; i < length; i++) {
    const here = theirs.flatMap((o) => (o[i] === undefined ? [] : [o[i]!]));
    if (!here.length) continue;
    // A member with no cast here counts against agreement: nine short openers and one long one agree on nothing.
    const count = new Map<string, number>();
    for (const n of here) count.set(n, (count.get(n) ?? 0) + 1);
    const best = [...count].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]!;
    // One readable member and no pick is no group: nothing is agreed.
    const agreed = !thin && best[1] * 2 > theirs.length;
    const step: OpenerStep = { usual: agreed ? best[0] : null, top: best[0], agreed: best[1], of: theirs.length, player: mine[i] ?? null, marked: false };
    if (marks && !marked && agreed && step.player !== null && step.player !== best[0]) step.marked = marked = true;
    steps.push(step);
  }
  return steps;
}

const seconds1 = (ms: number) => (Math.round(ms / 100) / 10).toFixed(1) + ' s';
const times = (n: number) => (n === 1 ? '1 time' : `${n} times`);

export function describePresses(input: PressInput): PressesView {
  const guide = specGuide(input.class, input.spec);
  const mine = playerPresses(input.player);
  const player = sideOf(mine ?? { seconds: input.player.fightSeconds, names: [], at: [] }, input.player, guide);
  const all = [...input.members].sort((a, b) => a.index - b.index).map((m) => ({ ...m, side: sideOf(m.presses, m.sheet, guide) }));
  const against = input.picked === null ? all : all.filter((m) => m.index === input.picked);
  const sides = against.map((m) => m.side);
  const marks = input.role === 'dps';
  const picked = input.names.picked !== null;
  const ref = input.names.picked ?? 'ranked kills';
  const of = sides.length;

  const { names, others } = laneNames(guide, [player, ...all.map((m) => m.side)]);
  const thin = !picked && of < 2;
  const opener = openers(sides, player, marks, thin);

  // Cooldown timing: guide cooldowns that most members cast, so passive procs and buffs put up before the pull fall away.
  const cooldowns: CooldownTiming[] = [];
  for (const name of guide?.cooldowns ?? []) {
    if (RACIALS.includes(name) || NOT_OFFENSIVE.includes(name)) continue;
    const used = sides.map((s) => s.casts.get(name)).filter((t): t is number[] => !!t?.length);
    if (!of || used.length < gate(of)) continue;
    const mineCasts = player.casts.get(name) ?? [];
    const playerFirst = mineCasts[0] ?? null;
    const medianFirst = median(used.map((t) => t[0]!));
    const late = playerFirst !== null && playerFirst - medianFirst > COOLDOWN_LATE_MS && playerFirst > COOLDOWN_LATE_SHARE * player.seconds * 1000;
    cooldowns.push({
      name,
      playerFirst,
      playerCount: mineCasts.length,
      medianFirst,
      medianCount: median(used.map((t) => t.length)),
      had: used.length,
      finding: marks && !thin && (playerFirst === null || late),
    });
  }

  // Cadence: the guide's core abilities that most members cast often enough to have a rhythm.
  const cadence: Cadence[] = [];
  for (const name of guide?.core ?? []) {
    const mineCasts = player.casts.get(name) ?? [];
    if (mineCasts.length < CADENCE_MIN_CASTS) continue;
    const rhythms = sides.flatMap((s) => {
      const t = s.casts.get(name);
      return t && t.length >= CADENCE_MIN_CASTS ? [median(gaps(t))] : [];
    });
    if (!of || rhythms.length < gate(of)) continue;
    const playerGap = median(gaps(mineCasts));
    const medianGap = median(rhythms);
    cadence.push({
      name,
      playerGap,
      medianGap,
      playerCount: mineCasts.length,
      had: rhythms.length,
      finding: marks && !thin && playerGap >= medianGap * (1 + CADENCE_LONGER_SHARE) && playerGap >= medianGap + CADENCE_LONGER_MS,
    });
  }

  const me = input.names.player;
  const words = {
    opener: opener.flatMap((s, i) => {
      if (!s.marked) return [];
      if (i === 0)
        return [picked ? `${me} opened with ${s.player}; ${ref} opened with ${s.usual}.` : `${me} opened with ${s.player}; ${s.agreed} of ${s.of} ranked kills opened with ${s.usual}.`];
      return [
        picked
          ? `${me}’s cast ${i + 1} was ${s.player}; ${ref} cast ${s.usual} there.`
          : `${me}’s cast ${i + 1} was ${s.player}; ranked kills usually cast ${s.usual} there (${s.agreed} of ${s.of}).`,
      ];
    }),
    cooldowns: cooldowns.flatMap((c) => {
      if (!c.finding) return [];
      const had = picked ? '' : ` (${c.had} of ${of})`;
      return [
        c.playerFirst === null
          ? `${c.name} wasn’t cast; ${ref} cast it ${times(c.medianCount)}${had}.`
          : `${c.name} was first cast at ${clock(c.playerFirst)}; ${ref}, at ${clock(c.medianFirst)}${picked ? '' : ` (${c.had} of ${of} cast it)`}.`,
      ];
    }),
    cadence: cadence.flatMap((c) =>
      c.finding ? [`${c.name} came round every ${seconds1(c.playerGap!)}; ${ref}, every ${seconds1(c.medianGap)}.`] : [],
    ),
    caveat: 'A longer gap between casts can be movement, a mechanic or resources, not only slower casting.',
    bundle: '',
  };
  words.bundle = bundle(input, opener, cooldowns, cadence, words, ref, of, picked);

  return {
    fightSeconds: input.player.fightSeconds,
    members: all.map((m) => ({ index: m.index, name: m.name, seconds: m.presses.seconds, lanes: lanesOf(names, m.side, guide) })),
    unread: input.unread,
    player: { lanes: lanesOf(names, player, guide) },
    others,
    opener,
    cooldowns,
    cadence,
    findings: marks,
    words,
  };
}

/** The three tables as plain text, for "copy for chat". Casts are where they finished. With one member picked there is
 *  no group, so no counts, no "median" and no "usually". */
function bundle(
  input: PressInput,
  opener: OpenerStep[],
  cooldowns: CooldownTiming[],
  cadence: Cadence[],
  words: Pick<PressesView['words'], 'opener' | 'cooldowns' | 'cadence'>,
  ref: string,
  of: number,
  picked: boolean,
): string {
  const me = input.names.player;
  const at = (ms: number | null) => (ms === null ? '—' : clock(ms));
  const med = picked ? '' : 'median ';
  return [
    `Cast order · casts are shown where they finished · ${me} against ${picked ? ref : `${of} ranked ${of === 1 ? 'kill' : 'kills'}`}`,
    'Opener · position | ' + ref + ' | ' + me,
    ...opener.map((s, i) => {
      const theirs = picked ? s.top : s.usual === null ? `mixed (${s.top}, ${s.agreed} of ${s.of})` : `${s.usual} (${s.agreed} of ${s.of})`;
      return `${i + 1} | ${theirs} | ${s.player ?? '—'}${s.marked ? ' | differs' : ''}`;
    }),
    `Cooldown timing · ability | ${me} first cast | ${me} casts | ${ref} ${med}first cast | ${ref} ${med}casts${picked ? '' : ' | cast it'}`,
    ...cooldowns.map((c) => `${c.name} | ${at(c.playerFirst)} | ${c.playerCount} | ${at(c.medianFirst)} | ${c.medianCount}${picked ? '' : ` | ${c.had} of ${of}`}`),
    `Cadence · ability | ${me} ${med}gap | ${ref} ${med}gap | ${me} casts${picked ? '' : ` | cast ${CADENCE_MIN_CASTS}+ times`}`,
    ...cadence.map((c) => `${c.name} | ${seconds1(c.playerGap!)} | ${seconds1(c.medianGap)} | ${c.playerCount}${picked ? '' : ` | ${c.had} of ${of}`}`),
    ...words.opener,
    ...words.cooldowns,
    ...words.cadence,
    'A longer gap between casts can be movement, a mechanic or resources, not only slower casting.',
  ].join('\n');
}

/** A gap between casts, as the page and the lines write it ("10.4 s"). */
export const gapText = seconds1;
