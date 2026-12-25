// One raider's kill beside their own last kill of the same boss (docs/logs-night.md). Pure: no React, DOM or Worker APIs.
// Two kills, one person: it says what changed and by how much, and never that one of them caused the other.

import { consumableMeta, specGuide } from './catalog.ts';
import type { FactSheet, Role } from './types.ts';

/** A cast rate is a change when it moved by this share of the higher one and by this many a minute. */
export const RATE_SHARE = 0.2;
export const RATE_MIN = 0.5;
/** A buff's uptime is a change when it moved by this much of the fight. */
export const UPTIME_POINTS = 0.15;
export const MAX_CHANGES = 6;

export interface Change {
  name: string;
  unit: 'a minute' | 'of the fight' | null;
  then: string;
  now: string;
}
export interface Since {
  /** Damage or healing a second, whole numbers. */
  output: { metric: 'damage' | 'healing'; then: number; now: number };
  seconds: { then: number; now: number };
  changes: Change[];
}

const rate = (n: number) => n.toFixed(1);
const share = (n: number) => `${Math.round(n * 100)}%`;

export function sinceLast(now: FactSheet, then: FactSheet, who: { class: string; spec: string; role: Role }): Since {
  const guide = specGuide(who.class, who.spec);
  const changes: (Change & { size: number; order: number })[] = [];
  // The spec's own abilities only: anything else either kill has may be the fight's doing, or someone else's.
  if (who.role === 'dps') {
    for (const name of guide?.core ?? []) {
      const a = then.casts.find((c) => c.name === name)?.perMinute ?? 0;
      const b = now.casts.find((c) => c.name === name)?.perMinute ?? 0;
      const moved = Math.abs(a - b);
      if (moved >= RATE_MIN && moved >= Math.max(a, b) * RATE_SHARE) changes.push({ name, unit: 'a minute', then: rate(a), now: rate(b), size: moved / Math.max(a, b), order: 1 });
    }
  }
  const names = new Set([...then.buffs, ...now.buffs].map((b) => b.name));
  for (const name of names) {
    const a = then.buffs.find((b) => b.name === name);
    const b = now.buffs.find((x) => x.name === name);
    const meta = consumableMeta([...(a?.ids ?? []), ...(b?.ids ?? [])], name);
    const own = guide?.ownBuffs.includes(name);
    if (meta?.mode === 'persistent' ? !!a === !!b : !own) continue;
    const moved = Math.abs((a?.uptime ?? 0) - (b?.uptime ?? 0));
    if (meta?.mode === 'persistent') changes.push({ name, unit: null, then: a ? 'on' : 'not seen', now: b ? 'on' : 'not seen', size: 1, order: 0 });
    else if (moved >= UPTIME_POINTS) changes.push({ name, unit: 'of the fight', then: share(a?.uptime ?? 0), now: share(b?.uptime ?? 0), size: moved, order: 1 });
  }
  changes.sort((x, y) => x.order - y.order || y.size - x.size || (x.name < y.name ? -1 : 1));
  const total = (s: FactSheet) => Math.round(s.perSecond);
  return {
    output: { metric: who.role === 'healer' ? 'healing' : 'damage', then: total(then), now: total(now) },
    seconds: { then: then.fightSeconds, now: now.fightSeconds },
    changes: changes.slice(0, MAX_CHANGES).map(({ size: _size, order: _order, ...c }) => c),
  };
}
