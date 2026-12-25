import { plainName } from './names.ts';
import type { Evidence } from './evidence.ts';
import type { FactSheet, FightTimes } from './types.ts';
import { encounterNotes, noteFor } from './encounters.ts';
import { gate } from './threshold.ts';
import { median } from './findings.ts';
import { clock } from './windfury.ts';

export interface HealingWindow {
  at: number;
  end: number;
  ability: string;
  response?: string;
  damage: number;
  injured: number;
  own: number;
  others: number;
  low?: { at: number; percent: number; name: string };
  mana?: number;
  casts: string[];
}

export interface HealingReview {
  windows: HealingWindow[];
  healthSamples: boolean;
  ranks: { spell: string; text: string }[];
  unavailable?: string;
}

type Hit = {
  timestamp: number; type: string; amount: number; sourceID: number; targetID: number; abilityGameID: number;
  resourceActor?: number; hitPoints?: number; maxHitPoints?: number; overkill?: number;
};
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object';
function page(raw: unknown, type: string, times: FightTimes): Hit[] | null {
  if (!obj(raw) || !Array.isArray(raw.data) || raw.nextPageTimestamp !== null) return null;
  const rows: Hit[] = [];
  for (const e of raw.data) {
    if (!obj(e) || typeof e.type !== 'string' || !Number.isFinite(e.timestamp)) return null;
    if (e.type !== type) continue;
    if (!Number.isInteger(e.targetID) || (type !== 'death' && !Number.isFinite(e.amount)) ||
        (type === 'heal' && !Number.isInteger(e.sourceID))) return null;
    const hit = e as Hit;
    if (hit.timestamp >= times.start && hit.timestamp <= times.end && (type === 'death' || hit.amount > 0)) rows.push(hit);
  }
  return rows.sort((a, b) => a.timestamp - b.timestamp);
}

/** Count heals only after a hit on that recipient. A low sample is a review cue, never a claim of a missed save. */
export function healingReview(raw: Record<string, unknown>, times: FightTimes, actor: number,
  players: { id: number; name: string }[], encounter: number, evidence: Evidence): HealingReview {
  const review: HealingReview = { windows: [], healthSamples: false, ranks: [] };
  const damage = page(raw.incoming, 'damage', times);
  const healing = page(raw.restored, 'heal', times);
  const deaths = page(raw.deaths, 'death', times);
  if (!damage || !healing || !deaths) {
    review.unavailable = 'Incomplete damage, healing or death events. Healing gaps can’t be checked for this fight.';
    return review;
  }
  const entries = obj(raw.taken) && obj(raw.taken.data) ? raw.taken.data.entries : null;
  const names = new Map<number, string>();
  if (Array.isArray(entries)) for (const e of entries) {
    if (obj(e) && typeof e.guid === 'number' && typeof e.name === 'string') names.set(e.guid, e.name);
  }
  const notes = encounterNotes(encounter);
  const roster = new Map(players.map(p => [p.id, p.name]));
  const width = 8000;
  const bins = new Map<number, { hits: Hit[]; heals: Hit[] }>();
  const heals = new Map<number, Hit[]>();
  for (const hit of damage) {
    if (!roster.has(hit.targetID) || (hit.overkill ?? 0) > 0) continue;
    const at = Math.floor((hit.timestamp - times.start) / width) * width;
    if (!bins.has(at)) bins.set(at, { hits: [], heals: [] });
    bins.get(at)!.hits.push(hit);
  }
  for (const heal of healing) {
    if (!roster.has(heal.targetID)) continue;
    if (!heals.has(heal.targetID)) heals.set(heal.targetID, []);
    heals.get(heal.targetID)!.push(heal);
    bins.get(Math.floor((heal.timestamp - times.start) / width) * width)?.heals.push(heal);
  }
  // Damage is chronological, so each heal is passed at most once in this look-ahead.
  const cursor = new Map<number, number>();
  const healedSoon = (id: number, at: number) => {
    const events = heals.get(id);
    if (!events) return false;
    let i = cursor.get(id) ?? 0;
    while (i < events.length && events[i].timestamp < at) i++;
    cursor.set(id, i);
    return i < events.length && events[i].timestamp <= at + 3000;
  };
  const died = (id: number, from: number, to: number) => deaths.some(d => d.targetID === id && d.timestamp >= from && d.timestamp <= to);
  const candidates: HealingWindow[] = [];
  for (const [at, bin] of bins) {
    const end = Math.min(at + width, times.end - times.start);
    if (end - at < 3000 || died(actor, times.start, times.start + end)) continue;
    const first = new Map<number, number>();
    const sources = new Map<number, number>();
    let low: HealingWindow['low'];
    let total = 0, own = 0, others = 0;
    for (const hit of bin.hits) {
      const { targetID: id, timestamp: t, hitPoints: hp, maxHitPoints: max } = hit;
      first.set(id, Math.min(first.get(id) ?? t, t));
      total += hit.amount;
      sources.set(hit.abilityGameID, (sources.get(hit.abilityGameID) ?? 0) + hit.amount);
      if (hit.resourceActor !== 2 || !hp || !max || !Number.isFinite(hp) || !Number.isFinite(max) || hp <= 0 || hp > max) continue;
      review.healthSamples = true;
      if (hp > max / 2 || t + 3000 > times.end || died(id, t, t + 3000) || died(actor, t, t + 3000)) continue;
      if (healedSoon(id, t)) continue;
      const percent = Math.ceil(100 * hp / max);
      if (!low || percent < low.percent) low = { at: t - times.start, percent, name: roster.get(id)! };
    }
    for (const heal of bin.heals) {
      if (heal.timestamp < (first.get(heal.targetID) ?? Infinity) || died(heal.targetID, first.get(heal.targetID)!, heal.timestamp)) continue;
      if (heal.sourceID === actor) own += heal.amount;
      else others += heal.amount;
    }
    const [id] = [...sources].sort((a, b) => b[1] - a[1])[0];
    const ability = names.get(id) ?? 'Incoming damage';
    const note = notes && noteFor(notes, ability, id);
    candidates.push({ at, end, damage: total, injured: first.size, own, others, low,
      ability: note?.ability ?? ability, response: note?.response, casts: [] });
  }
  // Keep high-pressure examples from different points in the fight.
  candidates.sort((a, b) => Number(!!b.low) - Number(!!a.low) || b.damage - a.damage);
  for (const w of candidates) {
    if (review.windows.some(other => Math.abs(w.at - other.at) < 16000)) continue;
    w.casts = evidence.actions.flatMap(a => a.times.filter(t => t >= w.at && t < w.end).map(t => ({ t, name: a.name })))
      .sort((a,b) => a.t - b.t).map(a => a.name);
    const mana = evidence.power?.mana.filter(([t]) => t >= w.at && t < w.end).map(([, value]) => value);
    if (mana?.length) w.mana = Math.min(...mana);
    review.windows.push(w);
    if (review.windows.length === 3) break;
  }
  return review;
}

const rank = /^(Holy Shock|Light's Vigil|Flash of Light|Holy Light) \(Rank (\d+)\)$/;
export function rankChecks(sheet: FactSheet, peers: FactSheet[]): HealingReview['ranks'] {
  const out: HealingReview['ranks'] = [];
  for (const spell of new Set(sheet.casts.map(c => rank.exec(c.name)?.[1]).filter((name): name is string => !!name))) {
    const family = (s: FactSheet) => s.casts.filter(c => rank.exec(c.name)?.[1] === spell && c.casts > 0);
    const ours = family(sheet);
    const theirs = peers.map(family);
    const ranks = [...new Set(theirs.flat().map(c => Number(rank.exec(c.name)![2])))].sort((a,b) => b-a);
    const common = ranks.find(r => theirs.filter(rows => rows.some(c => c.name === spell + ' (Rank ' + r + ')')).length >= gate(peers.length));
    if (!common || !ours.some(c => Number(rank.exec(c.name)![2]) < common)) continue;
    // The pace counts every cast of the spell, a log's that writes no ranks among them.
    const pace = (s: FactSheet) => s.casts.filter(c => plainName(c.name) === spell).reduce((sum, c) => sum + c.perMinute, 0);
    const uses = ours.map(c => c.casts + ' at rank ' + rank.exec(c.name)![2]).join(', ');
    const count = theirs.filter(rows => rows.some(c => c.name === spell + ' (Rank ' + common + ')')).length;
    out.push({ spell, text: `${spell} · ${uses}. ${count} of ${peers.length} ranked players used rank ${common}. All ranks combined, ${pace(sheet).toFixed(1)} vs ${median(peers.map(pace)).toFixed(1)} casts/min.` });
  }
  return out;
}

export function windowText(w: HealingWindow) {
  const amounts = (n: number) => Math.round(n).toLocaleString('en-US');
  return [
    `${clock(w.at)}–${clock(w.end)} · ${w.ability}`,
    `${amounts(w.damage)} damage across ${w.injured} ${w.injured === 1 ? 'player' : 'players'}. Healing after their first hit in this window · you ${amounts(w.own)}, other sources ${amounts(w.others)}.`,
    w.low ? `${w.low.name} showed ${w.low.percent}% health at ${clock(w.low.at)}. No effective healing was recorded on them in the next 3 seconds.` : '',
    w.response ?? '',
    w.low ? 'Check your assignment, range and casts around this hit. A health sample can’t show whether a heal was possible.'
      : !w.own && w.others ? 'Other sources healed these players. Check whether anyone still needed you before changing your casts.'
      : w.mana !== undefined && w.mana <= 10 ? 'Review mana recovery before this damage.' : '',
    [w.mana !== undefined ? 'Lowest sampled mana ' + w.mana + '%' : '', w.casts.join(' → ')].filter(Boolean).join(' · '),
  ].filter(Boolean);
}
