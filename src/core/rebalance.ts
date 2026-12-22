import type { Person, PollSettings } from './types';
import type { Team } from './team';
import type { Raid } from './raid';
import { ROLES, rolesFor } from './classes';
import { seatsFor } from './seating';
import { hoursFit, onTeam, primaryRole } from './teamview';

// Dealing one roster out between the teams inside it, such as a 20 into two 10s. Seats are filled tanks
// first, then healers, then dps, each time for the team furthest from having what it wants, with whoever suits
// it best: free on its night, already in that role, and a class it hasn't got. Nobody is left out.

export interface Share {
  team: string;
  /** The spec that plays the role they were dealt. */
  spec: string | undefined;
}

export function rebalance(
  people: Person[],
  teams: Pick<Team, 'id' | 'size' | 'makeup'>[],
  /** Each team's weekly raids, to read hours against. */
  runs: Record<string, Pick<Raid, 'start' | 'minutes'>[]>,
  poll: Pick<PollSettings, 'slot' | 'start' | 'mode'>,
  /** The role each person has now, where they are. */
  now: Record<string, string>,
): Map<string, Share> {
  const out = new Map<string, Share>();
  const dealt = new Map(teams.map((t) => [t.id, [] as { p: Person; role: string }[]]));
  const want = new Map(teams.map((t) => [t.id, seatsFor(t.size || Math.ceil(people.length / teams.length), t.makeup)]));
  const miss = (p: Person, team: string) => {
    const kinds = (runs[team] ?? []).map((r) => hoursFit(p.marks, r, null, poll).kind);
    if (kinds.length === 0) return 0;
    return kinds.some((k) => k === 'busy' || k === 'partial') ? 8 : kinds.includes('unknown') ? 3 : kinds.includes('if needed') ? 1 : 0;
  };
  const specFor = (p: Person, role: string) => p.specs.find((s) => rolesFor(p.cls, [s])[0] === role);
  const have = (team: string, role: string) => dealt.get(team)!.filter((x) => x.role === role).length;
  const give = (p: Person, team: string, role: string) => {
    dealt.get(team)!.push({ p, role });
    out.set(p.id, { team, spec: specFor(p, role) });
  };

  for (const role of ROLES) {
    const seats = teams.reduce((n, t) => n + (want.get(t.id)![role] ?? 0), 0);
    for (let i = 0; i < seats; i++) {
      const open = teams.filter((t) => have(t.id, role) < (want.get(t.id)![role] ?? 0));
      if (open.length === 0) break;
      const team = [...open].sort((a, b) => have(a.id, role) / want.get(a.id)![role] - have(b.id, role) / want.get(b.id)![role])[0];
      const others = teams.filter((t) => t.id !== team.id);
      const scored = people
        .filter((p) => !out.has(p.id) && specFor(p, role))
        .map((p) => ({
          p,
          cost:
            miss(p, team.id) +
            (now[p.id] === role ? 0 : primaryRole(p) === role ? 1 : 3) +
            (others.some((t) => miss(p, t.id) === 0) ? 0.3 : 0) +
            (dealt.get(team.id)!.some((x) => x.p.cls === p.cls) ? 0.4 : 0),
        }))
        .sort((a, b) => a.cost - b.cost);
      if (scored[0]) give(scored[0].p, team.id, role);
    }
  }
  for (const p of people) {
    if (out.has(p.id)) continue;
    const team = [...teams].sort((a, b) => dealt.get(a.id)!.length / (a.size || 1) - dealt.get(b.id)!.length / (b.size || 1))[0];
    if (team) give(p, team.id, now[p.id] ?? primaryRole(onTeam(p)));
  }
  return out;
}
