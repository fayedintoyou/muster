import { joinSpans, spanTotal } from './facts.ts';
import tagsData from './tags.json' with { type: 'json' };
import type { Comparison, DamageRow, FactSheet, Finding, Kind, Span, Tags } from './types.ts';

// First-guess thresholds, from one fight. The slice-1 trial and Faye's replies set them.
/** A buff is a finding when its uptime is at least this far under the median (as a share of the fight)... */
export const BUFF_GAP = 0.2;
/** ...and a cast when it is at least this share under the median. */
export const CAST_LESS_SHARE = 0.25;
/** ...and the median must exceed the player's rate by at least this many casts a minute. */
export const MIN_CAST_GAP_PER_MINUTE = 0.5;
/** "Cast more" needs at least this multiple of the median... */
export const CAST_MORE_FACTOR = 2;
/** ...and at least this many more casts a minute. */
export const CAST_MORE_ABS = 1;
/** A rule needs this share of the group (rounded up) to have the row. */
export const GATE_SHARE_PERCENT = 70;
/** A damage source is named among the largest gaps when it is this share of the group's median total. */
export const LEAD_GAP_SHARE = 0.05;
/** At most this many sources are named in the lead. */
export const LEAD_NAMES = 3;
/** Findings shown before "show all" (the page uses it; kept here with the other numbers). */
export const SHOWN_FINDINGS = 5;

/** Slack for comparing computed shares and rates with the thresholds above ("at least" must hold at the edge). */
const EPS = 1e-9;

export const TAGS: Tags = tagsData as Tags;
keyer(TAGS); // a name in two name groups throws when this module loads

/** How many of a group of n must have a row: 70%, rounded up. With one picked player, that player. */
export const gate = (n: number) => Math.ceil((n * GATE_SHARE_PERCENT) / 100);

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const v = [...values].sort((a, b) => a - b);
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2;
}

interface Row {
  key: string;
  /** The name shown: the name group's first name, else the row's own. */
  name: string;
  ids: number[];
  /** Uptime share for a buff, casts a minute for a cast. */
  value: number;
}

function keyer(tags: Tags) {
  const groupOf = new Map<string, number>();
  tags.groups.forEach((names, i) =>
    names.forEach((n) => {
      if (groupOf.has(n)) throw new Error(`tags: "${n}" is in two name groups`);
      groupOf.set(n, i);
    }),
  );
  return (name: string) => {
    const g = groupOf.get(name);
    return g === undefined ? { key: `n:${name}`, name } : { key: `g:${g}`, name: tags.groups[g]![0]! };
  };
}

function buffRows(sheet: FactSheet, keyOf: ReturnType<typeof keyer>): Map<string, Row> {
  const acc = new Map<string, { name: string; ids: Set<number>; spans: Span[] }>();
  for (const b of sheet.buffs) {
    const k = keyOf(b.name);
    const r = acc.get(k.key) ?? { name: k.name, ids: new Set<number>(), spans: [] };
    b.ids.forEach((i) => r.ids.add(i));
    r.spans.push(...b.spans);
    acc.set(k.key, r);
  }
  const ms = sheet.fightSeconds * 1000;
  const out = new Map<string, Row>();
  for (const [key, r] of acc) {
    out.set(key, { key, name: r.name, ids: [...r.ids], value: spanTotal(joinSpans(r.spans)) / ms });
  }
  return out;
}

function castRows(sheet: FactSheet, keyOf: ReturnType<typeof keyer>): Map<string, Row> {
  const out = new Map<string, Row>();
  for (const c of sheet.casts) {
    const k = keyOf(c.name);
    const r = out.get(k.key) ?? { key: k.key, name: k.name, ids: [], value: 0 };
    r.ids.push(...c.ids);
    r.value += c.perMinute;
    out.set(k.key, r);
  }
  return out;
}

/** A row's kind: the first tagged spell id wins. Casts are the player's own abilities unless tagged otherwise. */
function kindOf(ids: readonly number[], tags: Tags, fallback: Kind): Kind {
  for (const id of [...ids].sort((a, b) => a - b)) {
    const t = tags.spells[String(id)];
    if (t) return t.kind;
  }
  return fallback;
}

function outputRows(sheet: FactSheet, keyOf: ReturnType<typeof keyer>): Map<string, Row> {
  const out = new Map<string, Row>();
  for (const o of sheet.output) {
    const k = keyOf(o.name);
    const r = out.get(k.key) ?? { key: k.key, name: k.name, ids: [], value: 0 };
    r.ids.push(...o.ids);
    r.value += o.perSecond;
    out.set(k.key, r);
  }
  return out;
}

const byName = (a: { name: string }, b: { name: string }) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/**
 * Compares one player's fact sheet with a group's (the first ten ranked players, or one picked from them) and
 * returns findings by rule. Healers and tanks get buff findings only. Same input, same output and order.
 */
export function compare(
  player: FactSheet,
  group: readonly FactSheet[],
  opts: { tags?: Tags; picked?: boolean } = {},
): Comparison {
  const tags = opts.tags ?? TAGS;
  const keyOf = keyer(tags);
  const n = group.length;
  const need = gate(n);
  const restricted = player.role !== 'dps';

  const result: Comparison = {
    metric: player.metric,
    perSecond: player.perSecond,
    medianPerSecond: median(group.map((g) => g.perSecond)),
    damage: [],
    largestGaps: [],
    consumablesShort: 0,
    picked: opts.picked ?? false,
    restricted,
    groupSize: n,
    groupSecondsMin: n ? Math.min(...group.map((g) => g.fightSeconds)) : 0,
    groupSecondsMax: n ? Math.max(...group.map((g) => g.fightSeconds)) : 0,
    playerSeconds: player.fightSeconds,
    findings: [],
    notYoursAlone: [],
    notCompared: [],
    rows: [],
  };
  if (n === 0) return result;

  const sides: { type: 'buff' | 'cast'; fallback: Kind; mine: Map<string, Row>; theirs: Map<string, Row>[] }[] = [
    {
      type: 'buff',
      fallback: 'unknown',
      mine: buffRows(player, keyOf),
      theirs: group.map((g) => buffRows(g, keyOf)),
    },
    {
      type: 'cast',
      fallback: 'own',
      mine: castRows(player, keyOf),
      theirs: group.map((g) => castRows(g, keyOf)),
    },
  ];

  const found: (Finding & { bucket: number })[] = [];
  for (const side of sides) {
    const keys = new Set<string>(side.mine.keys());
    side.theirs.forEach((m) => m.forEach((_, k) => keys.add(k)));
    for (const key of keys) {
      const mine = side.mine.get(key);
      const others = side.theirs.map((m) => m.get(key));
      const present = others.filter((r): r is Row => r !== undefined && r.value > 0);
      const name = (mine ?? present[0] ?? others.find((r) => r)!).name;
      const ids = [...(mine?.ids ?? []), ...others.flatMap((r) => r?.ids ?? [])];
      const kind = kindOf(ids, tags, side.fallback);
      const value = mine?.value ?? 0;
      const med = median(others.map((r) => r?.value ?? 0));
      const had = present.length;
      result.rows.push({ type: side.type, name, kind, player: value, median: med, had });

      if (had === 0) {
        if (mine && value > 0) result.notCompared.push({ type: side.type, name, kind, player: value });
        continue;
      }
      const base = { name, kind, player: value, median: med, had, of: n };
      let f: Finding | undefined;
      if (side.type === 'buff') {
        if (med - value >= BUFF_GAP - EPS && had >= need) f = { ...base, type: 'buff', gap: (med - value) / med };
      } else {
        if (value <= med * (1 - CAST_LESS_SHARE) + EPS && med - value >= MIN_CAST_GAP_PER_MINUTE - EPS && had >= need) {
          f = { ...base, type: 'cast-less', gap: (med - value) / med };
        } else if (med > 0 && value >= med * CAST_MORE_FACTOR - EPS && value - med >= CAST_MORE_ABS - EPS) {
          f = { ...base, type: 'cast-more', gap: (value - med) / med };
        }
      }
      if (!f) continue;
      // healers and tanks: buff findings, and consumable use; no other cast findings
      if (restricted && f.type !== 'buff' && kind !== 'consumable') continue;
      if (kind === 'auto' && f.type !== 'buff') continue;
      if ((f.type === 'buff' && (kind === 'group' || kind === 'unknown')) || (f.type !== 'buff' && kind === 'group')) {
        result.notYoursAlone.push(f);
        continue;
      }
      const bucket = f.type === 'cast-more' ? 2 : kind === 'consumable' ? 0 : 1;
      found.push({ ...f, bucket });
    }
  }

  // Damage (or healing) by source: the player's per second against the group's median, a missing source counting as 0.
  const mineOut = outputRows(player, keyOf);
  const theirOut = group.map((g) => outputRows(g, keyOf));
  const sources = new Set<string>(mineOut.keys());
  theirOut.forEach((m) => m.forEach((_, k) => sources.add(k)));
  const groupNames = new Set(tags.groupNames ?? []);
  for (const key of sources) {
    const mine = mineOut.get(key);
    const others = theirOut.map((m) => m.get(key));
    const present = others.filter((r): r is Row => r !== undefined && r.value > 0);
    const name = (mine ?? present[0] ?? others.find((r) => r)!).name;
    const ids = [...(mine?.ids ?? []), ...others.flatMap((r) => r?.ids ?? [])];
    // A source is the player's own unless it is tagged, or named, as someone else's.
    const tag = kindOf(ids, tags, 'own');
    const kind: DamageRow['kind'] = groupNames.has(name) || tag === 'group' ? 'group'
      : tag === 'consumable' || name === 'Dragonbreath Chili' ? 'consumable' : 'own';
    const player_ = mine?.value ?? 0;
    const med = median(others.map((r) => r?.value ?? 0));
    result.damage.push({ name, kind, player: player_, median: med, had: present.length, gap: med - player_ });
  }
  result.damage.sort((a, b) => b.gap - a.gap || byName(a, b));
  const big = result.medianPerSecond * LEAD_GAP_SHARE;
  result.largestGaps = result.damage.filter((d) => d.kind === 'own' && d.gap > 0 && d.gap >= big - EPS).slice(0, LEAD_NAMES).map((d) => d.name);

  const order = (a: Finding, b: Finding) => b.gap - a.gap || byName(a, b);
  found.sort((a, b) => a.bucket - b.bucket || order(a, b));
  result.findings = found.map(({ bucket: _b, ...f }) => f);
  result.consumablesShort = result.findings.filter((f) => f.type === 'buff' && f.kind === 'consumable').length;
  result.notYoursAlone.sort(order);
  result.notCompared.sort((a, b) => byName(a, b) || (a.type < b.type ? -1 : 1));
  result.rows.sort((a, b) => (a.type === b.type ? byName(a, b) : a.type < b.type ? -1 : 1));
  return result;
}
