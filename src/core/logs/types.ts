// Shapes for comparing a player's fight with a group of ranked players. Pure data: no React, DOM or Worker.

/** What the fight asked of the player, from Warcraft Logs' `playerDetails` section the player is listed in. */
export type Role = 'dps' | 'healer' | 'tank';

/** What the output table measures: damage for damage dealers and tanks, healing for healers. */
export type Metric = 'damage' | 'healing';

/** A time span in milliseconds from the start of the fight, already clipped to the fight. */
export type Span = readonly [start: number, end: number];

// The parts of Warcraft Logs' table answers the fact sheet reads (everything else in them is ignored).
export interface AbilityEntry {
  hitCount?: number;
  tickCount?: number;
  critHitCount?: number;
  critTickCount?: number;
  missCount?: number;
  tickMissCount?: number;
  overheal?: number;
  missdetails?: { type: string; count: number }[];
  name: string;
  /** Spell id. */
  guid: number;
  total: number;
}
export interface Aura {
  name: string;
  guid: number;
  /** Times the aura was up, in ms on the report's clock (the same clock as a fight's start and end). */
  bands: readonly { startTime: number; endTime: number }[];
}
export interface Tables {
  casts: { entries: readonly AbilityEntry[] };
  /** DamageDone, or Healing for a healer. */
  output: { entries: readonly AbilityEntry[] };
  buffs: { auras: readonly Aura[] };
}
export interface FightTimes {
  /** Fight start and end, ms on the report's clock. */
  start: number;
  end: number;
}

export interface CastFact {
  name: string;
  /** Every spell id seen under this name, ascending. */
  ids: number[];
  casts: number;
  perMinute: number;
}
export interface Outcomes {
  hits: number;
  ticks: number;
  crits: number | null;
  missed: number | null;
  misses: string[];
  overheal: number | null;
}
export interface OutputFact {
  outcomes?: Outcomes;
  name: string;
  ids: number[];
  total: number;
  perSecond: number;
}
export interface BuffFact {
  name: string;
  ids: number[];
  /** Joined, non-overlapping, clipped to the fight, in order. */
  spans: Span[];
  /** Share of the fight the buff was up, 0 to 1. */
  uptime: number;
}

/** One player's one fight. This is what is kept and what comparisons are computed from. */
export interface FactSheet {
  /** Guild sheets only. Undefined on older sheets, null when the kill has no unique spec. */
  fightSpec?: string | null;
  evidence?: import('./evidence.ts').Evidence;
  /** Guild sheets only. Undefined on ranked sheets, null when no usable timeline was returned. */
  windfury?: import('./windfury.ts').Windfury | null;
  version: number;
  role: Role;
  metric: Metric;
  fightSeconds: number;
  /** Total damage (or healing) per second of the fight. */
  perSecond: number;
  /** All casts per minute of the fight. */
  castsPerMinute: number;
  casts: CastFact[];
  output: OutputFact[];
  buffs: BuffFact[];
}

/** `auto`: rows that are not chosen casts (Auto Shot and the like): left out of cast findings. */
export type Kind = 'consumable' | 'own' | 'group' | 'auto' | 'gear' | 'external' | 'unknown';

export type ConsumableSlot = 'flask' | 'elixir' | 'food' | 'scroll' | 'prep' | 'potion' | 'explosive' | 'conjured' | 'imbue';
export type ConsumableMode = 'persistent' | 'use';

export interface Tags {
  /** Keyed by spell id. */
  spells: Record<string, { name: string; kind: Exclude<Kind, 'unknown'> }>;
  /** Names that mean the same buff; the first name is the one shown. */
  groups: string[][];
  /** Damage or healing sources that are someone else's (a totem's), by name: kept apart from the player's own. */
  groupNames?: string[];
}

export type FindingType = 'buff' | 'cast-less' | 'cast-more';

export interface Finding {
  type: FindingType;
  /** Shown name: the name group's first name, or the row's own name. */
  name: string;
  kind: Kind;
  /** The player's figure: uptime share (0 to 1) for a buff, casts a minute for a cast. */
  player: number;
  /** The group's median of the same figure. */
  median: number;
  /** Whole cast counts in the kill (for casts), so potions/CDs read as uses rather than fractions a minute. */
  playerCount?: number;
  medianCount?: number;
  /** Consumable category and whether it is a pre-pull buff (`persistent`) or an in-fight `use`. */
  slot?: ConsumableSlot;
  mode?: ConsumableMode;
  prof?: string;
  /** How many of the group had the row at all. */
  had: number;
  /** Group size. */
  of: number;
  /** How far the player is from the median, relative to it (0.5 = half as much). Positive either way. */
  gap: number;
}

/** A row the player has and none of the group has: shown, never a finding. */
export interface NotCompared {
  type: 'buff' | 'cast';
  name: string;
  kind: Kind;
  player: number;
  playerCount?: number;
  slot?: ConsumableSlot;
  mode?: ConsumableMode;
  prof?: string;
  item?: string;
}

/** Every row compared, finding or not, for the plain-text bundle and structured review tabs. */
export interface ComparedRow {
  /** Kills with a higher cast rate, including zeros in the comparison population. */
  faster?: number;
  type: 'buff' | 'cast';
  name: string;
  kind: Kind;
  player: number;
  median: number;
  playerCount?: number;
  medianCount?: number;
  slot?: ConsumableSlot;
  mode?: ConsumableMode;
  prof?: string;
  item?: string;
  had: number;
}

/** One damage (or healing) source: per second for the player and the group's median, the group's median counting a missing source as 0. */
export interface DamageRow {
  name: string;
  /** `own`, `group` (totem), `consumable` (Chili/bombs), or `gear` (weapon/trinket/enchant proc). */
  kind: 'own' | 'group' | 'consumable' | 'gear';
  /** Item or enchant source for `gear` procs when known. */
  item?: string;
  player: number;
  median: number;
  /** How many of the group had the source. */
  had: number;
  /** The median less the player's figure: positive when the player did less. */
  gap: number;
}

export interface RotationItem {
  name: string;
  role: 'core' | 'off-rotation' | 'cooldown' | 'extra' | 'gear';
  /** Optional context label (e.g. 'Heart of Wyrmthalak', 'Manual Crowd Pummeler opener', 'Engineering'). */
  note?: string;
  /** Profession badge for optional extras (e.g. 'Engineering'). */
  prof?: string;
  /** Output per second (DPS/HPS) if this ability deals damage or heals. */
  dps?: { player: number; median: number; had: number };
  /** Cast frequency and raw uses if this ability is cast. */
  casts?: { player: number; median: number; playerCount: number; medianCount: number; had: number };
  /** Active buff uptime if this ability has a tracked buff/echo. */
  buff?: { player: number; median: number; had: number };
  /** Quick visual signal for scanning. */
  status: 'missing' | 'low' | 'high' | 'ok';
}

export interface RotationView {
  source?: { label: string; url: string; apl?: string };
  summary?: string;
  /** Core rotation buttons and spec buffs, ordered by WoWSims APL priority and output impact. */
  core: RotationItem[];
  /** Class spells/seals the guildie spent GCDs on that ranked kills rarely or never use. */
  offRotation: RotationItem[];
  /** Active class cooldowns and maintained talent buffs. */
  cooldowns: RotationItem[];
  /** Optional / min-max extras only some top kills use (MCP swap, melee weaving, bombs, 20-69% abilities). */
  extras: RotationItem[];
  /** Gear, weapon, trinket, and enchant procs/on-uses kept separate from class abilities. */
  gear: RotationItem[];
}

export interface Comparison {
  /** What the output rows measure: damage, or healing for a healer. */
  metric: Metric;
  /** The player's total per second, and the group's median total. */
  perSecond: number;
  medianPerSecond: number;
  /** Every source, the largest gap first, ties by name. */
  damage: DamageRow[];
  /** The names of up to three largest gaps among the player's own sources, each at least 5% of the group's median total. */
  largestGaps: string[];
  /** Distinct kills with any buff in a slot, including kills that used several elixirs. */
  prepCounts?: Partial<Record<ConsumableSlot, number>>;
  /** Persistent buffs missing or only active for part of this fight. */
  consumablesShort: number;
  /** Compared with one picked player, not the group's median. */
  picked: boolean;
  /** Healers and tanks get buff findings only. */
  restricted: boolean;
  groupSize: number;
  groupSecondsMin: number;
  groupSecondsMax: number;
  playerSeconds: number;
  findings: Finding[];
  notYoursAlone: Finding[];
  notCompared: NotCompared[];
  rows: ComparedRow[];
  /** WoW-native rotation breakdown (core, off-rotation, cooldowns, optional extras, gear procs). */
  rotation: RotationView;
}
