import { gate } from './findings.ts';
import type { Comparison, ComparedRow, FactSheet, Finding, NotCompared } from './types.ts';

// One template per finding type, filled with numbers. Numbers are stated; nothing says "you should".

const pct = (share: number) => `${Math.round(share * 100)}%`;
const rate = (n: number) => (Math.round(n * 10) / 10).toFixed(1);
export const uses = (n: number) => {
  const rounded = Math.round(n * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `${text} ${rounded === 1 ? 'use' : 'uses'}`;
};
/** A whole number with thousands separators, the same wherever it is read. */
export const whole = (n: number) => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const secs = (n: number) => `${Math.round(n)}\u00a0s`;

/** Persistent pre-pull consumable status in WoW terms: never "100% uptime" for a flask or food. */
export function prepStatus(share: number): string {
  if (share <= 0) return 'missing';
  if (share >= 0.95) return 'active';
  return `fell off (${pct(share)})`;
}

/** The first word of a character's name; the full name when the player and the picked player would share it. */
export function shortNames(player: string, picked: string | null): { player: string; picked: string | null } {
  const first = (n: string) => n.split(/\s+/)[0] ?? n;
  const same = picked !== null && first(player).toLowerCase() === first(picked).toLowerCase();
  return { player: same ? player : first(player), picked: picked === null ? null : same ? picked : first(picked) };
}

const whomOf = (had: number, of: number, verb: string) => `${had === of ? `all ${of}` : `${had} of ${of}`} ${verb}`;

/** The question that follows a cast the player pressed far more than the group did. */
export const CAST_MORE_QUESTION = 'Needed for this fight?';

export function describeFinding(f: Finding, picked: string | null = null): string {
  const isPrep = f.type === 'buff' && f.kind === 'consumable' && f.mode === 'persistent';
  const isUse = f.type !== 'buff' && f.kind === 'consumable' && f.mode === 'use' && f.playerCount !== undefined && f.medianCount !== undefined;
  switch (f.type) {
    case 'buff': {
      if (isPrep) {
        const mine =
          f.player === 0
            ? `${f.name} was missing`
            : f.player >= 0.95
              ? `${f.name} was active`
              : `${f.name} fell off (${pct(f.player)} of the fight)`;
        if (picked !== null) {
          return f.median >= 0.95 ? `${mine}; ${picked} had it active.` : `${mine}; ${picked} had it for ${pct(f.median)}.`;
        }
        return f.median >= 0.95
          ? `${mine}; ${whomOf(f.had, f.of, 'had it')}.`
          : `${mine}; median ${pct(f.median)} (${whomOf(f.had, f.of, 'had it')}).`;
      }
      const mine = f.player === 0 ? `${f.name} wasn’t up` : `${f.name} was up ${pct(f.player)}`;
      return picked !== null
        ? `${mine}; ${picked} had it up ${pct(f.median)}.`
        : `${mine}; median ${pct(f.median)} (${whomOf(f.had, f.of, 'had it')}).`;
    }
    case 'cast-less': {
      if (isUse) {
        const mine = f.playerCount === 0 ? `${f.name} wasn’t used` : `${f.name}: ${uses(f.playerCount!)}`;
        if (picked !== null) return `${mine}; ${picked} had ${uses(f.medianCount!)}.`;
        return `${mine}; median ${uses(f.medianCount!)} (${whomOf(f.had, f.of, 'used it')}).`;
      }
      const mine = f.player === 0 ? `${f.name} wasn’t cast` : `${f.name} was cast ${rate(f.player)} a minute`;
      if (picked !== null) return `${mine}; ${picked} cast it ${rate(f.median)} a minute.`;
      return `${mine}; median ${f.player === 0 ? `${rate(f.median)} a minute` : rate(f.median)} (${whomOf(f.had, f.of, 'cast it')}).`;
    }
    case 'cast-more': {
      if (isUse) {
        const mine = `${f.name}: ${uses(f.playerCount!)}`;
        if (picked !== null) return `${mine}; ${picked} had ${uses(f.medianCount!)}. ${CAST_MORE_QUESTION}`;
        return `${mine}; median ${uses(f.medianCount!)} (${whomOf(f.had, f.of, 'used it')}). ${CAST_MORE_QUESTION}`;
      }
      const mine = `${f.name} was cast ${rate(f.player)} a minute`;
      if (picked !== null) return `${mine}; ${picked} cast it ${rate(f.median)}. ${CAST_MORE_QUESTION}`;
      const others = f.had >= gate(f.of) ? '' : ', others counted as 0';
      return `${mine}; median ${rate(f.median)} (${whomOf(f.had, f.of, 'cast it')}${others}). ${CAST_MORE_QUESTION}`;
    }
  }
}

export function describeNotCompared(r: NotCompared, of: number, picked: string | null = null): string {
  const isPrep = r.type === 'buff' && r.kind === 'consumable' && r.mode === 'persistent';
  const isUse = r.type === 'cast' && r.kind === 'consumable' && r.mode === 'use' && r.playerCount !== undefined;
  const mine = isPrep
    ? `${r.name} was ${prepStatus(r.player)}`
    : isUse
      ? `${r.name}: ${uses(r.playerCount!)}`
      : r.type === 'buff'
        ? `${r.name} was up ${pct(r.player)}`
        : `${r.name} was cast ${rate(r.player)} a minute`;
  if (picked !== null) return `${mine}; ${picked} didn’t ${r.type === 'buff' ? 'have it' : isUse ? 'use it' : 'cast it'}.`;
  return `${mine}; none of the ${of} ${r.type === 'buff' ? 'had it' : isUse ? 'used it' : 'cast it'}.`;
}

export function describeLengths(c: Comparison, picked: string | null = null): string {
  if (c.groupSize === 0) return '';
  if (picked !== null) return `This kill ran ${secs(c.playerSeconds)}; ${picked}’s kill ran ${secs(c.groupSecondsMin)}.`;
  const theirs =
    secs(c.groupSecondsMin) === secs(c.groupSecondsMax) ? secs(c.groupSecondsMin) : `${secs(c.groupSecondsMin)} to ${secs(c.groupSecondsMax)}`;
  return `This kill ran ${secs(c.playerSeconds)}; the ${c.groupSize} top-ranked kills ran ${theirs}.`;
}

/** The verdict's headline: the player's output a second against the group's median (or the picked player's). */
export function describeHeadline(c: Comparison, picked: string | null = null): string {
  const what = c.metric === 'healing' ? 'healing' : 'damage';
  const mine = `${whole(c.perSecond)} ${what} a second`;
  return picked !== null
    ? `${mine}; ${picked}’s was ${whole(c.medianPerSecond)}.`
    : `${mine}; the ${c.groupSize} top-ranked kills’ median was ${whole(c.medianPerSecond)}.`;
}

const andList = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** The one-line lead: the largest gaps among the player's own sources, and how many consumables are missing or short. Empty when neither. */
export function describeLead(c: Comparison): string {
  return [
    c.largestGaps.length ? `Largest gaps: ${andList(c.largestGaps)}.` : '',
    c.consumablesShort ? `${c.consumablesShort} ${c.consumablesShort === 1 ? 'consumable' : 'consumables'} missing or short.` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

export function describeRestriction(c: Comparison): string {
  return c.restricted ? 'Healer and tank assignments affect output. Cast frequency alone doesn’t trigger a recommendation for those roles.' : '';
}

/** The fact sheet as plain text, for the page's disclosure and for the bundle. */
export function describeSheet(s: FactSheet): string {
  const what = s.metric === 'damage' ? 'Damage' : 'Healing';
  return [
    `Fight length: ${secs(s.fightSeconds)}. Role: ${s.role}.`,
    `Total ${what.toLowerCase()} per second: ${rate(s.perSecond)}. All casts: ${rate(s.castsPerMinute)} a minute.`,
    'Casts per minute:',
    ...s.casts.map((c) => `  ${c.name}: ${rate(c.perMinute)} (${c.casts} casts)`),
    `${what} per second by source:`,
    ...s.output.map((o) => `  ${o.name}: ${rate(o.perSecond)}`),
    'Buff uptime:',
    ...s.buffs.map((b) => `  ${b.name}: ${pct(b.uptime)}`),
  ].join('\n');
}

function rowLine(r: ComparedRow, n: number, names: { player: string; picked: string | null }): string {
  const isPrep = r.type === 'buff' && r.kind === 'consumable' && r.mode === 'persistent';
  const isUse = r.type === 'cast' && r.kind === 'consumable' && r.mode === 'use' && r.playerCount !== undefined && r.medianCount !== undefined;
  if (isPrep) {
    return names.picked === null
      ? `  ${r.name}: ${names.player} ${prepStatus(r.player)}, ${r.had} of ${n} had it`
      : `  ${r.name}: ${names.player} ${prepStatus(r.player)}, ${names.picked} ${prepStatus(r.median)}`;
  }
  if (isUse) {
    return names.picked === null
      ? `  ${r.name}: ${names.player} ${uses(r.playerCount!)}, median ${uses(r.medianCount!)}, ${r.had} of ${n} used it`
      : `  ${r.name}: ${names.player} ${uses(r.playerCount!)}, ${names.picked} ${uses(r.medianCount!)}`;
  }
  const fmt = (v: number) => (r.type === 'buff' ? pct(v) : `${rate(v)} a minute`);
  return names.picked === null
    ? `  ${r.name}: ${names.player} ${fmt(r.player)}, median ${fmt(r.median)}, ${r.had} of ${n} had it`
    : `  ${r.name}: ${names.player} ${fmt(r.player)}, ${names.picked} ${fmt(r.median)}`;
}

const list = (lines: string[]) => (lines.length ? lines.map((l) => `  ${l}`) : ['  none']);

export interface BundleInfo {
  /** The player's full character name, and their first word (or the full name when it clashes with the picked player's). */
  playerFull: string;
  player: string;
  class: string;
  spec: string;
  boss: string;
  /** What the group is ranked by: "damage per second" or "healing per second". */
  rankedBy: string;
  /** The picked player, when comparing with one. */
  picked?: { full: string; short: string };
}

/** "Copy for chat": the player's sheet beside the group's medians, then the findings, as plain text. */
export function copyBundle(player: FactSheet, c: Comparison, info: BundleInfo): string {
  const picked = info.picked ?? null;
  const names = { player: info.player, picked: picked?.short ?? null };
  const what = `${info.playerFull}, ${info.spec} ${info.class} (${player.role}) on ${info.boss}`;
  const rotLines: string[] = [];
  if (c.rotation?.summary) {
    rotLines.push('', `Rotation reference (${c.rotation.source?.label ?? 'WoWSims Forever'}): ${c.rotation.summary}`);
  }
  if (c.rotation?.offRotation.length) {
    rotLines.push(
      'Off-rotation casts:',
      ...c.rotation.offRotation.map(
        (i) =>
          `  ${i.name}: ${[i.casts ? `${uses(i.casts.playerCount)} (${rate(i.casts.player)}/min)` : '', i.buff ? `${pct(i.buff.player)} uptime` : ''].filter(Boolean).join(', ')}`,
      ),
    );
  }
  if (c.rotation?.gear.length) {
    rotLines.push(
      'Gear & enchant procs:',
      ...c.rotation.gear.map(
        (i) =>
          `  ${i.name}${i.note ? ` (${i.note})` : ''}: ${[
            i.dps ? `${rate(i.dps.player)} vs ${rate(i.dps.median)} ${c.metric}/s` : '',
            i.buff ? `${pct(i.buff.player)} vs ${pct(i.buff.median)} uptime` : '',
            i.casts ? `${uses(i.casts.playerCount)} vs ${uses(i.casts.medianCount)}` : '',
          ]
            .filter(Boolean)
            .join(', ')}`,
      ),
    );
  }
  return [
    picked
      ? `${what}, compared with ${picked.full} (ranked by ${info.rankedBy}).`
      : `${what}, compared with ${c.groupSize} top-ranked players by ${info.rankedBy}.`,
    ...(picked ? [] : ['Players without a row count as 0 in the median.']),
    describeHeadline(c, names.picked),
    ...(describeLead(c) ? [describeLead(c)] : []),
    describeLengths(c, names.picked),
    ...(c.restricted ? [describeRestriction(c)] : []),
    ...rotLines,
    '',
    `${c.metric === 'healing' ? 'Healing' : 'Damage'} per second by source, against the group:`,
    ...c.damage.map((d) =>
      names.picked === null
        ? `  ${d.name}${d.kind === 'gear' ? ` [gear${d.item ? ': ' + d.item : ''}]` : ''}: ${names.player} ${rate(d.player)}, median ${rate(d.median)}, ${d.had} of ${c.groupSize} had it`
        : `  ${d.name}${d.kind === 'gear' ? ` [gear${d.item ? ': ' + d.item : ''}]` : ''}: ${names.player} ${rate(d.player)}, ${names.picked} ${rate(d.median)}`,
    ),
    '',
    'Fact sheet:',
    describeSheet(player),
    '',
    picked ? `Compared with ${picked.full}:` : 'Compared with the group:',
    'Casts:',
    ...c.rows.filter((r) => r.type === 'cast').map((r) => rowLine(r, c.groupSize, names)),
    'Buffs:',
    ...c.rows.filter((r) => r.type === 'buff').map((r) => rowLine(r, c.groupSize, names)),
    '',
    'Findings:',
    ...list(c.findings.map((f) => describeFinding(f, names.picked))),
    'Group and other buffs:',
    ...list(c.notYoursAlone.map((f) => describeFinding(f, names.picked))),
    'Only in this fight:',
    ...list(c.notCompared.map((r) => describeNotCompared(r, c.groupSize, names.picked))),
  ].join('\n');
}
