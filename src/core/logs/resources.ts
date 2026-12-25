import type { Evidence } from './evidence.ts';
import { plainSheet, plainEvidence, rankless } from './facts.ts';
import type { FactSheet, Span } from './types.ts';
import { clock } from './windfury.ts';

export interface ResourceNote {
  title: string;
  detail: string;
  action: string;
  at: number;
  skill: string;
  review: boolean;
}

export interface ResourceReport {
  kind: 'mana' | 'rage' | 'energy';
  points: Span[];
  notes: ResourceNote[];
  stats: string[];
  cycles?: { time: number; blasts: number; missiles?: number; mana?: number; clear?: number; power: boolean }[];
}

type Sheet = Pick<FactSheet, 'casts' | 'role' | 'fightSeconds' | 'output'>;
const range = (a: number, b: number) => clock(a) + '–' + clock(b);

// Split on any sub-cap reading and on sparse samples. Never turn snapshots into seconds at cap.
function capRuns(points: Span[]) {
  const runs: Span[][] = [];
  let run: Span[] = [];
  for (const point of points) {
    if (point[1] < 100) { run = []; continue; }
    if (!run.length || point[0] - run.at(-1)![0] > 4000) {
      run = [];
      runs.push(run);
    }
    run.push(point);
  }
  return runs.filter(r => r.length >= 3 && r.at(-1)![0] - r[0][0] >= 3000);
}

export function resourceReview(cls: string, spec: string, kept: Sheet, seen: Evidence): ResourceReport | undefined {
  const sheet = plainSheet(kept);
  const e = plainEvidence(seen, rankless(kept));
  const warrior = cls === 'Warrior';
  const arcane = cls === 'Mage' && spec === 'Arcane';
  const kind = warrior || (cls === 'Druid' && sheet.role === 'tank') ? 'rage'
    : cls === 'Rogue' || (cls === 'Druid' && /^Feral(Combat|DPS)?$/i.test(spec.replace(/\s/g,''))) ? 'energy' : 'mana';
  const points = e.power?.[kind] ?? [];
  const stats: string[] = [];
  const cycles: NonNullable<ResourceReport['cycles']> = [];
  const notes: ResourceNote[] = [];
  const times = (name: string) => e.actions.find(a => a.name === name)?.times ?? [];
  const count = (name: string) => sheet.casts.find(c => c.name === name)?.casts ?? 0;
  const complete = (name: string) => !e.unavailable.includes('casts and movement') && times(name).length === count(name);
  const death = (a: number, b: number) => e.markers.some(m => m.selfDeath && m.time >= a && m.time <= b);
  const end = sheet.fightSeconds * 1000;
  if (kind !== 'mana' && (points.length || warrior)) {
    const swings = times('Melee');
    const spenders = warrior ? ['Heroic Strike', 'Cleave'] : [];
    const spends = spenders.flatMap(times);
    const tracked = spenders.every(name => complete(name) &&
      (count(name) > 0 || !sheet.output.some(o => o.name === name && o.total > 0)));
    if (points.length) stats.push(`${points.filter(p => p[1] === 100).length} of ${points.length} readings at cap`);
    if (warrior) stats.push(`${count('Heroic Strike')} Heroic Strike · ${count('Cleave')} Cleave casts recorded`);
    const candidates = capRuns(points).filter(run => {
      const start = run[0][0], stop = run.at(-1)![0];
      if (death(start, stop) || e.unavailable.includes('deaths') || e.unavailable.includes('casts and movement')) return false;
      if (!warrior) return true;
      return tracked && !spends.some(t => t >= start - 1000 && t <= stop + 1000) &&
        swings.some(t => t >= start && t <= stop);
    });
    if (candidates.length) {
      const run = candidates.sort((a,b) => b.length - a.length)[0];
      const a = run[0][0], b = run.at(-1)![0];
      const hits = swings.filter(t => t >= a && t <= b).length;
      notes.push({
        title: kind === 'rage' ? 'Repeated full rage' : 'Repeated full energy',
        detail: `${range(a,b)} · ${run.length} full readings.` +
          (warrior ? ` ${hits} landed normal ${hits === 1 ? 'swing' : 'swings'} and no recorded Heroic Strike or Cleave in that stretch.` : '') +
          (candidates.length > 1 ? ` ${candidates.length} such stretches this fight.` : ''),
        action: warrior ? (sheet.role === 'tank' ? 'Keep rage for mitigation and threat first. ' : 'Keep rage for core attacks first. ') +
          'If you had room, consider Heroic Strike on one target or Cleave on safe extra targets. The log can’t show a queued or cancelled attack.'
          : kind === 'energy' ? 'Check whether you were pooling for a finisher or waiting for a target. If neither applies, look for an earlier builder.'
          : 'Review your next swing and defensive needs before spending more rage.',
        skill: warrior ? 'Melee' : '', at: (a+b)/2, review: true,
      });
    }
  }
  if (kind === 'mana' && points.length >= 3) {
    const lowest = points.reduce((a,b) => a[1] <= b[1] ? a : b);
    const last = points.at(-1)!;
    stats.push(`Low of ${lowest[1]}% at ${clock(lowest[0])}`, `Last sample ${last[1]}% at ${clock(last[0])}`);
    const low = points.find(([t,v],i) => v <= 10 && t < end - 15000 && points[i+1]?.[1] <= 10 &&
      points[i+1][0] - t <= 6000 && !death(t, points[i+1][0]));
    if (low && !e.unavailable.includes('deaths')) {
      const at = low[0];
      const recovery = ['Evocation', 'Restore Mana', 'Mana Ruby', 'Mana Citrine', 'Dark Rune', 'Demonic Rune', 'Innervate', 'Life Tap']
        .flatMap(name => times(name).map(time => ({ name, time }))).sort((a,b) => a.time-b.time).find(r => r.time >= at);
      notes.push({
        title: 'Low mana before the finish',
        detail: `Two readings at or below 10% from ${clock(at)}, with ${clock(end-at)} left.` +
          (recovery ? ` ${recovery.name} was recorded at ${clock(recovery.time)}.` : ''),
        action: arcane ? 'Review the Blast sequence before this point. Could a Missile Barrage window or earlier mana recovery have helped you sustain the next burst?'
          : sheet.role === 'healer' ? 'Check incoming damage and the next healing assignment before moving a mana cooldown.'
          : 'Compare the next casts with your recovery timing. A low sample alone doesn’t establish downtime.',
        at, skill: '', review: true,
      });
    }
  }
  if (arcane) {
    const blast = times('Arcane Blast'), missiles = times('Arcane Missiles'), wrath = times('Arcane Wrath');
    stats.push(`${count('Arcane Blast')} Blast · ${count('Arcane Wrath')} Wrath · ${count('Arcane Missiles')} Missiles`);
    const windows = e.buffs.find(b => b.name === 'Missile Barrage')?.spans;
    if (windows?.length && complete('Arcane Missiles')) {
      // A joined aura band can contain refreshes. A cast at its removal timestamp counts once.
      const unmatched = windows.filter(([a,b]) => !missiles.some(t => t >= a && t <= b));
      const gap = unmatched.find(([a,b]) => b - a >= 3000 && b < end - 1000 && a > 0 &&
        !death(a,b) && !e.unavailable.includes('deaths') && blast.some(t => t > a && t < b));
      stats.push(`Missiles recorded in ${windows.length-unmatched.length} of ${windows.length} Missile Barrage windows`);
      if (gap) notes.unshift({
        title: 'Missile Barrage timing',
        detail: `${range(...gap)} · Arcane Blast was recorded during Missile Barrage, with no Arcane Missiles cast in that window.`,
        action: 'Check whether movement or a burst plan kept you from channeling Missiles. A buff window can include refreshes, so this isn’t a count of wasted procs.',
        at: gap[0], skill: 'Missile Barrage', review: true,
      });
    }
    if (wrath.length && complete('Arcane Wrath') && complete('Arcane Blast') && blast.length) {
      const clear = e.buffs.find(b => b.name === 'Clearcasting')?.spans;
      const power = e.buffs.find(b => b.name === 'Arcane Power')?.spans;
      const mana = new Map(points);
      const active = (spans: Span[], time: number) => spans.some(([a,b]) => time >= a && time <= b);
      for (const [i, time] of wrath.entries()) {
        const start = wrath[i-1] ?? -1;
        if (death(start, time)) continue;
        const inside = (t: number) => t > start && t <= time;
        const blasts = blast.filter(inside);
        cycles.push({
          time, blasts: blasts.length, mana: mana.get(time),
          missiles: complete('Arcane Missiles') ? missiles.filter(inside).length : undefined,
          clear: clear ? blasts.filter(t => active(clear, t)).length : undefined,
          power: !!power && active(power, time),
        });
      }
      if (cycles.length) {
        const atLowMana = cycles.filter(c => c.mana !== undefined && c.mana <= 20);
        stats.push(`${cycles.length} Wrath intervals` + (atLowMana.length ? ` · ${atLowMana.length} ended at ≤20% mana` : ''));
      }
    }
  }
  if (!stats.length && !notes.length) return;
  return { kind, points, stats, notes, ...(cycles.length ? { cycles } : {}) };
}

export interface PracticeSummary {
  status: 'ready';
  spec: string;
  role: Sheet['role'];
  seconds: number;
  stats: string[];
  topics: string[];
  ranked: boolean;
}
