import type { Comparison } from '../../core/logs/types';

// The shapes of the API's answers (worker/logs/object.ts) that the page reads.

export interface Waiting {
  status: 'waiting';
  message: string;
  why?: 'budget' | 'down';
  resetAt?: number;
  retryAt?: number;
}
export interface Failed {
  status: 'refused' | 'unreadable' | 'not-set-up' | 'offline';
  message: string;
}
export type Other = Waiting | Failed;

export interface Night {
  code: string;
  title: string;
  start: number;
  end: number;
  zoneName: string;
}
export type NightsAnswer = { status: 'ready'; guild: string | null; refreshing: boolean; nights: Night[] } | Other;

export interface PlayerView {
  id: number;
  name: string;
  class: string;
  spec: string | null;
}
export interface FightView {
  encounterID: number;
  start: number;
  end: number;
  id: number;
  name: string;
  kill: boolean;
  players: PlayerView[];
}
export type NightView = Night & { fights: FightView[] };
export type NightAnswer = { status: 'ready'; night: NightView } | Other;

export interface ComparisonReady {
  status: 'ready';
  fight: { id: number; name: string; seconds: number };
  specNote?: string;
  player: { name: string; class: string; spec: string; role: import('../../core/logs/types').Role };
  resources?: Omit<import('../../core/logs/resources').ResourceReport, 'points'>;
  names: { player: string; picked: string | null };
  night: { start: number };
  group: { index: number; name: string; report: string; fight: number; seconds: number }[];
  picked: number | null;
  comparison: Comparison;
  evidence: import('../../core/logs/evidence').Evidence;
  details: import('../../core/logs/evidence').Detail[];
  windfury?: import('../../core/logs/windfury').Windfury | null;
  words: {
    headline: string;
    lead: string;
    lengths: string;
    restriction: string;
    findings: string[];
    notYoursAlone: string[];
    notCompared: string[];
    bundle: string;
  };
}
export type ComparisonAnswer = ComparisonReady | Other;
