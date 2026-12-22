import * as Effect from 'effect/Effect';
import { useContext, useMemo, useState, type DragEvent, type ReactNode } from 'react';
import type { Grid } from '../core/grid';
import type { Person, Poll, PollState } from '../core/types';
import type { Absence } from '../core/absence';
import { currentAbsences } from '../core/absence';
import { ROLES, classLabel, rolesFor } from '../core/classes';
import { absenceRange, formatRange, plural, serverTime, weekdayName } from '../core/format';
import { raidsOf } from '../core/event';
import { rebalance } from '../core/rebalance';
import { type Placement, type RosterChange, familyOf, placementOf } from '../core/roster';
import { seatsFor } from '../core/seating';
import { type Team, childTeams, teamClashes, teamMembers, teamSpots } from '../core/team';
import { type TeamFilter, type TeamRun, flexRoles, hoursFit, matchesFilter, onTeam, primaryRole, teamRuns, teamSummary } from '../core/teamview';
import { localTime, today } from '../core/time';
import { AbsencesContext } from './Absences';
import { ApiError, api } from './api';
import { classStyle } from './ClassPicker';
import { moveChoice } from './moveChoice';
import { PersonForm } from './Organizer';
import { PersonSheet } from './PersonSheet';
import { SeatSheet } from './SeatSheet';
import { Sheet } from './Sheet';
import { NewTeamSheet, TeamSheet } from './TeamSheet';
import { useSay } from './Toast';
import './roster.css';

// The guild's people, once: a team and the teams inside it side by side, and everyone on none of them. The
// same people read a second way, as the whole team by role. Someone's sheet, a seat's list of who could take it and a mouse's drag all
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
  onPerson: (p: Person) => void;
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
  leave: (person: Person, family: string) => Promise<void>;
  setSpec: (person: Person, team: string, spec: string) => Promise<void>;
}

export type Open =
  | { kind: 'person'; id: string }
  | { kind: 'seat'; team: string; role: string }
  | { kind: 'team'; id: string }
  | { kind: 'new team' }
  | { kind: 'add' }
  | null;

type Lens = 'groups' | 'whole';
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
  onPerson,
  onRemove,
  onAbsences,
  onOpenRaid,
  onHours,
}: Pick<Board, 'poll' | 'state' | 'grid' | 'zone' | 'admin' | 'maker' | 'meId' | 'onState' | 'onPerson' | 'onRemove' | 'onAbsences' | 'onOpenRaid' | 'onHours'>) {
  const say = useSay();
  const allAbsences = useContext(AbsencesContext);
  const { teams, people } = state;
  const byId = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  const tops = teams.filter((t) => !t.parent || !teams.some((x) => x.id === t.parent));
  const mineFirst = tops.find((t) => meId && teamMembers(t, teams).includes(meId)) ?? tops[0];
  const [family, setFamily] = useState<string | undefined>(mineFirst?.id);
  const [view, setView] = useState<'teams' | 'everyone'>(tops.length ? 'teams' : 'everyone');
  const [lens, setLens] = useState<Lens>('groups');
  const [column, setColumn] = useState<string>('');
  const [open, setOpen] = useState<Open>(null);
  const [filter, setFilter] = useState<TeamFilter>({ role: null, fits: false, recruiting: false });
  // Choosing a team, for anyone without one: which could use you, and when. The board shows one of those.
  const looking = !admin && teams.length > 1;
  const shownTops = looking && (filter.role || filter.fits || filter.recruiting)
    ? tops.filter((t) => [t, ...childTeams(t.id, teams)].some((x) => matchesFilter(teamSummary(state, x, { meId }), filter)))
    : tops;
  const top = shownTops.find((t) => t.id === family) ?? shownTops.find((t) => t === mineFirst) ?? shownTops[0] ?? mineFirst;
  const inside = top ? childTeams(top.id, teams) : [];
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
  const runs = (id: string) => {
    const team = teams.find((t) => t.id === id);
    return team ? teamRuns(state, team).filter((r) => r.recurring).sort((a, b) => (a.next?.start ?? Infinity) - (b.next?.start ?? Infinity)) : [];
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
    poll, state, grid, zone, admin, maker, meId, absences, onState, onPerson, onRemove, onAbsences, onOpenRaid, onHours,
    runs, members, top: topOf, place, change,
    join: (p, id, role) => {
      const real = byId.get(p.id) ?? p;
      const fam = topOf(id);
      const had = placementOf(p.id, fam, teams);
      const staying = had.teams.includes(id) && !role;
      // Picked for the whole team while already in one of its groups: only the role there changes.
      const on = id === fam && had.teams.length > 0 ? had.teams : [id];
      const spec = specFor(real, role);
      const lead = role ? spec : had.specs[id];
      const next: Placement = staying ? had : { teams: on, specs: specsOn(real, on, { ...had.specs, [id]: lead }) };
      const as = role ?? primaryRole(onTeam(real, lead));
      const isNew = !had.teams.some((t) => on.includes(t));
      return change(fam, { [p.id]: next }, `${p.name}: ${as} in ${teamName(id)}`, isNew ? heldFor(id, as) : undefined);
    },
    leave: (p, fam) => {
      const nights = coming(p, fam);
      return change(fam, { [p.id]: { teams: [], specs: {} } }, `${p.name} is off ${teamName(fam)}${nights ? `, and off ${plural(nights, 'night')} they’d answered for` : ''}`);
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
      if (fit.kind === 'partial') return `free for part of ${day}`;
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
            if (!p || !top) return;
            if (id === null) {
              if (placementOf(p.id, top.id, teams).teams.length > 0) void board.leave(p, top.id);
              return;
            }
            const on = teamMembers(teams.find((t) => t.id === id)!, teams).includes(p.id);
            const spec = specFor(p, role);
            if (role && !spec && (on || id === top.id)) return say(`${p.name} has no ${role} spec`);
            const now = primaryRole(onTeam(p, teams.find((t) => t.id === id)?.specByMember?.[p.id]));
            if (on && (!role || role === now)) return;
            void board.join(p, id, spec ? role : undefined);
          },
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

  const head = (t: Team) => {
    const list = members(t.id);
    const counts = Object.fromEntries(ROLES.map((r) => [r, list.filter((p) => primaryRole(p) === r).length]));
    const want = t.size ? seatsFor(t.size, t.makeup) : null;
    const times = runs(t.id);
    const rc = t.recruit;
    const clash = clashes.get(t.id) ?? [];
    return (
      <header className="team-col-head">
        <h2>
          {/* Everyone can open it: an officer to change it, anyone else for who to ask. */}
          <button type="button" className="team-open" onClick={() => setOpen({ kind: 'team', id: t.id })}>
            {t.name}
          </button>
        </h2>
        {times.map((r) => (
          <p key={r.run.owner} className="muted">
            {times.length > 1 && `${r.run.name}: `}
            {runWhen(r, zone, poll.realm)}
          </p>
        ))}
        {times.length === 0 && <p className="muted">no regular time yet</p>}
        <RoleSeats have={counts} want={want} />
        {rc && rc.status !== 'closed' && (
          <p className="recruit-line">
            {rc.status === 'subs' ? 'substitutes welcome' : `recruiting ${listed(rc.roles.map((r) => ROLE_WORDS[r])) || 'any role'}`}
          </p>
        )}
        {admin && clash.length > 0 && (
          <p className="error">
            {listed([...new Set(clash.map((c) => byId.get(c.person)?.name ?? ''))])} also in {listed([...new Set(clash.map((c) => c.team.name))])} then
          </p>
        )}
      </header>
    );
  };

  const deal = async () => {
    if (!top) return;
    const list = teamMembers(top, teams).map((id) => byId.get(id)).filter((p): p is Person => Boolean(p));
    const now = Object.fromEntries(
      list.map((p) => {
        const at = teams.find((t) => t.id === place(p.id, top.id));
        return [p.id, primaryRole(onTeam(p, at?.specByMember?.[p.id]))];
      }),
    );
    const shares = rebalance(list, inside, Object.fromEntries(inside.map((t) => [t.id, runs(t.id).map((r) => r.run.raid)])), poll, now);
    const next: Record<string, Placement> = {};
    for (const p of list) {
      const share = shares.get(p.id);
      const had = placementOf(p.id, top.id, teams);
      if (!share) continue;
      next[p.id] = { teams: [share.team], specs: specsOn(p, [share.team], { [top.id]: had.specs[top.id], [share.team]: share.spec }) };
    }
    await change(top.id, next, `Dealt ${plural(list.length, 'person', 'people')} into ${plural(inside.length, 'team')}`);
  };

  const me = meId ? byId.get(meId) : undefined;

  const columns = inside.length ? inside : top ? [top] : [];
  const shownColumn = columns.some((t) => t.id === column) || column === 'none' ? column : (columns.find((t) => meId && teamMembers(t, teams).includes(meId)) ?? columns[0])?.id ?? 'none';
  const loose = top ? people.filter((p) => !teamMembers(top, teams).includes(p.id)) : people;
  const onlyTop = top && inside.length ? top.members.filter((id) => !inside.some((t) => teamMembers(t, teams).includes(id))).map((id) => byId.get(id)).filter((p): p is Person => Boolean(p)) : [];
  const elsewhere = (p: Person) => tops.find((t) => t.id !== top?.id && teamMembers(t, teams).includes(p.id))?.name;
  const canAlso = (p: Person) => {
    const also = flexRoles(p, primaryRole(p));
    return also.length ? `can ${also.map((r) => (r === 'healer' ? 'heal' : r)).join(' or ')}` : '';
  };

  return (
    <div className="roster">
      <div className="page-head">
        <h1>Roster</h1>
        {teams.length > 0 && (
          <div className="segmented" role="radiogroup" onKeyDown={moveChoice} aria-label="Roster view">
            {(['teams', 'everyone'] as const).map((v) => (
              <button key={v} type="button" role="radio" aria-checked={view === v} tabIndex={view === v ? 0 : -1} onClick={() => setView(v)}>
                {v === 'everyone' ? `everyone (${people.length})` : v}
              </button>
            ))}
          </div>
        )}
      </div>

      {view === 'everyone' || !top ? (
        <Everyone board={board} flag={flag} onOpen={setOpen} />
      ) : (
        <>
          {looking && (
            <div className="roster-bar">
              <div className="segmented small" role="radiogroup" onKeyDown={moveChoice} aria-label="Teams that need">
                {[null, ...ROLES].map((r) => (
                  <button key={r ?? 'any'} type="button" role="radio" aria-checked={filter.role === r} tabIndex={filter.role === r ? 0 : -1} onClick={() => setFilter((f) => ({ ...f, role: r }))}>
                    {r ? `needs ${aRole(r)}` : 'any'}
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
          {(tops.length > 1 || shownTops.length === 0) && (
            <div className="day-chips roster-tops">
              {shownTops.map((t) => (
                <button key={t.id} type="button" className="chip" aria-pressed={t.id === top.id} onClick={() => setFamily(t.id)}>
                  {t.name}
                </button>
              ))}
              {shownTops.length === 0 && <p className="empty">No team matches.</p>}
            </div>
          )}
          {shownTops.length > 0 && (<>
          <div className="roster-bar">
            {inside.length > 0 && (
              <div className="segmented" role="radiogroup" onKeyDown={moveChoice} aria-label="Show the team as">
                <button type="button" role="radio" aria-checked={lens === 'groups'} tabIndex={lens === 'groups' ? 0 : -1} onClick={() => setLens('groups')}>
                  {inside.length === 1 ? inside[0].name : inside.every((t) => t.size && t.size === inside[0].size) ? `${inside.length === 2 ? 'two' : inside.length} ${inside[0].size}s` : `${inside.length} groups`}
                </button>
                <button type="button" role="radio" aria-checked={lens === 'whole'} tabIndex={lens === 'whole' ? 0 : -1} onClick={() => setLens('whole')}>
                  {top.size ? `all ${top.size}` : 'everyone on it'}
                </button>
              </div>
            )}
            {admin && (
              <div className="roster-tools">
                {inside.length > 1 && lens === 'groups' && (
                  <button
                    type="button"
                    className="button small"
                    onBlur={() => setArmed(false)}
                    onClick={() => {
                      if (!armed) return setArmed(true);
                      setArmed(false);
                      void deal();
                    }}
                  >
                    {armed ? 'tap again to reshuffle' : 'rebalance'}
                  </button>
                )}
                <button type="button" className="text-button" onClick={() => setOpen({ kind: 'new team' })}>
                  new team
                </button>
              </div>
            )}
          </div>

          {inside.length > 0 && lens === 'whole' ? (
            <>
              {head(top)}
              <div className="roster-cols" data-stack>
                {[...ROLES, 'other'].map((role) =>
                  roleList(top.id, role, (p) => {
                    const at = teams.find((t) => t.id === place(p.id, top.id));
                    if (!at || at.id === top.id) return 'no group';
                    const there = primaryRole(onTeam(byId.get(p.id)!, at.specByMember?.[p.id]));
                    return there === role ? at.name : <span className="moon">{`${there} in ${at.name}`}</span>;
                  }),
                )}
              </div>
            </>
          ) : (
            <>
              <div className="segmented roster-pick" role="radiogroup" onKeyDown={moveChoice} aria-label="Team">
                {columns.map((t) => (
                  <button key={t.id} type="button" role="radio" aria-checked={shownColumn === t.id} tabIndex={shownColumn === t.id ? 0 : -1} onClick={() => setColumn(t.id)}>
                    {t.name} {teamMembers(t, teams).length}
                    {t.size > 0 && `/${t.size}`}
                  </button>
                ))}
                <button type="button" role="radio" aria-checked={shownColumn === 'none'} tabIndex={shownColumn === 'none' ? 0 : -1} onClick={() => setColumn('none')}>
                  {tops.length > 1 ? 'others' : 'no team'} {loose.length + onlyTop.length}
                </button>
              </div>
              <div className="roster-cols" style={{ '--cols': Math.min(columns.length + 1, 4) } as React.CSSProperties}>
                {columns.map((t) => (
                  <div key={t.id} className="team-col" data-shown={shownColumn === t.id || undefined} {...dropOn(t.id)}>
                    {head(t)}
                    {[...ROLES, 'other'].map((role) => roleList(t.id, role, (p) => <span className="lamp">{flag(p, t.id)}</span>))}
                  </div>
                ))}
                <div className="team-col" data-shown={shownColumn === 'none' || undefined} {...dropOn(null)}>
                  {onlyTop.length > 0 && (
                    <section className="role">
                      <h3>
                        <span>{top.name}, no group</span>
                      </h3>
                      <ul>{onlyTop.map((p) => row(p, primaryRole(p)))}</ul>
                    </section>
                  )}
                  <header className="team-col-head">
                    <h2>{tops.length > 1 ? 'Everyone else' : 'No team'}</h2>
                  </header>
                  {loose.length === 0 && <p className="muted">Everyone has a place.</p>}
                  {[...ROLES, 'other'].map((role) => {
                    const list = loose.filter((p) => primaryRole(p) === role);
                    return list.length === 0 ? null : (
                      <section key={role} className="role">
                        <h3>
                          <span>{ROLE_WORDS[role]}</span>
                        </h3>
                        <ul>{list.map((p) => row(p, elsewhere(p) ?? (flag(p) || canAlso(p))))}</ul>
                      </section>
                    );
                  })}
                  {admin && (
                    <button type="button" className="text-button" onClick={() => setOpen({ kind: 'add' })}>
                      add someone
                    </button>
                  )}
                </div>
              </div>
            </>
          )}
          </>)}
        </>
      )}

      {open?.kind === 'person' && byId.get(open.id) && <PersonSheet key={open.id} board={board} person={byId.get(open.id)!} onClose={() => setOpen(null)} />}
      {open?.kind === 'seat' && <SeatSheet board={board} team={open.team} role={open.role} onClose={() => setOpen(null)} />}
      {open?.kind === 'team' && teams.some((t) => t.id === open.id) && <TeamSheet key={open.id} board={board} team={teams.find((t) => t.id === open.id)!} onClose={() => setOpen(null)} />}
      {open?.kind === 'new team' && (
        <NewTeamSheet
          board={board}
          onClose={() => setOpen(null)}
          onMade={(id) => {
            setFamily(id);
            setLens('groups');
            setView('teams');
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
