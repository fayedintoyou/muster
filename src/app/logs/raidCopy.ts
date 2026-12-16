// Every interface word the raid's view adds. The sentences about the fight itself (the headline, the standing lines, the
// findings) come from the API and are shown as sent.

import type { MechanicKind } from '../../core/logs/raid';

/** m:ss. */
export const clock = (ms: number): string => {
  const s = Math.floor(ms / 1000); // whole seconds, as the comparison page's clock drops them
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
export const group = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

export const KIND: Record<MechanicKind, string> = {
  avoidable: 'avoidable',
  unavoidable: 'unavoidable',
  tank: 'tank',
  interrupt: 'interrupt',
  dispel: 'dispel',
  adds: 'adds',
  position: 'positioning',
  swap: 'tank swap',
  enrage: 'enrage',
};

export const RAID = {
  night: 'the night',
  title: 'raid view',
  fastest: 'fastest',
  median: 'median',
  slowest: 'slowest',
  rangeLabel: (ours: string, fastest: string, slowest: string) => `Our kill took ${ours}; the fastest kills ran ${fastest} to ${slowest}.`,
  pulls: 'the night’s pulls',
  pullKill: 'kill',
  pullAt: (percent: number) => `${percent}%`,
  chart: 'the boss over time',
  chartLabel: (name: string) => `${name}’s health over the fight, its notable casts and the deaths`,
  bossHealth: 'boss health',
  chartText: 'the chart as text',
  wholeFight: 'whole fight',
  closeUp: 'close up',
  showAll: (n: number) => `show all ${n}`,
  showFewer: 'show fewer',
  onlyHere: 'only in this fight',
  othersAre: (n: number) => (n === 1 ? 'Compared with the fastest logged kill.' : `Compared with ${n} of the fastest logged kills.`),
  echoNote: (n: number) => (n === 1 ? '1 row is a second entry for the same death and isn’t counted.' : `${n} rows are a second entry for the same death and aren’t counted.`),
  healthAt: (percent: number, time: string) => `${percent}% at ${time}`,
  deathAt: (time: string, name: string) => `${time} ${name}`,
  mechanics: 'what the boss did',
  aMinute: (n: string) => `${n} a minute`,
  damageAMinute: (n: string) => `${n} damage a minute`,
  hitPlayers: (n: number) => plural(n, 'player') + ' hit',
  others: (perMinute: string, had: number, of: number) => `the fastest kills a median of ${perMinute} damage a minute, ${had} of ${of} took any`,
  noNote: 'not in the notes',
  handled: 'dispels and interrupts',
  dispels: (n: number) => plural(n, 'dispel'),
  interrupts: (n: number) => plural(n, 'interrupt'),
  handledOthers: (n: string) => `the fastest kills a median of ${n} a minute`,
  notesFrom: 'notes from',
  deaths: 'deaths',
  noDeaths: 'No one died.',
  killedBy: (what: string) => `to ${what}`,
  lastHits: 'largest hits in the last 5 s',
  causeUnrecorded: 'cause not recorded',
  debuffsNote: 'On the boss and its adds, over the whole fight.',
  keyOurs: 'this kill',
  keyMedian: (n: number) => `median of ${n === 1 ? 'the fastest logged kill' : `the ${n} fastest logged kills`}`,
  prep: 'what the group brought',
  slot: { flask: 'flask', elixir: 'elixir', food: 'food' } as const,
  hadOf: (had: number, of: number) => `${had} of ${of}`,
  without: { flask: 'without a flask', elixir: 'without an elixir', food: 'without food' } as const,
  debuffs: 'debuffs on the boss',
  debuffHere: (percent: number) => `${percent}%`,
  debuffOthers: (percent: number) => `the fastest kills ${percent}%`,
  fightOnLogs: 'open the fight in Warcraft Logs ↗',
  referenceKill: (guild: string, time: string) => (guild ? `${guild}, ${time}` : time),
  referenceTitle: 'the fastest kills read in detail',
  copy: 'copy for chat',
  copied: 'copied',
  copyFailed: 'couldn’t copy',
};
