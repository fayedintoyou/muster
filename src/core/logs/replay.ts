import { reduceBossCasts, reduceHealth, type BossCast } from './raid.ts';

export type Sample = [ms: number, x: number, y: number, health: number | null];
export interface Track {
  id: number;
  points: Sample[];
  life: [ms: number, alive: boolean][];
  power: [ms: number, count: number][];
}
export interface Replay {
  tracks: Track[];
  bosses: { id: number; name: string }[];
  health: [number, number][];
  casts: BossCast[];
  map?: number;
  otherMaps?: boolean;
  incomplete?: boolean;
}
export interface ReplayStep {
  replay: Replay;
  from: number;
  pages: number;
}
type Pull = { start: number; end: number; players: number[] };
type Row = Record<string, unknown>;
const row = (v: unknown): v is Row => !!v && typeof v === 'object';
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function startReplay(report: Row, fight: Pull): Replay {
  const entries = row(report.enemies) && row(report.enemies.data) && report.enemies.data.entries;
  const bosses = Array.isArray(entries)
    ? entries.flatMap((e) =>
        row(e) && e.type === 'Boss' && finite(e.id) && typeof e.name === 'string' ? [{ id: e.id, name: e.name }] : [],
      )
    : [];
  const casts = reduceBossCasts(report.casts, report.enemies, fight.start);
  const replay: Replay = {
    bosses,
    tracks: [...new Set([...fight.players, ...bosses.map((b) => b.id)])].map((id) => ({ id, points: [], life: [], power: [] })),
    health: reduceHealth(report.hp, fight.start, (fight.end - fight.start) / 1000)?.health ?? [],
    casts: 'casts' in casts ? casts.casts : [],
  };
  const power = report.power;
  if (row(power) && power.nextPageTimestamp === null && Array.isArray(power.data)) {
    for (const e of power.data) {
      if (!row(e) || !finite(e.timestamp) || e.timestamp < fight.start || e.timestamp > fight.end) continue;
      const track = replay.tracks.find((t) => t.id === e.targetID);
      if (!track) continue;
      const count =
        e.type === 'removedebuff'
          ? 0
          : e.type === 'applydebuff'
            ? 1
            : (e.type === 'applydebuffstack' || e.type === 'removedebuffstack') && finite(e.stack)
              ? e.stack
              : null;
      if (count !== null) track.power.push([e.timestamp - fight.start, count]);
    }
  }
  return replay;
}

export function addSamples(replay: Replay, events: unknown[], fight: Pull, enemiesOnly = false) {
  const tracks = new Map(replay.tracks.map((track) => [track.id, track]));
  const bosses = new Set(replay.bosses.map((b) => b.id));
  for (const e of events) {
    if (!row(e) || !finite(e.timestamp) || e.timestamp < fight.start || e.timestamp > fight.end) continue;
    const ms = e.timestamp - fight.start;
    const target = finite(e.targetID) && tracks.get(e.targetID);
    if (!enemiesOnly && target && (e.type === 'death' || e.type === 'resurrect')) {
      target.life.push([ms, e.type === 'resurrect']);
    }
    const id = e.resourceActor === 1 ? e.sourceID : e.resourceActor === 2 ? e.targetID : null;
    if (!finite(id) || (enemiesOnly && !bosses.has(id))) continue;
    const track = tracks.get(id);
    if (!track || !finite(e.x) || !finite(e.y) || (!e.x && !e.y) || !finite(e.mapID)) continue;
    replay.map ??= e.mapID;
    if (e.mapID !== replay.map) {
      replay.otherMaps = true;
      continue;
    }
    const hp =
      finite(e.hitPoints) && finite(e.maxHitPoints) && e.maxHitPoints > 0 && e.hitPoints >= 0 && e.hitPoints <= e.maxHitPoints
        ? Math.round((100 * e.hitPoints) / e.maxHitPoints)
        : null;
    track.points.push([ms, Math.round(-e.y / 10), Math.round(-e.x / 10), hp]);
  }
}

export function compact(replay: Replay) {
  for (const track of replay.tracks) {
    track.points.sort((a, b) => a[0] - b[0]);
    let last = -Infinity;
    track.points = track.points.filter(([at]) => {
      if (at - last < 250) return false;
      last = at;
      return true;
    });
  }
}

const MAX_GAP = 3500;

// Check the original observations. Fixed animation steps can skip short stale intervals.
export function continuous(track: Track, start: number, end: number) {
  if (track.life.some(([at]) => at > start && at <= end)) return false;
  for (let i = track.points.findLastIndex(p => p[0] <= end); i > 0 && track.points[i][0] > start; i--) {
    if (track.points[i][0] - track.points[i - 1][0] > MAX_GAP) return false;
  }
  return true;
}

// A stale dot marks the last observation. Never tween into the next life.
export function position(track: Track, time: number) {
  const life = track.life.findLast(([at]) => at <= time);
  const alive = life?.[1] ?? true;
  const at = alive ? time : life![0];
  const index = track.points.findLastIndex((p) => p[0] <= at);
  const a = track.points[index],
    b = track.points[index + 1];
  if (!a || (alive && life && a[0] < life[0])) return;
  const tween = alive && b && b[0] - a[0] <= MAX_GAP && !track.life.some(([ms]) => ms > a[0] && ms <= b[0]);
  const fraction = tween ? (at - a[0]) / (b[0] - a[0]) : 0;
  const power = track.power.findLast(([ms]) => ms <= time && ms >= (life?.[0] ?? 0));
  return {
    x: a[1] + fraction * ((b?.[1] ?? a[1]) - a[1]),
    y: a[2] + fraction * ((b?.[2] ?? a[2]) - a[2]),
    alive,
    stale: at - a[0] > MAX_GAP,
    // A sample without health keeps the last one read, while that is recent enough to stand for now.
    hp: track.points.findLast((p) => p[0] <= at && p[3] !== null && at - p[0] <= Math.max(MAX_GAP, at - a[0]) && p[0] >= (life?.[1] ? life[0] : 0))?.[3] ?? null,
    power: alive ? power?.[1] : 0,
  };
}

/** A track's path between two times, as the lines that can be drawn: broken at gaps, deaths and resurrections. */
export function trail(track: Track, from: number, to: number): [x: number, y: number][][] {
  const lines: [number, number][][] = [];
  let last = -Infinity;
  for (const at of [from, ...track.points.map((p) => p[0]).filter((ms) => ms > from && ms < to), to]) {
    const pos = position(track, at);
    if (!pos?.alive || pos.stale) continue;
    if (lines.length && continuous(track, last, at)) lines.at(-1)!.push([pos.x, pos.y]);
    else lines.push([[pos.x, pos.y]]);
    last = at;
  }
  return lines.filter((l) => l.length > 1);
}
