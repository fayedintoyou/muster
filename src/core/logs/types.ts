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
export type Kind = 'consumable' | 'own' | 'group' | 'auto' | 'unknown';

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
}

/** Every row compared, finding or not, for the plain-text bundle. */
export interface ComparedRow {
  type: 'buff' | 'cast';
  name: string;
  kind: Kind;
  player: number;
  median: number;
  had: number;
}

/** One damage (or healing) source: per second for the player and the group's median, the group's median counting a missing source as 0. */
export interface DamageRow {
  name: string;
  /** `own`, or `group` for a source that depends on someone else (a totem). */
  kind: 'own' | 'group' | 'consumable';
  player: number;
  median: number;
  /** How many of the group had the source. */
  had: number;
  /** The median less the player's figure: positive when the player did less. */
  gap: number;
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
  /** Consumable buff findings: missing or short. */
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
}
