import type { Poll } from '../src/core/types';
import type { Raid, RaidNight } from '../src/core/raid';
import type { Team } from '../src/core/team';
import { type OneOff, type RaidOf, nightsOf, raidsOf } from '../src/core/event';
import { formatDate, formatMinute, formatRange, formatTime, plural, weekdayName, zoneName } from '../src/core/format';
import { DAY_MINUTES, localTime, parseDate, weekdayOf, windowLength, zonedInstant } from '../src/core/time';
import { columnDates } from '../src/core/grid';

export interface PollPreview {
  poll: Poll;
  /** Number of people who marked availability hours. */
  count: number;
  /** Total people on the roster (defaults to count). */
  people?: number;
  raid?: Raid | null;
  teams?: Team[];
  events?: OneOff[];
}

export interface PreviewFocus {
  raid?: string | null;
  night?: string | null;
}

/** The words a link preview shows: tailored to a deep-linked raid, an active guild hub, or an availability chart. */
export function describePoll(
  input: PollPreview | Poll,
  countOrNow?: number,
  nowOrFocus?: number | PreviewFocus,
): { title: string; description: string } {
  let summary: PollPreview;
  let now: number;
  let focus: PreviewFocus | undefined;
  if ('poll' in input) {
    summary = input;
    now = typeof countOrNow === 'number' ? countOrNow : Date.now();
    focus = typeof nowOrFocus === 'object' ? nowOrFocus : undefined;
  } else {
    summary = { poll: input, count: countOrNow ?? 0 };
    now = typeof nowOrFocus === 'number' ? nowOrFocus : Date.now();
  }

  const { poll } = summary;
  const total = summary.people ?? summary.count;
  const teams = summary.teams ?? [];
  const events = summary.events ?? [];
  const raid = summary.raid ?? null;
  const raids = raidsOf({ poll, raid, teams, events }, []);
  const displayZone = poll.realm || poll.tz;

  // Deep link to a specific raid night (e.g. from Discord card or copied raid URL).
  if (focus?.raid) {
    const target = raids.find((r) => r.owner === focus.raid);
    if (target) {
      const nights = nightsOf(poll, target, now, 12);
      const night = (focus.night ? nights.find((n) => n.night === focus.night) : null) ?? nights.find((n) => !n.off) ?? nights[0];
      const title = target.name === poll.title ? poll.title : `${target.name} · ${poll.title}`;
      if (night) {
        const t = localTime(night.start, displayZone);
        const day = `${weekdayName(weekdayOf(t))} ${formatDate(t)}`;
        if (night.off) {
          return { title, description: `Called off · ${day}. View updates and other raids on muster.` };
        }
        const time = `${formatRange(night.start, night.end, displayZone, true)} ${zoneName(displayZone, night.start, 'short')}`;
        const size = target.seats?.size || poll.size || 0;
        const bits = [day, time];
        if (size > 0) bits.push(`${size}-man`);
        return {
          title,
          description: `${bits.join(' · ')}. Sign up with your role or spec, add a note, and check the lineup.`,
        };
      }
      return { title, description: `Sign up with your role or spec, add a note, and check the lineup.` };
    }
  }

  // Guild hub with teams, scheduled events, or a locked-in raid.
  if (teams.length > 0 || events.length > 0 || raid !== null) {
    const bits: string[] = [];
    if (total > 0) bits.push(plural(total, 'person', 'people'));
    if (teams.length > 0) bits.push(plural(teams.length, 'team', 'teams'));
    const upcoming = raids
      .map((r) => ({ r, night: nightsOf(poll, r, now, 12).find((n) => !n.off) ?? null }))
      .filter((x): x is { r: RaidOf; night: RaidNight } => x.night !== null)
      .sort((a, b) => a.night.start - b.night.start);
    if (upcoming.length > 0) {
      const first = upcoming[0];
      const t = localTime(first.night.start, displayZone);
      const when = `${weekdayName(weekdayOf(t))} ${formatDate(t)}, ${formatTime(first.night.start, displayZone, true)} ${zoneName(displayZone, first.night.start, 'short')}`;
      const extra = upcoming.length > 1 ? ` + ${upcoming.length - 1} more` : '';
      bits.push(`Next raid: ${first.r.name} (${when})${extra}`);
    }
    const lead = bits.length > 0 ? `${bits.join(' · ')}. ` : '';
    return {
      title: poll.title,
      description: `${lead}Sign up for raids, check team rosters, and update your availability.`,
    };
  }

  // Fresh availability workspace with no teams or raids scheduled yet.
  const allDay = windowLength(poll.start, poll.end) === DAY_MINUTES;
  const firstDate = columnDates(poll, now)[0];
  const zone = zoneName(poll.tz, zonedInstant(firstDate, poll.start, poll.tz), 'short');
  const window = allDay ? 'all 24 hours' : `${formatMinute(poll.start, true)}–${formatMinute(poll.end, true)} ${zone}`;
  let when: string;
  if (poll.mode === 'weekly') {
    when =
      poll.days.length === 7
        ? 'Every day'
        : `Weekly · ${poll.days.map((d) => weekdayName(Number(d.slice(1)))).join(', ')}`;
  } else {
    const dates = poll.days.map((d) => parseDate(d)!);
    const label = (i: number) => `${weekdayName(weekdayOf(dates[i]))} ${formatDate(dates[i])}`;
    when =
      dates.length <= 3
        ? dates.map((_, i) => label(i)).join(', ')
        : `${label(0)} – ${label(dates.length - 1)} (${dates.length} dates)`;
  }
  const answered = total === 0 ? 'No one on the roster yet' : plural(total, 'person', 'people');
  return {
    title: poll.title,
    description: `${when} · ${window} · ${answered}. Mark your availability, build raid teams, and sign up for raids.`,
  };
}
