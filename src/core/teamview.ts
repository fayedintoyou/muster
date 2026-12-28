import type { Alt, Marks, Person, PollSettings, PollState } from './types';
import { ROLES, rolesFor } from './classes';
import { seatsFor } from './seating';
import { type Team, teamMembers, teamSpots } from './team';
import { type RaidOf, eventTeamIds, nightsOf, raidsOf } from './event';
import type { Raid, RaidNight } from './raid';
import { type Roster, eventKey, maySignUp, roster } from './signup';
import type { Absence } from './absence';
import { parseSlotKey } from './slots';
import { type LocalTime, addDays, dateKey, localTime, parseDate, tzOffset, weekdayOf } from './time';

// What a member compares when choosing a team, without opening a roster: when it raids in their own
// time, its regular make-up against what it wants, its next night and that night's needs, and whether
// their hours and roles fit. Everything here comes from what's already saved. Recruiting comes only from
// an officer's declaration (`Team.recruit`), never from a short roster or a Discord link.

/** A team can use a flex spec without changing the player's profile or another team's roster. */
export function onTeam(p: Person, spec?: string): Person {
  if (!spec || p.specs[0] === spec || !p.specs.includes(spec)) return p;
  return { ...p, specs: [spec, ...p.specs.filter((s) => s !== spec)] };
}

/** Primary role, so a roster splits into Tanks / Healers / DPS without counting a flex player twice. */
export function primaryRole(p: Pick<Person, 'cls' | 'specs' | 'roles'>): string {
  if (p.cls && p.specs.length > 0) {
    const first = rolesFor(p.cls, [p.specs[0]]);
    if (first[0]) return first[0];
  }
  for (const r of ROLES) if (p.roles.includes(r)) return r;
  if (p.cls) return rolesFor(p.cls, p.specs)[0] ?? 'dps';
  return 'other';
}

/**
 * Their specs with one that plays `role` moved to the front, which makes it their main and `role` the one
 * they're counted under. Null when no spec of theirs leads there (a balance druid has none that heals).
 */
export function specsLeading(p: Pick<Person, 'cls' | 'specs'>, role: string): string[] | null {
  if (!p.cls) return null;
  const lead = p.specs.find((s) => rolesFor(p.cls, [s])[0] === role);
  return lead === undefined ? null : [lead, ...p.specs.filter((s) => s !== lead)];
}

/** Roles someone can flex into besides their primary one. */
export function flexRoles(p: Pick<Person, 'cls' | 'specs' | 'roles'>, primary: string): string[] {
  const all = p.cls && p.specs.length > 0 ? rolesFor(p.cls, p.specs) : p.roles;
  return ROLES.filter((r) => r !== primary && all.includes(r));
}

export interface RegularComposition {
  /** Everyone on the team, sub-groups included, each once. */
  members: Person[];
  /** Each member counted once, under their primary role ('other' for no role yet). */
  counts: Record<string, number>;
  /** Seats per role for a team of set size; null for a team of any size, which has no quotas. */
  want: Record<string, number> | null;
  /** Roles the regular roster has fewer of than it wants, and by how many. */
  short: Record<string, number>;
  /** Members who play another role too: counted once, under `role`. */
  flex: { id: string; role: string; also: string[] }[];
  /** Open spots per role, sub-groups included. Never counted in `counts` or `short`: a spot isn't a person. */
  open: Record<string, number>;
}

/** The team's regular make-up: who is on it, by primary role, against the seats its size wants. */
export function regularComposition(team: Team, teams: Team[], people: Person[]): RegularComposition {
  const byId = new Map(people.map((p) => [p.id, p]));
  const members = teamMembers(team, teams)
    .map((id) => byId.get(id))
    .filter((p): p is Person => Boolean(p))
    .map((p) => onTeam(p, team.specByMember?.[p.id]));
  const counts: Record<string, number> = Object.fromEntries(ROLES.map((r) => [r, 0]));
  const flex: RegularComposition['flex'] = [];
  for (const p of members) {
    const role = primaryRole(p);
    counts[role] = (counts[role] ?? 0) + 1;
    const also = flexRoles(p, role);
    if (also.length > 0) flex.push({ id: p.id, role, also });
  }
  const want = team.size ? seatsFor(team.size, team.makeup) : null;
  const short: Record<string, number> = {};
  if (want) for (const r of ROLES) if ((want[r] ?? 0) > (counts[r] ?? 0)) short[r] = want[r] - (counts[r] ?? 0);
  const open: Record<string, number> = Object.fromEntries(ROLES.map((r) => [r, 0]));
  for (const spot of teamSpots(team, teams)) open[spot.role] = (open[spot.role] ?? 0) + 1;
  return { members, counts, want, short, flex, open };
}

export interface TeamRun {
  run: RaidOf;
  /** Every week, rather than one date. */
  recurring: boolean;
  /** Its next night that's on, skipping called-off ones; null when none of the coming ones are on. */
  next: RaidNight | null;
}

/**
 * The team's own raid and the events it's linked to, in the guild's order (the team's raid, then events
 * soonest first). Called-off events, and one-off nights already over, are left out.
 */
export function teamRuns(
  state: Pick<PollState, 'poll' | 'raid' | 'teams' | 'events' | 'people'>,
  team: Pick<Team, 'id'>,
  now = Date.now(),
): TeamRun[] {
  return raidsOf(state, state.people.map((p) => p.id))
    .filter((r) =>
      r.kind === 'team' ? r.owner === team.id : r.kind === 'event' && !!r.event && !r.event.off && eventTeamIds(r.event).includes(team.id),
    )
    .map((run) => {
      const recurring = run.mode === 'weekly';
      const next = nightsOf(state.poll, run, now, recurring ? 8 : 1).find((n) => !n.off) ?? null;
      return { run, recurring, next };
    })
    .filter((r) => r.recurring || r.next !== null);
}

export interface RunTimes {
  /** Start and end on the viewer's clock. */
  local: LocalTime;
  localEnd: LocalTime;
  /** On the game server's clock, or null when it reads the same as the viewer's (or there's no server time). */
  server: LocalTime | null;
  serverEnd: LocalTime | null;
  /** The server's night is another weekday than the viewer's, so its day is worth saying. */
  serverOtherDay: boolean;
}

/** One night on the viewer's clock first, and on the server's when that reads differently. */
export function runTimes(night: Pick<RaidNight, 'start' | 'end'>, viewer: string, realm: string): RunTimes {
  const local = localTime(night.start, viewer);
  const localEnd = localTime(night.end, viewer);
  const same = !realm || tzOffset(night.start, realm) === tzOffset(night.start, viewer);
  const server = same ? null : localTime(night.start, realm);
  return {
    local,
    localEnd,
    server,
    serverEnd: same ? null : localTime(night.end, realm),
    serverOtherDay: !!server && server.weekday !== local.weekday,
  };
}

export type FitKind = 'free' | 'if needed' | 'partial' | 'busy' | 'unknown';

export interface HoursFit {
  /**
   * free: marked available for every minute of it. if needed: all of it marked, some only if needed.
   * partial: some of it. busy: none of it. unknown: no hours marked at all yet.
   */
  kind: FitKind;
  /** Minutes of the run marked available, and marked only if needed. */
  free: number;
  ifNeeded: number;
  total: number;
}

/**
 * How someone's marked hours meet every slot of a run. A weekly run is read against the weekday's marks,
 * and a dated one against its date's (or, in a weekly poll, its weekday's). A run past midnight finds its
 * late slots in either column, since a window that runs past midnight keys them to the evening before.
 */
export function hoursFit(
  marks: Marks,
  raid: Pick<Raid, 'start' | 'minutes'>,
  night: Pick<RaidNight, 'night'> | null,
  poll: Pick<PollSettings, 'slot' | 'start' | 'mode'>,
): HoursFit {
  const total = raid.minutes;
  const unknown: HoursFit = { kind: 'unknown', free: 0, ifNeeded: 0, total };
  if (Object.keys(marks).length === 0) return unknown;
  const parsed = parseSlotKey(raid.start);
  if (!parsed) return unknown;
  const weekdayKey = /^w[0-6]$/.test(parsed.day);
  let day: string | null;
  if (poll.mode === 'weekly') {
    const date = weekdayKey ? null : parseDate(parsed.day);
    day = weekdayKey ? parsed.day : date ? `w${weekdayOf(date)}` : null;
  } else {
    // A weekly event in a poll of dates: that night's date.
    day = weekdayKey ? (night?.night ?? null) : parsed.day;
  }
  if (!day) return unknown;
  const shift = (key: string, n: number): string | null => {
    if (/^w[0-6]$/.test(key)) return `w${(Number(key.slice(1)) + n + 7) % 7}`;
    const date = parseDate(key);
    return date ? dateKey(addDays(date, n)) : null;
  };
  const before = shift(day, -1);
  const after = shift(day, 1);
  const markAt = (m: number) =>
    marks[`${day}/${m}`] ?? (m >= 1440 ? marks[`${after}/${m - 1440}`] : marks[`${before}/${m + 1440}`]);
  const start = parsed.minute;
  const end = start + raid.minutes;
  const slot = poll.slot;
  let free = 0;
  let ifNeeded = 0;
  for (let s = poll.start + Math.floor((start - poll.start) / slot) * slot; s < end; s += slot) {
    const overlap = Math.min(s + slot, end) - Math.max(s, start);
    if (overlap <= 0) continue;
    const mark = markAt(s);
    if (mark === 2) free += overlap;
    else if (mark === 1) ifNeeded += overlap;
  }
  const kind: FitKind = free === total ? 'free' : free + ifNeeded === total ? 'if needed' : free + ifNeeded > 0 ? 'partial' : 'busy';
  return { kind, free, ifNeeded, total };
}

export interface RoleFit {
  /** Wanted roles their main plays. */
  main: string[];
  /** Their alts that play a wanted role the main doesn't, each named on its own. */
  alts: { alt: Alt; roles: string[] }[];
}

/** Which of `wanted` someone covers, on their main or, separately, on an alt. */
export function roleFit(me: Pick<Person, 'cls' | 'specs' | 'roles' | 'alts'>, wanted: string[]): RoleFit {
  const mainRoles = me.cls && me.specs.length > 0 ? rolesFor(me.cls, me.specs) : me.roles;
  const main = wanted.filter((r) => mainRoles.includes(r));
  const alts = me.alts
    .map((alt) => ({ alt, roles: wanted.filter((r) => alt.roles.includes(r) && !main.includes(r)) }))
    .filter((a) => a.roles.length > 0);
  return { main, alts };
}

export interface NextNight {
  run: RaidOf;
  night: RaidNight;
  roster: Roster;
  /** Seats it holds; 0 for any number. */
  size: number;
  /** Only the team(s) can sign up, and the viewer isn't on them. */
  teamOnly: boolean;
}

/** The soonest night that's on across the team's runs, with who's actually seated for it. */
export function nextNight(
  runs: TeamRun[],
  state: Pick<PollState, 'poll' | 'people' | 'signups'>,
  meId?: string,
  absences?: Record<string, readonly Absence[]>,
): NextNight | null {
  let soonest: TeamRun | null = null;
  for (const r of runs) if (r.next && (!soonest?.next || r.next.start < soonest.next.start)) soonest = r;
  if (!soonest?.next) return null;
  const { run, next: night } = soonest;
  const r = roster(
    state.people,
    state.signups[eventKey(run.owner, night.night)],
    run.raid,
    run.seats,
    state.poll,
    // Only its seating is read, so who is elsewhere is not asked.
    absences ? { night: night.night, of: absences, elsewhere: null } : null,
  );
  const closed = !!run.seats?.closed;
  return {
    run,
    night,
    roster: r,
    size: run.seats ? run.seats.size : state.poll.size,
    teamOnly: closed && !(meId && maySignUp(run.seats, state.signups[eventKey(run.owner, night.night)], meId)),
  };
}

/** Seats a night is still short, by role, as `needs` on Raids reads them. */
export function nightShort(roster: Roster): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [role, n] of Object.entries(roster.seating.want)) {
    const gap = n - (roster.seating.filled[role] ?? 0);
    if (gap > 0) out[role] = gap;
  }
  return out;
}

export interface TeamSummary {
  team: Team;
  composition: RegularComposition;
  /** Weekly runs, in order, each with the viewer's fit. */
  recurring: (TeamRun & { fit: HoursFit })[];
  /** Dated runs still to come. */
  oneOffs: (TeamRun & { fit: HoursFit })[];
  next: NextNight | null;
  /** The viewer is on the team (or one of its sub-groups). */
  member: boolean;
  /** Roles this team could use regularly: short on the regular roster, or declared wanted by an officer. */
  wanted: string[];
  /** Of `wanted`, what the viewer plays. Null when there's no viewer, or they're on the team. */
  roles: RoleFit | null;
}

export function teamSummary(
  state: PollState,
  team: Team,
  opts: { meId?: string; now?: number; absences?: Record<string, readonly Absence[]> } = {},
): TeamSummary {
  const now = opts.now ?? Date.now();
  const me = opts.meId ? state.people.find((p) => p.id === opts.meId) : undefined;
  const composition = regularComposition(team, state.teams, state.people);
  const runs = teamRuns(state, team, now);
  const withFit = (r: TeamRun) => ({ ...r, fit: hoursFit(me?.marks ?? {}, r.run.raid, r.next, state.poll) });
  const next = nextNight(runs, state, me?.id, opts.absences);
  const member = !!me && composition.members.some((p) => p.id === me.id);
  // A night's open seats are for that night only: they don't make the team want a regular.
  // Explicit guidance wins, even when the planned composition has an unrelated gap.
  // An open spot's role counts when the team has no size, since then nothing else says what it wants.
  const wanted = !team.recruit ? ROLES.filter((r) => r in composition.short || (!team.size && composition.open[r] > 0))
    : team.recruit.status === 'closed' ? []
    : team.recruit.roles.length ? team.recruit.roles : [...ROLES];
  return {
    team,
    composition,
    recurring: runs.filter((r) => r.recurring).map(withFit),
    oneOffs: runs.filter((r) => !r.recurring).map(withFit),
    next,
    member,
    wanted,
    roles: me && !member ? roleFit(me, wanted) : null,
  };
}

export interface TeamFilter {
  /** Only teams that could use this role. */
  role: string | null;
  /** Only teams with a weekly run the viewer is free for all of. */
  fits: boolean;
  /** Only teams an officer has said are recruiting. */
  recruiting: boolean;
}

/** A filter only hides teams: it never reorders them. */
export function matchesFilter(s: TeamSummary, f: TeamFilter): boolean {
  if (f.role && !s.wanted.includes(f.role)) return false;
  if (f.fits && !s.recurring.some((r) => r.fit.kind === 'free')) return false;
  if (f.recruiting && s.team.recruit?.status !== 'recruiting') return false;
  return true;
}
