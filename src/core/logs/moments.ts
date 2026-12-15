import type { Evidence } from './evidence.ts';
import { median } from './findings.ts';
import { clock } from './windfury.ts';

export function moments(e: Evidence, player: string, role: 'healer' | 'tank' | 'dps') {
  const deaths = e.markers.filter((m) => m.selfDeath !== undefined);
  const first = deaths[0];
  const personal = deaths.find((m) => m.selfDeath);
  const casts = e.actions
    .filter((a) => a.name !== 'Melee')
    .flatMap((a) => a.times.map((time) => ({ time, name: a.name })))
    .sort((a, b) => a.time - b.time);
  // An unmapped spell still increments its window count. Don't manufacture a pause across it.
  const complete =
    e.windows.length > 0 && e.windows.every((w) => w.casts !== null) && casts.length === e.windows.reduce((n, w) => n + (w.casts ?? 0), 0);
  const lead =
    first && complete && (first.selfDeath || role === 'healer')
      ? casts.filter((c) => c.time >= first.time - 10000 && c.time < first.time)
      : [];
  const nearby = first ? deaths.filter((m) => m.time <= first.time + 10000).length : 0;
  const death = first && {
    at: first.time,
    title: 'First death at ' + clock(first.time),
    observation:
      first.label +
      '.' +
      (nearby > 1 ? ' The raid recorded ' + nearby + ' deaths in ten seconds.' : '') +
      (personal && personal !== first ? ' ' + player + ' died at ' + clock(personal.time) + '.' : '') +
      (lead.length ? ' ' + player + '’s last cast before then was ' + lead.at(-1)!.name + ' at ' + clock(lead.at(-1)!.time) + '.' : ''),
    action: first.selfDeath
      ? 'Check the last incoming hits and whether a defensive was available before the first one.'
      : role === 'healer'
        ? 'Check incoming damage and who was covering that player before changing the healing plan.'
        : 'Check what hit that player and whether the raid needed a defensive or a different position.',
    lead: lead.map((c) => clock(c.time) + ' · ' + c.name),
  };
  function interruption() {
    if (role !== 'dps' || !complete || e.unavailable.includes('deaths') || e.windows.some((w) => w.melee === null)) return;
    const swings = e.actions.find((a) => a.name === 'Melee')?.times ?? [];
    const deathTime = personal?.time ?? Infinity;
    const times = [...new Set([...casts.map((c) => c.time), ...swings])].filter((t) => t < deathTime).sort((a, b) => a - b);
    if (times.length < 12) return;
    const gaps = times.slice(1).map((t, i) => t - times[i]);
    const usual = median(gaps);
    const gap = Math.max(...gaps);
    if (gap < Math.max(12000, usual * 3)) return;
    const start = times[gaps.indexOf(gap)];
    return {
      at: start + gap / 2,
      title: 'A break in the action',
      observation:
        'From ' +
        clock(start) +
        ' to ' +
        clock(start + gap) +
        ', the log shows no casts or landed melee hits for ' +
        player +
        '. The median gap was ' +
        (usual / 1000).toFixed(1) +
        ' seconds.',
      action: 'Was the target in reach? Check for movement, a channel or a wait for resources before changing the rotation.',
    };
  }
  return { death, pause: interruption() };
}
