// Builds a WoW-native RotationView from a comparison's classified rows, damage sources,
// findings, and optional pinned WoWSims Forever spec guide. Pure: no React, DOM or Worker APIs.

import type { SpecGuide } from './catalog.ts';
import type { ComparedRow, DamageRow, Finding, RotationItem, RotationView } from './types.ts';

const byImpact = (a: RotationItem, b: RotationItem) =>
  Math.max(b.dps?.median ?? 0, b.dps?.player ?? 0) - Math.max(a.dps?.median ?? 0, a.dps?.player ?? 0) ||
  Math.max(b.casts?.median ?? 0, b.casts?.player ?? 0) - Math.max(a.casts?.median ?? 0, a.casts?.player ?? 0) ||
  Math.max(b.buff?.median ?? 0, b.buff?.player ?? 0) - Math.max(a.buff?.median ?? 0, a.buff?.player ?? 0) ||
  a.name.localeCompare(b.name);

interface Entry {
  name: string;
  kind: 'own' | 'auto' | 'gear' | 'unknown';
  item?: string;
  prof?: string;
  dps?: { player: number; median: number; had: number };
  casts?: { player: number; median: number; playerCount: number; medianCount: number; had: number };
  buff?: { player: number; median: number; had: number };
}

export function buildRotation(opts: {
  rows: readonly ComparedRow[];
  damage: readonly DamageRow[];
  findings: readonly Finding[];
  largestGaps: readonly string[];
  groupSize: number;
  gate: number;
  picked: boolean;
  guide: SpecGuide | null;
}): RotationView {
  const { rows, damage, findings, largestGaps, groupSize, gate, picked, guide } = opts;
  const entries = new Map<string, Entry>();
  const ensure = (name: string, kind: Entry['kind']): Entry => {
    let e = entries.get(name);
    if (!e) {
      e = { name, kind };
      entries.set(name, e);
    } else if (e.kind === 'unknown' && kind !== 'unknown') {
      e.kind = kind;
    } else if (kind === 'gear') {
      e.kind = 'gear';
    }
    return e;
  };

  for (const r of rows) {
    if (r.kind === 'group' || r.kind === 'external' || r.kind === 'consumable') continue;
    const e = ensure(r.name, r.kind);
    if (r.item) e.item = r.item;
    if (r.prof) e.prof = r.prof;
    if (r.type === 'cast') {
      e.casts = {
        player: r.player,
        median: r.median,
        playerCount: r.playerCount ?? 0,
        medianCount: r.medianCount ?? 0,
        had: r.had,
      };
    } else {
      e.buff = { player: r.player, median: r.median, had: r.had };
    }
  }

  for (const d of damage) {
    if (d.kind === 'group' || d.kind === 'consumable') continue;
    const e = ensure(d.name, d.kind);
    if (d.item) e.item = d.item;
    e.dps = { player: d.player, median: d.median, had: d.had };
  }

  const findingByName = new Map<string, Finding>();
  for (const f of findings) {
    if (!findingByName.has(f.name)) findingByName.set(f.name, f);
  }
  const bigGaps = new Set(largestGaps);

  const minExtra = picked ? 1 : Math.max(2, Math.ceil(groupSize * 0.2));
  const maxHad = (e: Entry) => Math.max(e.dps?.had ?? 0, e.casts?.had ?? 0, e.buff?.had ?? 0);
  const playerUsed = (e: Entry) => (e.dps?.player ?? 0) > 0 || (e.casts?.player ?? 0) > 0 || (e.buff?.player ?? 0) > 0;

  const statusOf = (e: Entry, role: RotationItem['role']): RotationItem['status'] => {
    if (role === 'off-rotation') return 'high';
    const f = findingByName.get(e.name);
    if (f?.type === 'cast-more') return 'high';
    if (!playerUsed(e) && maxHad(e) >= gate) return 'missing';
    if (f?.type === 'buff' || f?.type === 'cast-less' || bigGaps.has(e.name)) return 'low';
    return 'ok';
  };

  const toItem = (e: Entry, role: RotationItem['role'], note?: string): RotationItem => ({
    name: e.name,
    role,
    ...(note ?? e.item ? { note: note ?? e.item } : {}),
    ...(e.prof ? { prof: e.prof } : {}),
    ...(e.dps ? { dps: e.dps } : {}),
    ...(e.casts ? { casts: e.casts } : {}),
    ...(e.buff ? { buff: e.buff } : {}),
    status: statusOf(e, role),
  });

  const coreOrder = new Map((guide?.core ?? []).map((n, i) => [n, i]));
  const cooldownSet = new Set(guide?.cooldowns ?? []);
  const extraBySpell = new Map<string, { name: string; note: string }>();
  for (const ex of guide?.extras ?? []) {
    for (const s of ex.spells) extraBySpell.set(s, { name: ex.name, note: ex.note });
  }

  const core: RotationItem[] = [];
  const offRotation: RotationItem[] = [];
  const cooldowns: RotationItem[] = [];
  const extras: RotationItem[] = [];
  const gear: RotationItem[] = [];
  const handled = new Set<string>();

  // 1. Named optional tech from WoWSims APLs (e.g. Manual Crowd Pummeler opener, Melee weaving).
  for (const ex of guide?.extras ?? []) {
    const matching = ex.spells.map((s) => entries.get(s)).filter((e): e is Entry => Boolean(e));
    if (!matching.length) continue;
    const anyPresent = matching.some((e) => playerUsed(e) || maxHad(e) >= 1);
    if (!anyPresent) continue;
    for (const e of matching) {
      handled.add(e.name);
      extras.push(toItem(e, 'extra', `${ex.name} — ${ex.note}`));
    }
  }

  // 2. Classify remaining entries.
  for (const e of entries.values()) {
    if (handled.has(e.name)) continue;
    const had = maxHad(e);
    const mine = playerUsed(e);

    if (e.kind === 'gear') {
      if (mine || had >= minExtra) gear.push(toItem(e, 'gear'));
      continue;
    }

    // Untagged buffs that nobody in the spec guide claims and fewer than `gate` ranked kills had are noise.
    if (e.kind === 'unknown' && !e.casts && !e.dps && had < gate) continue;

    if (cooldownSet.has(e.name)) {
      if (mine || had >= minExtra) cooldowns.push(toItem(e, 'cooldown'));
      continue;
    }

    const inCore = coreOrder.has(e.name);
    if (inCore) {
      if (mine || had >= minExtra) core.push(toItem(e, 'core'));
      continue;
    }

    // Data-driven core: any own/auto spell present in >= 70% of ranked kills.
    if ((e.kind === 'own' || e.kind === 'auto') && had >= gate) {
      core.push(toItem(e, 'core'));
      continue;
    }

    // Off-rotation: player actively cast (>=2 casts) or maintained (>=5% uptime) or dealt damage
    // with an own class ability that fewer than 40% of ranked kills used.
    const castHad = e.casts?.had ?? 0;
    const lowRanked = picked ? had === 0 : castHad < Math.ceil(groupSize * 0.4) && (e.dps?.had ?? 0) < Math.ceil(groupSize * 0.4);
    const meaningfulOwnUse = (e.casts?.playerCount ?? 0) >= 2 || (e.buff?.player ?? 0) >= 0.05 || (e.dps?.player ?? 0) > 0;
    if (e.kind === 'own' && mine && lowRanked && meaningfulOwnUse) {
      offRotation.push(toItem(e, 'off-rotation', 'Not part of the standard ranked rotation'));
      continue;
    }

    // Optional extras: own class abilities used by 20-69% of ranked kills (at least 2 of 10).
    if (e.kind === 'own' && had >= minExtra && had < gate) {
      extras.push(toItem(e, 'extra', 'Optional — used by some top kills'));
    }
  }

  // Order core by WoWSims priority (if listed) then by output/cast impact.
  core.sort((a, b) => {
    const ai = coreOrder.get(a.name);
    const bi = coreOrder.get(b.name);
    if (ai !== undefined && bi !== undefined) return ai - bi;
    if (ai !== undefined) return -1;
    if (bi !== undefined) return 1;
    return byImpact(a, b);
  });
  offRotation.sort(byImpact);
  cooldowns.sort(byImpact);
  extras.sort(byImpact);
  gear.sort(byImpact);

  return {
    ...(guide ? { source: guide.source, summary: guide.summary } : {}),
    core,
    offRotation,
    cooldowns,
    extras,
    gear,
  };
}
