import type { Replay, Track } from './replay.ts';

// The points of a pull worth jumping to, from the replay alone. Health is known only at samples, so a low moment says
// what was seen. The boss's cast before a moment is given as what came before it, never as its cause.

export interface Moment {
  /** ms from the pull: the first death, or the lowest sample seen. */
  at: number;
  kind: 'died' | 'low';
  /** Actor ids, each once. */
  who: number[];
  /** The lowest health seen, for `low`. */
  health?: number;
  after?: string;
}

const DEATHS_WITHIN = 10_000;
const LOWS_WITHIN = 5_000;
const CAST_WITHIN = 5_000;
const LOW = 15;
/** A dip lasts until its player is seen above this, so hovering around 15% is one dip. */
const RECOVERED = 25;
const MOST = 6;
/** A second death this soon with no resurrection is the log's second entry for the first one. */
const ECHO_WITHIN = 20_000;

/** How long before a moment playback starts. */
export const LEAD_IN = 6_000;
export const leadIn = (m: Moment): number => Math.max(0, m.at - LEAD_IN);

/** When a player died. */
export function deathsOf(track: Track): number[] {
  const out: number[] = [];
  track.life.forEach(([at, alive], i) => {
    if (alive) return;
    const before = track.life[i - 1];
    if (before && !before[1]) {
      const livedBetween = track.points.some(([ms, , , hp]) => ms > before[0] && ms < at && hp !== null && hp > 0);
      if (at - before[0] <= ECHO_WITHIN || !livedBetween) return;
    }
    out.push(at);
  });
  return out;
}

function lowsOf(track: Track): { at: number; health: number }[] {
  const deaths = deathsOf(track);
  const out: { at: number; health: number }[] = [];
  let dip: { at: number; health: number } | undefined;
  let died = 0; // deaths passed so far: a dip belongs to one life, and one that life never came back from is that death's
  for (const [at, , , health] of track.points) {
    while (died < deaths.length && deaths[died]! <= at) {
      died++;
      dip = undefined;
    }
    // Nothing is left to survive at 0, and a body's samples are not a dip.
    if (!health || track.life.findLast(([ms]) => ms <= at)?.[1] === false) continue;
    if (health <= LOW) {
      if (!dip || health < dip.health) dip = { at, health };
    } else if (health > RECOVERED && dip) {
      out.push(dip);
      dip = undefined;
    }
  }
  if (dip && died === deaths.length) out.push(dip);
  return out;
}

/** Runs of things in time order, each run no longer than `within` from its first. */
function runs<T extends { at: number }>(all: T[], within: number): T[][] {
  const out: T[][] = [];
  for (const one of [...all].sort((a, b) => a.at - b.at)) {
    const run = out.at(-1);
    if (run && one.at - run[0]!.at <= within) run.push(one);
    else out.push([one]);
  }
  return out;
}

/** At most six, in time order. Deaths are kept first (the earliest), then the lowest health seen. */
export function replayMoments(replay: Replay, players: readonly number[]): Moment[] {
  const tracks = replay.tracks.filter((t) => players.includes(t.id));
  const casts = replay.casts.flatMap((c) => c.times.map((at) => ({ at, ability: c.ability }))).sort((a, b) => a.at - b.at);
  const moment = (kind: Moment['kind'], run: { at: number; id: number }[], at = run[0]!.at): Moment => {
    // For several people the cast has to come before the first of them, or "after" would be untrue of some.
    const cast = casts.findLast((c) => c.at <= (new Set(run.map((r) => r.id)).size > 1 ? run[0]!.at : at) && at - c.at <= CAST_WITHIN);
    return { at, kind, who: [...new Set(run.map((r) => r.id))], ...(cast ? { after: cast.ability } : {}) };
  };
  const died = runs(tracks.flatMap((t) => deathsOf(t).map((at) => ({ at, id: t.id }))), DEATHS_WITHIN).map((run) => moment('died', run));
  const low = runs(tracks.flatMap((t) => lowsOf(t).map((l) => ({ ...l, id: t.id }))), LOWS_WITHIN)
    .map((run) => {
      // The time and the cast before it go with the reading that is quoted.
      const lowest = run.reduce((a, b) => (b.health < a.health ? b : a));
      return { ...moment('low', run, lowest.at), health: lowest.health };
    })
    .sort((a, b) => a.health - b.health || a.at - b.at);
  return [...died, ...low].slice(0, MOST).sort((a, b) => a.at - b.at);
}

export function momentWords(m: Moment, name: (id: number) => string): string {
  const what =
    m.kind === 'died'
      ? m.who.length === 1 ? `${name(m.who[0]!)} died` : `${m.who.length} died`
      : m.who.length === 1 ? `${name(m.who[0]!)} seen at ${m.health}%` : `${m.who.length} seen at ${LOW}% or under`;
  return m.after ? `${what} after ${m.after}` : what;
}
