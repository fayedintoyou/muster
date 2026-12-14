import type { Absence } from './absence';
import { type RaidOf, nightsOf } from './event';
import { eventKey } from './signup';
import { parseDate, zonedInstant } from './time';
import type { EventSignups } from './signup';
import type { PollSettings } from './types';

// Which raid nights a dated absence reaches: the ones where the person would otherwise count, so an
// officer sees "who's missing from what" and not just a list of dates.

export interface AwayNight {
  raid: RaidOf;
  /** 'YYYY-MM-DD' in the poll's zone. */
  night: string;
}

/** A weekly raid's nights over the longest absence (60 days), with room to spare. */
const NIGHTS = 10;

/**
 * The nights of `raids` inside `absence` that it takes `personId` out of, soonest first: called-off nights
 * are left out, and so are nights of a team-only raid they aren't on and nights they've answered for,
 * since an answer wins over an absence. The absence may start any time ahead.
 */
export function awayNights(
  poll: Pick<PollSettings, 'tz'>,
  raids: readonly RaidOf[],
  signups: Record<string, EventSignups>,
  personId: string,
  absence: Pick<Absence, 'from' | 'to'>,
  now = Date.now(),
): AwayNight[] {
  const first = parseDate(absence.from);
  if (!first) return [];
  // Nights already over don't count: from the first night away, or from now for one under way.
  const since = Math.max(zonedInstant(first, 0, poll.tz), now);
  const out: AwayNight[] = [];
  for (const raid of raids) {
    if (raid.seats && !raid.seats.members.includes(personId)) continue;
    for (const n of nightsOf(poll, raid, since, NIGHTS)) {
      if (n.off || n.night < absence.from || n.night > absence.to) continue;
      if (signups[eventKey(raid.owner, n.night)]?.people[personId]) continue;
      out.push({ raid, night: n.night });
    }
  }
  return out.sort((a, b) => (a.night < b.night ? -1 : a.night > b.night ? 1 : a.raid.name.localeCompare(b.raid.name)));
}
