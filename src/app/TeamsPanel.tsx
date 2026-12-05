import { useId, useState } from 'react';
import type { Grid } from '../core/grid';
import type { Person, Poll, PollState } from '../core/types';
import { type Team, teamClashes } from '../core/team';
import { ROLES, rolesFor } from '../core/classes';
import { seatsFor } from '../core/seating';
import { formatDate, formatDuration, formatRange, plural, weekdayName } from '../core/format';
import { MINUTE, localTime } from '../core/time';
import { eventKey, roster } from '../core/signup';
import { api } from './api';
import { BestTimes } from './BestTimes';
import { ClassName, classStyle } from './ClassPicker';
import { Composition } from './Composition';
import { ClassIcon, RoleIcon } from './icons';
import { RaidSize } from './RaidSize';
import { eventTeamIds, nightsOf, raidsOf } from '../core/event';

// Raid teams: the guild's rosters. Each team groups its people into Tanks / Healers / DPS, shows any
// linked scheduled raids (linking straight to the Raids tab to sign up), and lets organizers find the
// best time from that roster's hours.

type Draft = Pick<Team, 'name' | 'members' | 'size' | 'makeup' | 'closed'>;

const ROLE_TITLES: Record<string, string> = { tank: 'Tanks', healer: 'Healers', dps: 'DPS', other: 'Unassigned role' };

/** Primary role for grouping a roster into Tanks / Healers / DPS columns without duplicating flex players. */
function primaryRole(p: Pick<Person, 'cls' | 'specs' | 'roles'>): string {
  if (p.cls && p.specs.length > 0) {
    const first = rolesFor(p.cls, [p.specs[0]]);
    if (first[0]) return first[0];
  }
  for (const r of ROLES) if (p.roles.includes(r)) return r;
  if (p.cls) return rolesFor(p.cls, p.specs)[0] ?? 'dps';
  return 'other';
}

/** Secondary roles a player can flex into beyond their primary column. */
function flexRoles(p: Pick<Person, 'cls' | 'specs' | 'roles'>, primary: string): string[] {
  const all = p.cls && p.specs.length > 0 ? rolesFor(p.cls, p.specs) : p.roles;
  return ROLES.filter((r) => r !== primary && all.includes(r));
}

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
  const clashes = teamClashes(state.teams);
  // Include everyone on the roster (including Discord walk-ups without chart hours), people with hours first.
  const allPeople = [...state.people].sort((a, b) => {
    const aHas = Object.keys(a.marks).length > 0 ? 0 : 1;
    const bHas = Object.keys(b.marks).length > 0 ? 0 : 1;
    return aHas - bHas || a.name.localeCompare(b.name);
  });
  const assignedIds = new Set(state.teams.flatMap((t) => t.members));
  const unassigned = state.people.filter((p) => !assignedIds.has(p.id));

  return (
    <div className="teams">
      <div className="teams-bar">
        {state.teams.length > 0 ? (
          <p className="teams-summary">
            {plural(state.teams.length, 'team')} · {plural(assignedIds.size, 'person', 'people')} assigned
            {unassigned.length > 0 && <span className="muted"> · {unassigned.length} unassigned</span>}
          </p>
        ) : admin ? (
          <p className="hint">
            Split your guild into raid teams. Each team shows its Tanks / Healers / DPS roster and can find its own best
            time from its members’ hours.
          </p>
        ) : (
          <p className="empty">No raid teams yet. The organizer makes them from the guild roster.</p>
        )}
        {admin && !making && (
          <button type="button" className="button small" onClick={() => setMaking(true)}>
            new team
          </button>
        )}
      </div>

      {admin && making && (
        <section className="team">
          <TeamForm
            initial={{ name: `Team ${state.teams.length + 1}`, members: [], size: poll.size, makeup: poll.makeup, closed: false }}
            people={allPeople}
            teams={state.teams}
            slot={poll.slot}
            classes={poll.classes}
            submitLabel="make the team"
            onCancel={() => setMaking(false)}
            onSubmit={async (draft) => {
              onState(await api.saveTeam(poll.id, admin, draft));
              setMaking(false);
            }}
          />
        </section>
      )}

      {state.teams.map((t) => (
        <TeamCard
          key={t.id}
          team={t}
          poll={poll}
          state={state}
          grid={grid}
          zone={zone}
          admin={admin}
          meId={meId}
          allPeople={allPeople}
          nameOf={nameOf}
          clashes={clashes.get(t.id) ?? []}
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
                  <span className="person-name">
                    {p.name}
                    {p.id === meId && <span className="muted"> (you)</span>}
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
  poll: Poll;
  state: PollState;
  grid: Grid;
  zone: string;
  admin?: string;
  meId?: string;
  allPeople: Person[];
  nameOf: (id: string) => string;
  clashes: { person: string; team: Team }[];
  onState: (state: PollState) => void;
  onOpenRaid?: (owner: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [finding, setFinding] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [length, setLength] = useState(poll.length);
  const [error, setError] = useState('');
  const members = team.members
    .map((id) => state.people.find((p) => p.id === id))
    .filter((p): p is Person => Boolean(p));

  if (editing && admin) {
    return (
      <section className="team" aria-label={team.name}>
        <TeamForm
          initial={team}
          people={allPeople}
          teams={state.teams.filter((t) => t.id !== team.id)}
          slot={poll.slot}
          classes={poll.classes}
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
  const allRaids = raidsOf(state, state.people.map((p) => p.id));
  const linkedRaids = allRaids
    .filter((r) => {
      if (r.kind === 'team') return r.owner === team.id;
      if (r.kind === 'event' && r.event) {
        return eventTeamIds(r.event).includes(team.id) && !r.event.off && (r.mode === 'weekly' || r.event.at + r.event.minutes * MINUTE >= nowMs);
      }
      return false;
    })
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
  const wideDps = (grouped.get('dps')?.length ?? 0) > 5;

  return (
    <section className="team" aria-label={team.name}>
      <div className="team-top">
        <div className="team-title-block">
          <div className="team-head">
            <h3>{team.name}</h3>
            <p className="team-size">
              {sizeLine(team, members.length)}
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
            {members.length > 0 && (
              <button type="button" className="button small" aria-expanded={finding} onClick={() => setFinding((f) => !f)}>
                {finding ? 'hide best times' : team.raid ? 'find another time' : 'find a time'}
              </button>
            )}
            {deleting ? (
              <span>
                Delete {team.name}?{' '}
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
                                {flex.length > 0 && <span className="flex-tag">flex {flex.join('/')}</span>}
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

      {clashes.length > 0 && (
        <p className="error team-clash">
          {[...new Set(clashes.map((c) => c.team))]
            .map((other) => {
              const who = clashes.filter((c) => c.team === other).map((c) => nameOf(c.person));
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
            }}
          />
        </div>
      )}
    </section>
  );
}

/** A team's name, size and the people on it, picked from everyone who answered. */
function TeamForm({
  initial,
  people,
  teams,
  slot,
  classes,
  submitLabel,
  onCancel,
  onSubmit,
}: {
  initial: Draft;
  classes: string[];
  people: Person[];
  /** The other teams, to show who's already on one. */
  teams: Team[];
  slot: number;
  submitLabel: string;
  onCancel: () => void;
  onSubmit: (draft: Draft) => Promise<void>;
}) {
  const [name, setName] = useState(initial.name);
  const [size, setSize] = useState(initial.size);
  const [makeup, setMakeup] = useState(initial.makeup);
  const [members, setMembers] = useState<string[]>(initial.members);
  const [closed, setClosed] = useState(initial.closed);
  const [query, setQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const picked = people.filter((p) => members.includes(p.id));
  const needle = query.trim().toLowerCase();
  const visible = people.filter((p) => {
    if (roleFilter !== 'all') {
      const roles = p.cls && p.specs.length > 0 ? rolesFor(p.cls, p.specs) : p.roles;
      if (!roles.includes(roleFilter)) return false;
    }
    if (!needle) return true;
    return `${p.name} ${p.cls} ${p.specs.join(' ')} ${p.spec}`.toLowerCase().includes(needle);
  });
  const nameId = `team-name-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;

  return (
    <form
      className="team-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
          await onSubmit({ name, members, size, makeup: size ? makeup : {}, closed });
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
          Who’s on it? <span className="muted">{size ? `${picked.length} of ${size}` : `${picked.length} picked`}</span>
        </legend>
        {picked.length > 0 && <Composition people={picked} classes={classes} />}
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
            const elsewhere = teams.filter((t) => t.members.includes(p.id)).map((t) => t.name);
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
                  <span className="muted">{freeHours(p, slot)}</span>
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
