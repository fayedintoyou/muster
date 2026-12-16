// Press order: when each button was pressed in a kill, for one player and for the ranked members of their group,
// and what can honestly be read from laying them side by side. Pure: no React, DOM or Worker APIs.
// The plan is docs/logs-deeper.md ("Press order"). Slice 1 fills this file in; these shapes are the contract the
// Worker and the page share.

import type { Span } from './types.ts';

/** One kill's presses: `names[i]` is an ability, `at` holds [ms from the pull, index into names], in time order. */
export interface Presses {
  seconds: number;
  names: string[];
  at: [ms: number, name: number][];
}

/** One side of the lanes chart: an ability's press times, and a maintained buff's spans, in ms from the pull. */
export interface Lane {
  name: string;
  presses: number[];
  spans?: Span[];
}

export interface OpenerStep {
  /** The ability most members pressed at this position, null when fewer than half agreed. */
  usual: string | null;
  /** How many members pressed `usual` here, of how many had a press at this position. */
  agreed: number;
  of: number;
  /** What the player pressed here, null when their opener was shorter. */
  player: string | null;
}

export interface CooldownTiming {
  name: string;
  /** ms from the pull of the player's first press, null when never pressed. */
  playerFirst: number | null;
  playerCount: number;
  /** Among the members who used it. */
  medianFirst: number;
  medianCount: number;
  had: number;
  finding: boolean;
}

export interface Cadence {
  name: string;
  /** Median ms between consecutive presses; null with fewer than two presses. */
  playerGap: number | null;
  medianGap: number;
  playerCount: number;
  had: number;
  finding: boolean;
}

/** What `?presses=1` answers once the members' presses are kept. */
export interface PressesView {
  fightSeconds: number;
  /** Members whose presses were read, by their index in the comparison's `group`; the rest were unreadable. */
  members: { index: number; name: string; seconds: number; lanes: Lane[] }[];
  /** How many of the group could not be read (an incomplete or missing page). */
  unread: number;
  player: { lanes: Lane[] };
  /** Abilities either side pressed that got no lane. */
  others: number;
  opener: OpenerStep[];
  cooldowns: CooldownTiming[];
  cadence: Cadence[];
  /** False for healers and tanks: the tables are shown, nothing is marked as a finding. */
  findings: boolean;
  /** Ready-made lines, as the comparison's `words` are. */
  words: { opener: string[]; cooldowns: string[]; cadence: string[]; caveat: string; bundle: string };
}
