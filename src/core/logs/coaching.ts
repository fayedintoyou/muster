import { longestGap, type Detail, type Evidence } from './evidence.ts';
import { gate } from './threshold.ts';
import type { Comparison } from './types.ts';
import { clock } from './windfury.ts';

export interface PlayCheck {
  name: string;
  label: string;
  unit: string;
  player: number;
  reference: number;
  sample: number;
  observation: string;
  action: string;
  moment?: { text: string; at: number };
  weight: number;
}

const rate = (n: number) => Number(n.toFixed(1));

function castBreak(name: string, count: number, evidence?: Evidence) {
  const times = evidence?.actions.find(a => a.name === name)?.times;
  if (!evidence || !times || times.length !== count || count < 4 || evidence.unavailable.includes('casts and movement')) return;
  const { left, gap } = longestGap(times);
  if (gap < 5000) return;
  const right = left + gap;
  const between = evidence.actions.filter(a => a.name !== name && a.name !== 'Melee')
    .map(a => ({ name: a.name, count: a.times.filter(t => t > left && t < right).length }))
    .filter(a => a.count).sort((a,b) => b.count - a.count);
  const death = evidence.markers.find(m => m.selfDeath && m.time >= left && m.time <= right);
  const other = between.slice(0, 3).map(a => a.name + (a.count > 1 ? ' ×' + a.count : '')).join(', ');
  const text = `${clock(left)}–${clock(right)} · longest break between ${name} casts.` +
    (other ? ` In between, the log shows ${other}.` : '') +
    (death ? ` Death at ${clock(death.time)}.` : '');
  return { text, at: left + gap / 2 };
}

// Questions grounded in the spec priorities in catalog.json. Never turn a rate into
// a count of missed opportunities. Procs, assignments and target access are unknown.
const paceAdvice: Record<string, string> = {
  Fireball: 'Look for stretches where you could keep casting Fireball. Separate assigned Scorch refreshes and movement from gaps you could close.',
  Scorch: 'Check who was assigned to maintain Scorch before adding more casts.',
  Frostbolt: 'Look for a stationary stretch where Frostbolt stopped. Check whether movement or a target swap interrupted the next cast.',
  'Arcane Missiles': 'Check whether Missile Barrage was active and whether you had time to finish the channel.',
  'Sinister Strike': 'Check whether you built combo points with Backstab instead. Then look at energy and time in melee range.',
  Backstab: 'Check positioning and which combo point builder your setup uses before comparing Backstab counts.',
  Bloodthirst: 'Look for Heroic Strikes around long Bloodthirst gaps. Check whether you had enough rage for the next Bloodthirst.',
  Execute: 'Compare time spent in the execute phase. A faster final phase can leave fewer chances to use Execute.',
  'Aimed Shot': 'Compare the gaps between shots with movement and the timing of Auto Shot or Multi-Shot.',
  'Shadow Bolt': 'Check whether movement, Life Tap or refreshing assigned effects interrupted a run of Shadow Bolts.',
  'Mind Blast': 'Check where Mind Flay channels ended relative to the next Mind Blast and your periodic spell refreshes.',
  'Lightning Bolt': 'Check which gaps line up with totem placement, movement or other assigned casts.',
  Starfire: 'Compare Starfire casts during Eclipse with the time spent casting Wrath outside it.',
};

/** Compare measured differences only. A slower cast rate does not establish idle time or cooldown availability. */
export function playChecks(c: Comparison, details: Detail[] = [], evidence?: Evidence): PlayCheck[] {
  if (!c.rotation || !c.groupSize) return [];
  const need = gate(c.groupSize);
  const checks: PlayCheck[] = [];
  const healing = c.metric === 'healing';
  const death = evidence?.markers.find(m => m.selfDeath);
  const context = death ? ` Death at ${clock(death.time)} may affect the comparison.` : '';
  for (const spell of [...c.rotation.cooldowns, ...c.rotation.core]) {
    const { name, casts, buff, dps } = spell;
    const data = details.find(d => d.name === name)?.measures ?? [];
    const size = data.find(m => m.label.includes(' per ') && m.count >= need);
    const speed = data.find(m => m.label.endsWith('/min') && m.count >= need);
    const crit = data.find(m => m.label === 'critical %' && m.count >= need);
    const waste = data.find(m => m.label === 'overheal %' && m.count >= need);
    const times = evidence?.unavailable.includes('casts and movement') ? undefined : evidence?.actions.find(a => a.name === name)?.times;
    const castRow = c.rows.find(r => r.name === name && r.type === 'cast');
    const faster = castRow?.faster;
    const share = dps && c.medianPerSecond ? Math.max(0, (dps.median - dps.player) / c.medianPerSecond) : 0;
    if (spell.role === 'cooldown' && casts && casts.had >= need && casts.medianCount > casts.playerCount &&
        (casts.playerCount > 0 || !buff?.player)) {
      const recorded = times?.length === casts.playerCount && times.length ? times : undefined;
      const lengths = c.groupSecondsMin === c.groupSecondsMax ? clock(c.groupSecondsMin * 1000)
        : clock(c.groupSecondsMin * 1000) + '–' + clock(c.groupSecondsMax * 1000);
      checks.push({
        name, label: 'Cooldown timing', unit: 'uses', player: casts.playerCount, reference: casts.medianCount, sample: casts.had,
        observation: `${casts.playerCount} vs ${casts.medianCount} uses. Your kill lasted ${clock(c.playerSeconds * 1000)}. Comparison kill time was ${lengths}.` + context,
        action: healing ? 'Check whether the cooldown was available for a healing spike or held for your assignment.'
          : c.restricted ? 'Compare tank swaps and defensive assignments before changing the timing.'
          : casts.playerCount ? 'Check whether the first use could move earlier while still lining up with burst. Longer fights can allow more uses.'
          : 'Check whether your build has this cooldown and where it fits the raid’s burst plan.',
        moment: recorded ? { at: recorded[0], text: 'Recorded uses at ' + recorded.map(clock).join(', ') + '.' } : undefined,
        weight: casts.playerCount ? 3 : 4,
      });
      continue;
    }
    if (buff && c.rows.some(r => r.type === 'buff' && r.kind === 'own' && r.name === name) && buff.had >= need && buff.median - buff.player >= .15) {
      const spans = evidence?.buffs.find(b => b.name === name)?.spans;
      const first = spans?.[0];
      const at = first && (first[0] > 0 ? first[0] : first[1]);
      checks.push({
        name, label: 'Buff coverage', unit: '% uptime', player: buff.player * 100, reference: buff.median * 100, sample: buff.had,
        observation: `Active for ${clock(Math.round(buff.player * c.playerSeconds * 1000))} of ${clock(c.playerSeconds * 1000)}. ${rate(buff.player * 100)}% vs ${rate(buff.median * 100)}% uptime.` + context,
        action: name === 'Slice and Dice' ? 'Check whether you spent combo points on Eviscerate or Rupture just before Slice and Dice ended. Plan the refresh before the next finisher.'
          : name === 'Shield Block' ? 'Compare the coverage windows with the periods when you held the boss. Check tank swaps before changing your defensive plan.'
          : casts?.playerCount ? 'Look at the casts around each refresh. Check whether saving resources for the next refresh was possible.'
          : 'Check how this effect is triggered. Talent choices and chance-based procs can change uptime.',
        moment: at !== undefined && spans ? {
          at, text: (spans.length > 3 ? 'First three windows' : 'Recorded windows') + ' · ' +
            spans.slice(0, 3).map(([a,b]) => clock(a) + '–' + clock(b)).join(', '),
        } : undefined,
        weight: 3,
      });
      continue;
    }
    if (healing && waste && waste.player >= waste.reference + 10) {
      checks.push({
        name, label: 'Overhealing', unit: '% overheal', player: waste.player, reference: waste.reference, sample: waste.count,
        observation: `${rate(waste.player)}% of this healing exceeded missing health, compared with ${rate(waste.reference)}%.`,
        action: 'Review incoming damage and overlapping heals. Precasting for a spike or covering a tank can justify overhealing.',
        weight: 3,
      });
      continue;
    }
    if (!c.restricted && casts && castRow?.kind === 'own' && (faster ?? casts.had) >= need && casts.had >= need && casts.median > 0 && casts.player <= casts.median * .85 &&
        (casts.median - casts.player) * c.playerSeconds / 60 >= 1) {
      const projected = Math.round(casts.median * c.playerSeconds / 60);
      const frequency = faster !== undefined && c.groupSize > 1 ? ` ${faster} of ${c.groupSize} kills had a faster pace.` : '';
      const hit = size && size.player >= size.reference ? ` Your average ${size.label} matched or beat the comparison.` : '';
      checks.push({
        name, label: 'Cast pace', unit: 'casts/min', player: casts.player, reference: casts.median, sample: casts.had,
        observation: `${casts.playerCount} casts in ${clock(c.playerSeconds * 1000)}. At the comparison pace, about ${projected} over the same time.` + frequency + hit + context,
        action: casts.playerCount ? paceAdvice[name] ?? 'Review what you cast in between. Look for movement, target changes or an assigned job before changing your priorities.'
          : 'Check whether this spell is in your build and whether another player handled its job.',
        moment: castBreak(name, casts.playerCount, evidence), weight: 4 + share,
      });
      continue;
    }
    if (!dps || dps.had < need || share < .02 || !size || size.reference <= 0 || size.player >= size.reference * .9) continue;
    const pace = speed ? `${rate(speed.player)} vs ${rate(speed.reference)} ${speed.label}.` : '';
    const critLine = !crit ? '' : rate(crit.player) === rate(crit.reference)
      ? `Both critical rates were ${rate(crit.player)}%.`
      : `Critical rate was ${rate(crit.player)}% vs ${rate(crit.reference)}%.`;
    checks.push({
      name, label: size.label.includes('tick') ? 'Hits and ticks' : 'Output per hit', unit: size.label, player: size.player, reference: size.reference, sample: size.count,
      observation: [`${rate(size.player)} vs ${rate(size.reference)} ${size.label}.`, pace, critLine].filter(Boolean).join(' '),
      action: healing ? 'Compare target health and healing assignments before changing spell choices.'
        : c.restricted ? 'Compare time holding the boss and defensive gear first.'
        : crit && crit.player + 5 < crit.reference
          ? 'Fewer critical hits can lower the average. Compare another kill before changing your rotation.'
          : 'Compare gear, active buffs and target debuffs to investigate the difference in hit size.',
      weight: 2 + share,
    });
  }
  return checks.sort((a,b) => b.weight - a.weight);
}
