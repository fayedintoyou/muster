import { type Absence, awayOn } from './absence';
import { type RaidOf, nightsOf, raidsOf } from './event';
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
  const blocked = new Set<string>();
  for (const other of raidsOf(state, state.people.map((p) => p.id))) {
    if (other.owner === of.owner || other.event?.off) continue;
    const overlap = nightsOf(state.poll, other, night.start, 1)[0];
    if (!overlap || overlap.off || overlap.start >= night.end || overlap.end <= night.start) continue;
    const answers = state.signups[eventKey(other.owner, overlap.night)]?.people ?? {};
    for (const [id, answer] of Object.entries(answers)) {
      if (answer.status === 'in' || answer.status === 'late') blocked.add(id);
    }
  }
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
