import { useId, useState } from 'react';
import type { Grid } from '../core/grid';
import type { Person, Poll, PollState } from '../core/types';
import { type Team, childTeams, memberSubTeams, orderedTeams, teamClashes, teamDescendants, teamMembers } from '../core/team';
import { ROLES, rolesFor } from '../core/classes';
import { seatsFor } from '../core/seating';
import { formatDate, formatDuration, formatRange, plural, weekdayName } from '../core/format';
import { localTime } from '../core/time';
import { eventKey, roster } from '../core/signup';
import { api } from './api';
import { BestTimes } from './BestTimes';
import { ClassName, classStyle } from './ClassPicker';
import { Composition } from './Composition';
import { ClassIcon, RoleIcon } from './icons';
import { RaidSize } from './RaidSize';
import { type RaidOf, nightsOf } from '../core/event';
import { scheduleFit, teamSchedule } from '../core/fit';
import { AddSomeone, NotJoined } from './AddPerson';
import { ROLE_TITLES, flexRoles, primaryRole } from './roles';
import { TeamTime } from './TeamTime';
import { FitChips, WhoFits, nightLabels } from './WhoFits';

// Raid teams: the guild's rosters. Each team groups its people into Tanks / Healers / DPS, shows any
// linked scheduled raids (linking straight to the Raids tab to sign up), and lets organizers find the
// best time from that roster's hours.

type Draft = Pick<Team, 'name' | 'members' | 'size' | 'makeup' | 'closed' | 'parent'>;

function sizeLine(t: Pick<Team, 'size' | 'makeup'>, count: number): string {
  if (!t.size) return `${plural(count, 'person', 'people')} on team · any size`;
  const s = seatsFor(t.size, t.makeup);
  return `${count} of ${t.size} on team · ${s.tank}/${s.healer}/${s.dps}`;
}

/** Hours marked available, which helps when picking people who play a lot. */
function freeHours(p: Person, slot: number): string {
  if (Object.keys(p.marks).length === 0) return 'no hours yet';
  const n = Object.values(p.marks).filter((m) => m === 2).length;
  return n ? `${formatDuration(n * slot)} free` : 'only if needed';
}

export function TeamsPanel({
  poll,
  state,
  grid,
  zone,
  admin,
  meId,
  nameOf,
  onState,
  onOpenRaid,
}: {
  poll: Poll;
  state: PollState;
  grid: Grid;
  zone: string;
  admin?: string;
  meId?: string;
  nameOf: (id: string) => string;
  onState: (state: PollState) => void;
  onOpenRaid?: (owner: string) => void;
}) {
  const [making, setMaking] = useState(false);
  const [adding, setAdding] = useState(false);
  const [justAdded, setJustAdded] = useState('');
  const clashes = teamClashes(state.teams);
  // Include everyone on the roster (including Discord walk-ups without chart hours), people with hours first.
  const allPeople = [...state.people].sort((a, b) => {
    const aHas = Object.keys(a.marks).length > 0 ? 0 : 1;
    const bHas = Object.keys(b.marks).length > 0 ? 0 : 1;
    return aHas - bHas || a.name.localeCompare(b.name);
  });
  const byId = new Map(state.teams.map((t) => [t.id, t]));
  const roots = state.teams.filter((t) => !t.parent || !byId.has(t.parent) || t.parent === t.id);
  const subCount = state.teams.length - roots.length;
  const assignedIds = new Set(state.teams.flatMap((t) => teamMembers(t, state.teams)));
  const unassigned = state.people.filter((p) => !assignedIds.has(p.id));

  return (
    <div className="teams">
      <div className="teams-bar">
        {state.teams.length > 0 ? (
          <p className="teams-summary">
            {plural(state.teams.length, 'team')}
            {subCount > 0 && <span className="muted"> ({plural(subCount, 'sub-group')})</span>} ·{' '}
            {plural(assignedIds.size, 'person', 'people')} assigned
            {unassigned.length > 0 && <span className="muted"> · {unassigned.length} unassigned</span>}
          </p>
        ) : admin ? (
          <p className="hint">
            Split your guild into raid teams—and nest sub-groups (like two 10-mans inside a 20-man, or two 20-mans
            inside a 40-man) so larger rosters roll up automatically.
          </p>
        ) : (
          <p className="empty">No raid teams yet. The organizer makes them from the guild roster.</p>
        )}
        {admin && (
          <div className="teams-bar-actions">
            {!making && (
              <button type="button" className="button small" onClick={() => setMaking(true)}>
                new team
              </button>
            )}
            <button
              type="button"
              className="button small"
              aria-expanded={adding}
              onClick={() => {
                setAdding((a) => !a);
                setJustAdded('');
              }}
            >
              add someone
            </button>
          </div>
        )}
      </div>

      {admin && adding && (
        <AddSomeone
          poll={poll}
          admin={admin}
          onState={onState}
          onAdded={(person) => {
            setAdding(false);
            setJustAdded(person.name);
          }}
          onCancel={() => setAdding(false)}
        />
      )}
      {admin && justAdded && (
        <p className="hint teams-added" role="status">
          Added {justAdded}. They’re not on a team yet.
        </p>
      )}

      {admin && making && (
        <section className="team">
          <TeamForm
            initial={{ name: `Team ${state.teams.length + 1}`, members: [], size: poll.size, makeup: poll.makeup, closed: false }}
            people={allPeople}
            teams={state.teams}
            poll={poll}
            admin={admin}
            zone={zone}
            onState={onState}
            submitLabel="make the team"
            onCancel={() => setMaking(false)}
            onSubmit={async (draft) => {
              onState(await api.saveTeam(poll.id, admin, draft));
              setMaking(false);
            }}
          />
        </section>
      )}

      {roots.map((t) => (
        <TeamCard
          key={t.id}
          team={t}
          depth={0}
          poll={poll}
          state={state}
          grid={grid}
          zone={zone}
          admin={admin}
          meId={meId}
          allPeople={allPeople}
          nameOf={nameOf}
          clashes={clashes}
          onState={onState}
          onOpenRaid={onOpenRaid}
        />
      ))}

      {state.teams.length > 0 && unassigned.length > 0 && (
        <details className="unassigned-pool">
          <summary>Not on a team yet ({unassigned.length})</summary>
          <ul className="unassigned-list">
            {unassigned.map((p) => (
              <li key={p.id}>
                <span className="roster-icon" style={classStyle(p.cls)}>
                  <ClassIcon cls={p.cls} />
                </span>
                <span className="roster-entry">
                  <span className="roster-line">
                    <span className="person-name">
                      {p.name}
                      {p.id === meId && <span className="muted"> (you)</span>}
                    </span>
                    <NotJoined person={p} />
                  </span>
                  <ClassName cls={p.cls} specs={p.specs} spec={p.spec} />
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function TeamCard({
  team,
  depth = 0,
  poll,
  state,
  grid,
  zone,
  admin,
  meId,
  allPeople,
  nameOf,
  clashes,
  onState,
  onOpenRaid,
}: {
  team: Team;
  depth?: number;
  poll: Poll;
  state: PollState;
  grid: Grid;
  zone: string;
  admin?: string;
  meId?: string;
  allPeople: Person[];
  nameOf: (id: string) => string;
  clashes: Map<string, { person: string; team: Team }[]>;
  onState: (state: PollState) => void;
  onOpenRaid?: (owner: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [addingSub, setAddingSub] = useState(false);
  const [finding, setFinding] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [timing, setTiming] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [length, setLength] = useState(poll.length);
  const [error, setError] = useState('');
  const children = childTeams(team.id, state.teams);
  const hasChildren = children.length > 0;
  const effectiveIds = teamMembers(team, state.teams);
  const inheritedIds = new Set(children.flatMap((c) => teamMembers(c, state.teams)));
  const members = effectiveIds
    .map((id) => state.people.find((p) => p.id === id))
    .filter((p): p is Person => Boolean(p));
  const teamClashList = clashes.get(team.id) ?? [];

  if (editing && admin) {
    return (
      <section className="team" data-sub={depth > 0 || undefined} aria-label={team.name}>
        <TeamForm
          initial={team}
          editingId={team.id}
          inheritedIds={inheritedIds}
          people={allPeople}
          teams={state.teams}
          poll={poll}
          admin={admin}
          zone={zone}
          onState={onState}
          schedule={teamSchedule(state, team)}
          submitLabel="save the team"
          onCancel={() => setEditing(false)}
          onSubmit={async (draft) => {
            onState(await api.saveTeam(poll.id, admin, draft, team.id));
            setEditing(false);
          }}
        />
      </section>
    );
  }

  const nowMs = Date.now();
  const schedule = teamSchedule(state, team, nowMs);
  const linkedRaids = schedule
    .map((r) => {
      const next = nightsOf(poll, r, nowMs, 4).find((n) => !n.off) ?? nightsOf(poll, r, nowMs, 1)[0];
      if (!next) return null;
      const ev = state.signups[eventKey(r.owner, next.night)];
      const seated = roster(state.people, ev, r.raid, r.seats, poll).seating.seated.length;
      const size = r.seats ? r.seats.size : poll.size;
      const t = localTime(next.start, zone);
      const when =
        r.mode === 'weekly'
          ? `${weekdayName(t.weekday, 'long')}s, ${formatRange(next.start, next.end, zone)}`
          : `${weekdayName(t.weekday, 'short')} ${formatDate(t, 'short')}, ${formatRange(next.start, next.end, zone)}`;
      return { owner: r.owner, name: r.name, when, seated, size, start: next.start };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => a.start - b.start);

  const want = team.size ? seatsFor(team.size, team.makeup) : null;
  const grouped = new Map<string, Person[]>();
  for (const r of ROLES) grouped.set(r, []);
  for (const p of members) {
    const r = primaryRole(p);
    if (!grouped.has(r)) grouped.set(r, []);
    grouped.get(r)!.push(p);
  }
  const roleCols = [...ROLES, ...(grouped.has('other') ? ['other'] : [])];
  // For organizers: the nights each member's hours say they can't make. No hours marked says nothing.
  const fits = new Map(admin ? members.map((p) => [p.id, scheduleFit(p, schedule, poll, nowMs)]) : []);
  const cantMake = (id: string) => {
    const fit = fits.get(id);
    if (!fit || fit.rank === 'no hours') return '';
    const labels = nightLabels(fit.nights, zone);
    return labels.filter((_, i) => fit.nights[i].fit === 'busy').join(', ');
  };
  // Who fits needs a night coming up to judge by.
  const comingNights = scheduleFit({ marks: {} }, schedule, poll, nowMs).nights.length > 0;
  const wideDps = (grouped.get('dps')?.length ?? 0) > 5;

  const defaultSubSize = team.size === 40 ? 20 : team.size === 20 ? 10 : 0;

  return (
    <section className="team" data-sub={depth > 0 || undefined} aria-label={team.name}>
      <div className="team-top">
        <div className="team-title-block">
          <div className="team-head">
            <h3>{team.name}</h3>
            <p className="team-size">
              {sizeLine(team, members.length)}
              {hasChildren && ` · ${plural(children.length, 'sub-group')}`}
              {team.closed && <span className="team-only"> · team only</span>}
            </p>
          </div>
          {members.length > 0 && <Composition people={members} classes={poll.classes} />}
        </div>
        {admin && (
          <div className="team-actions">
            <button type="button" className="button small" onClick={() => setEditing(true)}>
              change team
            </button>
            <button type="button" className="button small" onClick={() => setAddingSub((a) => !a)}>
              {addingSub ? 'cancel sub-group' : '+ sub-group'}
            </button>
            {members.length > 0 && (
              <button type="button" className="button small" aria-expanded={finding} onClick={() => setFinding((f) => !f)}>
                {finding ? 'hide best times' : team.raid ? 'find another time' : 'find a time'}
              </button>
            )}
            <button type="button" className="button small" aria-expanded={timing} onClick={() => setTiming((t) => !t)}>
              {team.raid ? 'change the time' : 'set a time'}
            </button>
            {team.raid &&
              (clearing ? (
                <span>
                  Clear {team.name}’s raid time?{' '}
                  <button
                    type="button"
                    className="button small danger"
                    onClick={async () => {
                      setError('');
                      try {
                        onState(await api.lockTeamRaid(poll.id, admin, team.id, null));
                        setTiming(false);
                      } catch (err) {
                        setError(err instanceof Error ? err.message : String(err));
                      }
                      setClearing(false);
                    }}
                  >
                    clear it
                  </button>{' '}
                  <button type="button" className="text-button" onClick={() => setClearing(false)}>
                    keep it
                  </button>
                </span>
              ) : (
                <button type="button" className="text-button" onClick={() => setClearing(true)}>
                  clear the time
                </button>
              ))}
            {deleting ? (
              <span>
                Delete {team.name}?{hasChildren ? ' Its sub-groups will stay as separate teams.' : ''}{' '}
                <button
                  type="button"
                  className="button small danger"
                  onClick={async () => {
                    try {
                      onState(await api.deleteTeam(poll.id, admin, team.id));
                    } catch (err) {
                      setError(err instanceof Error ? err.message : String(err));
                    }
                  }}
                >
                  delete it
                </button>{' '}
                <button type="button" className="text-button" onClick={() => setDeleting(false)}>
                  keep it
                </button>
              </span>
            ) : (
              <button type="button" className="text-button danger" onClick={() => setDeleting(true)}>
                delete team
              </button>
            )}
          </div>
        )}
      </div>

      {linkedRaids.length > 0 && (
        <div className="team-events">
          {linkedRaids.map((lr) => (
            <button
              key={lr.owner}
              type="button"
              className="team-event-pill"
              onClick={() => onOpenRaid?.(lr.owner)}
            >
              <span className="team-event-name">{lr.name}</span>
              <span className="muted">
                {' '}
                · {lr.when} · {lr.size ? `${lr.seated}/${lr.size}` : lr.seated} signed up →
              </span>
            </button>
          ))}
        </div>
      )}

      {admin && timing && (
        <TeamTime
          poll={poll}
          grid={grid}
          zone={zone}
          raid={team.raid}
          onCancel={() => setTiming(false)}
          onSave={async (raid) => {
            onState(await api.lockTeamRaid(poll.id, admin, team.id, raid));
            setTiming(false);
          }}
        />
      )}

      {members.length === 0 ? (
        <p className="empty">No one picked yet.</p>
      ) : (
        <>
          <div className="team-role-summary" aria-hidden="true">
            {ROLES.map((role) => {
              const count = grouped.get(role)?.length ?? 0;
              const target = want && role in want ? want[role as keyof typeof want] : undefined;
              const short = target !== undefined && count < target;
              return (
                <span key={role} className={short ? 'team-role-short' : undefined}>
                  {ROLE_TITLES[role].toLowerCase()} {count}
                  {target !== undefined && target > 0 ? `/${target}` : ''}
                </span>
              );
            })}
          </div>
          <div className="team-roles" data-wide-dps={wideDps || undefined}>
            {roleCols.map((role) => {
              const list = grouped.get(role) ?? [];
              const target = want && role in want ? want[role as keyof typeof want] : undefined;
              return (
                <div key={role} className="team-role-col" data-role={role} data-empty={list.length === 0 || undefined}>
                  <h4 className="team-role-head">
                    <RoleIcon role={role} />
                    <span>{ROLE_TITLES[role] ?? role}</span>
                    <span className="team-role-count">
                      {list.length}
                      {target !== undefined && target > 0 ? `/${target}` : ''}
                    </span>
                  </h4>
                  {list.length === 0 ? (
                    <p className="team-role-empty">—</p>
                  ) : (
                    <ul className="team-roster">
                      {list.map((p) => {
                        const flex = flexRoles(p, role);
                        const subs = hasChildren ? memberSubTeams(p.id, team.id, state.teams) : [];
                        return (
                          <li key={p.id}>
                            <span className="roster-icon" style={classStyle(p.cls)}>
                              <ClassIcon cls={p.cls} />
                            </span>
                            <span className="roster-entry">
                              <span className="roster-line">
                                <span className="person-name">
                                  {p.name}
                                  {p.id === meId && <span className="muted"> (you)</span>}
                                </span>
                                {subs.map((s) => (
                                  <span key={s.id} className="subgroup-tag">
                                    {s.name}
                                  </span>
                                ))}
                                {flex.length > 0 && <span className="flex-tag">flex {flex.join('/')}</span>}
                                <NotJoined person={p} />
                                {cantMake(p.id) && <span className="cant-tag">can’t make {cantMake(p.id)}</span>}
                              </span>
                              <ClassName cls={p.cls} specs={p.specs} spec={p.spec} />
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      {teamClashList.length > 0 && (
        <p className="error team-clash">
          {[...new Set(teamClashList.map((c) => c.team))]
            .map((other) => {
              const who = teamClashList.filter((c) => c.team === other).map((c) => nameOf(c.person));
              const names = who.length === 1 ? who[0] : `${who.slice(0, -1).join(', ')} and ${who[who.length - 1]}`;
              return `${names} ${who.length === 1 ? 'is' : 'are'} also on ${other.name}, which raids at the same time.`;
            })
            .join(' ')}
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {admin && finding && (
        <div className="team-best">
          <BestTimes
            poll={poll}
            grid={grid}
            people={members.filter((p) => Object.keys(p.marks).length > 0)}
            required={new Set()}
            length={length}
            onLength={setLength}
            nameOf={nameOf}
            zone={zone}
            size={team.size}
            makeup={team.makeup}
            raid={team.raid}
            onLock={async (start, minutes) => {
              onState(await api.lockTeamRaid(poll.id, admin, team.id, { start, minutes, skips: [] }));
              setFinding(false);
              setTiming(false);
            }}
          />
        </div>
      )}
      {admin && comingNights && (
        <WhoFits poll={poll} state={state} team={team} schedule={schedule} zone={zone} admin={admin} onState={onState} />
      )}
      {(hasChildren || (admin && addingSub)) && (
        <div className="team-subgroups">
          <div className="team-subgroups-head">
            <span>Sub-groups of {team.name} ({children.length})</span>
          </div>
          {admin && addingSub && (
            <div className="team" data-sub="true">
              <TeamForm
                initial={{
                  name: `${team.name} — Group ${children.length + 1}`,
                  parent: team.id,
                  members: [],
                  size: defaultSubSize,
                  makeup: {},
                  closed: team.closed,
                }}
                people={allPeople}
                teams={state.teams}
                poll={poll}
                admin={admin}
                zone={zone}
                onState={onState}
                submitLabel="add sub-group"
                onCancel={() => setAddingSub(false)}
                onSubmit={async (draft) => {
                  onState(await api.saveTeam(poll.id, admin, draft));
                  setAddingSub(false);
                }}
              />
            </div>
          )}
          {children.map((child) => (
            <TeamCard
              key={child.id}
              team={child}
              depth={depth + 1}
              poll={poll}
              state={state}
              grid={grid}
              zone={zone}
              admin={admin}
              meId={meId}
              allPeople={allPeople}
              nameOf={nameOf}
              clashes={clashes}
              onState={onState}
              onOpenRaid={onOpenRaid}
            />
          ))}
        </div>
      )}
    </section>
  );
}

/** A team's name, optional parent team, size and the people on it, picked from the guild roster. */
function TeamForm({
  initial,
  editingId,
  inheritedIds,
  people,
  teams,
  poll,
  admin,
  zone,
  schedule,
  onState,
  submitLabel,
  onCancel,
  onSubmit,
}: {
  initial: Draft;
  editingId?: string;
  inheritedIds?: ReadonlySet<string>;
  people: Person[];
  /** All teams in the hub, for parent selection and showing who's already on another team. */
  teams: Team[];
  poll: Poll;
  /** Only organizers see this form; it's also how someone gets added from inside it. */
  admin: string;
  zone: string;
  /** The team's scheduled raids, to show how each person fits them. */
  schedule?: RaidOf[];
  onState: (state: PollState) => void;
  submitLabel: string;
  onCancel: () => void;
  onSubmit: (draft: Draft) => Promise<void>;
}) {
  const [name, setName] = useState(initial.name);
  const [parent, setParent] = useState<string>(initial.parent ?? '');
  const [size, setSize] = useState(initial.size);
  const [makeup, setMakeup] = useState(initial.makeup);
  const [members, setMembers] = useState<string[]>(initial.members);
  const [closed, setClosed] = useState(initial.closed);
  const [query, setQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [justAdded, setJustAdded] = useState('');
  const now = Date.now();
  const forbiddenParents = editingId ? new Set([editingId, ...teamDescendants(editingId, teams)]) : new Set<string>();
  const parentOptions = orderedTeams(teams).filter((o) => !forbiddenParents.has(o.team.id));
  const otherTeams = teams.filter((t) => t.id !== editingId);
  const inherited = inheritedIds ?? new Set<string>();
  const combinedCount = new Set([...inherited, ...members]).size;
  const picked = people.filter((p) => inherited.has(p.id) || members.includes(p.id));
  const needle = query.trim().toLowerCase();
  const visible = people.filter((p) => {
    if (roleFilter !== 'all') {
      const roles = p.cls && p.specs.length > 0 ? rolesFor(p.cls, p.specs) : p.roles;
      if (!roles.includes(roleFilter)) return false;
    }
    if (!needle) return true;
    return `${p.name} ${p.cls} ${p.specs.join(' ')} ${p.spec}`.toLowerCase().includes(needle);
  });
  const baseId = useId().replace(/[^a-zA-Z0-9]/g, '');
  const nameId = `team-name-${baseId}`;
  const parentId = `team-parent-${baseId}`;

  return (
    <form
      className="team-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
          await onSubmit({ name, parent: parent || null, members, size, makeup: size ? makeup : {}, closed });
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="field">
        <label htmlFor={nameId}>Team name</label>
        <input id={nameId} value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoComplete="off" />
      </div>
      {parentOptions.length > 0 && (
        <div className="field">
          <label htmlFor={parentId}>
            Part of a larger team? <span className="muted">optional</span>
          </label>
          <select id={parentId} value={parent} onChange={(e) => setParent(e.target.value)}>
            <option value="">None (top-level team)</option>
            {parentOptions.map(({ team: opt, depth: d }) => (
              <option key={opt.id} value={opt.id}>
                {`${'— '.repeat(d)}${opt.name}${opt.size ? ` (${opt.size}-man)` : ''}`}
              </option>
            ))}
          </select>
          <p className="hint">
            Nest sub-groups (e.g. two 10-mans inside a 20-man, or two 20-mans inside a 40-man) so the larger team rolls
            up their rosters automatically.
          </p>
        </div>
      )}
      <fieldset className="field">
        <legend>How big?</legend>
        <RaidSize
          size={size}
          makeup={makeup}
          onChange={(n, m) => {
            setSize(n);
            setMakeup(m);
          }}
        />
      </fieldset>
      <fieldset className="field">
        <legend>
          Who’s on it?{' '}
          <span className="muted">
            {size ? `${combinedCount} of ${size}` : `${combinedCount} picked`}
            {inherited.size > 0 && ` (${inherited.size} via sub-groups)`}
          </span>
        </legend>
        {inherited.size > 0 && (
          <p className="hint">
            Members of this team’s sub-groups are included automatically; check anyone else below to add extra or flex
            players directly to this roster.
          </p>
        )}
        {picked.length > 0 && <Composition people={picked} classes={poll.classes} />}
        {adding ? (
          <AddSomeone
            poll={poll}
            admin={admin}
            onState={onState}
            onAdded={(person) => {
              setMembers((list) => [...list, person.id]);
              setQuery('');
              setRoleFilter('all');
              setAdding(false);
              setJustAdded(person.name);
            }}
            onCancel={() => setAdding(false)}
          />
        ) : (
          <button
            type="button"
            className="text-button team-add-someone"
            onClick={() => {
              setAdding(true);
              setJustAdded('');
            }}
          >
            add someone
          </button>
        )}
        {justAdded && (
          <p className="hint" role="status">
            Added {justAdded} and ticked them. Save the team to keep them on it.
          </p>
        )}
        {people.length >= 6 && (
          <div className="team-pick-filter">
            <input
              type="search"
              aria-label="Filter guild members"
              placeholder="Filter by name or class…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="segmented small" role="radiogroup" aria-label="Filter by role">
              {(['all', ...ROLES] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  role="radio"
                  aria-checked={roleFilter === r}
                  onClick={() => setRoleFilter(r)}
                >
                  {r}
                </button>
              ))}
            </div>
          </div>
        )}
        <ul className="team-pick">
          {visible.map((p) => {
            const viaSub = editingId ? memberSubTeams(p.id, editingId, teams).map((s) => s.name) : [];
            const elsewhere = otherTeams
              .filter((t) => t.members.includes(p.id) && !viaSub.includes(t.name))
              .map((t) => t.name);
            return (
              <li key={p.id}>
                <label className="person-count">
                  <input
                    type="checkbox"
                    checked={members.includes(p.id)}
                    onChange={(e) =>
                      setMembers((list) => (e.target.checked ? [...list, p.id] : list.filter((id) => id !== p.id)))
                    }
                  />
                  <span className="person-name">{p.name}</span>
                </label>
                <span className="person-meta">
                  <ClassName cls={p.cls} specs={p.specs} spec={p.spec} />
                  <NotJoined person={p} />
                  {!(p.added && Object.keys(p.marks).length === 0) && <span className="muted">{freeHours(p, poll.slot)}</span>}
                  {schedule && schedule.length > 0 && Object.keys(p.marks).length > 0 && <FitChips fit={scheduleFit(p, schedule, poll, now)} zone={zone} />}
                  {viaSub.length > 0 && <span className="subgroup-tag">via {viaSub.join(', ')}</span>}
                  {elsewhere.length > 0 && <span className="muted">on {elsewhere.join(', ')}</span>}
                </span>
              </li>
            );
          })}
        </ul>
        {people.length === 0 ? (
          <p className="empty">No one on the roster yet.</p>
        ) : (
          visible.length === 0 && <p className="empty">No one matches that filter.</p>
        )}
      </fieldset>
      <fieldset className="field">
        <legend>Who can sign up?</legend>
        <label className="check">
          <input type="checkbox" checked={closed} onChange={(e) => setClosed(e.target.checked)} />
          <span>Team only</span>
        </label>
        <p className="hint">
          {closed
            ? 'Only the people on the team can sign up for its raids and events: a closed run.'
            : 'The team is seated first; anyone else in the guild can sign up for the seats left.'}
        </p>
      </fieldset>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="team-actions">
        <button type="submit" className="button small primary" disabled={busy}>
          {busy ? 'saving…' : submitLabel}
        </button>
        <button type="button" className="text-button" onClick={onCancel}>
          cancel
        </button>
      </div>
    </form>
  );
}
