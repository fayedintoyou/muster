// What ended a pull, and whether pulls keep ending in the same place (docs/logs-night.md). Pure: no React, DOM or
// Worker APIs. It says when people died and to what, in the log's own terms; it never says why.

import { plainName } from './names.ts';
import { clock, echoes, type BossCast, type Death, type Pull, type RaidSheet } from './raid.ts';

/** The span a moment's deaths fall in. */
export const MOMENT_MS = 10_000;
/** A moment needs this many deaths, and this share of the raid. */
export const MOMENT_MIN_DEATHS = 3;
export const MOMENT_MIN_SHARE = 0.25;
/** The ability is named when it dealt at least this share of the moment's killing blows. */
export const MOMENT_NAMED_SHARE = 0.5;
/** A wall: at least this many wipes ending within this many points of each other. */
export const WALL_MIN_WIPES = 3;
export const WALL_POINTS = 5;
/** A wipe recorded at or under this is a boss with more than one health bar, or a reset at the end; it says nothing of progress. */
export const WALL_MIN_PERCENT = 1;
/** The lead-in a link to the replay gives before a moment. */
export const LEAD_SECONDS = 6;

export interface Moment {
  /** ms from the pull: the first and last of its deaths. */
  at: number;
  until: number;
  /** People who died, each once however often they did. */
  deaths: number;
  /** Players in the fight. */
  of: number;
  /** The ability that dealt at least half of its killing blows, and how many. */
  by: string | null;
  byCount: number;
}

/** Someone's deaths on the sheet, without the second entry a priest's Spirit of Redemption leaves. */
export function realDeaths(sheet: Pick<RaidSheet, 'deaths'>): Death[] {
  const deaths = sheet.deaths ?? [];
  const echo = echoes(deaths);
  return deaths.filter((_, i) => !echo[i]);
}

export const lineupOf = (sheet: Pick<RaidSheet, 'roles'>): number => sheet.roles.tanks + sheet.roles.healers + sheet.roles.dps;

/** The people who died in the ten seconds from a death: each one's first death there. */
function within(first: Death, deaths: readonly Death[]): Death[] {
  const seen = new Set<number>();
  return deaths.filter((d) => d.at >= first.at && d.at - first.at < MOMENT_MS && !seen.has(d.actor) && !!seen.add(d.actor));
}
const enough = (n: number, of: number) => n >= Math.max(MOMENT_MIN_DEATHS, of * MOMENT_MIN_SHARE);

/** The ten seconds that held the most deaths, the earliest of equals; null when no ten seconds held enough of the raid. */
export function momentOf(deaths: readonly Death[], of: number): Moment | null {
  let best: Death[] = [];
  deaths.forEach((d) => {
    const near = within(d, deaths);
    if (near.length > best.length) best = near;
  });
  if (!enough(best.length, of)) return null;
  const top = mostCommon(best.map((d) => d.by));
  const named = top && top.count >= best.length * MOMENT_NAMED_SHARE ? top : null;
  return { at: best[0]!.at, until: best[best.length - 1]!.at, deaths: best.length, of, by: named?.name ?? null, byCount: named?.count ?? 0 };
}

/** Whether a death fell in any ten seconds that qualify as a moment: the raid's death, not a person's. */
export function inMoment(d: Death, deaths: readonly Death[], of: number): boolean {
  return deaths.some((first) => d.at >= first.at && d.at - first.at < MOMENT_MS && enough(within(first, deaths).length, of));
}

/** The ability behind most of these killing blows, the first by name of equals; null when the log named none. */
export function mostCommon(names: readonly (string | null)[]): { name: string; count: number } | null {
  const counts = new Map<string, number>();
  for (const n of names) if (n) counts.set(plainName(n), (counts.get(plainName(n)) ?? 0) + 1);
  const [top] = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  return top ? { name: top[0], count: top[1] } : null;
}

/** The boss's percent where at least three wipes ended together, null when they didn't. The latest wipe is always one of them. */
export function wallOf(pulls: readonly Pull[], severalBars: boolean): { count: number; low: number; high: number } | null {
  if (severalBars) return null;
  const ends = pulls.filter((p) => !p.kill && p.bossPercent !== null).map((p) => p.bossPercent!);
  if (ends.some((p) => p <= WALL_MIN_PERCENT)) return null;
  const last = ends[ends.length - 1];
  if (last === undefined) return null;
  let best: number[] = [];
  for (const low of ends) {
    const together = ends.filter((p) => p >= low && p - low <= WALL_POINTS);
    if (together.includes(last) && together.length > best.length) best = together;
  }
  return best.length >= WALL_MIN_WIPES ? { count: best.length, low: Math.min(...best), high: Math.max(...best) } : null;
}

/** When a later pull met the same ability and nobody died to it: the first cast of it there, in ms. A death with no recorded
 *  cause could have been to it, so then nothing is said. */
export function survived(ability: string, next: { deaths: readonly Death[]; casts?: readonly BossCast[] | undefined }): number | null {
  if (next.deaths.some((d) => !d.by || plainName(d.by) === ability)) return null;
  const times = next.casts?.find((c) => plainName(c.ability) === ability)?.times;
  return times?.length ? Math.min(...times) : null;
}

const ORDINAL = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
export const words = (n: number): string => ORDINAL[n] ?? String(n);

/** "15 of 27 died within a second from 6:23, all to Flame Breath" */
export function momentText(m: Moment): string {
  const seconds = Math.ceil((m.until - m.at) / 1000);
  const span = seconds <= 1 ? 'within a second' : `within ${words(seconds)} seconds`;
  const by = m.by === null ? '' : m.byCount === m.deaths ? `, all to ${m.by}` : `, ${m.byCount} of them to ${m.by}`;
  return `${m.deaths} of ${m.of} died ${span} from ${clock(m.at)}${by}`;
}
