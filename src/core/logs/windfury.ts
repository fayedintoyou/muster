import type { FactSheet, FightTimes } from './types.ts';

export const clock = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

interface Window {
  start: number;
  end: number;
  melee: number;
  own: number;
  others: number;
}

export interface Windfury {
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

export function investigate(sheet: FactSheet, times: FightTimes, actor: number, windPage: unknown, meleePage: unknown): Windfury | null {
  const wind = complete(windPage);
  const melee = complete(meleePage);
  const duration = times.end - times.start;
  if (!wind || !melee || !(duration > 0) || duration > 6 * 3600000) return null;
  const windows: Window[] = [];
  for (let start = 0; start < duration; start += 30000) {
    windows.push({ start, end: Math.min(start + 30000, duration), melee: 0, own: 0, others: 0 });
  }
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
      const bin = windows[Math.min(windows.length - 1, Math.floor(t / 30000))]!;
      if (page === wind && event.type === 'cast') casts.push(t);
      if (event.type !== 'damage') continue;
      if (!('sourceID' in event) || typeof event.sourceID !== 'number') return null;
      if (page === melee) {
        if (event.sourceID !== actor) continue;
        swings.push(t);
        bin.melee++;
      } else if ('amount' in event && typeof event.amount === 'number' && event.amount > 0) {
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
  const aura = sheet.buffs.find((b) => b.name === 'Windfury Totem');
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
      ? ` Raid damage from Windfury at ${clock(raidFirst)} ${casts.length ? 'came before the first logged cast.' : 'appears without a logged cast.'}`
      : '';
  return {
    windows,
    casts,
    observed,
    check: windCheck(windows),
    limit:
      coverage +
      early +
      ' Hits and casts alone can’t distinguish totem downtime, range or chance. Other players may be in different parties.',
  };
}

export function windText(w: Windfury) {
  return [
    'Windfury Totem',
    w.observed,
    w.check,
    w.limit,
    'Recorded casts: ' + (w.casts.map(clock).join(', ') || 'none'),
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
        ? `${range(apart)} had ${apart.melee} melee events for this player without Windfury damage. Others recorded ${apart.others} hits. Check party assignments and positioning.`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n') || 'Compare melee activity with Windfury hits in the timeline.'
  );
}
