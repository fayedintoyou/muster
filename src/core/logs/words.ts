import type { Comparison, ComparedRow, FactSheet, Finding, NotCompared } from './types.ts';

// One template per finding type, filled with numbers. Numbers are stated; nothing says "you should".

const pct = (share: number) => `${Math.round(share * 100)}%`;
const rate = (n: number) => (Math.round(n * 10) / 10).toFixed(1);
const secs = (n: number) => `${Math.round(n)} s`;

export function describeFinding(f: Finding, picked = false): string {
  const whom =
    f.had === f.of ? `All ${f.of} of the comparison players` : `${f.had} of the ${f.of} comparison players`;
  switch (f.type) {
    case 'buff': {
      const mine =
        f.player === 0 ? `${f.name} was not up in your fight.` : `${f.name} was up ${pct(f.player)} of your fight.`;
      return picked
        ? `${mine} The player you picked had it up for ${pct(f.median)}.`
        : `${mine} ${whom} had it up, with a median of ${pct(f.median)}.`;
    }
    case 'cast-less': {
      const mine =
        f.player === 0
          ? `${f.name} was not cast in your fight.`
          : `${f.name} was cast ${rate(f.player)} a minute in your fight.`;
      return picked
        ? `${mine} The player you picked cast it ${rate(f.median)} a minute.`
        : `${mine} ${whom} cast it, with a median of ${rate(f.median)} a minute.`;
    }
    case 'cast-more':
      return picked
        ? `${f.name} was cast ${rate(f.player)} a minute in your fight, against ${rate(f.median)} a minute for the player you picked. Was there a reason this fight?`
        : `${f.name} was cast ${rate(f.player)} a minute in your fight, against a comparison median of ${rate(f.median)} a minute. Was there a reason this fight?`;
  }
}

export function describeNotCompared(r: NotCompared): string {
  return r.type === 'buff'
    ? `${r.name}: up ${pct(r.player)} of your fight; none of the comparison players had it.`
    : `${r.name}: cast ${rate(r.player)} a minute in your fight; none of the comparison players cast it.`;
}

export function describeLengths(c: Comparison): string {
  if (c.groupSize === 0) return '';
  return c.groupSize === 1
    ? `Their kill ran ${secs(c.groupSecondsMin)}; yours ran ${secs(c.playerSeconds)}.`
    : `Their kills ran ${secs(c.groupSecondsMin)} to ${secs(c.groupSecondsMax)}; yours ran ${secs(c.playerSeconds)}.`;
}

export function describeRestriction(c: Comparison): string {
  return c.restricted
    ? 'For healers and tanks only buffs and consumable use are compared: their other casts follow what the fight asked of them.'
    : '';
}

/** The fact sheet as plain text, for the page's disclosure and for the bundle. */
export function describeSheet(s: FactSheet): string {
  const what = s.metric === 'damage' ? 'Damage' : 'Healing';
  return [
    `Fight length: ${secs(s.fightSeconds)}. Role: ${s.role}.`,
    `Total ${what.toLowerCase()} per second: ${rate(s.perSecond)}. Casts per minute: ${rate(s.castsPerMinute)}.`,
    'Casts per minute:',
    ...s.casts.map((c) => `  ${c.name}: ${rate(c.perMinute)} (${c.casts} casts)`),
    `${what} per second by source:`,
    ...s.output.map((o) => `  ${o.name}: ${rate(o.perSecond)}`),
    'Buff uptime:',
    ...s.buffs.map((b) => `  ${b.name}: ${pct(b.uptime)}`),
  ].join('\n');
}

function rowLine(r: ComparedRow, n: number): string {
  const fmt = (v: number) => (r.type === 'buff' ? pct(v) : `${rate(v)} a minute`);
  return `  ${r.name}: you ${fmt(r.player)}, ${n === 1 ? 'their figure' : 'group median'} ${fmt(r.median)}, ${r.had} of ${n} had it`;
}

const list = (lines: string[]) => (lines.length ? lines.map((l) => `  ${l}`) : ['  none']);

export interface BundleInfo {
  class: string;
  spec: string;
  boss: string;
  /** What the group is ranked by: "damage per second" or "healing per second". */
  rankedBy: string;
}

/** "Copy for chat": the player's sheet beside the group's medians, then the findings, as plain text. */
export function copyBundle(player: FactSheet, c: Comparison, info: BundleInfo): string {
  const who = c.picked ? 'one picked ranked player' : `${c.groupSize} ranked players`;
  return [
    `${info.class} ${info.spec} (${player.role}) on ${info.boss}, compared with ${who} ranked by ${info.rankedBy}.`,
    'A comparison player without a row counts as 0 in the median.',
    describeLengths(c),
    ...(c.restricted ? [describeRestriction(c)] : []),
    '',
    'The fact sheet:',
    describeSheet(player),
    '',
    'Compared with the group:',
    'Casts:',
    ...c.rows.filter((r) => r.type === 'cast').map((r) => rowLine(r, c.groupSize)),
    'Buffs:',
    ...c.rows.filter((r) => r.type === 'buff').map((r) => rowLine(r, c.groupSize)),
    '',
    'Findings:',
    ...list(c.findings.map((f) => describeFinding(f, c.picked))),
    'Not yours alone:',
    ...list(c.notYoursAlone.map((f) => describeFinding(f, c.picked))),
    'Not compared:',
    ...list(c.notCompared.map(describeNotCompared)),
  ].join('\n');
}
