import * as Effect from 'effect/Effect';
import { useContext, useEffect, useMemo, useState, type DragEvent, type ReactNode } from 'react';
import type { Grid } from '../core/grid';
import type { Person, Poll, PollState } from '../core/types';
import type { Absence } from '../core/absence';
import { currentAbsences } from '../core/absence';
import { ROLES, classLabel, rolesFor } from '../core/classes';
import { absenceRange, formatRange, plural, serverTime, weekdayName } from '../core/format';
import { raidsOf } from '../core/event';
import { notLinked, usesDiscord } from '../core/linked';
import { rebalance } from '../core/rebalance';
import { type Placement, type RosterChange, familyOf, placementOf } from '../core/roster';
import { seatsFor } from '../core/seating';
import { type Team, childTeams, teamClashes, teamMembers, teamSpots } from '../core/team';
import { type TeamFilter, type TeamRun, flexRoles, hoursFit, matchesFilter, onTeam, primaryRole, teamRuns, teamSummary } from '../core/teamview';
import { localTime, today } from '../core/time';
import { AbsencesContext } from './Absences';
import { ApiError, api } from './api';
import { classStyle } from './ClassPicker';
import { Composition } from './Composition';
import { moveChoice } from './moveChoice';
import { PersonForm } from './Organizer';
import { PersonSheet } from './PersonSheet';
import type { Saved } from './savedPerson';
import { SeatSheet } from './SeatSheet';
import { Sheet } from './Sheet';
import { DivideSheet, NewTeamSheet, TeamSheet } from './TeamSheet';
import { useSay } from './Toast';
import './roster.css';

// One idea at every level: a roster that can hold smaller ones. The guild holds its raid teams, a team can hold
// groups, a group could hold more. You open one and see all of it by role; if it's divided, you can look at its
// groups side by side. Sizes are each roster's own and appear nowhere in how this works.
// Someone's sheet, a seat's list of who could take it and a mouse's drag all
// save through one change that says where people were and where they go, so undoing it is the same change backwards.

export const ROLE_WORDS: Record<string, string> = { tank: 'tanks', healer: 'healers', dps: 'dps', other: 'no role yet' };
export const aRole = (role: string) => (role === 'dps' ? 'dps' : `a ${role}`);
const listed = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

export function RoleSeats({ have, want }: { have: Record<string, number>; want: Record<string, number> | null }) {
  const roles = ROLES.filter((r) => (have[r] ?? 0) > 0 || (want?.[r] ?? 0) > 0);
  if (roles.length === 0) return null;
  return (
    <span className="seats" role="img" aria-label={roles.map((r) => `${have[r] ?? 0}${want ? ` of ${want[r]}` : ''} ${ROLE_WORDS[r]}`).join(', ')}>
      {roles.map((r) => (
        <span key={r}>
          {Array.from({ length: Math.max(have[r] ?? 0, want?.[r] ?? 0) }, (_, i) => (
            <i key={i} data-seat={want && i >= want[r] ? 'over' : i < (have[r] ?? 0) ? 'taken' : 'open'} />
          ))}
        </span>
      ))}
    </span>
  );
}

/** Someone's name in their class's colour. */
export function Who({ p }: { p: Pick<Person, 'name' | 'cls'> }) {
  return (
    <span className="who" style={classStyle(p.cls)}>
      {p.name}
    </span>
  );
}

/** "Thursdays, 9–11pm (8–10pm server)" */
export function runWhen(r: TeamRun, zone: string, realm: string): string {
  if (!r.next) return 'no nights on in the coming weeks';
  const t = localTime(r.next.start, zone);
  const server = serverTime(realm, zone, r.next.start, r.next.end);
  return `${weekdayName(t.weekday, 'long')}s, ${formatRange(r.next.start, r.next.end, zone)}${server ? ` (${server} server)` : ''}`;
}

export interface Board {
  poll: Poll;
  state: PollState;
  grid: Grid;
  zone: string;
  admin?: string;
  maker: boolean;
  meId?: string;
  absences: Record<string, Absence[]>;
  onState: (s: PollState) => void;
  onSaved: (saved: Saved) => void;
  onRemove: (id: string) => Promise<void>;
  onAbsences: (id: string, list: Absence[]) => void;
  onOpenRaid: (owner: string, night: string) => void;
  onHours: () => void;
  /** Weekly runs of a team, soonest first. */
  runs: (teamId: string) => TeamRun[];
  /** Everyone directly on a team or inside it, leading with the spec they play there. */
  members: (teamId: string) => Person[];
  /** The top team a team belongs to. */
  top: (teamId: string) => string;
  /** The team inside `family` someone is on, or the family's own. */
  place: (personId: string, family: string) => string | null;
  /** Saves placements and offers them back. */
  change: (family: string, next: Record<string, Placement>, said: string, spots?: RosterChange['spots']) => Promise<void>;
  join: (person: Person, team: string, role?: string) => Promise<void>;
  /** Onto exactly this roster and none inside it. */
  put: (person: Person, team: string) => Promise<void>;
  /** Off a roster: back to the one that holds it, or off altogether at the top. */
  leave: (person: Person, team: string) => Promise<void>;
  /** Shows a roster's page. */
  onShow: (team: string) => void;
  setSpec: (person: Person, team: string, spec: string) => Promise<void>;
}

export type Open =
  | { kind: 'person'; id: string }
  | { kind: 'seat'; team: string; role: string }
  | { kind: 'team'; id: string }
  | { kind: 'new team' }
  | { kind: 'divide'; id: string }
  | { kind: 'add' }
  | null;

/** A roster's page: a team's id, or the guild itself. */
export type At = string | 'guild';
type Filter = 'all' | 'loose' | 'hours' | 'away' | 'unlinked' | 'levelling';

export function Roster({
  poll,
  state,
  grid,
  zone,
  admin,
  maker,
  meId,
  onState,
  onSaved,
  onRemove,
  onAbsences,
  onOpenRaid,
  onHours,
  at,
  onAt,
}: Pick<Board, 'poll' | 'state' | 'grid' | 'zone' | 'admin' | 'maker' | 'meId' | 'onState' | 'onSaved' | 'onRemove' | 'onAbsences' | 'onOpenRaid' | 'onHours'> & {
  /** Which roster is open; left out, your own team. */
  at?: At;
  onAt: (at: At) => void;
}) {
  const say = useSay();
  const allAbsences = useContext(AbsencesContext);
  const { teams, people } = state;
  const byId = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  const tops = teams.filter((t) => !t.parent || !teams.some((x) => x.id === t.parent));
  const mine = tops.find((t) => meId && teamMembers(t, teams).includes(meId));
  // Your own team first; the only team, if there's one; otherwise the guild.
  const here = teams.find((t) => t.id === at) ?? (at ? undefined : mine ?? (tops.length === 1 ? tops[0] : undefined));
  const inside = here ? childTeams(here.id, teams) : [];
  const [view, setView] = useState<'teams' | 'everyone'>('teams');
  const [divided, setDivided] = useState(false);
  const showGroups = divided && inside.length > 0;
  // Which list a phone shows starts over on another roster.
  useEffect(() => setColumn(''), [here?.id]);
  const [column, setColumn] = useState<string>('');
  const [open, setOpen] = useState<Open>(null);
  const [filter, setFilter] = useState<TeamFilter>({ role: null, fits: false, recruiting: false });
  // Choosing a team, for anyone without one: which could use you, and when.
  const looking = !admin && tops.length > 1;
  const shownTops = looking && (filter.role || filter.fits || filter.recruiting)
    ? tops.filter((t) => familyOf(t.id, teams).some((id) => matchesFilter(teamSummary(state, teams.find((x) => x.id === id)!, { meId }), filter)))
    : tops;
  const [drag, setDrag] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);
  const absences = useMemo(() => {
    const now = today(poll.tz);
    return Object.fromEntries(people.map((p) => [p.id, currentAbsences(allAbsences[p.id], now)]));
  }, [allAbsences, people, poll.tz]);

  const members = (id: string) => {
    const team = teams.find((t) => t.id === id);
    if (!team) return [];
    return teamMembers(team, teams)
      .map((pid) => byId.get(pid))
      .filter((p): p is Person => Boolean(p))
      .map((p) => onTeam(p, team.specByMember?.[p.id]));
  };
  // Sheets ask for these as they draw: one left open past the end of a night shows the next.
  const runsNow = (id: string) => {
    const team = teams.find((t) => t.id === id);
    return team ? teamRuns(state, team).filter((r) => r.recurring).sort((a, b) => (a.next?.start ?? Infinity) - (b.next?.start ?? Infinity)) : [];
  };
  // Kept for this render only. Working one out reads every team and event, and clashes and each listed person ask again.
  const worked = new Map<string, TeamRun[]>();
  const runs = (id: string) => {
    const list = worked.get(id) ?? runsNow(id);
    worked.set(id, list);
    return list;
  };
  const topOf = (id: string) => {
    let team = teams.find((t) => t.id === id);
    for (let i = 0; team?.parent && i < teams.length; i++) team = teams.find((t) => t.id === team!.parent) ?? team;
    return team?.id ?? id;
  };
  const place = (pid: string, fam: string) => {
    const on = placementOf(pid, fam, teams).teams;
    return on.find((t) => t !== fam) ?? on[0] ?? null;
  };

  const save = async (change: RosterChange) => {
    try {
      onState(await Effect.runPromise(api.changeRoster(poll.id, admin!, change)));
    } catch (err) {
      const fresh = err instanceof ApiError ? (err.extra as { state?: PollState }).state : undefined;
      if (fresh) onState(fresh);
      throw err;
    }
  };
  const change: Board['change'] = async (fam, next, said, spots) => {
    const was = Object.fromEntries(Object.keys(next).map((pid) => [pid, placementOf(pid, fam, teams)]));
    try {
      await save({ family: fam, was, now: next, ...(spots ? { spots } : {}) });
      const back = spots && Object.fromEntries(Object.entries(spots).map(([t, s]) => [t, { was: s.now, now: s.was }]));
      say(said, () => save({ family: fam, was: next, now: was, ...(back ? { spots: back } : {}) }));
    } catch (err) {
      say(err instanceof Error ? err.message : String(err));
    }
  };
  /** Specs for a placement: only on teams they'd still be on, and never their main, which needs no saying. */
  const specsOn = (p: Person, on: string[], specs: Record<string, string | undefined>) => {
    const reach = new Set(on);
    for (const id of on) {
      let t = teams.find((x) => x.id === id);
      for (let i = 0; t?.parent && i < teams.length; i++) {
        reach.add(t.parent);
        t = teams.find((x) => x.id === t!.parent);
      }
    }
    return Object.fromEntries(Object.entries(specs).filter((e): e is [string, string] => reach.has(e[0]) && Boolean(e[1]) && e[1] !== p.specs[0]));
  };
  const specFor = (p: Person, role?: string) => (role ? p.specs.find((s) => rolesFor(p.cls, [s])[0] === role) : undefined);
  const teamName = (id: string) => teams.find((t) => t.id === id)?.name ?? 'the team';
  // A held seat in that role is taken by whoever fills it.
  const heldFor = (id: string, role?: string): RosterChange['spots'] => {
    const spots = teams.find((t) => t.id === id)?.spots ?? [];
    const spot = role ? spots.find((s) => s.role === role) : undefined;
    return spot ? { [id]: { was: spots, now: spots.filter((s) => s !== spot) } } : undefined;
  };
  const board: Board = {
    poll, state, grid, zone, admin, maker, meId, absences, onState, onSaved, onRemove, onAbsences, onOpenRaid, onHours,
    runs: runsNow, members, top: topOf, place, change,
    onShow: (id) => {
      setOpen(null);
      onAt(id);
    },
    join: (p, id, role) => {
      const real = byId.get(p.id) ?? p;
      const fam = topOf(id);
      const had = placementOf(p.id, fam, teams);
      const staying = had.teams.includes(id) && !role;
      // Picked for a roster while already in one of its groups: only the role there changes.
      const within = teamMembers(teams.find((t) => t.id === id)!, teams).includes(p.id);
      const on = within ? had.teams : [id];
      const spec = specFor(real, role);
      const lead = role ? spec : had.specs[id];
      const next: Placement = staying ? had : { teams: on, specs: specsOn(real, on, { ...had.specs, [id]: lead }) };
      const as = role ?? primaryRole(onTeam(real, lead));
      const isNew = !had.teams.some((t) => on.includes(t));
      return change(fam, { [p.id]: next }, `${p.name}: ${as} in ${teamName(id)}`, isNew ? heldFor(id, as) : undefined);
    },
    put: (p, id) => {
      const real = byId.get(p.id) ?? p;
      const fam = topOf(id);
      const had = placementOf(p.id, fam, teams);
      return change(fam, { [p.id]: { teams: [id], specs: specsOn(real, [id], had.specs) } }, `${p.name} is on ${teamName(id)}${had.teams.length > 0 && childTeams(id, teams).length > 0 ? ', in no group' : ''}`);
    },
    leave: (p, id) => {
      const parent = teams.find((t) => t.id === id)?.parent;
      if (parent && teams.some((t) => t.id === parent)) {
        // Off this group only: another they're also in stays, and with none left they're on the team in no group.
        const fam = topOf(id);
        const real = byId.get(p.id) ?? p;
        const had = placementOf(p.id, fam, teams);
        const gone = new Set(familyOf(id, teams));
        const rest = had.teams.filter((t) => !gone.has(t));
        const on = rest.length > 0 ? rest : [parent];
        return change(fam, { [p.id]: { teams: on, specs: specsOn(real, on, had.specs) } }, `${p.name} is off ${teamName(id)}`);
      }
      const nights = coming(p, id);
      return change(id, { [p.id]: { teams: [], specs: {} } }, `${p.name} is off ${teamName(id)}${nights ? `, and off ${plural(nights, 'night')} they’d answered for` : ''}`);
    },
    setSpec: (p, id, spec) => {
      const real = byId.get(p.id) ?? p;
      const fam = topOf(id);
      const had = placementOf(p.id, fam, teams);
      const as = rolesFor(real.cls, [spec])[0] ?? spec;
      return change(fam, { [p.id]: { teams: had.teams, specs: specsOn(real, had.teams, { ...had.specs, [id]: spec }) } }, `${p.name}: ${as} in ${teamName(id)}`);
    },
  };

  /** Answers for coming team-only nights that go quiet when someone leaves the team. */
  const coming = (p: Person, fam: string) => {
    const ids = new Set(familyOf(fam, teams));
    return raidsOf(state, []).filter((r) => r.seats?.closed && (r.teams ?? []).some((t) => ids.has(t.id)))
      .flatMap((r) => Object.keys(state.signups).filter((k) => k.startsWith(`${r.owner}/`) && k.slice(r.owner.length + 1) >= today_(poll.tz) && state.signups[k].people[p.id] && state.signups[k].people[p.id].status !== 'out')).length;
  };

  const flag = (p: Person, id?: string): string => {
    if (!admin) return '';
    if (Object.keys(p.marks).length === 0) return 'no hours yet';
    const run = id ? runs(id)[0] : undefined;
    if (run) {
      const fit = hoursFit(p.marks, run.run.raid, run.next, poll);
      const day = `${weekdayName(run.next ? localTime(run.next.start, zone).weekday : 0, 'long')}s`;
      if (fit.kind === 'busy') return `busy ${day}`;
      if (fit.kind === 'partial') return `part of ${day}`;
      if (fit.kind === 'if needed') return 'if needed';
    }
    const away = absences[p.id]?.[0];
    return away ? `away ${absenceRange(away)}` : '';
  };

  const clashes = teamClashes(teams, (t) => runs(t.id).map((r) => ({ owner: r.run.owner, start: r.run.raid.start, minutes: r.run.raid.minutes })));
  const canDrag = Boolean(admin) && typeof matchMedia === 'function' && matchMedia('(pointer: fine)').matches;
  const dropOn = (id: string | null, role?: string) =>
    !canDrag
      ? {}
      : {
          onDragOver: (e: DragEvent) => {
            if (!drag) return;
            e.preventDefault();
            e.stopPropagation();
            e.currentTarget.parentElement?.closest('[data-landing]')?.removeAttribute('data-landing');
            e.currentTarget.setAttribute('data-landing', 'true');
          },
          onDragLeave: (e: DragEvent) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) e.currentTarget.removeAttribute('data-landing');
          },
          onDrop: (e: DragEvent) => {
            e.preventDefault();
            e.stopPropagation();
            e.currentTarget.removeAttribute('data-landing');
            const p = drag ? byId.get(drag) : undefined;
            setDrag(null);
            if (!p || !here) return;
            if (id === null) {
              if (teamMembers(here, teams).includes(p.id)) void board.leave(p, here.id);
              return;
            }
            if (id === 'loose') {
              if (!placementOf(p.id, topOf(here.id), teams).teams.includes(here.id)) void board.put(p, here.id);
              return;
            }
            const on = teamMembers(teams.find((t) => t.id === id)!, teams).includes(p.id);
            const spec = specFor(p, role);
            if (role && !spec) return say(`${p.name} has no ${role} spec`);
            const now = primaryRole(onTeam(p, teams.find((t) => t.id === id)?.specByMember?.[p.id]));
            if (on && (!role || role === now)) return;
            void board.join(p, id, spec ? role : undefined);
          },
        };

  const hubDiscord = usesDiscord(poll, people);
  const canAlso = (p: Person) => {
    const also = flexRoles(p, primaryRole(p));
    return also.length ? `can ${also.map((x) => (x === 'healer' ? 'heal' : x)).join(' or ')}` : '';
  };
  const row = (p: Person, right: ReactNode, key = p.id) => (
    <li key={key}>
      <button
        type="button"
        className="seat-row"
        data-me={p.id === meId || undefined}
        draggable={canDrag}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', p.name);
          setDrag(p.id);
        }}
        onDragEnd={() => setDrag(null)}
        onClick={() => setOpen({ kind: 'person', id: p.id })}
      >
        <Who p={p} />
        {p.id === meId && <span className="muted seat-you">you</span>}
        {[canAlso(p), admin && notLinked(p, hubDiscord) && 'not on Discord'].filter(Boolean).map((w) => (
          <span key={String(w)} className="muted seat-spec">
            {w}
          </span>
        ))}
        <span className="seat-note">{right}</span>
      </button>
    </li>
  );

  const roleList = (id: string, role: string, right: (p: Person) => ReactNode) => {
    const team = teams.find((t) => t.id === id)!;
    const want = team.size ? seatsFor(team.size, team.makeup) : null;
    const list = members(id).filter((p) => primaryRole(p) === role);
    const held = teamSpots(team, teams).filter((s) => s.role === role);
    if (role === 'other' && list.length === 0) return null;
    const short = want ? Math.max(0, (want[role] ?? 0) - list.length) : 0;
    const over = want && role !== 'other' && list.length > want[role];
    return (
      <section key={role} className="role" {...dropOn(id, role)}>
        <h3>
          <span>{ROLE_WORDS[role]}</span>
          <span data-count={over ? 'over' : short ? 'short' : undefined}>
            {list.length}
            {want && role !== 'other' && `/${want[role]}`}
          </span>
        </h3>
        <ul>
          {list.map((p) => row(p, right(p)))}
          {held.map((s) => (
            <li key={s.id}>
              <button type="button" className="seat-row seat-open" disabled={!admin} onClick={() => setOpen({ kind: 'seat', team: id, role })}>
                {s.cls ? classLabel(s.cls, s.specs) : aRole(role)}
                <span className="seat-note">held</span>
              </button>
            </li>
          ))}
          {admin && short > held.length && (
            <li>
              <button type="button" className="seat-row seat-open" onClick={() => setOpen({ kind: 'seat', team: id, role })}>
                add {aRole(role)}
              </button>
            </li>
          )}
        </ul>
      </section>
    );
  };

  const countsOf = (id: string) => {
    const list = members(id);
    return Object.fromEntries(ROLES.map((x) => [x, list.filter((p) => primaryRole(p) === x).length]));
  };
  const looksFor = (t: Team) => {
    const rc = t.recruit;
    if (!rc || rc.status === 'closed') return '';
    return rc.status === 'subs' ? 'substitutes welcome' : `recruiting ${listed(rc.roles.map((x) => ROLE_WORDS[x])) || 'any role'}`;
  };
  /** What there is to know about a roster before its names. */
  const facts = (t: Team, page: boolean) => {
    const times = runs(t.id);
    const clash = clashes.get(t.id) ?? [];
    const rc = t.recruit;
    const contact = rc?.contact ? byId.get(rc.contact)?.name : undefined;
    return (
      <>
        {times.map((x) => (
          <p key={x.run.owner} className="muted">
            {(times.length > 1 || page) && `${x.run.name}: `}
            {x.next ? (
              <button type="button" className="text-button fact-time" onClick={() => onOpenRaid(x.run.owner, x.next!.night)}>
                {runWhen(x, zone, poll.realm)}
              </button>
            ) : (
              runWhen(x, zone, poll.realm)
            )}
          </p>
        ))}
        {times.length === 0 && <p className="muted">no regular time yet</p>}
        <RoleSeats have={countsOf(t.id)} want={t.size ? seatsFor(t.size, t.makeup) : null} />
        {looksFor(t) && (
          <p className="recruit-line">
            {looksFor(t)}
            {page && rc?.note && `. ${rc.note}`}
            {page && contact && ` Ask ${contact}.`}
          </p>
        )}
        {admin && clash.length > 0 && (
          <p className="error">
            {listed([...new Set(clash.map((c) => byId.get(c.person)?.name ?? ''))])} also in {listed([...new Set(clash.map((c) => c.team.name))])} then
          </p>
        )}
      </>
    );
  };

  /** The group of `t` someone is in, or undefined when they're on it and in none. */
  const groupOf = (pid: string, t: Team) => childTeams(t.id, teams).find((g) => teamMembers(g, teams).includes(pid));

  const deal = async () => {
    if (!here) return;
    const fam = topOf(here.id);
    const list = members(here.id).map((p) => byId.get(p.id)!);
    const now = Object.fromEntries(list.map((p) => [p.id, primaryRole(onTeam(p, (groupOf(p.id, here) ?? here).specByMember?.[p.id]))]));
    const shares = rebalance(list, inside, Object.fromEntries(inside.map((t) => [t.id, runs(t.id).map((x) => x.run.raid)])), poll, now);
    const within = new Set(familyOf(here.id, teams));
    const next: Record<string, Placement> = {};
    for (const p of list) {
      const share = shares.get(p.id);
      if (!share) continue;
      const had = placementOf(p.id, fam, teams);
      const on = [...had.teams.filter((t) => !within.has(t)), share.team];
      next[p.id] = { teams: on, specs: specsOn(p, on, { ...had.specs, [share.team]: share.spec }) };
    }
    await change(fam, next, `Dealt ${plural(list.length, 'person', 'people')} into ${listed(inside.map((t) => t.name))}`);
  };

  const me = meId ? byId.get(meId) : undefined;

  const elsewhere = (p: Person) => listed(tops.filter((t) => t.id !== (here && topOf(here.id)) && teamMembers(t, teams).includes(p.id)).map((t) => t.name));
  const byRole = (list: Person[], right: (p: Person) => ReactNode) =>
    [...ROLES, 'other'].map((role) => {
      const some = list.filter((p) => primaryRole(p) === role);
      return some.length === 0 ? null : (
        <section key={role} className="role">
          <h3>
            <span>{ROLE_WORDS[role]}</span>
          </h3>
          <ul>{some.map((p) => row(p, right(p)))}</ul>
        </section>
      );
    });

  const path: Team[] = [];
  for (let t = here; t; t = teams.find((x) => x.id === t!.parent)) {
    if (path.includes(t)) break;
    path.unshift(t);
  }
  const people_ = (n: number) => plural(n, 'person', 'people');
  const newTeam = (
    <button type="button" className="text-button" onClick={() => setOpen({ kind: 'new team' })}>
      new team
    </button>
  );

  // ---- The guild: its teams, and whoever is on none of them ----
  const guild = () => {
    const loose = people.filter((p) => !tops.some((t) => teamMembers(t, teams).includes(p.id)));
    return (
      <>
        <div className="page-head">
          <h1>Roster</h1>
          {/* With no teams yet the list of everyone is all there is, and it offers the first one itself. */}
          {tops.length > 0 && (
            <div className="page-tools">
              <div className="segmented" role="radiogroup" onKeyDown={moveChoice} aria-label="Roster view">
                {(['teams', 'everyone'] as const).map((v) => (
                  <button key={v} type="button" role="radio" aria-checked={view === v} tabIndex={view === v ? 0 : -1} onClick={() => setView(v)}>
                    {v === 'everyone' ? `everyone (${people.length})` : v}
                  </button>
                ))}
              </div>
              {admin && newTeam}
            </div>
          )}
        </div>
        {view === 'everyone' || tops.length === 0 ? (
          <Everyone board={board} flag={flag} onOpen={setOpen} />
        ) : (
          <>
            {looking && (
              <div className="roster-bar">
                <div className="segmented small" role="radiogroup" onKeyDown={moveChoice} aria-label="Teams that need">
                  {[null, ...ROLES].map((x) => (
                    <button key={x ?? 'any'} type="button" role="radio" aria-checked={filter.role === x} tabIndex={filter.role === x ? 0 : -1} onClick={() => setFilter((f) => ({ ...f, role: x }))}>
                      {x ? `needs ${aRole(x)}` : 'any'}
                    </button>
                  ))}
                </div>
                {me && Object.keys(me.marks).length > 0 ? (
                  <button type="button" className="toggle" aria-pressed={filter.fits} onClick={() => setFilter((f) => ({ ...f, fits: !f.fits }))}>
                    fits my hours
                  </button>
                ) : (
                  <button type="button" className="text-button" onClick={onHours}>
                    add your hours
                  </button>
                )}
                {teams.some((t) => t.recruit?.status === 'recruiting') && (
                  <button type="button" className="toggle" aria-pressed={filter.recruiting} onClick={() => setFilter((f) => ({ ...f, recruiting: !f.recruiting }))}>
                    recruiting
                  </button>
                )}
              </div>
            )}
            <ul className="team-list">
              {shownTops.map((t) => {
                const n = teamMembers(t, teams).length;
                const groups = childTeams(t.id, teams);
                const times = runs(t.id);
                return (
                  <li key={t.id}>
                    <button type="button" className="team-row" onClick={() => onAt(t.id)}>
                      <span className="team-row-name">
                        {t.name}
                        {t === mine && <span className="muted seat-you">yours</span>}
                      </span>
                      <span className="muted team-row-when">
                        {times.map((x) => (
                          <span key={x.run.owner}>{runWhen(x, zone, poll.realm)}</span>
                        ))}
                        {groups.length > 0 && <span>{listed(groups.map((g) => g.name))}</span>}
                      </span>
                      <span className="team-row-full">
                        <RoleSeats have={countsOf(t.id)} want={t.size ? seatsFor(t.size, t.makeup) : null} />
                        {looksFor(t) && <span className="moon">{looksFor(t)}</span>}
                      </span>
                      <span className="team-row-n">{t.size ? `${n}/${t.size}` : n}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {shownTops.length === 0 && <p className="empty">No team matches.</p>}
            <section className="loose">
              <h2>On no team</h2>
              {loose.length === 0 ? (
                <p className="muted">Everyone has a team.</p>
              ) : (
                <div className="roster-cols" data-stack>
                  {byRole(loose, (p) => <span className="lamp">{flag(p)}</span>)}
                </div>
              )}
              {admin && (
                <button type="button" className="text-button" onClick={() => setOpen({ kind: 'add' })}>
                  add someone
                </button>
              )}
            </section>
          </>
        )}
      </>
    );
  };

  // ---- One roster: all of it by role, or its groups side by side ----
  const team = (t: Team) => {
    const on = members(t.id);
    const parent = teams.find((x) => x.id === t.parent);
    const outside = people.filter((p) => !on.some((m) => m.id === p.id));
    // For a group, whoever is on the team around it comes before the rest of the guild.
    const near = parent ? outside.filter((p) => teamMembers(parent, teams).includes(p.id)) : [];
    const far = outside.filter((p) => !near.includes(p));
    const ungrouped = on.filter((p) => !groupOf(p.id, t));
    const picks: [string, string][] = showGroups
      ? [
          ...inside.map((g): [string, string] => [g.id, `${g.name} ${teamMembers(g, teams).length}${g.size ? `/${g.size}` : ''}`]),
          ...(ungrouped.length ? [['loose', `no group ${ungrouped.length}`] as [string, string]] : []),
        ]
      : admin
        ? [['team', `${t.name} ${on.length}${t.size ? `/${t.size}` : ''}`], ['others', `others ${outside.length}`]]
        : [];
    const shown = picks.some(([k]) => k === column) ? column : showGroups ? ((inside.find((g) => meId && teamMembers(g, teams).includes(meId)) ?? inside[0]).id) : 'team';
    return (
      <>
        {/* Every team, always in sight: the roster opens on your own, and the others are a tap away. */}
        <nav className="team-nav" aria-label="Teams">
          <button type="button" className="chip" onClick={() => onAt('guild')}>
            all teams
          </button>
          {tops.map((x) => (
            <button key={x.id} type="button" className="chip" aria-current={x.id === path[0].id ? 'true' : undefined} onClick={() => onAt(x.id)}>
              {x.name}
            </button>
          ))}
        </nav>
        {path.length > 1 && (
          <nav className="crumbs" aria-label="Part of">
            {path.slice(0, -1).map((x) => (
              <button key={x.id} type="button" className="text-button" onClick={() => onAt(x.id)}>
                {x.name}
              </button>
            ))}
          </nav>
        )}
        <div className="page-head">
          <h1>{t.name}</h1>
          <div className="page-tools">
            {inside.length > 0 && (
              <div className="segmented" role="radiogroup" onKeyDown={moveChoice} aria-label="Show the roster as">
                {[false, true].map((v) => (
                  <button key={String(v)} type="button" role="radio" aria-checked={showGroups === v} tabIndex={showGroups === v ? 0 : -1} onClick={() => setDivided(v)}>
                    {v ? 'groups' : 'whole team'}
                  </button>
                ))}
              </div>
            )}
            {admin && (
              <button type="button" className="button small" onClick={() => setOpen({ kind: 'team', id: t.id })}>
                times and settings
              </button>
            )}
          </div>
        </div>
        <div className="team-facts">{facts(t, true)}</div>
        {admin && (
          <div className="roster-tools">
            {inside.length === 0 && on.length > 1 && (
              <button type="button" className="text-button" onClick={() => setOpen({ kind: 'divide', id: t.id })}>
                divide into groups
              </button>
            )}
            {showGroups && inside.length > 1 && (
              <button
                type="button"
                className="text-button"
                onBlur={() => setArmed(false)}
                onClick={() => {
                  if (!armed) return setArmed(true);
                  setArmed(false);
                  void deal();
                }}
              >
                {armed ? 'tap again to reshuffle everyone' : 'rebalance the groups'}
              </button>
            )}
          </div>
        )}
        {picks.length > 1 && (
          <div className="segmented roster-pick" role="radiogroup" onKeyDown={moveChoice} aria-label="Show">
            {picks.map(([k, label]) => (
              <button key={k} type="button" role="radio" aria-checked={shown === k} tabIndex={shown === k ? 0 : -1} onClick={() => setColumn(k)}>
                {label}
              </button>
            ))}
          </div>
        )}
        {showGroups ? (
          <div className="roster-cols" style={{ '--cols': Math.min(inside.length + (ungrouped.length ? 1 : 0), 4) } as React.CSSProperties}>
            {inside.map((g) => (
              <div key={g.id} className="team-col" data-shown={shown === g.id || undefined} {...dropOn(g.id)}>
                <header className="team-col-head">
                  <h2>
                    <button type="button" className="team-open" onClick={() => onAt(g.id)}>
                      {g.name}
                    </button>
                  </h2>
                  {facts(g, false)}
                </header>
                {[...ROLES, 'other'].map((role) => roleList(g.id, role, (p) => <span className="lamp">{flag(p, g.id)}</span>))}
              </div>
            ))}
            {(ungrouped.length > 0 || drag) && (
              <div className="team-col" data-shown={shown === 'loose' || undefined} {...dropOn('loose')}>
                <header className="team-col-head">
                  <h2>No group</h2>
                </header>
                {byRole(ungrouped, (p) => <span className="lamp">{flag(p)}</span>)}
              </div>
            )}
          </div>
        ) : (
          <div className="roster-cols" data-pick={shown} style={{ '--cols': admin ? 4 : 3 } as React.CSSProperties}>
            {[...ROLES, 'other'].map((role) =>
              roleList(t.id, role, (p) => {
                const warn = flag(p, t.id);
                const g = groupOf(p.id, t);
                const there = g && primaryRole(onTeam(byId.get(p.id)!, g.specByMember?.[p.id]));
                return (
                  <>
                    {warn && <span className="lamp">{warn}</span>}
                    {g && (there === role ? <span>{g.name}</span> : <span className="moon">{`${there} in ${g.name}`}</span>)}
                    {!g && inside.length > 0 && <span>no group</span>}
                  </>
                );
              }),
            )}
            {admin && (
              <div className="team-col others" {...dropOn(null)}>
                <header className="team-col-head">
                  <h2>Not on {t.name}</h2>
                </header>
                {near.length > 0 && (
                  <section className="role">
                    <h3>
                      <span>{parent!.name}</span>
                    </h3>
                    <ul>{near.map((p) => row(p, groupOf(p.id, parent!)?.name ?? primaryRole(p)))}</ul>
                  </section>
                )}
                {far.length === 0 && near.length === 0 && <p className="muted">Everyone is on it.</p>}
                {byRole(far, (p) => elsewhere(p) || <span className="lamp">{flag(p)}</span>)}
                <button type="button" className="text-button" onClick={() => setOpen({ kind: 'add' })}>
                  add someone
                </button>
              </div>
            )}
          </div>
        )}
        {on.length > 0 && <Composition people={on} classes={poll.classes} />}
        <p className="visually-hidden" aria-live="polite">
          {people_(on.length)} on {t.name}
        </p>
      </>
    );
  };

  return (
    <div className="roster">
      {here ? team(here) : guild()}

      {open?.kind === 'person' && byId.get(open.id) && <PersonSheet key={open.id} board={board} person={byId.get(open.id)!} onClose={() => setOpen(null)} />}
      {open?.kind === 'seat' && <SeatSheet board={board} team={open.team} role={open.role} onClose={() => setOpen(null)} />}
      {open?.kind === 'team' && teams.some((t) => t.id === open.id) && <TeamSheet key={open.id} board={board} team={teams.find((t) => t.id === open.id)!} onClose={() => setOpen(null)} />}
      {open?.kind === 'new team' && (
        <NewTeamSheet
          board={board}
          onClose={() => setOpen(null)}
          onMade={(id, divide) => {
            setDivided(false);
            onAt(id);
            setOpen(divide ? { kind: 'divide', id } : null);
          }}
        />
      )}
      {open?.kind === 'divide' && teams.some((t) => t.id === open.id) && (
        <DivideSheet
          board={board}
          team={teams.find((t) => t.id === open.id)!}
          onClose={() => setOpen(null)}
          onDone={() => {
            setDivided(true);
            setOpen(null);
          }}
        />
      )}
      {open?.kind === 'add' && (
        <Sheet title="Add someone" onClose={() => setOpen(null)}>
          <PersonForm
            poll={poll}
            submitLabel="add to the guild"
            onCancel={() => setOpen(null)}
            onSubmit={async (input) => {
              const name = (input.name ?? '').trim();
              onState((await Effect.runPromise(api.addPerson(poll.id, admin!, { ...input, name }))).state);
              setOpen(null);
              say(`Added ${name}. They take the name over when they sign in.`);
            }}
          />
        </Sheet>
      )}
    </div>
  );
}

const today_ = (tz: string) => {
  const t = today(tz);
  return `${t.y}-${String(t.m).padStart(2, '0')}-${String(t.d).padStart(2, '0')}`;
};

/** Everyone in the guild, to search and narrow. */
function Everyone({ board, flag, onOpen }: { board: Board; flag: (p: Person) => string; onOpen: (o: Open) => void }) {
  const { state, admin, meId, absences } = board;
  const { people, teams } = state;
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const tests: Record<Filter, [string, (p: Person) => boolean]> = {
    all: ['all', () => true],
    loose: ['no team', (p) => !teams.some((t) => t.members.includes(p.id))],
    hours: ['no hours', (p) => Object.keys(p.marks).length === 0],
    away: ['away', (p) => (absences[p.id] ?? []).length > 0],
    unlinked: ['not on Discord', (p) => !p.discord],
    levelling: ['levelling', (p) => p.level60 === false],
  };
  const q = query.trim().toLowerCase();
  const shown = people
    .filter(tests[filter][1])
    .filter((p) => !q || [p.name, p.cls, ...p.specs, p.spec, ...p.alts.flatMap((a) => [a.name, a.cls])].join(' ').toLowerCase().includes(q))
    .sort((a, b) => a.name.localeCompare(b.name));
  const teamsOf = (p: Person) => teams.filter((t) => t.members.includes(p.id)).map((t) => t.name).join(', ');
  return (
    <>
      <div className="roster-bar">
        <input type="search" className="roster-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="name, class or spec" aria-label="Search people" autoComplete="off" />
        {admin && (
          <button type="button" className="button small" onClick={() => onOpen({ kind: 'add' })}>
            add someone
          </button>
        )}
        {admin && !teams.length && (
          <button type="button" className="button small primary" onClick={() => onOpen({ kind: 'new team' })}>
            new team
          </button>
        )}
      </div>
      {admin && (
        <div className="day-chips roster-tops" role="radiogroup" onKeyDown={moveChoice} aria-label="Show">
          {(Object.keys(tests) as Filter[]).map((k) => {
            const n = people.filter(tests[k][1]).length;
            if (k !== 'all' && n === 0) return null;
            return (
              <button key={k} type="button" role="radio" className="toggle" aria-checked={filter === k} aria-pressed={filter === k} tabIndex={filter === k ? 0 : -1} onClick={() => setFilter(k)}>
                {tests[k][0]}
                {k !== 'all' && ` ${n}`}
              </button>
            );
          })}
        </div>
      )}
      <ul className="everyone">
        {shown.map((p) => (
          <li key={p.id}>
            <button type="button" className="seat-row" onClick={() => onOpen({ kind: 'person', id: p.id })}>
              <Who p={p} />
              <span className="muted seat-spec">{p.specs.join(' / ') || p.spec}</span>
              {p.id === meId && <span className="muted seat-you">you</span>}
              <span className="seat-note">{flag(p) ? <span className="lamp">{flag(p)}</span> : teamsOf(p) || 'no team'}</span>
            </button>
          </li>
        ))}
      </ul>
      {shown.length === 0 && <p className="empty">{people.length ? 'No one matches.' : 'No one here yet. Share the link to invite people.'}</p>}
    </>
  );
}
