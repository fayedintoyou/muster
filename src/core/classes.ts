// WoW Forever's nine classes and their specs: the list a new poll offers, and the specs each class picks
// from. A poll's maker can change the list; a class this file doesn't know just has no spec buttons.

export const WOW_CLASSES = ['warrior', 'paladin', 'hunter', 'rogue', 'priest', 'shaman', 'mage', 'warlock', 'druid'];

const SPECS: Record<string, string[]> = {
  warrior: ['arms', 'fury', 'protection'],
  paladin: ['holy', 'protection', 'retribution'],
  hunter: ['beast mastery', 'marksmanship', 'survival'],
  rogue: ['assassination', 'combat', 'subtlety'],
  priest: ['discipline', 'holy', 'shadow'],
  shaman: ['elemental', 'enhancement', 'restoration'],
  mage: ['arcane', 'fire', 'frost'],
  warlock: ['affliction', 'demonology', 'destruction'],
  druid: ['balance', 'feral tank', 'feral dps', 'restoration'],
};

// Specs muster offered once and may still have saved, which it reads but no longer offers. A druid's
// "feral" from before it split in two still counts as both tank and dps until they pick one.
const RETIRED: Record<string, string[]> = { druid: ['feral'] };

export function specsFor(cls: string): string[] {
  return SPECS[cls] ?? [];
}

/** The specs a saved answer may hold for this class: the ones offered, and retired ones still on file. */
export function savedSpecsFor(cls: string): string[] {
  return [...specsFor(cls), ...(RETIRED[cls] ?? [])];
}

/** WoW Forever's US realms run on Central time: the default server time for a poll. */
export const REALM_TIME = 'America/Chicago';

export const ROLES = ['tank', 'healer', 'dps'];

// What each spec does in a raid.
const SPEC_ROLES: Record<string, Record<string, string[]>> = {
  warrior: { arms: ['dps'], fury: ['dps'], protection: ['tank'] },
  paladin: { holy: ['healer'], protection: ['tank'], retribution: ['dps'] },
  priest: { discipline: ['healer'], holy: ['healer'], shadow: ['dps'] },
  shaman: { elemental: ['dps'], enhancement: ['dps'], restoration: ['healer'] },
  druid: { balance: ['dps'], 'feral tank': ['tank'], 'feral dps': ['dps'], feral: ['tank', 'dps'], restoration: ['healer'] },
};

/** The roles someone covers with these specs, in tank, healer, dps order. Hunters, rogues, mages and warlocks deal damage. */
export function rolesFor(cls: string, specs: string[]): string[] {
  const roles = new Set<string>();
  for (const spec of specs) for (const r of SPEC_ROLES[cls]?.[spec] ?? (SPECS[cls] ? ['dps'] : [])) roles.add(r);
  return ROLES.filter((r) => roles.has(r));
}

/** "holy / protection paladin". */
export function classLabel(cls: string, specs: string[]): string {
  return specs.length ? `${specs.join(' / ')} ${cls}` : cls;
}

/** How many of these people play each of the poll's classes, most first, then in the poll's order. */
export function classCounts(people: { cls: string }[], classes: string[]): { cls: string; n: number }[] {
  const counts = new Map<string, number>();
  for (const p of people) if (classes.includes(p.cls)) counts.set(p.cls, (counts.get(p.cls) ?? 0) + 1);
  return classes
    .filter((c) => counts.has(c))
    .map((cls) => ({ cls, n: counts.get(cls)! }))
    .sort((a, b) => b.n - a.n);
}

/** "4 warriors", "1 mage". */
export function classCount(cls: string, n: number): string {
  return `${n} ${n === 1 ? cls : `${cls}s`}`;
}
