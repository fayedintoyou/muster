import type { BuffFact, CastFact, FactSheet, FightTimes, Metric, OutputFact, Role, Span, Tables } from './types.ts';

/** Raise when the fact sheet's own shape changes: kept sheets with an older number are fetched again. */
export const FACTS_VERSION = 1;

const byName = (a: { name: string }, b: { name: string }) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** Joins spans so overlaps count once. Input in any order; output ascending and non-overlapping. */
export function joinSpans(spans: readonly Span[]): Span[] {
  const sorted = spans.filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: [number, number][] = [];
  for (const [s, e] of sorted) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

export function spanTotal(spans: readonly Span[]): number {
  return spans.reduce((n, [s, e]) => n + (e - s), 0);
}

function mergeAbilities(entries: readonly { name: string; guid: number; total: number }[]) {
  const by = new Map<string, { name: string; ids: Set<number>; total: number }>();
  for (const e of entries) {
    const row = by.get(e.name) ?? { name: e.name, ids: new Set<number>(), total: 0 };
    row.ids.add(e.guid);
    row.total += e.total;
    by.set(e.name, row);
  }
  return [...by.values()].map((r) => ({ name: r.name, ids: [...r.ids].sort((a, b) => a - b), total: r.total }));
}

/**
 * One player's fact sheet for one fight, from the parsed table answers. Entries with the same name are merged
 * (spell ids kept); buff spans are clipped to the fight and joined; casts are per minute, output per second,
 * uptime a share of the fight. Different names are never merged here.
 */
export function buildFacts(tables: Tables, fight: FightTimes, role: Role, metric: Metric): FactSheet {
  const ms = fight.end - fight.start;
  if (!(ms > 0)) throw new Error('fight has no length');
  const seconds = ms / 1000;
  const minutes = seconds / 60;

  const casts: CastFact[] = mergeAbilities(tables.casts.entries)
    .map((r) => ({ name: r.name, ids: r.ids, casts: r.total, perMinute: r.total / minutes }))
    .sort(byName);
  const output: OutputFact[] = mergeAbilities(tables.output.entries)
    .map((r) => ({ name: r.name, ids: r.ids, total: r.total, perSecond: r.total / seconds }))
    .sort(byName);

  const auras = new Map<string, { ids: Set<number>; spans: Span[] }>();
  for (const a of tables.buffs.auras) {
    const row = auras.get(a.name) ?? { ids: new Set<number>(), spans: [] };
    row.ids.add(a.guid);
    for (const b of a.bands) {
      const s = Math.max(b.startTime, fight.start) - fight.start;
      const e = Math.min(b.endTime, fight.end) - fight.start;
      if (e > s) row.spans.push([s, e]);
    }
    auras.set(a.name, row);
  }
  const buffs: BuffFact[] = [];
  for (const [name, r] of auras) {
    const spans = joinSpans(r.spans);
    if (spans.length === 0) continue; // up only before or after the fight
    buffs.push({ name, ids: [...r.ids].sort((a, b) => a - b), spans, uptime: spanTotal(spans) / ms });
  }
  buffs.sort(byName);

  return {
    version: FACTS_VERSION,
    role,
    metric,
    fightSeconds: seconds,
    perSecond: output.reduce((n, r) => n + r.total, 0) / seconds,
    castsPerMinute: casts.reduce((n, r) => n + r.casts, 0) / minutes,
    casts,
    output,
    buffs,
  };
}
