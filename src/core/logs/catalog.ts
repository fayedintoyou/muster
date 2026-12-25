// Pure lookup helpers over the pinned WoWSims Forever catalog (`catalog.json`, built by
// `scripts/logs/catalog.mjs`). No React, DOM or Worker APIs.

import rawCatalog from './catalog.json' with { type: 'json' };
import { plainName } from './names.ts';
import type { ConsumableMode, ConsumableSlot, Role } from './types.ts';

export interface ConsumableMeta {
  name?: string;
  slot: ConsumableSlot;
  mode: ConsumableMode;
  prof?: string;
}

export interface GearMeta {
  kind: 'gear-proc' | 'gear-use' | 'enchant-proc';
  item: string;
}

export interface SpecExtra {
  name: string;
  spells: string[];
  note: string;
}

export interface SpecGuide {
  source: { label: string; url: string; apl?: string };
  summary: string;
  core: string[];
  cooldowns: string[];
  ownBuffs: string[];
  extras: SpecExtra[];
}

interface CatalogData {
  source: { repo: string; commit: string };
  consumables: Record<string, ConsumableMeta>;
  consumableNames: Record<string, ConsumableMeta>;
  gear: Record<string, GearMeta>;
  gearNames: Record<string, GearMeta>;
  raidBuffs: { ids: number[]; names: string[] };
  /** The enemy debuffs the simulator's raid setup lists (`var Debuffs` in its buff manifest). */
  raidDebuffs: { ids: number[]; names: string[] };
  external: string[];
  specs: Record<string, SpecGuide>;
}

const DATA = rawCatalog as CatalogData;

const RAID_BUFF_IDS = new Set<number>(DATA.raidBuffs.ids);
const RAID_BUFF_NAMES = new Set<string>(DATA.raidBuffs.names);
const RAID_DEBUFF_IDS = new Set<number>(DATA.raidDebuffs.ids);
const RAID_DEBUFF_NAMES = new Set<string>(DATA.raidDebuffs.names);
const EXTERNAL_NAMES = new Set<string>(DATA.external);

// Spell names that are class spells for one class (e.g. Warlock Shadow Bolt, Mage Frostbolt)
// but commonly appear as weapon/trinket damage procs on other classes without a cast row.
const CROSS_CLASS_PROCS = new Set<string>([
  'Shadow Bolt',
  'Frostbolt',
  'Fireball',
  'Lightning Strike',
  'Chain Lightning',
  'Fire Shield',
  'Chill',
  'Flame Lash',
  'Shadow Bolt Volley',
]);

// Healer proc buffs that are external even when a healer is being compared (come from another healer's crit).
const EXTERNAL_ALWAYS = new Set<string>(['Inspiration', 'Ancestral Fortitude']);

const SPEC_ALIASES: Record<string, string> = {
  'Druid:FeralCombat': 'Druid:Feral',
  'Druid:FeralDPS': 'Druid:Feral',
  'Druid:Bear': 'Druid:Guardian',
  'Druid:FeralTank': 'Druid:Guardian',
  'Druid:Warden': 'Druid:Guardian',
  'Hunter:BeastMastery': 'Hunter:BeastMastery',
  'Hunter:Marksman': 'Hunter:Marksmanship',
  'Paladin:Ret': 'Paladin:Retribution',
  'Paladin:Prot': 'Paladin:Protection',
  'Warrior:Prot': 'Warrior:Protection',
  'Shaman:Ele': 'Shaman:Elemental',
  'Shaman:Enh': 'Shaman:Enhancement',
  'Shaman:Resto': 'Shaman:Restoration',
  'Druid:Resto': 'Druid:Restoration',
  'Priest:Smite': 'Priest:Shadow',
};

const norm = (s: string) => s.replace(/[\s_-]+/g, '');

export function specGuide(cls?: string, spec?: string): SpecGuide | null {
  if (!cls || !spec) return null;
  const key = `${norm(cls)}:${norm(spec)}`;
  const mapped = SPEC_ALIASES[key] ?? key;
  return DATA.specs[mapped] ?? null;
}

// A guide describes a rotation, not a talent restriction. Only use the parts that
// distinguish it from other guides. A spell listed as an extra elsewhere is shared too.
const signatures = Object.entries(DATA.specs).map(([key, guide]) => {
  const [cls, spec] = key.split(':');
  const distinctive = (name: string) =>
    !Object.values(DATA.specs).some((other) => other !== guide && isSpecOwn(name, other));
  return { cls, spec, guide, core: guide.core.filter(distinctive), cooldowns: guide.cooldowns.filter(distinctive) };
});

export function rotationMatches(cls: string, casts: readonly { name: string; casts: number }[]) {
  const counts = new Map<string, number>();
  for (const c of casts) counts.set(plainName(c.name), (counts.get(plainName(c.name)) ?? 0) + c.casts);
  return signatures.flatMap((s) => {
    if (s.cls !== norm(cls)) return [];
    const cooldown = s.cooldowns.find((name) => (counts.get(name) ?? 0) > 0);
    const core = s.core.find((name) => (counts.get(name) ?? 0) >= 2);
    return cooldown && core ? [{ spec: s.spec!, guide: s.guide, core, cooldown }] : [];
  });
}

/** Spell ids the item data also uses that are a class's own spell: 133 is Fireball's first rank, and never says "consumable". */
const CLASS_SPELL_IDS = new Set([133]);

export function consumableMeta(ids: readonly number[], name: string): ConsumableMeta | null {
  for (const id of [...ids].sort((a, b) => a - b)) {
    if (CLASS_SPELL_IDS.has(id)) continue;
    const hit = DATA.consumables[String(id)];
    if (hit) return hit;
  }
  return DATA.consumableNames[name] ?? null;
}

export function isRaidBuff(ids: readonly number[], name: string): boolean {
  for (const id of ids) {
    if (RAID_BUFF_IDS.has(id)) return true;
  }
  return RAID_BUFF_NAMES.has(name);
}

/** Whether an aura on an enemy is one the simulator's raid setup lists. A rank can have another id, so the name counts. */
export function isRaidDebuff(id: number, name: string): boolean {
  return RAID_DEBUFF_IDS.has(id) || RAID_DEBUFF_NAMES.has(plainName(name));
}

export function isExternalBuff(name: string, role?: Role): boolean {
  if (EXTERNAL_ALWAYS.has(name)) return true;
  if (role === 'healer') return false;
  return EXTERNAL_NAMES.has(name);
}

export function isSpecOwn(name: string, guide: SpecGuide | null): boolean {
  if (!guide) return false;
  return (
    guide.core.includes(name) ||
    guide.cooldowns.includes(name) ||
    guide.ownBuffs.includes(name) ||
    guide.extras.some((e) => e.spells.includes(name))
  );
}

export function gearMeta(
  ids: readonly number[],
  name: string,
  opts: { guide?: SpecGuide | null; isCast?: boolean; isDamage?: boolean; everCast?: boolean } = {},
): GearMeta | null {
  const guide = opts.guide ?? null;
  // Never treat a spell in the spec's own core/cooldowns/ownBuffs (except named extras like MCP Haste) as gear.
  if (guide && (guide.core.includes(name) || guide.cooldowns.includes(name) || guide.ownBuffs.includes(name))) {
    return null;
  }
  for (const id of [...ids].sort((a, b) => a - b)) {
    const hit = DATA.gear[String(id)];
    if (hit) return hit;
  }
  const byName = DATA.gearNames[name];
  if (byName) return byName;
  // Cross-class weapon/trinket damage proc (e.g. Ret Paladin proccing Shadow Bolt with 0 Shadow Bolt casts).
  if (opts.isDamage && !opts.everCast && CROSS_CLASS_PROCS.has(name)) {
    return { kind: 'gear-proc', item: 'Weapon / trinket proc' };
  }
  return null;
}

export const CATALOG_SOURCE = DATA.source;
