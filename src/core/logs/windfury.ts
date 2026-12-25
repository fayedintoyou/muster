import type { FactSheet, FightTimes } from './types.ts';
import { plainName } from './names.ts';

export const clock = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

interface Window {
  start: number;
  end: number;
  melee: number;
  own: number;
  others: number;
}

export interface Windfury {
  players: { name: string; selected: boolean; melee: number; hits: number; bins: { melee: number; hits: number }[] }[];
  prePull: string;
  placements: string[];
  windows: Window[];
  casts: number[];
  observed: string;
  check: string;
  limit: string;
}

// Never interpret a truncated page as a quiet period at the end of a fight.
function complete(page: unknown) {
  if (
    !page ||
    typeof page !== 'object' ||
    !('data' in page) ||
    !Array.isArray(page.data) ||
    !('nextPageTimestamp' in page) ||
    page.nextPageTimestamp !== null
  )
    return null;
  return page.data as unknown[];
}

export function investigate(
  sheet: FactSheet,
  times: FightTimes,
  actor: number,
  windPage: unknown,
  meleePage: unknown,
  roster: { id: number; name: string }[] = [],
  prePage?: unknown,
): Windfury | null {
  const wind = complete(windPage);
  const melee = complete(meleePage);
  const duration = times.end - times.start;
  if (!wind || !melee || !(duration > 0) || duration > 6 * 3600000) return null;
  const windows: Window[] = [];
  for (let start = 0; start < duration; start += 30000) {
    windows.push({ start, end: Math.min(start + 30000, duration), melee: 0, own: 0, others: 0 });
  }
  const players = new Map(
    roster.map((p) => [
      p.id,
      { name: p.name, selected: p.id === actor, melee: 0, hits: 0, bins: windows.map(() => ({ melee: 0, hits: 0 })) },
    ]),
  );
  const pre = complete(prePage);
  const placements: { time: number; name: string }[] = [];
  function recordCast(event: object, time: number) {
    const caster = 'sourceID' in event && typeof event.sourceID === 'number' ? players.get(event.sourceID) : undefined;
    placements.push({ time, name: caster?.name ?? 'unknown caster' });
  }
  for (const e of pre ?? []) {
    if (!e || typeof e !== 'object' || !('timestamp' in e) || typeof e.timestamp !== 'number' || !('type' in e) || e.type !== 'cast')
      continue;
    const t = e.timestamp - times.start;
    if (t < 0 && t >= -300000) recordCast(e, t);
  }
  const prePull = placements.length
    ? 'A pre-pull cast was logged. The totem may have been active at the pull.'
    : !pre
      ? 'Pre-pull records unavailable.'
      : 'No cast logged in the available five-minute lookback. A pre-pull totem is still possible.';
  const casts: number[] = [];
  let first = Infinity;
  let raidFirst = Infinity;
  const swings: number[] = [];
  let own = 0;
  for (const page of [wind, melee]) {
    for (const event of page) {
      if (
        !event ||
        typeof event !== 'object' ||
        !('type' in event) ||
        !('timestamp' in event) ||
        typeof event.timestamp !== 'number' ||
        !Number.isFinite(event.timestamp)
      )
        return null;
      const t = event.timestamp - times.start;
      if (t < 0 || t > duration) continue;
      const index = Math.min(windows.length - 1, Math.floor(t / 30000));
      const bin = windows[index]!;
      if (page === wind && event.type === 'cast') {
        casts.push(t);
        recordCast(event, t);
      }
      if (event.type !== 'damage') continue;
      if (!('sourceID' in event) || typeof event.sourceID !== 'number') return null;
      const player = players.get(event.sourceID);
      if (roster.length && !player) continue;
      if (page === melee) {
        if (player) {
          player.melee++;
          player.bins[index]!.melee++;
        }
        if (event.sourceID !== actor) continue;
        swings.push(t);
        bin.melee++;
      } else if ('amount' in event && typeof event.amount === 'number' && event.amount > 0) {
        if (player) {
          player.hits++;
          player.bins[index]!.hits++;
        }
        raidFirst = Math.min(raidFirst, t);
        if (event.sourceID === actor) {
          first = Math.min(first, t);
          own++;
          bin.own++;
        } else bin.others++;
      }
    }
  }
  casts.sort((a, b) => a - b);
  const aura = sheet.buffs.find((b) => plainName(b.name) === 'Windfury Totem');
  if ((!swings.length && !own && !aura) || (!wind.length && !aura)) return null;
  const before = swings.filter((t) => t < first).length;
  const observed = own
    ? `First Windfury hit at ${clock(first)}, after ${before} melee ${before === 1 ? 'event' : 'events'}. ${own} Windfury ${own === 1 ? 'hit' : 'hits'} in the fight.`
    : `${swings.length} melee events and no recorded Windfury damage for this player.`;
  const coverage = aura
    ? `Recorded Windfury Totem buff uptime was ${Math.round(aura.uptime * 100)}%.`
    : 'No Windfury uptime was reported for this player.';
  const early =
    Number.isFinite(raidFirst) && raidFirst < (casts[0] ?? Infinity)
      ? ` The raid recorded Windfury damage at ${clock(raidFirst)}, before any logged in-fight cast.`
      : '';
  return {
    players: [...players.values()]
      .filter((p) => p.selected || p.melee || p.hits)
      .sort((a, b) => Number(b.selected) - Number(a.selected) || b.melee - a.melee),
    placements: placements.sort((a, b) => a.time - b.time).map((p) => `${p.time < 0 ? '−' : ''}${clock(Math.abs(p.time))} · ${p.name}`),
    prePull,
    windows,
    casts,
    observed,
    check: windCheck(windows),
    limit: coverage + early + ' Windfury reaches raid members within 30 yards. Hits alone can’t distinguish range, downtime or chance.',
  };
}

export function windText(w: Windfury) {
  return [
    'Windfury Totem',
    w.observed,
    w.check,
    w.limit,
    w.prePull,
    'Recorded casts: ' + (w.placements.join(', ') || 'none'),
    'Player | melee events | Windfury hits (not a proc rate)',
    ...w.players.map((p) => `${p.name} | ${p.melee} | ${p.hits}`),
    'Time | melee events | Windfury hits (player) | Windfury hits (others)',
    ...w.windows.map((b) => `${clock(b.start)}–${clock(b.end)} | ${b.melee} | ${b.own} | ${b.others}`),
  ].join('\n');
}

export function windCheck(windows: Window[]) {
  // A window flags where to inspect the log. It never establishes aura loss or proc eligibility.
  const quiet = windows.find((w) => w.melee >= 3 && !w.own && !w.others);
  const apart = windows.filter((w) => w.melee >= 3 && !w.own && w.others >= 3).sort((a, b) => b.melee - a.melee || b.others - a.others)[0];
  const range = (w: Window) => `${clock(w.start)}–${clock(w.end)}`;
  return (
    [
      quiet
        ? `${range(quiet)} had ${quiet.melee} melee events for this player and no Windfury damage across the raid. Check movement and totem placement.`
        : '',
      apart
        ? `${range(apart)} had ${apart.melee} melee events for this player without Windfury damage. Others recorded ${apart.others} hits. Check positioning relative to the totem.`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n') || 'Compare melee activity with Windfury hits in the timeline.'
  );
}
