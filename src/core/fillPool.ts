import { type Absence, awayOn } from './absence';
import { elsewhere } from './clash';
import type { RaidOf } from './event';
import type { RaidNight } from './raid';
import { type Roster, eventKey, usuallyFree } from './signup';
import type { PollState } from './types';

// Only the officer's suggestions use this pool. Expanding it must never add nonmembers to the team's
// unanswered count or Discord reminders. An overlapping signup blocks the main and all their alts.
export function fillPool(
  state: Pick<PollState, 'people' | 'teams' | 'events' | 'raid' | 'signups'> &
    { poll: Pick<PollState['poll'], 'tz' | 'mode' | 'title' | 'slot'> },
  of: RaidOf,
  night: RaidNight,
  r: Roster,
  absences: Record<string, readonly Absence[]>,
): Roster {
  const blocked = elsewhere(state, of.owner, night);
  const available = (id: string) => !blocked.has(id) && !awayOn(absences[id], night.night);
  const unanswered = r.unanswered.filter(({ id }) => available(id));
  if (of.seats && !of.seats.closed) {
    const members = new Set(of.seats.members);
    const answers = state.signups[eventKey(of.owner, night.night)]?.people;
    for (const p of state.people) {
      if (members.has(p.id) || answers?.[p.id] || !available(p.id)) continue;
      unanswered.push({ id: p.id, usually: usuallyFree(p, of.raid, state.poll.slot, state.poll.mode) });
    }
  }
  return { ...r, unanswered, standby: r.standby.filter((id) => !blocked.has(id)), tentative: r.tentative.filter((id) => !blocked.has(id)) };
}
