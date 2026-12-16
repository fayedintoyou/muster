import type { Role } from './types.ts';

// Reading players out of Warcraft Logs' answers. Pure, so the trial script and the Worker use the same rules.

export interface PlayerInfo {
  /** The actor id in that report. */
  id: number;
  name: string;
  /** Class, as Warcraft Logs spells it ("Paladin"). */
  class: string;
  /** The spec the player was most often recorded in on those fights; absent when none was recorded. */
  spec: string | undefined;
  role: Role;
}

const SECTIONS: readonly (readonly [string, Role])[] = [
  ['dps', 'dps'],
  ['healers', 'healer'],
  ['tanks', 'tank'],
];

/**
 * Everyone on the fights `playerDetails` was asked for: actor id, name, class, spec and role. The role is the
 * section Warcraft Logs lists the player under. Takes the object under `data.playerDetails`.
 */
export function parsePlayerDetails(details: unknown, singleFight = false): PlayerInfo[] {
  const out: PlayerInfo[] = [];
  const d = (details ?? {}) as Record<string, unknown>;
  for (const [section, role] of SECTIONS) {
    const list = Array.isArray(d[section]) ? (d[section] as Record<string, unknown>[]) : [];
    for (const p of list) {
      if (typeof p.id !== 'number' || typeof p.name !== 'string' || typeof p.type !== 'string') continue;
      const specs = Array.isArray(p.specs) ? (p.specs as { spec?: unknown; count?: unknown }[]) : [];
      const best = specs
        .filter((s) => typeof s.spec === 'string')
        .sort((a, b) => Number(b.count ?? 0) - Number(a.count ?? 0))[0];
      out.push({ id: p.id, name: p.name, class: p.type, spec: best && (!singleFight || specs.length === 1) ? (best.spec as string) : undefined, role });
    }
  }
  return out;
}

// Arcane Blast and Missiles also feature in the Fire rotation. Require both the
// Arcane capstone and Arcane Wrath before correcting a conflicting Mage label.
export function fightSpec(cls: string, recorded: string | null, casts: readonly { name: string; casts: number }[]) {
  const used = (name: string) => casts.some((cast) => cast.name === name && cast.casts > 0);
  if (cls === 'Mage' && used('Arcane Power') && used('Arcane Wrath')) {
    if (used('Combustion')) return null;
    return 'Arcane';
  }
  return recorded;
}

export interface Actor {
  id: number;
  name: string;
  subType: string;
  server?: string | null;
}

/**
 * The actor in a report for a ranked player: the one whose `name` equals the ranked name, or whose
 * `name + ' ' + server` does (some reports split a two-part name across the two fields), and whose `subType`
 * is the class. When the ranked entry carries a server name, an actor whose `server` equals it, or whose joined
 * form matched, comes first; then the lowest id. Undefined if none matches, and that player can't be read.
 */
export function matchActor(
  actors: readonly Actor[],
  rankedName: string,
  className: string,
  rankedServer?: string,
): Actor | undefined {
  const joined = (a: Actor) => `${a.name} ${a.server ?? ''}` === rankedName;
  const found = actors
    .filter((a) => a.subType === className && (a.name === rankedName || joined(a)))
    .sort((a, b) => a.id - b.id);
  const onServer = rankedServer ? found.filter((a) => a.server === rankedServer || joined(a)) : [];
  return (onServer.length ? onServer : found)[0];
}
