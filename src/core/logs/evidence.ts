import type { FactSheet, FightTimes, Span } from './types.ts';
import { median } from './findings.ts';
import { clock } from './windfury.ts';
import { plainSheet } from './facts.ts';

interface Event {
  type: string;
  timestamp: number;
  sourceID?: number;
  targetID?: number;
  targetInstance?: number;
  abilityGameID?: number;
  amount?: number;
  resourceActor?: number;
  mapID?: number;
  x?: number;
  y?: number;
  classResources?: { type: number; amount: number; max: number }[];
}
interface Slice {
  start: number;
  end: number;
  casts: number | null;
  melee: number | null;
  raidHits: number | null;
  wind: number | null;
  movement: number | null;
  mana: number | null;
  deaths: string[];
}
export interface Evidence {
  healing?: import('./healing.ts').HealingReview;
  /** Source-owned readings at casts and landed white swings. Percentage, never inferred between events. */
  power?: { mana: Span[]; rage: Span[]; energy: Span[] };
  windows: Slice[];
  actions: { name: string; times: number[] }[];
  buffs: { name: string; spans: Span[] }[];
  markers: { time: number; label: string; selfDeath?: boolean }[];
  unavailable: string[];
  version: number;
  lull?: {
    start: number;
    end: number;
    players: number;
    melee: number;
    wind: number;
    outsideMelee: number;
    outsideWind: number;
    shift: number | null;
    target: number;
    instance: number;
  };
  samples: { time: number; caster: string; delay: number; yards: number }[];

  opportunities?: string;
}
type Pages = Partial<Record<'actions' | 'wind' | 'melee' | 'deaths' | 'totems' | 'pre', unknown>>;

function events(raw: unknown, start: number, end: number): Event[] | null {
  if (
    !raw ||
    typeof raw !== 'object' ||
    !('data' in raw) ||
    !Array.isArray(raw.data) ||
    !('nextPageTimestamp' in raw) ||
    raw.nextPageTimestamp !== null
  )
    return null;
  const result: Event[] = [];
  for (const e of raw.data) {
    if (!Number.isFinite(e?.timestamp) || typeof e.type !== 'string') return null;
    if (e.type === 'damage' && (!Number.isInteger(e.sourceID) || !Number.isFinite(e.amount))) return null;
    if (e.type === 'cast' && !Number.isInteger(e.sourceID)) return null;
    if (e.type === 'death' && !Number.isInteger(e.targetID)) return null;
    if (e.timestamp >= start && e.timestamp <= end) result.push(e);
  }
  return result.sort((a, b) => a.timestamp - b.timestamp);
}

// WCL attaches one position per event. A melee target and a casting player are different tracks.
function positioned(e: Event, owner: 1 | 2) {
  return e.resourceActor === owner && Number.isFinite(e.x) && Number.isFinite(e.y) && Number.isFinite(e.mapID) && (e.x !== 0 || e.y !== 0);
}
function distance(a: Event, b: Event) {
  return a.mapID === b.mapID ? Math.hypot(a.x! - b.x!, a.y! - b.y!) / 100 : null;
}
const range = (start: number, end: number) => clock(start) + '–' + clock(end);
const totems = new Map([
  [437009, 'Totemic Call'],
  [36936, 'Totemic Recall'],
  [1323420, 'Totemic Recall'],
  [8835, 'Grace of Air Totem'],
  [10614, 'Windfury Totem'],
  [10613, 'Windfury Totem'],
  [8512, 'Windfury Totem'],
]);

// Find a low-activity stretch between observed strikes, allowing one isolated strike.
// Count only normal melee damage on that same target. This is not a proc denominator.
function sharedLull(swings: Event[], wind: Event[], start: number) {
  let best: Evidence['lull'];
  const strikes = wind.filter((e) => e.type === 'damage' && (e.amount ?? 0) > 0);
  const target = (e: Event) => e.targetID + '/' + (e.targetInstance ?? 0);
  // Each interval spans two adjacent gaps at most, so each swing is visited a bounded number of times.
  let cursor = 0;
  for (let i = 0; i + 1 < strikes.length; i++) {
    const a = strikes[i],
      b = strikes[Math.min(i + 2, strikes.length - 1)];
    if (!a.targetID || target(a) !== target(b) || b.timestamp - a.timestamp < 30000) continue;
    while (cursor < swings.length && swings[cursor].timestamp <= a.timestamp) cursor++;
    const sources = new Set<number>();
    let count = 0,
      first: Event | undefined,
      last: Event | undefined;
    for (let j = cursor; j < swings.length && swings[j].timestamp < b.timestamp; j++) {
      const e = swings[j];
      if (target(e) !== target(a)) continue;
      count++;
      sources.add(e.sourceID!);
      if (positioned(e, 2)) {
        first ??= e;
        last = e;
      }
    }
    if (count < 40 || count <= (best?.melee ?? 0) || sources.size < 3) continue;
    best = {
      start: a.timestamp - start,
      end: b.timestamp - start,
      players: sources.size,
      melee: count,
      wind: i + 2 < strikes.length ? 1 : 0,
      target: a.targetID,
      instance: a.targetInstance ?? 0,
      shift: first && last ? distance(first, last) : null,
      outsideMelee: 0,
      outsideWind: 0,
    };
  }
  if (best) {
    const interval = best;
    const outside = (e: Event) =>
      e.targetID === interval.target &&
      (e.targetInstance ?? 0) === interval.instance &&
      (e.timestamp - start <= interval.start || e.timestamp - start >= interval.end);
    best.outsideMelee = swings.filter(outside).length;
    best.outsideWind = strikes.filter(outside).length;
  }
  return best;
}

export const EVIDENCE_VERSION = 2;
export function describeLull(w: NonNullable<Evidence['lull']>) {
  const facts = [
    `${range(w.start, w.end)} · ${w.players} raiders landed ${w.melee} normal melee hits on one target. The raid recorded ${w.wind === 1 ? 'only one Windfury hit' : 'no Windfury hits'} inside that interval.`,
  ];
  if (w.outsideMelee >= 40)
    facts.push(`Outside this window the same target took ${w.outsideWind} Windfury hits and ${w.outsideMelee} normal melee hits.`);
  if (w.shift !== null && w.shift >= 5)
    facts.push(`The target’s first and last sampled positions were ${Math.round(w.shift)} yards apart.`);
  return facts;
}
export function describeSample(s: Evidence['samples'][number]) {
  return `At ${clock(s.time)}, ${s.caster} cast Windfury. The player was about ${Math.round(s.yards)} yards from the cast location ${(s.delay / 1000).toFixed(1)}s later. A single sample doesn’t measure uptime.`;
}

export function buildEvidence(
  sheet: FactSheet,
  times: FightTimes,
  actor: number,
  roster: { id: number; name: string; class?: string }[],
  pages: Pages,
): Evidence {
  const { start, end } = times;
  const names = new Map(roster.map((p) => [p.id, p.name]));
  const read = (key: keyof Pages) => events(pages[key], start, end);
  const actions = read('actions')?.filter((e) => e.type === 'cast' && e.sourceID === actor) ?? null;
  const wind = read('wind')?.filter((e) => names.has(e.sourceID!)) ?? null;
  const swings = read('melee')?.filter((e) => e.type === 'damage' && names.has(e.sourceID!) && (e.amount ?? 0) > 0) ?? null;
  const deaths = read('deaths'),
    calls = read('totems');
  const unavailable: string[] = [];
  if (!actions) unavailable.push('casts and movement');
  if (!deaths) unavailable.push('deaths');
  if (!calls) unavailable.push('totem casts');
  if (sheet.role !== 'healer' && (!wind || !swings)) unavailable.push('raid melee or Windfury');
  const windows: Slice[] = [];
  for (let t = 0; t < Math.min(end - start, 21600000); t += 30000)
    windows.push({
      start: t,
      end: Math.min(t + 30000, end - start),
      casts: actions ? 0 : null,
      melee: swings ? 0 : null,
      raidHits: swings ? 0 : null,
      wind: wind ? 0 : null,
      movement: null,
      mana: null,
      deaths: [],
    });
  const result: Evidence = {
    version: EVIDENCE_VERSION,
    samples: [],
    windows,
    markers: [],
    actions: [],
    buffs: sheet.buffs.map(({ name, spans }) => ({ name, spans })),
    unavailable,
  };
  if (!windows.length || end - start > 21600000) return { ...result, windows: [], unavailable: ['fight timeline'] };
  const power: NonNullable<Evidence['power']> = { mana: [], rage: [], energy: [] };
  result.power = power;
  const readings = [...(actions ?? []), ...(swings ?? []).filter(e => e.sourceID === actor)]
    .sort((a, b) => a.timestamp - b.timestamp);
  for (const e of readings) {
    if (e.resourceActor !== 1 || !Array.isArray(e.classResources)) continue;
    for (const r of e.classResources) {
      const points = r?.type === 0 ? power.mana : r?.type === 1 ? power.rage : r?.type === 3 ? power.energy : undefined;
      if (!points || !Number.isFinite(r.amount) || !Number.isFinite(r.max) || r.max <= 0 || r.amount < 0 || r.amount > r.max) continue;
      const time = e.timestamp - start;
      const last = points.at(-1);
      // A swing and cast at one timestamp are a single sample. Require both to agree on a cap.
      const value = Math.floor(100 * r.amount / r.max);
      if (last?.[0] === time) points[points.length - 1] = [time, Math.min(last[1], value)];
      else points.push([time, value]);
    }
  }
  const bin = (e: Event) => windows[Math.min(windows.length - 1, Math.floor((e.timestamp - start) / 30000))];
  const byId = new Map(sheet.casts.flatMap((c) => c.ids.map((id) => [id, c.name] as const)));
  const skills = new Map<string, number[]>();
  const positions: Event[] = [];
  for (const e of actions ?? []) {
    const w = bin(e);
    w.casts!++;
    const name = byId.get(e.abilityGameID!);
    if (name) {
      const list = skills.get(name) ?? [];
      list.push(e.timestamp - start);
      skills.set(name, list);
    }
    if (e.resourceActor !== 1) continue;
    const mana =
      Array.isArray(e.classResources) && e.classResources.find((r) => r?.type === 0 && r.max > 0 && r.amount >= 0 && r.amount <= r.max);
    if (mana) w.mana = Math.min(w.mana ?? 100, Math.round((100 * mana.amount) / mana.max));
    if (!positioned(e, 1)) continue;
    const previous = positions.at(-1);
    if (previous && bin(previous) === w) {
      const d = distance(previous, e);
      if (d !== null) w.movement = (w.movement ?? 0) + d;
    }
    positions.push(e);
  }
  result.actions = Array.from(skills, ([name, times]) => ({ name, times }));
  const own: number[] = [];
  for (const e of swings ?? []) {
    const w = bin(e);
    w.raidHits!++;
    if (e.sourceID === actor) {
      w.melee!++;
      own.push(e.timestamp - start);
    }
  }
  if (own.length) result.actions.push({ name: 'Melee', times: own });
  for (const e of wind ?? []) if (e.type === 'damage' && (e.amount ?? 0) > 0) bin(e).wind!++;
  if (swings && wind) {
    result.lull = sharedLull(swings, wind, start);
    if (roster.find((p) => p.id === actor)?.class === 'Paladin' && own.length) {
      const holy = plainSheet(sheet).output.find((o) => o.name === 'Holy Strike')?.outcomes?.hits;
      result.opportunities =
        `${own.length} damaging normal swings` +
        (holy != null ? ` and ${holy} landed Holy Strikes` : '') +
        ' are candidate triggers. Other attacks, short internal cooldowns and missed extra attacks make a precise proc rate uncertain.';
    }
  }
  for (const e of deaths ?? []) {
    const name = names.get(e.targetID!);
    if (!name || e.type !== 'death') continue;
    bin(e).deaths.push(name);
    result.markers.push({ time: e.timestamp - start, label: name + ' died', selfDeath: e.targetID === actor });
  }
  for (const e of calls ?? []) {
    const name = names.get(e.sourceID!),
      spell = totems.get(e.abilityGameID!);
    if (!name || !spell || e.type !== 'cast') continue;
    const time = e.timestamp - start;
    result.markers.push({ time, label: name + ' · ' + spell });
    if (spell !== 'Windfury Totem' || !positioned(e, 1)) continue;
    const sample = positions.find((p) => p.timestamp >= e.timestamp && p.timestamp - e.timestamp <= 1500 && p.mapID === e.mapID);
    if (sample) result.samples.push({ time, caster: name, delay: sample.timestamp - e.timestamp, yards: distance(sample, e)! });
  }
  result.markers.sort((a, b) => a.time - b.time);
  return result;
}

export interface Measure {
  label: string;
  player: number;
  reference: number;
  count: number;
}
export interface Detail {
  name: string;
  measures: Measure[];
  notes: string[];
  timing?: string;
}
export function longestGap(times: readonly number[]) {
  let gap = 0,
    left = 0;
  for (let i = 1; i < times.length; i++)
    if (times[i] - times[i - 1] > gap) {
      gap = times[i] - times[i - 1];
      left = times[i - 1];
    }
  return { gap, left };
}

export function describeSources(sheet: FactSheet, group: FactSheet[]): Detail[] {
  const evidence = sheet.evidence;
  const peers = group.map((s) => new Map(s.output.map((o) => [o.name, o])));
  const details = new Map<string, Detail>();
  function get(name: string) {
    const d: Detail = details.get(name) ?? { name, measures: [], notes: [] };
    details.set(name, d);
    return d;
  }
  for (const source of sheet.output) {
    const o = source.outcomes;
    if (!o) continue;
    const d = get(source.name),
      n = o.hits + o.ticks;
    const unit = o.ticks ? 'hit or tick' : 'hit';
    const rows = [source, ...peers.map((m) => m.get(source.name))];
    const compare = (label: string, fn: (row: typeof source, seconds: number) => number | null) => {
      const values = rows.map((r, i) => (r?.outcomes ? fn(r, i === 0 ? sheet.fightSeconds : group[i - 1].fightSeconds) : null));
      const player = values.shift();
      const refs = values.filter((v): v is number => v !== null && Number.isFinite(v));
      if (player != null && refs.length) d.measures.push({ label, player, reference: median(refs), count: refs.length });
    };
    const count = (r: typeof source) => r.outcomes!.hits + r.outcomes!.ticks;
    compare(o.ticks ? 'hits + ticks/min' : 'hits/min', (r, t) => (count(r) * 60) / t);
    compare(sheet.metric + ' per ' + unit, (r) => (count(r) ? r.total / count(r) : null));
    compare('critical %', (r) => (count(r) && r.outcomes!.crits !== null ? (100 * r.outcomes!.crits!) / count(r) : null));
    if (sheet.metric === 'healing')
      compare('overheal %', (r) =>
        r.outcomes!.overheal !== null && r.total + r.outcomes!.overheal! > 0
          ? (100 * r.outcomes!.overheal!) / (r.total + r.outcomes!.overheal!)
          : null,
      );
    d.notes.push(
      `${n} ${o.ticks ? 'hits and ticks' : 'hits'}` +
        (o.missed !== null ? `, ${o.missed} missed` : '') +
        (o.misses.length ? ' (' + o.misses.join(', ') + ')' : ''),
    );
  }
  for (const a of evidence?.actions ?? []) {
    const d = get(a.name);
    const { gap, left } = longestGap(a.times);
    if (gap < 5000) continue;
    const verb = a.name === 'Melee' ? 'landed swings' : 'recorded casts';
    const death = evidence?.markers.find((m) => m.time >= left && m.time < left + gap && m.selfDeath);
    d.timing =
      `${range(left, left + gap)} · Longest interval between ${verb} was ${(gap / 1000).toFixed(1)}s.` +
      (death ? ' ' + death.label + ' during this interval.' : '');
  }
  return [...details.values()].filter((d) => d.notes.length || d.timing);
}

export function evidenceText(e: Evidence, details: Detail[]) {
  return [
    'Fight evidence · times from pull · — means unavailable',
    ...(e.lull ? describeLull(e.lull) : []),
    ...e.samples.map(describeSample),
    e.opportunities,
    e.unavailable.length ? 'Unavailable: ' + e.unavailable.join(', ') : '',
    'Time | player casts | sampled movement (yd) | lowest sampled mana % | player melee hits | raid melee hits | raid Windfury hits',
    ...e.windows.map((w) =>
      [range(w.start, w.end), w.casts, w.movement == null ? null : Math.round(w.movement), w.mana, w.melee, w.raidHits, w.wind]
        .map((v) => v ?? '—')
        .join(' | '),
    ),
    'Movement links cast positions within each window only. Raid hits count positive damage, not eligible procs.',
    ...e.markers.map((m) => clock(m.time) + ' ' + m.label),
    'Ability details · comparison medians use only logs reporting each metric',
    ...details.map((d) =>
      [
        d.name,
        ...d.notes,
        d.timing,
        ...d.measures.map((m) => m.label + ' ' + m.player.toFixed(1) + ' vs ' + m.reference.toFixed(1) + ' (n=' + m.count + ')'),
      ]
        .filter(Boolean)
        .join(' · '),
    ),
    'Buff intervals',
    ...e.buffs.map((b) => b.name + ' ' + b.spans.map(([a, b]) => range(a, b)).join(', ')),
    'Player casts by ability (Melee lists landed swings)',
    ...e.actions.map((a) => a.name + ' ' + a.times.map(clock).join(', ')),
  ]
    .filter(Boolean)
    .join('\n');
}
