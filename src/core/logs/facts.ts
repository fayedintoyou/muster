import { consumableMeta } from './catalog.ts';
import type { Evidence } from './evidence.ts';
import { plainName } from './names.ts';
import type { AbilityEntry, Outcomes, BuffFact, CastFact, FactSheet, FightTimes, Metric, OutputFact, Role, Span, Tables } from './types.ts';

/** Raise when the fact sheet's own shape changes: kept sheets with an older number are fetched again. */
export const FACTS_VERSION = 2;

/** A table answer with a total or a time that is not a finite number, or a negative total: the Worker treats it as
 *  an answer in the wrong shape. */
export class MalformedAnswerError extends Error {
  constructor(what: string) {
    super(`malformed answer: ${what}`);
    this.name = 'MalformedAnswerError';
  }
}

const bad = (n: unknown) => typeof n !== 'number' || !Number.isFinite(n);

function check(tables: Tables, fight: FightTimes) {
  if (bad(fight.start) || bad(fight.end)) throw new MalformedAnswerError('fight time is not a number');
  for (const e of [...tables.casts.entries, ...tables.output.entries]) {
    if (bad(e.total) || e.total < 0 || bad(e.guid)) throw new MalformedAnswerError(`bad total for ${e.name}`);
  }
  for (const a of tables.buffs.auras) {
    if (bad(a.guid)) throw new MalformedAnswerError(`bad id for ${a.name}`);
    for (const b of a.bands) if (bad(b.startTime) || bad(b.endTime)) throw new MalformedAnswerError(`bad time for ${a.name}`);
  }
}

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

// Counts are optional on WCL rows. Missing fields must never turn into zero misses or zero crits.
function outcomes(rows: AbilityEntry[]): Outcomes | undefined {
  const valid = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;
  const sum = (key: keyof AbilityEntry) => (rows.every((r) => valid(r[key])) ? rows.reduce((n, r) => n + Number(r[key]), 0) : null);
  const hits = sum('hitCount'),
    ticks = sum('tickCount');
  if (hits === null || ticks === null) return;
  const combined = (a: keyof AbilityEntry, b: keyof AbilityEntry) => {
    const x = sum(a),
      y = sum(b);
    return x === null || y === null ? null : x + y;
  };
  return {
    hits,
    ticks,
    crits: combined('critHitCount', 'critTickCount'),
    missed: combined('missCount', 'tickMissCount'),
    overheal: sum('overheal'),
    misses: rows.flatMap((r) =>
      Array.isArray(r.missdetails)
        ? r.missdetails.filter((d) => typeof d?.type === 'string' && valid(d.count)).map((d) => d.count + ' ' + d.type.toLowerCase())
        : [],
    ),
  };
}

/** How a sheet's names are read: without their rank. The one exception is a ranked row the catalog takes for a consumable by
 *  its spell id (133, Fireball's first rank, is also an item's): joined, it would make every Fireball a consumable. */
export function rankless(sheet: Partial<Pick<FactSheet, 'casts' | 'output' | 'buffs'>>): (name: string) => string {
  const apart = new Set(
    [...(sheet.casts ?? []), ...(sheet.output ?? []), ...(sheet.buffs ?? [])]
      .filter((r) => r.name !== plainName(r.name) && consumableMeta(r.ids ?? [], r.name))
      .map((r) => r.name),
  );
  return (name) => (apart.has(name) ? name : plainName(name));
}

/** Rows renamed, those that then share a name added together, in name order. */
function joined<T extends { name: string }>(rows: readonly T[], named: (name: string) => string, add: (a: T, b: T) => T): T[] {
  const by = new Map<string, T>();
  for (const r of rows) {
    const row = { ...r, name: named(r.name) };
    const kept = by.get(row.name);
    by.set(row.name, kept ? add(kept, row) : row);
  }
  return [...by.values()].sort(byName);
}

const union = (a: readonly number[], b: readonly number[]) => [...new Set([...a, ...b])].sort((x, y) => x - y);
const both = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b);
const addOutcomes = (a: Outcomes | undefined, b: Outcomes | undefined): Outcomes | undefined =>
  a && b
    ? {
        hits: a.hits + b.hits,
        ticks: a.ticks + b.ticks,
        crits: both(a.crits, b.crits),
        missed: both(a.missed, b.missed),
        overheal: both(a.overheal, b.overheal),
        misses: [...a.misses, ...b.misses],
      }
    : undefined;

export function plainEvidence(e: Evidence, named: (name: string) => string): Evidence {
  return {
    ...e,
    actions: joined(e.actions, named, (a, b) => ({ ...a, times: [...a.times, ...b.times].sort((x, y) => x - y) })),
    buffs: joined(e.buffs, named, (a, b) => ({ ...a, spans: joinSpans([...a.spans, ...b.spans]) })),
  };
}

type Ranked = Partial<Pick<FactSheet, 'casts' | 'output' | 'buffs' | 'evidence'>> & { fightSeconds: number };

/**
 * A kept sheet as everything that reads it wants it: one row a spell, its ranks joined. Done on reading, so sheets kept
 * with ranked names need no refetch. Only `rankChecks` reads ranks, from the sheet as kept.
 */
export function plainSheet<T extends Ranked>(sheet: T): T {
  const named = rankless(sheet);
  return {
    ...sheet,
    ...(sheet.casts && {
      casts: joined(sheet.casts, named, (a, b) => ({ ...a, ids: union(a.ids, b.ids), casts: a.casts + b.casts, perMinute: a.perMinute + b.perMinute })),
    }),
    ...(sheet.output && {
      output: joined(sheet.output, named, (a, b) => ({
        ...a,
        ids: union(a.ids, b.ids),
        total: a.total + b.total,
        perSecond: a.perSecond + b.perSecond,
        outcomes: addOutcomes(a.outcomes, b.outcomes),
      })),
    }),
    ...(sheet.buffs && {
      buffs: joined(sheet.buffs, named, (a, b) => {
        const spans = joinSpans([...a.spans, ...b.spans]);
        return { ...a, ids: union(a.ids, b.ids), spans, uptime: spanTotal(spans) / (sheet.fightSeconds * 1000) };
      }),
    }),
    ...(sheet.evidence && { evidence: plainEvidence(sheet.evidence, named) }),
  };
}

/**
 * One player's fact sheet for one fight, from the parsed table answers. Entries with the same name are merged
 * (spell ids kept); buff spans are clipped to the fight and joined; casts are per minute, output per second,
 * uptime a share of the fight. Different names are never merged here.
 */
export function buildFacts(tables: Tables, fight: FightTimes, role: Role, metric: Metric): FactSheet {
  check(tables, fight);
  const ms = fight.end - fight.start;
  if (!(ms > 0)) throw new Error('fight has no length');
  const seconds = ms / 1000;
  const minutes = seconds / 60;

  const casts: CastFact[] = mergeAbilities(tables.casts.entries)
    .map((r) => ({ name: r.name, ids: r.ids, casts: r.total, perMinute: r.total / minutes }))
    .sort(byName);
  const bySource = new Map<string, AbilityEntry[]>();
  for (const e of tables.output.entries) {
    const entries = bySource.get(e.name) ?? [];
    entries.push(e);
    bySource.set(e.name, entries);
  }
  const output: OutputFact[] = mergeAbilities(tables.output.entries)
    .map((r) => ({ name: r.name, ids: r.ids, total: r.total, perSecond: r.total / seconds, outcomes: outcomes(bySource.get(r.name)!) }))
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
