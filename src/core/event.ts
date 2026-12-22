import * as Result from 'effect/Result';
import type { Mode, PollSettings } from './types';
import type { Raid, RaidNight } from './raid';
import { raidNights } from './raid';
import { type Team, teamMembers } from './team';
import { POLL_RAID, type Seats } from './signup';
import { DAY_MINUTES, MINUTE, type YMD, addDays, compareDates, dateKey, localTime, parseDate, today, weekdayOf, zonedInstant } from './time';
import { LIMITS, type Validation, cleanLine, validateRaidSize } from './validate';

// Scheduled events, such as a pug night, an attunement run, or a weekly recurring raid: one night or every
// week, with its own name, size and sign-ups. An event can be for one or more teams, who are seated first
// (and, when team only, alone), or open to the whole guild.
//
// Every raid that has nights to sign up for, whether the poll's own, a team's or an event, is a `RaidOf`,
// so sign-ups, rosters and Discord posts treat them all the same way.

export interface OneOff {
  /** Six characters, like a team's: it's the event's owner in sign-ups and on its Discord buttons. */
  id: string;
  name: string;
  /** When it starts (for weekly events, its anchor date & time of day). */
  at: number;
  minutes: number;
  size: number;
  makeup: Record<string, number>;
  /** Primary team it's for (kept in sync with `teams[0]`), or null for the guild. */
  team: string | null;
  /** Optional list of teams when an event is scoped to one or more teams (e.g. joint 20-man). */
  teams?: string[];
  /**
   * Who can sign up, for an event with teams: true is only their members, false is anyone once they're
   * seated. Left out, the teams' own team-only setting decides, as it did before events had their own.
   */
  closed?: boolean;
  /** When 'weekly', repeats every week on `at`'s weekday & time of day in the poll's zone. */
  repeat?: 'weekly';
  /** Nights called off for a weekly recurring event ('YYYY-MM-DD' in the poll's zone). */
  skips?: string[];
  note: string;
  /** Called off: kept so its post and sign-ups can say so. */
  off: boolean;
  /** Goes up with every change, so calendars know to update. */
  version: number;
}

export const EVENT_LIMITS = { name: 40, note: 200, events: 30 } as const;

/** How far ahead an event can be. */
const AHEAD = 366 * DAY_MINUTES * MINUTE;

const fail = Result.fail;

export function eventTeamIds(o: Pick<OneOff, 'team' | 'teams'>): string[] {
  if (o.teams && o.teams.length > 0) return o.teams;
  return o.team ? [o.team] : [];
}

export function validateEvent(
  input: unknown,
  teamIds: ReadonlySet<string>,
  now = Date.now(),
  /** When it starts now, for a change: an event under way can still get a new note or be called off. */
  was?: number,
): Validation<Pick<OneOff, 'name' | 'at' | 'minutes' | 'size' | 'makeup' | 'team' | 'teams' | 'closed' | 'repeat' | 'skips' | 'note' | 'off'>> {
  return Result.gen(function* () {
    if (!input || typeof input !== 'object') return yield* Result.fail('Missing the event’s details.');
    const raw = input as Record<string, unknown>;
    const name = cleanLine(raw.name, EVENT_LIMITS.name);
    if (!name) return yield* Result.fail('Give the event a name.');
    const repeat = raw.repeat === 'weekly' ? 'weekly' : undefined;
    if (raw.repeat !== undefined && raw.repeat !== null && raw.repeat !== '' && raw.repeat !== 'once' && raw.repeat !== 'weekly') {
      return yield* Result.fail('Repeat must be once or weekly.');
    }
    const at = Number(raw.at);
    if (!Number.isInteger(at) || at % MINUTE !== 0) return yield* Result.fail('Pick when it starts.');
    if (at !== was && !repeat && at < now - 60 * MINUTE) return yield* Result.fail('That time has already passed.');
    if (at > now + AHEAD) return yield* Result.fail('Events can be up to a year ahead.');
    const minutes = Number(raw.minutes);
    if (!Number.isInteger(minutes) || minutes % 15 !== 0 || minutes < LIMITS.minLength || minutes > LIMITS.maxLength) {
      return yield* Result.fail('An event runs between 15 minutes and 12 hours.');
    }
    const size = yield* validateRaidSize(raw.size, raw.makeup);
    let teams: string[] = [];
    if (Array.isArray(raw.teams)) {
      for (const id of raw.teams) {
        if (typeof id !== 'string' || !teamIds.has(id)) return yield* Result.fail('That team doesn’t exist any more.');
        if (!teams.includes(id)) teams.push(id);
      }
    } else {
      const single = raw.team === null || raw.team === undefined || raw.team === '' ? null : String(raw.team);
      if (single !== null && !teamIds.has(single)) return yield* Result.fail('That team doesn’t exist any more.');
      if (single) teams = [single];
    }
    const rawSkips = raw.skips === undefined ? [] : raw.skips;
    if (!Array.isArray(rawSkips) || rawSkips.length > 60 || !rawSkips.every((d) => typeof d === 'string' && parseDate(d))) {
      return yield* Result.fail('Unknown night to call off.');
    }
    const skips = repeat === 'weekly' && rawSkips.length > 0 ? [...new Set(rawSkips as string[])].sort() : undefined;
    const out: Pick<OneOff, 'name' | 'at' | 'minutes' | 'size' | 'makeup' | 'team' | 'teams' | 'closed' | 'repeat' | 'skips' | 'note' | 'off'> = {
      name,
      at,
      minutes,
      ...size,
      team: teams[0] ?? null,
      note: cleanLine(raw.note, EVENT_LIMITS.note),
      off: raw.off === true,
    };
    if (teams.length > 1) out.teams = teams;
    if (teams.length > 0 && typeof raw.closed === 'boolean') out.closed = raw.closed;
    if (repeat) out.repeat = repeat;
    if (skips) out.skips = skips;
    return out;
  });
}

/** A raid with nights to sign up for: the poll's own, a team's, or an event (one-off or weekly). */
export interface RaidOf {
  /** 'raid', a team's id or an event's id: the first half of its event keys. */
  owner: string;
  kind: 'raid' | 'team' | 'event';
  /** The poll's title, the team's name or the event's. */
  name: string;
  /** For an event, its night(s) as a raid in the poll's zone. */
  raid: Raid;
  mode: Mode;
  /** Who's seated first and how many: a team's, or an event's. Null for the poll's own raid. */
  seats: (Seats & { id: string; name: string }) | null;
  team: Team | null;
  /** All teams linked to this event (length >= 0). */
  teams?: Team[];
  event: OneOff | null;
}

/** The names of the teams a raid is for, as "A", "A or B", "A, B or C"; empty for the guild's. */
export function teamNamesOf(r: Pick<RaidOf, 'team' | 'teams'>, last: string): string {
  const names = (r.teams && r.teams.length > 0 ? r.teams : r.team ? [r.team] : []).map((t) => t.name);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} ${last} ${names[names.length - 1]}` : (names[0] ?? '');
}

/** An event's schedule as a Raid in the poll's zone (weekly weekday slot when recurring, dated slot otherwise). */
export function eventRaid(o: OneOff, tz: string): Raid {
  const t = localTime(o.at, tz);
  if (o.repeat === 'weekly') {
    return { start: `w${weekdayOf(t)}/${t.minutes}`, minutes: o.minutes, skips: o.skips ?? [], version: o.version, from: o.at };
  }
  const night = dateKey(t);
  return { start: `${night}/${t.minutes}`, minutes: o.minutes, skips: o.off ? [night] : [], version: o.version };
}

/** Each member's spec on an event's teams: what the first of them that has the person chose, if anything. */
function teamSpecs(linked: Team[], teams: Team[]): Record<string, string> {
  const chosen = new Map<string, string | undefined>();
  for (const t of linked) {
    for (const id of teamMembers(t, teams)) if (!chosen.has(id)) chosen.set(id, t.specByMember?.[id]);
  }
  return Object.fromEntries([...chosen].filter((entry): entry is [string, string] => Boolean(entry[1])));
}

/** Every raid with nights: the poll's own, then each team's, then the events, soonest first. */
export function raidsOf(
  state: { poll: Pick<PollSettings, 'title' | 'mode' | 'tz'>; raid: Raid | null; teams: Team[]; events: OneOff[] },
  personIds: string[],
): RaidOf[] {
  const out: RaidOf[] = [];
  const { poll } = state;
  if (state.raid) out.push({ owner: POLL_RAID, kind: 'raid', name: poll.title, raid: state.raid, mode: poll.mode, seats: null, team: null, event: null });
  for (const t of state.teams) {
    if (!t.raid) continue;
    const seats = { ...t, members: teamMembers(t, state.teams), specs: t.specByMember ?? {} };
    out.push({ owner: t.id, kind: 'team', name: t.name, raid: t.raid, mode: poll.mode, seats, team: t, teams: [t], event: null });
  }
  for (const o of [...state.events].sort((a, b) => a.at - b.at)) {
    const linked = eventTeamIds(o)
      .map((id) => state.teams.find((t) => t.id === id))
      .filter((t): t is Team => Boolean(t));
    const team = linked[0] ?? null;
    const members = linked.length > 0 ? [...new Set(linked.flatMap((t) => teamMembers(t, state.teams)))] : personIds;
    const closed = linked.length > 0 && (o.closed ?? linked.every((t) => t.closed));
    const specs = linked.length > 0 ? teamSpecs(linked, state.teams) : undefined;
    out.push({
      owner: o.id,
      kind: 'event',
      name: o.name,
      raid: eventRaid(o, poll.tz),
      mode: o.repeat === 'weekly' ? 'weekly' : 'dates',
      // The guild's own event seats everyone alike, first come; team events seat those team(s) first.
      seats: { id: o.id, name: o.name, members, size: o.size, makeup: o.makeup, closed, ...(specs && { specs }) },
      team,
      teams: linked,
      event: o,
    });
  }
  return out;
}

/** A raid's coming nights, from any still under way, called-off ones included. */
export function nightsOf(poll: Pick<PollSettings, 'tz'>, r: Pick<RaidOf, 'raid' | 'mode'>, now = Date.now(), count = 4): RaidNight[] {
  return raidNights({ mode: r.mode, tz: poll.tz }, r.raid, now, count);
}

/** Events whose night ended more than a couple of days ago are dropped when the list is next saved; weekly events stay. */
export function currentEvents(events: OneOff[], now = Date.now()): OneOff[] {
  return events.filter((o) => o.repeat === 'weekly' || o.at + o.minutes * MINUTE > now - 2 * DAY_MINUTES * MINUTE);
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
/** Which of `names` a word is, written out or cut short to at least three letters ("sat", "thurs", "sept"). */
const nameIn = (names: string[], word: string) => (word.length >= 3 ? names.findIndex((n) => n.startsWith(word)) : -1);

const ZONE_ABBR: Record<string, string> = {
  et: 'America/New_York',
  est: 'America/New_York',
  edt: 'America/New_York',
  ct: 'America/Chicago',
  cst: 'America/Chicago',
  cdt: 'America/Chicago',
  mt: 'America/Denver',
  mst: 'America/Denver',
  mdt: 'America/Denver',
  pt: 'America/Los_Angeles',
  pst: 'America/Los_Angeles',
  pdt: 'America/Los_Angeles',
  utc: 'UTC',
  gmt: 'UTC',
};

/**
 * A day as people type it in Discord ("sat", "tomorrow", "Dec 12", "12/12", "2026-12-12"), counted in `zone`.
 * A month and day with no year is the next one: this year's, or next year's once it's passed, except that
 * one no more than `grace` days gone stays this year (an absence that began yesterday is still this year's).
 * `weekday` says a weekday name was used, which a caller with a time of day may roll to next week.
 */
export function parseDay(text: string, zone: string, now = Date.now(), grace = 0): Validation<{ date: YMD; weekday: boolean }> {
  const d = text.trim().toLowerCase().replace(/[,.]/g, ' ').replace(/\s+/g, ' ');
  const t0 = today(zone, now);
  const cutoff = addDays(t0, -grace);
  const ahead = (m: number, day: number, y?: number): YMD | null => {
    const year = y ?? t0.y;
    const date = parseDate(`${year}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
    if (!date || y !== undefined || compareDates(date, cutoff) >= 0) return date;
    return parseDate(`${year + 1}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
  };
  let date: YMD | null = null;
  let weekday = false;
  let m: RegExpMatchArray | null;
  if (d === 'today' || d === 'tonight') date = t0;
  else if (d === 'tomorrow') date = addDays(t0, 1);
  else if (nameIn(WEEKDAYS, d) >= 0) {
    weekday = true;
    date = addDays(t0, (nameIn(WEEKDAYS, d) - weekdayOf(t0) + 7) % 7);
  } else if ((m = d.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) date = ahead(Number(m[2]), Number(m[3]), Number(m[1]));
  else if ((m = d.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/))) {
    const y = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : undefined;
    date = ahead(Number(m[1]), Number(m[2]), y);
  } else if ((m = d.match(/^([a-z]+) (\d{1,2})(?:st|nd|rd|th)?(?: (\d{4}))?$/)) && nameIn(MONTHS, m[1]) >= 0) {
    date = ahead(nameIn(MONTHS, m[1]) + 1, Number(m[2]), m[3] ? Number(m[3]) : undefined);
  } else if ((m = d.match(/^(\d{1,2})(?:st|nd|rd|th)? ([a-z]+)(?: (\d{4}))?$/)) && nameIn(MONTHS, m[2]) >= 0) {
    date = ahead(nameIn(MONTHS, m[2]) + 1, Number(m[1]), m[3] ? Number(m[3]) : undefined);
  }
  if (!date) return fail(`muster can’t read “${text.trim()}” as a date. Try “sat”, “Dec 12” or “2026-12-12”.`);
  return Result.succeed({ date, weekday });
}

/**
 * A date and a time as people type them in Discord ("sat", "tomorrow", "Dec 12", "12/12", "2026-12-12";
 * "8pm", "8:30 pm", "20:00", or with a zone like "9pm ET"), defaulting to `zone` (server time).
 */
export function parseWhen(dateText: string, timeText: string, zone: string, now = Date.now()): Validation<number> {
  return Result.gen(function* () {
    const rawTime = timeText.trim().toLowerCase();
    const tm = rawTime.match(/^(\d{1,2})(?::?(\d{2}))?\s*(am|pm|a|p)?(?:\s*(et|est|edt|ct|cst|cdt|mt|mst|mdt|pt|pst|pdt|utc|gmt|st|server))?$/);
    if (!tm) return yield* Result.fail(`muster can’t read “${timeText.trim()}” as a time. Try “8pm”, “20:00” or “9pm ET”.`);
    const useZone = tm[4] && tm[4] !== 'st' && tm[4] !== 'server' ? ZONE_ABBR[tm[4]] : zone;
    let hour = Number(tm[1]);
    const minute = Number(tm[2] ?? 0);
    const half = tm[3]?.[0];
    if (minute > 59 || (half ? hour < 1 || hour > 12 : hour > 23)) return yield* Result.fail(`“${timeText.trim()}” isn’t a time of day.`);
    if (half === 'p' && hour < 12) hour += 12;
    if (half === 'a' && hour === 12) hour = 0;

    const day = yield* parseDay(dateText, useZone, now);
    let { date } = day;
    const { weekday } = day;

    // "sat 2pm" said on a Saturday afternoon means next Saturday.
    if (weekday && zonedInstant(date, hour * 60 + minute, useZone) < now) date = addDays(date, 7);
    const at = zonedInstant(date, hour * 60 + minute, useZone);
    if (localTime(at, useZone).minutes !== hour * 60 + minute) return yield* Result.fail(`${timeText.trim()} doesn’t happen that night: the clocks go forward.`);
    return at;
  });
}
