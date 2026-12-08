import type { Person, Poll, PollSettings, PollState } from './types';
import type { Team } from './team';
import { type RaidOf, eventTeamIds, nightsOf, raidsOf } from './event';
import { slotKey, slotKeys } from './slots';
import { MINUTE, addDays, dateKey, localTime } from './time';

// Who can make a team's raids: what each person's marked hours say about the team's scheduled nights. It
// works from instants, so a raid that crosses midnight, or an event that starts off the slot grid, reads
// the right columns of the chart. Being free here isn't signing up: see signup.ts.

/** A team's scheduled raids: its locked-in raid, and each event for it that is weekly or still to come. */
export function teamSchedule(
  state: Pick<PollState, 'poll' | 'raid' | 'teams' | 'events' | 'people'>,
  team: Pick<Team, 'id'>,
  now = Date.now(),
): RaidOf[] {
  return raidsOf(state, state.people.map((p) => p.id)).filter((r) => {
    if (r.kind === 'team') return r.owner === team.id;
    if (!r.event) return false;
    if (!eventTeamIds(r.event).includes(team.id) || r.event.off) return false;
    return r.mode === 'weekly' || r.event.at + r.event.minutes * MINUTE >= now;
  });
}

/**
 * The chart's slot keys covering `minutes` from `start`, or null when any of it falls outside the chart.
 * A window that runs past midnight keeps its small hours under the night before's column ('w2/1470'),
 * so each moment is looked for under its own day and under the previous one.
 */
export function windowKeys(
  poll: Pick<PollSettings, 'mode' | 'days' | 'start' | 'end' | 'slot' | 'tz'>,
  start: number,
  minutes: number,
): string[] | null {
  const chart = new Set(slotKeys(poll));
  const keys = new Set<string>();
  const end = start + minutes * MINUTE;
  // From the start of the slot the window opens in, so a start off the grid counts the slot it's inside.
  const first = start - (localTime(start, poll.tz).minutes % poll.slot) * MINUTE;
  for (let at = first; at < end; at += poll.slot * MINUTE) {
    const local = localTime(at, poll.tz);
    const minute = local.minutes - (local.minutes % poll.slot);
    const day = (back: number) =>
      poll.mode === 'weekly' ? `w${(local.weekday + 7 - back) % 7}` : dateKey(addDays(local, -back));
    const key = [slotKey(day(0), minute), slotKey(day(1), minute + 1440)].find((k) => chart.has(k));
    if (!key) return null;
    keys.add(key);
  }
  return [...keys];
}

/** One raid's next night against one person's hours. 'off chart': the chart doesn't ask about that time. */
export type NightFit = 'free' | 'if needed' | 'busy' | 'off chart';

export interface RaidFit {
  /** The raid's owner and name, as in RaidOf. */
  owner: string;
  name: string;
  /** When its next night that's on starts and ends. */
  start: number;
  end: number;
  fit: NightFit;
}

/** Best first. 'unknown': every night is off the chart. 'no hours': they haven't marked any, so nothing is known. */
export const FIT_ORDER = ['all free', 'all possible', 'some', 'unknown', 'none', 'no hours'] as const;
export type FitRank = (typeof FIT_ORDER)[number];

export interface ScheduleFit {
  nights: RaidFit[];
  rank: FitRank;
}

/** How a person's marked hours fit the next night of each raid. Raids with no night coming are left out. */
export function scheduleFit(
  person: Pick<Person, 'marks'>,
  raids: RaidOf[],
  poll: Pick<Poll, 'mode' | 'days' | 'start' | 'end' | 'slot' | 'tz'>,
  now = Date.now(),
): ScheduleFit {
  const nights: RaidFit[] = [];
  for (const r of raids) {
    const next = nightsOf(poll, r, now, 12).find((n) => !n.off);
    if (!next) continue;
    const keys = windowKeys(poll, next.start, r.raid.minutes);
    const fit: NightFit = !keys
      ? 'off chart'
      : !keys.every((k) => person.marks[k])
        ? 'busy'
        : keys.every((k) => person.marks[k] === 2)
          ? 'free'
          : 'if needed';
    nights.push({ owner: r.owner, name: r.name, start: next.start, end: next.end, fit });
  }
  nights.sort((a, b) => a.start - b.start);

  if (Object.keys(person.marks).length === 0) return { nights, rank: 'no hours' };
  // Off-chart nights are the same unknown for everyone, so they don't rank anyone.
  const known = nights.filter((n) => n.fit !== 'off chart');
  const rank: FitRank =
    known.length === 0
      ? 'unknown'
      : known.every((n) => n.fit === 'free')
        ? 'all free'
        : known.every((n) => n.fit !== 'busy')
          ? 'all possible'
          : known.some((n) => n.fit !== 'busy')
            ? 'some'
            : 'none';
  return { nights, rank };
}
