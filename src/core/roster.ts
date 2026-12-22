import * as Result from 'effect/Result';
import { ROLES, WOW_CLASSES } from './classes';
import { type Spot, TEAM_LIMITS, type Team, teamAncestors, teamDescendants, teamMembers, validateSpots } from './team';
import type { Validation } from './validate';

// Saving moves on a roster. A change says, for each person it moves, where they were in one family of teams
// (a top team and every team inside it) and where they are now. It's saved only if they're still where it says
// they were, so two officers moving different people never clash, and swapping the two undoes it.

/** Where someone is in a family of teams. */
export interface Placement {
  /** The family's teams they're directly on, in the hub's team order. */
  teams: string[];
  /** The spec that leads for them, by team, for any of the family's teams. Their main needs no entry. */
  specs: Record<string, string>;
}

export interface RosterChange {
  /** The top team's id. */
  family: string;
  /** By person id: where each was, and where each is now. The same people in both. */
  was: Record<string, Placement>;
  now: Record<string, Placement>;
  /** By team id: the held seats before and after, for a team whose held seat someone fills. */
  spots?: Record<string, { was: Spot[]; now: Spot[] }>;
}

export const ROSTER_LIMITS = { people: 80 } as const;

/** The top team's id and then every team inside it, in the hub's team order. Empty for a team that isn't there. */
export function familyOf(teamId: string, teams: Team[]): string[] {
  const ids = new Set(teams.map((t) => t.id));
  if (!ids.has(teamId)) return [];
  const top = [...teamAncestors(teamId, teams)].filter((id) => ids.has(id)).pop() ?? teamId;
  const inside = teamDescendants(top, teams);
  return [top, ...teams.filter((t) => inside.has(t.id)).map((t) => t.id)];
}

export function placementOf(personId: string, familyId: string, teams: Team[]): Placement {
  const family = new Set(familyOf(familyId, teams));
  const mine = teams.filter((t) => family.has(t.id));
  return {
    teams: mine.filter((t) => t.members.includes(personId)).map((t) => t.id),
    specs: Object.fromEntries(
      mine.flatMap((t) => (t.specByMember && Object.hasOwn(t.specByMember, personId) ? [[t.id, t.specByMember[personId]]] : [])),
    ),
  };
}

export function samePlacement(a: Placement, b: Placement): boolean {
  const keys = Object.keys(a.specs);
  return (
    a.teams.length === b.teams.length &&
    a.teams.every((t) => b.teams.includes(t)) &&
    keys.length === Object.keys(b.specs).length &&
    keys.every((k) => Object.hasOwn(b.specs, k) && a.specs[k] === b.specs[k])
  );
}

function record(input: unknown): [string, unknown][] | null {
  return input && typeof input === 'object' && !Array.isArray(input) ? Object.entries(input) : null;
}

const strings = (input: unknown): input is string[] => Array.isArray(input) && input.every((x) => typeof x === 'string');

function asPlacement(input: unknown): Placement | null {
  const raw = (input ?? {}) as { teams?: unknown; specs?: unknown };
  const specs = record(raw.specs);
  if (!strings(raw.teams) || raw.teams.length > TEAM_LIMITS.teams || !specs || specs.length > TEAM_LIMITS.teams) return null;
  if (!specs.every(([, spec]) => typeof spec === 'string')) return null;
  return { teams: [...new Set(raw.teams)], specs: Object.fromEntries(specs) as Record<string, string> };
}

function asSpot(input: unknown): Spot | null {
  const raw = (input ?? {}) as Partial<Record<keyof Spot, unknown>>;
  const { id, role, cls, specs } = raw;
  if (typeof id !== 'string' || !/^[a-z0-9]{1,12}$/i.test(id) || typeof role !== 'string' || typeof cls !== 'string') return null;
  return strings(specs) ? { id, role, cls, specs: [...specs] } : null;
}

const sameSpot = (a: Spot, b: Spot) => a.id === b.id && a.role === b.role && a.cls === b.cls && a.specs.join() === b.specs.join();

/** The shape of a change. A held seat it adds is checked against the poll's roles and classes, as a team's are. */
export function validateRosterChange(
  input: unknown,
  poll: { roles: string[]; classes: string[] } = { roles: ROLES, classes: WOW_CLASSES },
): Validation<RosterChange> {
  const bad = Result.fail('That change to the roster couldn’t be read.');
  const raw = (input ?? {}) as { family?: unknown; was?: unknown; now?: unknown; spots?: unknown };
  const was = record(raw.was);
  const now = record(raw.now);
  if (typeof raw.family !== 'string' || !raw.family || !was || !now) return bad;
  if (now.length > ROSTER_LIMITS.people || was.length > ROSTER_LIMITS.people) {
    return Result.fail(`Move at most ${ROSTER_LIMITS.people} people at a time.`);
  }
  if (was.length !== now.length || !was.every(([id]) => Object.hasOwn(raw.now as object, id))) return bad;
  const placements = (entries: [string, unknown][]) => {
    const out = entries.map(([id, p]) => [id, asPlacement(p)] as const);
    return out.every(([, p]) => p) ? (Object.fromEntries(out) as Record<string, Placement>) : null;
  };
  const before = placements(was);
  const after = placements(now);
  if (!before || !after) return bad;
  const value: RosterChange = { family: raw.family, was: before, now: after };

  if (raw.spots !== undefined && raw.spots !== null) {
    const given = record(raw.spots);
    if (!given || given.length > TEAM_LIMITS.teams) return bad;
    const spots: [string, { was: Spot[]; now: Spot[] }][] = [];
    for (const [teamId, change] of given) {
      const sides = (change ?? {}) as { was?: unknown; now?: unknown };
      if (!Array.isArray(sides.was) || !Array.isArray(sides.now) || sides.was.length > 80 || sides.now.length > 80) return bad;
      const from = sides.was.map(asSpot);
      const to = sides.now.map(asSpot);
      if (!from.every((s): s is Spot => s !== null) || !to.every((s): s is Spot => s !== null)) return bad;
      if (new Set(to.map((s) => s.id)).size !== to.length) return bad;
      // A seat that was already held stays as it is, whatever the hub's classes say now.
      const added = to.filter((s) => !from.some((o) => sameSpot(o, s)));
      const checked = validateSpots(added, poll, added.length, () => '');
      if (Result.isFailure(checked)) return Result.fail(checked.failure);
      spots.push([teamId, { was: from, now: to.map((s) => checked.success.find((c) => c.id === s.id) ?? s) }]);
    }
    if (spots.length) value.spots = Object.fromEntries(spots);
  }
  if (!now.length && !value.spots) return Result.fail('There’s nothing to change.');
  return Result.succeed(value);
}

/**
 * The teams with a change made, or why it can't be. A conflict means the roster isn't as the change says it
 * was (or a person or team has gone), and the page should show what's there now. Nothing given is changed.
 */
export function applyRosterChange(
  teams: Team[],
  people: readonly { id: string; specs?: string[] }[],
  change: RosterChange,
): { ok: true; teams: Team[] } | { ok: false; conflict: boolean; error: string } {
  const conflict = (error: string) => ({ ok: false as const, conflict: true, error });
  const invalid = (error: string) => ({ ok: false as const, conflict: false, error });
  const family = familyOf(change.family, teams);
  if (family[0] !== change.family) return conflict(family.length ? 'That team is inside another one now.' : 'That team doesn’t exist any more.');
  const inFamily = new Set(family);
  const byId = new Map(people.map((p) => [p.id, p]));
  const ids = Object.keys(change.now);
  const moved = new Set(ids);

  // A role that's their main, or a spec they've since dropped, says nothing: it's left out on both sides.
  const said = (p: Placement, specs: string[]): Placement => ({
    teams: p.teams,
    specs: Object.fromEntries(Object.entries(p.specs).filter(([, spec]) => spec !== specs[0] && specs.includes(spec))),
  });
  for (const id of ids) {
    const person = byId.get(id);
    if (!person) return conflict('Someone you’re moving isn’t in this hub any more.');
    const was = change.was[id];
    const now = change.now[id];
    const named = [...was.teams, ...now.teams, ...Object.keys(was.specs), ...Object.keys(now.specs)];
    if (!named.every((t) => inFamily.has(t))) return conflict('One of those teams has gone, or moved somewhere else.');
    const specs = person.specs ?? [];
    if (!samePlacement(said(placementOf(id, change.family, teams), specs), said(was, specs))) {
      return conflict('Someone else has changed this roster.');
    }
    if (Object.values(now.specs).some((spec) => !specs.includes(spec))) return conflict('Their specs have changed.');
  }
  for (const [teamId, spots] of Object.entries(change.spots ?? {})) {
    const team = inFamily.has(teamId) ? teams.find((t) => t.id === teamId) : undefined;
    if (!team) return conflict('One of those teams has gone, or moved somewhere else.');
    const held = team.spots ?? [];
    if (held.length !== spots.was.length || !held.every((s) => spots.was.some((o) => sameSpot(s, o)))) {
      return conflict('Someone else has changed this team’s open spots.');
    }
    if (spots.now.length > (team.size || 10) + held.length) return invalid('That’s more open spots than the team has room for.');
  }

  const next = teams.map((t) => {
    if (!inFamily.has(t.id)) return t;
    const members = t.members.filter((m) => !moved.has(m) || change.now[m].teams.includes(t.id));
    members.push(...ids.filter((id) => change.now[id].teams.includes(t.id) && !members.includes(id)));
    const out: Team = { ...t, members };
    const spots = change.spots && Object.hasOwn(change.spots, t.id) ? change.spots[t.id].now : undefined;
    if (spots?.length) out.spots = spots;
    else if (spots) delete out.spots;
    return out;
  });
  // Once everyone has moved, so that being on a team through one of its sub-groups counts.
  for (const t of next) {
    if (!inFamily.has(t.id)) continue;
    const chosen = Object.fromEntries(Object.entries(t.specByMember ?? {}).filter(([id]) => !moved.has(id)));
    const members = new Set(teamMembers(t, next));
    for (const id of ids) {
      const spec = change.now[id].specs[t.id];
      if (!spec || spec === byId.get(id)!.specs?.[0]) continue;
      if (!members.has(id)) return invalid('A role can only be set on a team they’re on.');
      chosen[id] = spec;
    }
    if (Object.keys(chosen).length) t.specByMember = chosen;
    else delete t.specByMember;
  }
  return { ok: true, teams: next };
}
