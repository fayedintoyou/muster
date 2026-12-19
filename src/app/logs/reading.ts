import { clock } from '../../core/logs/windfury';
import { longestGap, type Detail } from '../../core/logs/evidence';
import type { Comparison } from '../../core/logs/types';

export function readAbility(name: string, c: Comparison, player: string, picked: string | null, detail?: Detail, times: number[] = []) {
  const output = c.damage.find((d) => d.name === name);
  const finding = c.findings.find((f) => f.name === name);
  const rot =
    c.rotation?.core.find((r) => r.name === name) ??
    c.rotation?.offRotation.find((r) => r.name === name) ??
    c.rotation?.cooldowns.find((r) => r.name === name) ??
    c.rotation?.extras.find((r) => r.name === name) ??
    c.rotation?.gear.find((r) => r.name === name);
  const ref = picked ?? 'the ranked players';
  const healing = c.metric === 'healing';
  const measure = healing ? 'healing' : 'damage';
  const speed = detail?.measures.find((m) => m.label.endsWith('/min'));
  const size = detail?.measures.find((m) => m.label.includes(' per '));
  const slower = speed && speed.player < speed.reference * 0.95;
  const smaller = size && size.player < size.reference * 0.95;
  const periodic = speed?.label.includes('ticks');
  const hits = periodic ? 'hits and ticks' : 'hits';
  const unit = periodic ? 'hit or tick' : 'hit';
  const lower = output && output.gap > 0;
  const { left, gap } = longestGap(times);
  const timing = gap >= 5000 ? clock(left) + '–' + clock(left + gap) : '';
  const subject = healing ? 'heals' : hits;
  const when = timing ? ' at ' + timing : '';
  let category = 'Needs investigation';
  let observation = '';
  let action = '';

  if (rot?.role === 'gear' || output?.kind === 'gear') {
    category = 'Gear & enchants';
    const src = rot?.note ?? output?.item;
    observation = src
      ? `${name} comes from ${src}, not a class ability.`
      : `${name} comes from a gear or enchant effect, not a class ability.`;
    action = 'Check the Gear tab to see which weapons, trinkets or enchants ranked players equipped.';
    return { category, observation, action };
  }
  if (rot?.role === 'extra') {
    category = 'Optional extra';
    observation = rot.note ?? `${name} is an optional extra used by some ranked players.`;
    action = 'Treat this as bonus min-max damage once core rotation and standard prep are solid.';
    return { category, observation, action };
  }
  if (rot?.role === 'off-rotation') {
    category = 'Less common ability';
    observation = `${player} had ${name} recorded. It was uncommon in this comparison.`;
    action = 'Check whether this was part of your assignment, a resource tool or a passive effect.';
    return { category, observation, action };
  }

  if (finding?.type === 'cast-more') {
    category = 'Raid coordination';
    observation = `${player} used ${name} more often than ${ref}.`;
    action = 'Confirm who was assigned to this job before cutting back. Those casts may have helped the raid.';
  } else if (finding?.type === 'buff') {
    category = 'Personal review';
    observation =
      finding.player === 0
        ? `The log shows no ${name} buff for ${player}.`
        : `${player} spent less of the fight with ${name} active than ${ref}.`;
    action = 'Check the buff timeline for when coverage ended and whether a refresh was possible.';
  } else if (lower) {
    if (!output.player) observation = `The log shows no ${measure} from ${name} for ${player}.`;
    else if (slower && smaller)
      observation = healing
        ? `${player} recorded fewer heals per minute and less healing per heal.`
        : `${player} landed fewer ${hits} per minute and dealt less damage per ${unit}.`;
    else if (slower)
      observation = `${player} recorded fewer ${subject} per minute${size && size.player >= size.reference ? ' even though each one averaged at least as much ' + measure : ''}.`;
    else if (smaller) observation = `${player} averaged less ${measure} per ${unit}.`;
    else observation = `${name} contributed less ${measure} per second for ${player} than for ${ref}.`;
    if (c.restricted) {
      category = 'Raid assignment';
      action = healing
        ? !output.player
          ? 'Check whether the assigned targets needed this heal.'
          : 'Compare incoming damage and healing assignments before changing spell choices.'
        : 'Check how long each tank held the target. A different tank rotation can change damage output.';
    } else if (name === 'Melee') {
      if (timing && slower)
        observation = `${player} landed fewer swings per minute. The longest gap was ${(gap / 1000).toFixed(1)} seconds (${timing}).`;
      action = slower
        ? `Check whether movement or a target switch took ${player} out of reach.`
        : 'Compare weapon damage, attack power and buffs during the fight.';
    } else if (finding?.type === 'cast-less') {
      category = 'Personal review';
      if (finding.player > 0)
        observation = `${player} cast ${name} less often than ${ref}.` + (smaller ? ' Each hit also dealt less damage on average.' : '');
      action = `Review the break between casts${when}. Was ${name} available while handling mechanics?`;
      if (!when) action = 'Check whether movement, another assignment or the ability’s cooldown limited its use.';
    } else if (smaller) action = 'Check whether gear, active buffs or target debuffs differed on these hits.';
    else action = 'Check which targets were available and whether this ability was part of the plan.';
  } else if (finding?.type === 'cast-less') {
    category = 'Personal review';
    observation = `${player} cast ${name} less often than ${ref}.`;
    action = `Check whether movement or another assignment interrupted casts${when}.`;
  } else {
    category = 'Comparison';
    observation =
      output && output.gap < 0
        ? `${player} recorded more ${measure} per second from ${name} than ${ref}.`
        : output ? 'The recorded output matches the comparison.' : 'See the recorded casts or buff uptime for this ability.';
  }
  return { category, observation, action };
}
