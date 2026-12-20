import { gate } from './threshold.ts';
import { spanTotal } from './facts.ts';
import { clock } from './windfury.ts';
import type { Evidence } from './evidence.ts';
import type { ComparedRow, Comparison, Span } from './types.ts';

const fullFight = (share: number) => share >= 1 - 1e-9;

export function coverage(share: number) {
  if (share <= 0) return 'not seen';
  if (fullFight(share)) return 'full fight';
  if (share < .005) return '<1%';
  if (share >= .995) return '>99%';
  return Math.round(share * 100) + '%';
}

function timing(row: ComparedRow, end: number, evidence?: Pick<Evidence, 'buffs' | 'markers'>) {
  const spans = evidence?.buffs.find(b => b.name === row.name)?.spans;
  // A comparison can combine aliases. Only draw a timeline if the named aura accounts for its coverage.
  if (!spans?.length || Math.abs(spanTotal(spans) - row.player * end) > 1) return;
  const gaps: Span[] = [];
  let cursor = 0;
  for (const [a, b] of spans) {
    if (a > cursor) gaps.push([cursor, a]);
    cursor = b;
  }
  if (cursor < end) gaps.push([cursor, end]);
  const longest = gaps.sort(([a,b], [c,d]) => (d-c) - (b-a))[0];
  if (!longest) return;
  const [start, stop] = longest;
  const death = evidence?.markers.find(m => m.selfDeath && Math.abs(m.time - start) <= 1000);
  const duration = stop - start < 1000 ? 'under 1s' : clock(stop - start);
  const detail = stop - start < 1000
    ? `Coverage gap under one second near ${clock(start)}.`
    : gaps.length > 1
    ? `${gaps.length} gaps. Longest gap ${clock(start)}–${clock(stop)} (${duration}).`
    : start === 0 ? `First seen at ${clock(stop)}.`
    : stop === end ? `Last seen at ${clock(start)} with ${duration} left.`
    : `No coverage from ${clock(start)} to ${clock(stop)} (${duration}).`;
  const action = stop - start < 1000 ? ''
    : death ? 'Check which buffs needed reapplying after the death.'
    : start === 0 ? 'Check that it’s active before the pull.'
    : stop === end ? 'Check remaining duration before the next pull.'
    : 'Review the gap before the buff returned.';
  return { spans, at: start, action, detail: detail + (death ? ` Death recorded at ${clock(death.time)}.` : '') };
}

export function preparationReview(c: Comparison, evidence?: Pick<Evidence, 'buffs' | 'markers'>) {
  const supplies = c.rows.filter(r => r.kind === 'consumable');
  const buffs = supplies.filter(r => r.type === 'buff' && r.mode !== 'use');
  const casts = supplies.filter(r => r.type === 'cast');
  const combat = supplies.filter(r => r.type === 'cast'
    ? !buffs.some(b => b.name === r.name)
    : r.mode === 'use' && !casts.some(b => b.name === r.name))
    .map(r => ({
      ...r,
      effectSeen: supplies.some(b => b.type === 'buff' && b.name === r.name && b.player > 0),
    }));
  // A comparison potion is context, never a requirement. Another potion or a buff-only
  // record may already explain the missing cast.
  const potion = !supplies.some(r => r.slot === 'potion' && r.player > 0)
    ? combat.find(r => r.slot === 'potion' && r.type === 'cast' && r.had >= gate(c.groupSize))
    : undefined;
  const potionNote = potion
    ? `No potion cast recorded. ${c.groupSize === 1 ? 'The selected player' : potion.had + ' of ' + c.groupSize + ' comparison players'} used ${potion.name}.`
    : '';
  const end = Math.round(c.playerSeconds * 1000);
  const checks: {
    row: Pick<ComparedRow, 'name' | 'player' | 'slot' | 'had'> & { median?: number };
    state: 'missing' | 'other' | 'partial' | 'full';
    timing?: ReturnType<typeof timing>;
  }[] = buffs.map(row => {
    const alternative = row.slot === 'flask' && buffs.some(b => b.slot === 'flask' && b.player > 0);
    const state = !row.player
      ? row.had >= gate(c.groupSize) && !alternative ? 'missing' : 'other'
      : fullFight(row.player) ? 'full' : 'partial';
    return { row, state, timing: timing(row, end, evidence) };
  });
  const missing = checks.filter(b => b.state === 'missing');
  // No particular item may reach the threshold even though nearly everyone used the slot.
  for (const slot of ['flask', 'elixir', 'food'] as const) {
    const had = c.prepCounts?.[slot];
    if (!had || had < gate(c.groupSize) || checks.some(b => b.row.slot === slot && b.state !== 'other')) continue;
    const name = { flask: 'flask', elixir: 'elixir', food: 'food buff' }[slot];
    missing.push({
      row: { slot, name, player: 0, had },
      state: 'missing', timing: undefined,
    });
  }
  const partial = checks.filter(b => b.state === 'partial').sort((a,b) => a.row.player - b.row.player);
  const full = checks.filter(b => b.state === 'full');
  const other = checks.filter(b => b.state === 'other');
  const issues = [...missing, ...partial];
  const first = issues[0];
  const sample = c.groupSize === 1 ? 'The selected player had it.' : first ? `${first.row.had} of ${c.groupSize} comparison kills had it.` : '';
  const summary = !first ? potionNote : [
    first.state === 'missing'
      ? `No ${first.row.name} recorded. ${sample}`
      : `${first.row.name} covered ${coverage(first.row.player)} of the fight. ${first.timing?.detail ?? ''}`.trim(),
    issues.length > 1 ? `Plus ${issues.length - 1} more to check.` : '',
  ].join(' ').trim();
  return { end, missing, partial, full, other, issues, combat, potionNote, summary,
    effects: c.damage.filter(d => d.kind === 'consumable') };
}
