export interface Segment {
  name: string;
  start: number;
  end: number;
}
export interface TargetRow {
  name: string;
  player: number;
  raid: number;
}
export interface TargetAnswer {
  status: 'ready';
  sections: (Segment & { rows: TargetRow[] })[];
  guide: 'onyxia' | 'tangleclaw' | null;
}
export type Marker = { time: number; spell: number; health: number | null };
export const guided = (id: number) => id === 251084 || id === 3486;

// Relative times. Only interpolate a bounded health crossing between real boss casts.
// Fireballs and the first roar independently check the order of the air phase.
export function phases(id: number, length: number, casts: Marker[]): { guide: TargetAnswer['guide']; parts: Segment[] } {
  const none = { guide: null, parts: [] };
  const sorted = casts.filter((c) => c.time > 0 && c.time < length).sort((a, b) => a.time - b.time);
  if (id === 3486) {
    const at = sorted.find((c) => c.spell === 1302496)?.time;
    return at
      ? {
          guide: 'tangleclaw',
          parts: [
            { name: 'Before Totemic Resurgence', start: 0, end: at },
            { name: 'From Totemic Resurgence', start: at, end: length },
          ],
        }
      : none;
  }
  if (id !== 251084) return none;
  const health = sorted.filter((c) => c.health !== null && c.health > 0 && c.health <= 100);
  function crossing(threshold: number) {
    const i = health.findIndex((c) => c.health! <= threshold);
    if (i < 1) return;
    const a = health[i - 1],
      b = health[i];
    if (b.time - a.time > 45000 || a.health! - b.health! > 12) return;
    return Math.round(a.time + ((b.time - a.time) * (a.health! - threshold)) / (a.health! - b.health!));
  }
  const air = crossing(65),
    land = crossing(40);
  if (
    !air ||
    !land ||
    land <= air ||
    !sorted.some((c) => c.spell === 18392 && c.time >= air && c.time <= land + 3000) ||
    !sorted.some((c) => c.spell === 22686 && c.time >= land)
  )
    return none;
  return {
    guide: 'onyxia',
    parts: [
      { name: 'Ground', start: 0, end: air },
      { name: 'Air and adds', start: air, end: land },
      { name: 'After landing', start: land, end: length },
    ],
  };
}

export function targets(player: unknown, raid: unknown): TargetRow[] | null {
  if (!Array.isArray(player) || !Array.isArray(raid)) return null;
  const rows = new Map<string, TargetRow>();
  for (const [key, entries] of [
    ['player', player],
    ['raid', raid],
  ] as const) {
    for (const e of entries) {
      if (typeof e?.name !== 'string' || !Number.isFinite(e.total) || e.total < 0) return null;
      if (!e.total) continue;
      const row = rows.get(e.name) ?? { name: e.name, player: 0, raid: 0 };
      row[key] += e.total;
      rows.set(e.name, row);
    }
  }
  return [...rows.values()].sort((a, b) => b.player - a.player || b.raid - a.raid);
}

// Reject partial or overlapping windows, including a provider ignoring time bounds.
export function reconcileSegments(sections: TargetAnswer['sections']) {
  const [whole, ...parts] = sections;
  if (!parts.length) return true;
  const sums = new Map<string, { player: number; raid: number }>();
  for (const part of parts)
    for (const row of part.rows) {
      const sum = sums.get(row.name) ?? { player: 0, raid: 0 };
      sum.player += row.player;
      sum.raid += row.raid;
      sums.set(row.name, sum);
    }
  return (
    sums.size === whole.rows.length &&
    whole.rows.every((row) => {
      const sum = sums.get(row.name);
      return sum?.player === row.player && sum.raid === row.raid;
    })
  );
}
