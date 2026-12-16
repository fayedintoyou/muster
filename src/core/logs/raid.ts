// The raid's view of one fight: what the boss did and what it cost the group, who died to what, what the group
// brought, and how the kill stands beside other guilds'. Pure: no React, DOM or Worker APIs.
// The plan is docs/logs-deeper.md ("The raid's view"). Slice 2 fills this file in; these shapes are the contract
// the Worker and the page share. No per-player output figure belongs anywhere in them.

export type MechanicKind = 'avoidable' | 'unavoidable' | 'tank' | 'interrupt' | 'dispel' | 'adds' | 'position' | 'swap' | 'enrage';

/** One hand-kept line of `encounters.json`: what a guide says an ability asks of the raid. */
export interface MechanicNote {
  ability: string;
  ids?: number[];
  kind: MechanicKind;
  response: string;
}

export interface Death {
  /** ms from the pull. */
  at: number;
  /** Actor id in this report, for a link to the player's comparison, and the name as the report has it. */
  actor: number;
  name: string;
  /** The killing blow's ability, null when the log names none. */
  by: string | null;
  kind?: MechanicKind;
  /** The largest hits in the five seconds before, largest first, at most three. */
  hits: { ability: string; amount: number }[];
}

export interface MechanicRow {
  ability: string;
  note?: MechanicNote;
  /** The raid's damage a minute from it and how many players it hit (never who, never one player's share). */
  perMinute: number;
  playersHit: number;
  /** The reference kills' median damage a minute, and how many of them took any; null with no reference. */
  reference: { perMinute: number; had: number; of: number } | null;
  finding: boolean;
}

export interface Standing {
  /** Kills only. Warcraft Logs' own percentile over every logged kill, when the report's rankings carry it. */
  speed: { percent: number; of: number } | null;
  /** The 50 fastest kills: their fastest, median and slowest length in seconds, and medians of the rest. */
  fastest: { count: number; seconds: [min: number, median: number, max: number]; deaths: number; tanks: number; healers: number } | null;
  /** `damageTaken` is the report rankings' figure excluding tanks, shown and not compared. */
  ours: { seconds: number; deaths: number; damageTaken: number | null; tanks: number; healers: number };
}

export interface Pull {
  fight: number;
  kill: boolean;
  seconds: number;
  /** The boss's health at the end, 0 for a kill, null when the report gives none. */
  bossPercent: number | null;
}

export interface Prep {
  slot: 'flask' | 'elixir' | 'food';
  had: number;
  of: number;
  /** Who did not, in the report's own order (never by any figure). */
  without: { actor: number; name: string }[];
}

/** What `/api/logs/<guild>/<key>/<report>/<fight>` answers once the fight is read. */
export interface RaidView {
  night: { code: string; start: number };
  fight: { id: number; name: string; encounter: number; kill: boolean; seconds: number; bossPercent: number | null };
  standing: Standing;
  pulls: Pull[];
  /** Boss health as [ms from the pull, percent], one sample a percent at most. */
  health: [ms: number, percent: number][];
  /** The boss's casts drawn on the chart: an ability and its times in ms from the pull. */
  bossCasts: { ability: string; note?: MechanicNote; times: number[] }[];
  mechanics: MechanicRow[];
  deaths: Death[];
  /** Dispels and interrupts by ability: how many here, and the reference kills' median a minute. */
  handled: { type: 'dispel' | 'interrupt'; ability: string; note?: MechanicNote; count: number; reference: number | null }[];
  prep: Prep[];
  /** Debuffs on the boss the simulator's raid list names: uptime here (0 to 1) and the reference kills' median. */
  debuffs: { name: string; uptime: number; reference: number | null }[];
  /** The guides the notes came from, empty when this boss has none yet. */
  sources: { label: string; url: string }[];
  /** Parts that could not be read, in words; a part named here is absent above, never zero. */
  unavailable: string[];
  /** The reference kills read in detail, for links. */
  reference: { guild: string; report: string; fight: number; seconds: number }[];
  words: { headline: string; standing: string[]; findings: string[]; bundle: string };
}
