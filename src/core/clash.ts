import { type Absence } from './absence';
import { type RaidOf, nightsOf, raidsOf } from './event';
import type { RaidNight } from './raid';
import { type Roster, eventKey, maySignUp, roster } from './signup';
import type { PollState } from './types';

// Someone can't be in two places: in or late on one raid night, they are not "yet to answer" on another that
// runs over it. This is the one place that says which nights overlap and who is taken, so the Discord
// card, the page, the nudges and the officer's suggestions all read the same rule.

/** What finding a night's clashes needs from the poll. */
export type ClashState = Pick<PollState, 'people' | 'teams' | 'events' | 'raid' | 'signups'> & { poll: Pick<PollState['poll'], 'tz' | 'mode' | 'title'> };

/**
 * The other raids' nights that overlap this one in time: not the raid's own, not an event called off, and
 * not a night called off or skipped. Two nights on the same date that don't overlap are not here.
 */
export function overlappingNights(
  raids: readonly RaidOf[],
  poll: Pick<PollState['poll'], 'tz'>,
  owner: string,
  night: Pick<RaidNight, 'start' | 'end'>,
): { owner: string; night: string }[] {
  const out: { owner: string; night: string }[] = [];
  for (const other of raids) {
    if (other.owner === owner || other.event?.off) continue;
    const overlap = nightsOf(poll, other, night.start, 1)[0];
    if (!overlap || overlap.off || overlap.start >= night.end || overlap.end <= night.start) continue;
    out.push({ owner: other.owner, night: overlap.night });
  }
  return out;
}

/**
 * Who is in or late on another raid night that overlaps this one. A person, with all their alts, is one
 * person. Whether they've answered for this night is not asked here: an answer for the night wins in `roster`.
 */
export function elsewhere(state: ClashState, owner: string, night: Pick<RaidNight, 'start' | 'end'>): Set<string> {
  const taken = new Set<string>();
  const raids = raidsOf(state, state.people.map((p) => p.id));
  for (const other of overlappingNights(raids, state.poll, owner, night)) {
    const event = state.signups[eventKey(other.owner, other.night)];
    if (!event) continue;
    const seats = raids.find(r => r.owner === other.owner)!.seats;
    for (const [id, answer] of Object.entries(event.people)) {
      if (maySignUp(seats, event, id) && (answer.status === 'in' || answer.status === 'late')) taken.add(id);
    }
  }
  return taken;
}

/**
 * The other raid nights over this one that this person is in or late on, soonest first: the same rule as
 * `elsewhere`, naming the nights. Read after a sign-up is saved, to tell them privately about both.
 */
export function clashesFor(
  state: ClashState,
  owner: string,
  night: Pick<RaidNight, 'start' | 'end'>,
  personId: string,
): { owner: string; night: string; name: string; start: number; end: number }[] {
  const raids = raidsOf(state, state.people.map((p) => p.id));
  return overlappingNights(raids, state.poll, owner, night)
    .flatMap((other) => {
      const raid = raids.find((r) => r.owner === other.owner)!;
      const event = state.signups[eventKey(other.owner, other.night)];
      const status = event?.people[personId]?.status;
      if ((status !== 'in' && status !== 'late') || !maySignUp(raid.seats, event, personId)) return [];
      const { start, end } = nightsOf(state.poll, raid, night.start, 1)[0];
      return [{ ...other, name: raid.name, start, end }];
    })
    .sort((a, b) => a.start - b.start);
}

/**
 * One night's roster with everything that decides who still has to answer: dated absences, where known, and
 * clashing sign-ups. Anything that counts, shows or nudges the people yet to answer reads `unanswered` from
 * here, never from a bare `roster` call.
 */
export function rosterFor(
  state: ClashState & { poll: Pick<PollState['poll'], 'size' | 'makeup' | 'slot' | 'roles'> },
  of: Pick<RaidOf, 'owner' | 'raid' | 'seats'>,
  night: Pick<RaidNight, 'night' | 'start' | 'end'>,
  absences?: Record<string, readonly Absence[]>,
): Roster {
  return roster(state.people, state.signups[eventKey(of.owner, night.night)], of.raid, of.seats, state.poll, {
    night: night.night,
    of: absences,
    elsewhere: elsewhere(state, of.owner, night),
  });
}
