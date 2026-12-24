import * as Result from 'effect/Result';
import type { Raid } from './raid';
import { parseSlotKey } from './slots';
import { ROLES, rolesFor, savedSpecsFor } from './classes';
import { LIMITS, type Validation, cleanLine, cleanPersonClass, validateRaidSize } from './validate';

// A raid team: people the organizer picked from the guild roster, with an optional size, role make-up,
// and optional parent team (so e.g. two 10-man sub-groups roll up into an intended 20-man team, or two
// 20-man teams into a 40-man squad, with zero duplicated roster upkeep).

export interface Team {
  id: string;
  name: string;
  /** Optional parent team id when this team is a sub-group of a larger team. */
  parent?: string | null;
  /** Direct person ids on this team, in the order they were added. */
  members: string[];
  /** Spec to lead with on this roster only, including members from sub-groups. */
  specByMember?: Record<string, string>;
  size: number;
  makeup: Record<string, number>;
  /** Team only: only its members can sign up for its raids and events. Otherwise the guild fills any seats left. */
  closed: boolean;
  /** The team's locked-in raid, or null while it's still finding one. */
  raid: Raid | null;
  /**
   * What an officer has said about taking people on. Left out, nothing has been said, and nothing is
   * claimed: the page never works out recruiting from a short roster.
   */
  recruit?: Recruit;
  /**
   * Seats held for someone not in the hub yet: a role, and perhaps a class and a spec. A spot is never a
   * member, so nights never seat it. Left out, there are none.
   */
  spots?: Spot[];
}

/** One open seat on a team. `cls` and `specs` are empty when only the role is wanted. */
export interface Spot {
  id: string;
  role: string;
  cls: string;
  specs: string[];
}

/** recruiting: wants regulars; subs: substitutes welcome for single nights; closed: not taking anyone. */
export const RECRUIT_STATUSES = ['recruiting', 'subs', 'closed'] as const;
export type RecruitStatus = (typeof RECRUIT_STATUSES)[number];

/** An officer's declaration for one team. */
export interface Recruit {
  status: RecruitStatus;
  /** Roles wanted, in tank, healer, dps order. Empty: any role, or none for closed. */
  roles: string[];
  /** A short line, such as "Thursday healer, Naxx experience". Empty when not given. */
  note: string;
  /** Someone in the hub to ask, by person id, or null. */
  contact: string | null;
  /** When it was last said, so a stale one can read as such. */
  updated: number;
}

export const RECRUIT_LIMITS = { note: 120 } as const;

export const TEAM_LIMITS = { name: 40, teams: 24 } as const;

/** Direct child sub-groups of `parentId`, preserving guild team order. */
export function childTeams(parentId: string, teams: Team[]): Team[] {
  return teams.filter((t) => t.parent === parentId);
}

/** Cycle-safe set of ancestor team ids above `teamId`. */
export function teamAncestors(teamId: string, teams: Team[]): Set<string> {
  const byId = new Map(teams.map((t) => [t.id, t]));
  const out = new Set<string>();
  let cur = byId.get(teamId)?.parent ?? null;
  while (cur && !out.has(cur) && cur !== teamId) {
    out.add(cur);
    cur = byId.get(cur)?.parent ?? null;
  }
  return out;
}

/** Cycle-safe set of all descendant team ids beneath `teamId`. */
export function teamDescendants(teamId: string, teams: Team[]): Set<string> {
  const out = new Set<string>();
  const stack = childTeams(teamId, teams).map((c) => c.id);
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (id === teamId || out.has(id)) continue;
    out.add(id);
    for (const c of childTeams(id, teams)) stack.push(c.id);
  }
  return out;
}

/**
 * Effective member ids of `team`: all members of its descendant sub-groups (in sub-group order)
 * plus any direct members added on `team` itself, deduplicated.
 */
export function teamMembers(team: Pick<Team, 'id' | 'members'>, teams: Team[]): string[] {
  const seen = new Set<string>();
  const visited = new Set<string>();
  const out: string[] = [];
  const visit = (t: Pick<Team, 'id' | 'members'>) => {
    if (visited.has(t.id)) return;
    visited.add(t.id);
    for (const child of childTeams(t.id, teams)) visit(child);
    for (const m of t.members) {
      if (!seen.has(m)) {
        seen.add(m);
        out.push(m);
      }
    }
  };
  visit(team);
  return out;
}

/** Open spots on `team`, with those of its sub-groups rolled up the way members are. */
export function teamSpots(team: Pick<Team, 'id' | 'spots'>, teams: Team[]): Spot[] {
  const visited = new Set<string>();
  const out: Spot[] = [];
  const visit = (t: Pick<Team, 'id' | 'spots'>) => {
    if (visited.has(t.id)) return;
    visited.add(t.id);
    for (const child of childTeams(t.id, teams)) visit(child);
    out.push(...(t.spots ?? []));
  };
  visit(team);
  return out;
}

/** Direct sub-group(s) under `parentId` that include `personId` (recursively). */
export function memberSubTeams(personId: string, parentId: string, teams: Team[]): Team[] {
  return childTeams(parentId, teams).filter((child) => teamMembers(child, teams).includes(personId));
}

/** Top-level teams first, each immediately followed by its nested sub-groups with depth (cycle-safe). */
export function orderedTeams(teams: Team[]): { team: Team; depth: number; parent: Team | null }[] {
  const byId = new Map(teams.map((t) => [t.id, t]));
  const roots = teams.filter((t) => !t.parent || !byId.has(t.parent) || t.parent === t.id);
  const out: { team: Team; depth: number; parent: Team | null }[] = [];
  const seen = new Set<string>();
  const walk = (team: Team, depth: number, parent: Team | null) => {
    if (seen.has(team.id)) return;
    seen.add(team.id);
    out.push({ team, depth, parent });
    for (const child of childTeams(team.id, teams)) walk(child, depth + 1, team);
  };
  for (const r of roots) walk(r, 0, null);
  for (const t of teams) if (!seen.has(t.id)) walk(t, 0, null);
  return out;
}

/** Name, members (only people in the hub), optional parent team, size, make-up and team only; the raid is set on its own. */
export function validateTeam(
  input: unknown,
  personIds: ReadonlySet<string>,
  existingTeams?: Team[],
  editingTeamId?: string,
  poll: { roles: string[]; classes: string[] } = { roles: ROLES, classes: [] },
  mintId: () => string = () => Math.random().toString(36).slice(2, 10),
): Validation<Pick<Team, 'name' | 'members' | 'size' | 'makeup' | 'closed' | 'parent' | 'spots'>> {
  return Result.gen(function* () {
    if (!input || typeof input !== 'object') return yield* Result.fail('Missing the team’s details.');
    const raw = input as Record<string, unknown>;
    const name = typeof raw.name === 'string' ? raw.name.replace(/\s+/g, ' ').trim().slice(0, TEAM_LIMITS.name) : '';
    if (!name) return yield* Result.fail('Give the team a name.');
    const given = Array.isArray(raw.members) ? raw.members : [];
    const members = [...new Set(given.filter((id): id is string => typeof id === 'string' && personIds.has(id)))];
    const raid = yield* validateRaidSize(raw.size, raw.makeup);
    let parent: string | undefined;
    if (raw.parent !== undefined && raw.parent !== null && raw.parent !== '') {
      if (typeof raw.parent !== 'string') return yield* Result.fail('Unknown parent team.');
      if (editingTeamId && raw.parent === editingTeamId) return yield* Result.fail('A team can’t be a sub-group of itself.');
      if (existingTeams) {
        if (!existingTeams.some((t) => t.id === raw.parent)) return yield* Result.fail('That parent team doesn’t exist any more.');
        if (editingTeamId && teamDescendants(editingTeamId, existingTeams).has(raw.parent)) {
          return yield* Result.fail('A team can’t be nested inside one of its own sub-groups.');
        }
      }
      parent = raw.parent;
    }
    const saved = (editingTeamId && existingTeams?.find((t) => t.id === editingTeamId)?.spots) || [];
    const spots = yield* validateSpots(raw.spots, poll, (raid.size || SPOT_CAP_ANY) + saved.length, mintId);
    // Only a save that adds spots is held to the cap, so a rename never fails because people joined since.
    const kept = spots.filter((s) => saved.some((o) => o.id === s.id)).length;
    // A sized team holds spots only in the seats its people (sub-groups included) and other spots leave; one of any size, ten.
    const below = existingTeams && editingTeamId ? teamSpots({ id: editingTeamId, spots: [] }, existingTeams).length : 0;
    const room = raid.size
      ? raid.size - teamMembers({ id: editingTeamId ?? '', members }, existingTeams ?? []).length - below - kept
      : SPOT_CAP_ANY - below - kept;
    if (spots.length - kept > Math.max(0, room)) {
      return yield* Result.fail(room > 0 ? `There’s room for ${room} more open ${room === 1 ? 'spot' : 'spots'}.` : 'The team is full.');
    }
    const value: Pick<Team, 'name' | 'members' | 'size' | 'makeup' | 'closed' | 'parent' | 'spots'> = {
      name,
      members,
      ...raid,
      closed: raw.closed === true,
    };
    if (spots.length > 0) value.spots = spots;
    if (parent) value.parent = parent;
    return value;
  });
}

/** A team of any size holds at most this many open spots. */
const SPOT_CAP_ANY = 10;

/** Open spots: each a role of the poll's, and a class of the poll's that can play it, with a spec. */
export function validateSpots(input: unknown, poll: { roles: string[]; classes: string[] }, limit: number, mintId: () => string): Validation<Spot[]> {
  if (input === undefined || input === null) return Result.succeed([]);
  if (!Array.isArray(input)) return Result.fail('Bad open spots.');
  if (input.length > limit) return Result.fail('That’s more open spots than the team has room for.');
  const out: Spot[] = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') return Result.fail('Bad open spot.');
    const raw = item as Record<string, unknown>;
    if (typeof raw.role !== 'string' || !ROLES.includes(raw.role) || !poll.roles.includes(raw.role)) {
      return Result.fail('That role isn’t in this hub.');
    }
    let cls = '';
    let specs: string[] = [];
    if (raw.cls) {
      cls = cleanPersonClass(raw.cls, poll.classes);
      if (!cls) return Result.fail('That class isn’t in this hub.');
      const known = savedSpecsFor(cls);
      const spec = Array.isArray(raw.specs) && typeof raw.specs[0] === 'string' ? cleanLine(raw.specs[0], LIMITS.spec).toLocaleLowerCase('en-US') : '';
      if (spec && known.length && !known.includes(spec)) return Result.fail(`${spec} isn’t a ${cls} spec.`);
      specs = spec ? [spec] : [];
      // A class a poll's maker added has no specs, so there's nothing to say about its roles.
      const plays = rolesFor(cls, specs.length ? specs : known);
      if (known.length && !plays.includes(raw.role)) return Result.fail(`${cls} doesn’t play ${raw.role}.`);
    }
    const given = typeof raw.id === 'string' && /^[a-z0-9]{1,12}$/i.test(raw.id) && !out.some((s) => s.id === raw.id) ? raw.id : '';
    let id = given;
    while (!id || out.some((s) => s.id === id)) id = mintId();
    out.push({ id, role: raw.role, cls, specs });
  }
  return Result.succeed(out);
}

/**
 * An officer's recruiting declaration, or null to take it back (undeclared). Roles are tank, healer and
 * dps; the contact must be someone in the hub. Closed keeps no roles.
 */
export function validateRecruit(input: unknown, personIds: ReadonlySet<string>, now = Date.now()): Validation<Recruit | null> {
  if (input === null) return Result.succeed(null);
  if (!input || typeof input !== 'object') return Result.fail('Missing what the team is looking for.');
  const raw = input as Record<string, unknown>;
  if (raw.status === null) return Result.succeed(null);
  if (!RECRUIT_STATUSES.includes(raw.status as RecruitStatus)) {
    return Result.fail('Say recruiting, substitutes welcome or closed.');
  }
  const status = raw.status as RecruitStatus;
  const given = raw.roles === undefined ? [] : raw.roles;
  if (!Array.isArray(given) || !given.every((r) => typeof r === 'string' && ROLES.includes(r))) {
    return Result.fail('Pick tank, healer or dps.');
  }
  const roles = status === 'closed' ? [] : ROLES.filter((r) => given.includes(r));
  if (raw.note !== undefined && raw.note !== null && typeof raw.note !== 'string') return Result.fail('Bad note.');
  const note = status === 'closed' ? '' : cleanLine(raw.note, RECRUIT_LIMITS.note);
  let contact: string | null = null;
  if (status !== 'closed' && raw.contact !== undefined && raw.contact !== null && raw.contact !== '') {
    if (typeof raw.contact !== 'string' || !personIds.has(raw.contact)) {
      return Result.fail('That person isn’t in this hub any more.');
    }
    contact = raw.contact;
  }
  return Result.succeed({ status, roles, note, contact, updated: now });
}

/** Two raids that overlap: on the same night (or date) at overlapping times. */
export function raidsClash(a: Pick<Raid, 'start' | 'minutes'>, b: Pick<Raid, 'start' | 'minutes'>): boolean {
  const pa = parseSlotKey(a.start);
  const pb = parseSlotKey(b.start);
  if (!pa || !pb || pa.day !== pb.day) return false;
  return pa.minute < pb.minute + b.minutes && pb.minute < pa.minute + a.minutes;
}

/** A weekly time a team raids: `owner` is the raid it belongs to, which two teams can share. */
export interface WeeklyTime {
  owner: string;
  start: string;
  minutes: number;
}

/** For each team, the members also on another team whose raid clashes with this one's. */
export function teamClashes(
  teams: Team[],
  timesOf: (team: Team) => WeeklyTime[] = (t) => (t.raid ? [{ owner: t.id, ...t.raid }] : []),
): Map<string, { person: string; team: Team }[]> {
  const out = new Map<string, { person: string; team: Team }[]>();
  const ancestors = new Map(teams.map((t) => [t.id, teamAncestors(t.id, teams)]));
  const effective = new Map(teams.map((t) => [t.id, teamMembers(t, teams)]));
  // Once a team, not once a pair: finding a team's times can mean reading every team and event.
  const times = new Map(teams.map((t) => [t.id, timesOf(t)]));
  for (const t of teams) {
    const list: { person: string; team: Team }[] = [];
    const mine = effective.get(t.id) ?? [];
    for (const other of teams) {
      // One raid made for both teams is the same night, not two at once.
      if (other.id === t.id || !times.get(t.id)!.some((a) => times.get(other.id)!.some((b) => a.owner !== b.owner && raidsClash(a, b)))) continue;
      // A nested team shares its parent’s roster by design. Sibling raids can still conflict.
      if (ancestors.get(t.id)?.has(other.id) || ancestors.get(other.id)?.has(t.id)) continue;
      const theirs = effective.get(other.id) ?? [];
      for (const person of mine) if (theirs.includes(person)) list.push({ person, team: other });
    }
    out.set(t.id, list);
  }
  return out;
}
