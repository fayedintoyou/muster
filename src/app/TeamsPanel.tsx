import { moveChoice } from './moveChoice';
import { useContext, useEffect, useId, useState } from 'react';
import type { Grid } from '../core/grid';
import type { Person, Poll, PollState } from '../core/types';
import {
  type RecruitStatus,
  RECRUIT_LIMITS,
  type Team,
  childTeams,
  memberSubTeams,
  orderedTeams,
  teamAncestors,
  teamClashes,
  teamDescendants,
  teamMembers,
} from '../core/team';
import {
  type HoursFit,
  type TeamFilter,
  type TeamRun,
  type TeamSummary,
  flexRoles,
  matchesFilter,
  primaryRole,
  runTimes,
  teamSummary,
} from '../core/teamview';
import { ROLES, rolesFor } from '../core/classes';
import { seatsFor } from '../core/seating';
import { formatDate, formatDuration, formatRange, plural, weekdayName, zonePlace } from '../core/format';
import { api } from './api';
import { AbsencesContext } from './Absences';
import { BestTimes } from './BestTimes';
import { ClassName, classStyle } from './ClassPicker';
import { Composition } from './Composition';
import { ClassIcon, RoleIcon } from './icons';
import { RaidSize } from './RaidSize';
import { needs } from './Signups';
import './teams.css';

// Raid teams: the guild's rosters, laid out so a member can compare them without opening any. Each team
// leads with when it raids on the reader's own clock (server time second), its regular make-up against
// what it wants, what an officer has said about recruiting, and its next night with that night's needs.
// Names, classes and specs sit in a disclosure under that. Officers get the same summary, with editing
// underneath.

type Draft = Pick<Team, 'name' | 'members' | 'size' | 'makeup' | 'closed' | 'parent'>;

const ROLE_TITLES: Record<string, string> = { tank: 'Tanks', healer: 'Healers', dps: 'DPS', other: 'Unassigned role' };

/** "tank"/"tanks", "healer"/"healers", "DPS" either way. */
function roleWord(role: string, n: number): string {
  if (role === 'dps') return 'DPS';
  return n === 1 ? role : `${role}s`;
}

/** "a", "a and b", "a, b and c". */
function listOf(words: string[]): string {
  return words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}` : (words[0] ?? '');
}

/** Whole hours as "2", otherwise "1h 30m". */
function hoursText(minutes: number): string {
  return minutes % 60 === 0 ? String(minutes / 60) : formatDuration(minutes);
}

const RECRUIT_LABELS: Record<RecruitStatus, string> = { recruiting: 'recruiting', subs: 'substitutes welcome', closed: 'closed' };

/** Where someone returning from Raids left off, so the tab can put them back on the same button. */
let returnTo: string | null = null;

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
  onPerson,
  onOpenRaid,
  onHours,
}: {
  poll: Poll;
  state: PollState;
  grid: Grid;
  zone: string;
  admin?: string;
  meId?: string;
  nameOf: (id: string) => string;
  onState: (state: PollState) => void;
  /** One person changed: the rest of what's on the page stays as it is. */
  onPerson: (person: Person) => void;
  onHours: () => void;
  /** Opens a raid on the Raids tab, at the night given. */
  onOpenRaid?: (owner: string, night?: string) => void;
}) {
  const [making, setMaking] = useState(false);
  const [filter, setFilter] = useState<TeamFilter>({ role: null, fits: false, recruiting: false });
  const absences = useContext(AbsencesContext);
  const clashes = teamClashes(state.teams);
  const me = meId ? state.people.find((p) => p.id === meId) : undefined;
  const hasHours = !!me && Object.keys(me.marks).length > 0;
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
  const now = Date.now();
  const summaries = new Map(state.teams.map((t) => [t.id, teamSummary(state, t, { meId, now, absences })]));
  const recruitingDeclared = state.teams.some((t) => t.recruit?.status === 'recruiting');
  const filtering = !!filter.role || (filter.fits && hasHours) || (filter.recruiting && recruitingDeclared);
  const effective: TeamFilter = { role: filter.role, fits: filter.fits && hasHours, recruiting: filter.recruiting && recruitingDeclared };
  // A team stays in its place: a filter only hides. A parent shows when it or any of its sub-groups match.
  const shows = (t: Team) =>
    !filtering || [t.id, ...teamDescendants(t.id, state.teams)].some((id) => {
      const s = summaries.get(id);
      return s ? matchesFilter(s, effective) : false;
    });
  const shown = roots.filter(shows);
  // Visitors see recruiting teams first, then scheduled teams. Keep a stable order within each group.
  if (!admin && !me) {
    const priority = (t: Team) => t.recruit?.status === 'recruiting' ? 0 : summaries.get(t.id)?.next ? 1 : 2;
    shown.sort((a, b) => priority(a) - priority(b));
  }

  // Back from Raids: onto the button that went there.
  useEffect(() => {
    if (!returnTo) return;
    const el = document.getElementById(returnTo);
    returnTo = null;
    el?.focus();
  }, []);

  const openRaid = (buttonId: string, owner: string, night: string) => {
    returnTo = buttonId;
    onOpenRaid?.(owner, night);
  };

  return (
    <div className="teams">
      <div className="teams-bar">
        {!admin && state.teams.length > 0 ? (
          <h2 className="directory-title">Raid teams</h2>
        ) : state.teams.length > 0 ? (
          <p className="teams-summary">
            {plural(state.teams.length, 'team')}
            {subCount > 0 && <span className="muted"> ({plural(subCount, 'sub-group')})</span>} ·{' '}
            {plural(assignedIds.size, 'person', 'people')} assigned
            {unassigned.length > 0 && <span className="muted"> · {unassigned.length} unassigned</span>}
          </p>
        ) : admin ? (
          <p className="hint">No raid teams yet.</p>
        ) : (
          <p className="empty">No raid teams yet. The organizer makes them from the guild roster.</p>
        )}
        {admin && !making && (
          <button type="button" className="button small" onClick={() => setMaking(true)}>
            new team
          </button>
        )}
      </div>

      {roots.length > 1 && (
        <div className="team-filters" role="group" aria-label="Show teams">
          <div className="team-filter-role">
            <span className="team-filter-label visually-hidden" id="team-filter-wants">
              role
            </span>
            <div className="segmented small" role="radiogroup" onKeyDown={moveChoice} aria-labelledby="team-filter-wants">
              {[null, ...ROLES].map((r) => (
                <button key={r ?? 'any'} type="button" role="radio" tabIndex={filter.role === r ? 0 : -1} aria-checked={filter.role === r} onClick={() => setFilter((f) => ({ ...f, role: r }))}>
                  {r ?? 'any'}
                </button>
              ))}
            </div>
          </div>
          {hasHours && (
            <button type="button" className="toggle" aria-pressed={filter.fits} onClick={() => setFilter((f) => ({ ...f, fits: !f.fits }))}>
              fits my hours
            </button>
          )}
          {recruitingDeclared && (
            <button
              type="button"
              className="toggle"
              aria-pressed={filter.recruiting}
              onClick={() => setFilter((f) => ({ ...f, recruiting: !f.recruiting }))}
            >
              recruiting
            </button>
          )}
        </div>
      )}
      {state.teams.length > 0 && !hasHours && (
        <p className="hint team-hours-hint">
          <button className="text-button" type="button" onClick={onHours}>add your hours</button> to check your schedule
        </p>
      )}
      <p className="visually-hidden" aria-live="polite">
        {filtering ? `Showing ${shown.length} of ${plural(roots.length, 'team')}.` : ''}
      </p>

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

      {shown.map((t) => (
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
          summaries={summaries}
          onState={onState}
          onPerson={onPerson}
          onOpenRaid={openRaid}
        />
      ))}
      {filtering && shown.length === 0 && (
        <p className="empty">
          No team matches.{' '}
          <button type="button" className="text-button" onClick={() => setFilter({ role: null, fits: false, recruiting: false })}>
            show all teams
          </button>
        </p>
      )}

      {admin && state.teams.length > 0 && unassigned.length > 0 && (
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

/** "fits your hours", "free for 2 of 3 hours"… and nothing while their hours are unknown. */
function fitText(fit: HoursFit): string {
  switch (fit.kind) {
    case 'free':
      return 'fits your hours';
    case 'if needed':
      return 'fits your hours, some only if needed';
    case 'partial': {
      const total = hoursText(fit.total);
      const some = hoursText(fit.free + fit.ifNeeded);
      return fit.total % 60 === 0 && (fit.free + fit.ifNeeded) % 60 === 0 ? `free for ${some} of ${total} hours` : `free for ${some} of ${total}`;
    }
    case 'busy':
      return 'outside your hours';
    default:
      return '';
  }
}

/** One weekly run on the reader's clock, then the server's when that reads differently. */
function RunWhen({ r, zone, realm, named, weekly }: { r: TeamRun & { fit: HoursFit }; zone: string; realm: string; named: boolean; weekly: boolean }) {
  if (!r.next) {
    return (
      <li>
        <span className="team-when-local">
          {named && `${r.run.name}: `}no nights on in the coming weeks
        </span>
      </li>
    );
  }
  const t = runTimes(r.next, zone, realm);
  const day = weekly ? `${weekdayName(t.local.weekday, 'long')}s` : `${weekdayName(t.local.weekday, 'short')} ${formatDate(t.local, 'short')}`;
  const fit = fitText(r.fit);
  return (
    <li>
      <span className="team-when-local">
        {named && <span className="team-when-name">{r.run.name}: </span>}
        {day}
        {' · '}
        {formatRange(r.next.start, r.next.end, zone)} {zonePlace(zone)}
      </span>
      {t.server && (
        <span className="team-when-server">
          {t.serverOtherDay && `${weekdayName(t.server.weekday, 'short')} `}
          {formatRange(r.next.start, r.next.end, realm)} server time
        </span>
      )}
      {fit && (
        <span className="team-fit" data-fit={r.fit.kind}>
          {fit}
        </span>
      )}
    </li>
  );
}

/** The regular make-up, each role counted once, against the seats wanted (when the team has a size). */
function RegularLine({ s }: { s: TeamSummary }) {
  const { counts, want, flex } = s.composition;
  return (
    <p className="team-comp">
      {ROLES.map((role) => {
        const have = counts[role] ?? 0;
        const target = want?.[role];
        if (want && !target && !have) return null;
        const short = target !== undefined && have < target;
        return (
          <span key={role} className="team-comp-role" data-short={short || undefined}>
            {target !== undefined ? (
              <>
                <span aria-hidden="true">{`${have}/${target}`}</span>
                <span className="visually-hidden">{`${have} of ${target}`}</span>
                {` ${roleWord(role, target)}`}
              </>
            ) : (
              `${have} ${roleWord(role, have)}`
            )}
          </span>
        );
      })}
      {(counts.other ?? 0) > 0 && <span className="team-comp-role muted">{`${counts.other} without a role`}</span>}
      {flex.length > 0 && <span className="team-comp-role team-comp-flex">{`${flex.length} can flex`}</span>}
    </p>
  );
}

/** What an officer said, and nothing at all when nothing has been said. */
function RecruitLine({ team, nameOf }: { team: Team; nameOf: (id: string) => string }) {
  const r = team.recruit;
  if (!r) return null;
  const roles = listOf(r.roles.map((role) => roleWord(role, 2)));
  const head =
    r.status === 'recruiting'
      ? `Recruiting${roles ? ` ${roles}` : ''}`
      : r.status === 'subs'
        ? `Substitutes welcome${roles ? ` for ${roles}` : ''}`
        : 'Not recruiting';
  return (
    <div className="team-recruit" data-status={r.status}>
      <p>
        {head}
        {r.status !== 'closed' && r.contact && ` · ask ${nameOf(r.contact)}`}
      </p>
      {r.status !== 'closed' && r.note && <p className="team-recruit-note">{r.note}</p>}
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
  summaries,
  onState,
  onPerson,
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
  summaries: Map<string, TeamSummary>;
  onState: (state: PollState) => void;
  /** One person changed: the rest of what's on the page stays as it is. */
  onPerson: (person: Person) => void;
  onOpenRaid: (buttonId: string, owner: string, night: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [recruiting, setRecruiting] = useState(false);
  const [addingSub, setAddingSub] = useState(false);
  const [finding, setFinding] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [length, setLength] = useState(poll.length);
  const [swapping, setSwapping] = useState(false);
  const [error, setError] = useState('');
  const children = childTeams(team.id, state.teams);
  const hasChildren = children.length > 0;
  const effectiveIds = teamMembers(team, state.teams);
  const inheritedIds = new Set(children.flatMap((c) => teamMembers(c, state.teams)));
  const s = summaries.get(team.id)!;
  const members = s.composition.members;
  const teamClashList = clashes.get(team.id) ?? [];
  const viewId = `team-view-${team.id}`;

  if (editing && admin) {
    return (
      <section className="team" data-sub={depth > 0 || undefined} aria-label={team.name}>
        <TeamForm
          initial={team}
          editingId={team.id}
          inheritedIds={inheritedIds}
          people={allPeople}
          teams={state.teams}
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

  const grouped = new Map<string, Person[]>();
  for (const r of ROLES) grouped.set(r, []);
  for (const p of members) {
    const r = primaryRole(p);
    if (!grouped.has(r)) grouped.set(r, []);
    grouped.get(r)!.push(p);
  }
  const want = s.composition.want;
  const roleCols = [...ROLES, ...(grouped.has('other') ? ['other'] : [])];
  const wideDps = (grouped.get('dps')?.length ?? 0) > 5;
  const defaultSubSize = team.size === 40 ? 20 : team.size === 20 ? 10 : 0;
  const severalRuns = s.recurring.length + s.oneOffs.length > 1;
  const next = s.next;
  const nextNeed = next && next.size && !next.teamOnly ? needs(next.roster.seating) : '';
  const nextTime = next ? runTimes(next.night, zone, poll.realm).local : null;
  const nextDay = nextTime ? `${weekdayName(nextTime.weekday, 'short')} ${formatDate(nextTime, 'short')}` : '';
  const seated = next?.roster.seating.seated.length ?? 0;

  return (
    <section className="team" data-sub={depth > 0 || undefined} data-recruit={team.recruit?.status} aria-label={team.name}>
      <div className="team-glance">
      <div className="team-top">
        <div className="team-head">
          <h3>{team.name}</h3>
          {team.closed && <span className="team-only">team only</span>}
        </div>
        {s.recurring.length > 0 ? (
          <ul className="team-when">
            {s.recurring.map((r) => (
              <RunWhen key={r.run.owner} r={r} zone={zone} realm={poll.realm} named={severalRuns && r.run.name !== team.name} weekly />
            ))}
          </ul>
        ) : (
          <p className="team-when-pending">schedule pending</p>
        )}
        {s.oneOffs.length > 0 && (
          <ul className="team-when team-once" aria-label="One-off nights">
            {s.oneOffs.map((r) => (
              <RunWhen key={r.run.owner} r={r} zone={zone} realm={poll.realm} named weekly={false} />
            ))}
          </ul>
        )}
      </div>

      <div className="team-facts">
        <RecruitLine team={team} nameOf={nameOf} />
        <p className="team-size">
          {want ? `Regular roster · ${members.length} of ${team.size}` : `Regular roster · ${plural(members.length, 'person', 'people')} · any size`}
          {hasChildren && ` · ${plural(children.length, 'sub-group')}`}
        </p>
        {(members.length > 0 || want) && <RegularLine s={s} />}
        {s.roles && s.roles.main.length > 0 && (
          <p className="team-rolefit">You play {listOf(s.roles.main.map((r) => roleWord(r, 1)))}, a match for this team.</p>
        )}
        {s.roles?.alts.map(({ alt, roles }) => (
          <p key={alt.id} className="team-rolefit">
            Your alt {alt.name} plays {listOf(roles.map((r) => roleWord(r, 1)))}, a match for this team.
          </p>
        ))}
      </div>

      {next && nextTime && (
        <div className="team-next">
          <p className="team-next-line">
            <span className="team-next-day">{nextDay}</span>
            {severalRuns && next.run.name !== team.name && ` · ${next.run.name}`}
            {` · ${next.size ? `${seated} of ${next.size} seated` : `${seated} coming`}`}
          </p>
          {nextNeed && <p className="team-next-need">{nextNeed.charAt(0).toUpperCase() + nextNeed.slice(1)}</p>}
          {next.teamOnly && <p className="team-next-only">team only</p>}
          <button type="button" id={viewId} className="button small team-event-pill" onClick={() => onOpenRaid(viewId, next.run.owner, next.night.night)}>
            view raid
            <span className="visually-hidden">{` ${next.run.name}, ${nextDay}`}</span>
          </button>
        </div>
      )}
      </div>

      {members.length === 0 ? (
        <p className="empty team-empty">No one picked yet.</p>
      ) : (
        <details className="team-roster-fold">
          <summary>roster ({members.length})<span className="visually-hidden"> for {team.name}</span></summary>
          <Composition people={members} classes={poll.classes} />
          <div className="team-roles" data-wide-dps={wideDps || undefined}>
            {roleCols.map((role) => {
              const list = grouped.get(role) ?? [];
              const target = want && role in want ? want[role as keyof typeof want] : undefined;
              const short = target !== undefined && list.length < target;
              const headId = `team-${team.id}-${role}`;
              return (
                // On a phone an empty column is left out, unless it's short: then its heading says so.
                <div key={role} className="team-role-col" data-role={role} data-empty={(list.length === 0 && !short) || undefined}>
                  <h4 className="team-role-head" id={headId}>
                    <RoleIcon role={role} />
                    <span>{ROLE_TITLES[role] ?? role}</span>
                    <span className={short ? 'team-role-count team-role-short' : 'team-role-count'} aria-hidden="true">
                      {list.length}
                      {target !== undefined && target > 0 ? `/${target}` : ''}
                    </span>
                    <span className="visually-hidden">
                      {target !== undefined && target > 0 ? `, ${list.length} of ${target}` : `, ${list.length}`}
                    </span>
                  </h4>
                  {list.length > 0 && (
                    <ul className="team-roster" aria-labelledby={headId}>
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
                                {subs.map((sub) => (
                                  <span key={sub.id} className="subgroup-tag">
                                    {sub.name}
                                  </span>
                                ))}
                                {flex.length > 0 &&
                                  (admin && p.specs.length === 2 && rolesFor(p.cls, [p.specs[1]]).some((r) => flex.includes(r)) ? (
                                    // An organizer makes the other spec their main, which moves them to its column.
                                    <button
                                      type="button"
                                      className="flex-tag flex-swap"
                                      aria-label={`make ${p.specs[1]} ${p.name}’s main spec`}
                                      disabled={swapping}
                                      onClick={async () => {
                                        setSwapping(true);
                                        setError('');
                                        try {
                                          const saved = await api.save(poll.id, p.id, { admin }, { specs: [p.specs[1], p.specs[0]] });
                                          onPerson(saved.person);
                                        } catch (err) {
                                          setError(err instanceof Error ? err.message : String(err));
                                        } finally {
                                          setSwapping(false);
                                        }
                                      }}
                                    >
                                      flex {flex.join('/')} ⇄
                                    </button>
                                  ) : (
                                    <span className="flex-tag">flex {flex.join('/')}</span>
                                  ))}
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
        </details>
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

      {admin && (
        <div className="team-actions">
          <button type="button" className="button small" aria-label={`edit team ${team.name}`} onClick={() => setEditing(true)}>
            edit team
          </button>
          <button type="button" className="button small" aria-label={`${recruiting ? 'cancel recruiting' : 'recruiting'} for ${team.name}`} aria-expanded={recruiting} onClick={() => setRecruiting((r) => !r)}>
            {recruiting ? 'cancel recruiting' : 'recruiting'}
          </button>
          <button type="button" className="button small" aria-expanded={addingSub} onClick={() => setAddingSub((a) => !a)}>
            {addingSub ? 'cancel sub-group' : '+ sub-group'}
          </button>
          {effectiveIds.length > 0 && (
            <button type="button" className="button small" aria-expanded={finding} onClick={() => setFinding((f) => !f)}>
              {finding ? 'hide best times' : team.raid ? 'find another time' : 'find a time'}
            </button>
          )}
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
            <button type="button" className="text-button danger" aria-label={`delete team ${team.name}`} onClick={() => setDeleting(true)}>
              delete team
            </button>
          )}
        </div>
      )}
      {admin && recruiting && (
        <RecruitForm
          team={team}
          people={allPeople}
          onCancel={() => setRecruiting(false)}
          onSubmit={async (recruit) => {
            onState(await api.saveRecruit(poll.id, admin, team.id, recruit));
            setRecruiting(false);
          }}
        />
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
                slot={poll.slot}
                classes={poll.classes}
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
              summaries={summaries}
              onState={onState}
              onPerson={onPerson}
              onOpenRaid={onOpenRaid}
            />
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * What an officer says about taking people on: nothing said (the default, which claims nothing),
 * recruiting, substitutes welcome or closed; the roles wanted, a short note and someone to ask.
 */
function RecruitForm({
  team,
  people,
  onCancel,
  onSubmit,
}: {
  team: Team;
  people: Person[];
  onCancel: () => void;
  onSubmit: (recruit: { status: RecruitStatus; roles: string[]; note: string; contact: string | null } | null) => Promise<void>;
}) {
  const [status, setStatus] = useState<RecruitStatus | ''>(team.recruit?.status ?? '');
  const [roles, setRoles] = useState<string[]>(team.recruit?.roles ?? []);
  const [note, setNote] = useState(team.recruit?.note ?? '');
  const [contact, setContact] = useState(team.recruit?.contact ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const baseId = useId().replace(/[^a-zA-Z0-9]/g, '');
  const noteId = `recruit-note-${baseId}`;
  const contactId = `recruit-contact-${baseId}`;
  const byName = [...people].sort((a, b) => a.name.localeCompare(b.name));
  const wantsRoles = status === 'recruiting' || status === 'subs';

  return (
    <form
      className="team-form recruit-form"
      aria-label={`Recruiting for ${team.name}`}
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
          await onSubmit(status ? { status, roles: wantsRoles ? roles : [], note: status === 'closed' ? '' : note, contact: wantsRoles && contact ? contact : null } : null);
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <fieldset className="field">
        <legend>Taking people on?</legend>
        <div className="segmented small" role="radiogroup" onKeyDown={moveChoice} aria-label="Recruiting">
          {(['', 'recruiting', 'subs', 'closed'] as const).map((k) => (
            <button key={k || 'none'} type="button" role="radio" tabIndex={status === k ? 0 : -1} aria-checked={status === k} onClick={() => setStatus(k)}>
              {k ? RECRUIT_LABELS[k] : 'not said'}
            </button>
          ))}
        </div>
        {!status && <p className="hint">Nothing is shown about recruiting until you say.</p>}
      </fieldset>
      {wantsRoles && (
        <>
          <fieldset className="field">
            <legend>
              Roles wanted <span className="muted">optional</span>
            </legend>
            <div className="recruit-roles">
              {ROLES.map((r) => (
                <button
                  key={r}
                  type="button"
                  className="chip small"
                  aria-pressed={roles.includes(r)}
                  onClick={() => setRoles((list) => (list.includes(r) ? list.filter((x) => x !== r) : ROLES.filter((x) => x === r || list.includes(x))))}
                >
                  {r}
                </button>
              ))}
            </div>
          </fieldset>
          <div className="field">
            <p className="hint">Anyone with the hub link can see this note and contact.</p>
            <label htmlFor={noteId}>
              Note <span className="muted">optional</span>
            </label>
            <input id={noteId} value={note} maxLength={RECRUIT_LIMITS.note} autoComplete="off" onChange={(e) => setNote(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor={contactId}>
              Who to ask <span className="muted">optional</span>
            </label>
            <select id={contactId} value={contact} onChange={(e) => setContact(e.target.value)}>
              <option value="">No one named</option>
              {byName.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="team-actions">
        <button type="submit" className="button small primary" disabled={busy}>
          {busy ? 'saving…' : 'save'}
        </button>
        <button type="button" className="text-button" onClick={onCancel}>
          cancel
        </button>
      </div>
    </form>
  );
}

/** A team's name, optional parent team, size and the people on it, picked from the guild roster. */
function TeamForm({
  initial,
  editingId,
  inheritedIds,
  people,
  teams,
  slot,
  classes,
  submitLabel,
  onCancel,
  onSubmit,
}: {
  initial: Draft;
  editingId?: string;
  inheritedIds?: ReadonlySet<string>;
  classes: string[];
  people: Person[];
  /** All teams in the hub, for parent selection and showing who's already on another team. */
  teams: Team[];
  slot: number;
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
  const [showOthers, setShowOthers] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const forbiddenParents = editingId ? new Set([editingId, ...teamDescendants(editingId, teams)]) : new Set<string>();
  const parentOptions = orderedTeams(teams).filter((o) => !forbiddenParents.has(o.team.id));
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
  // Teams that aren't this one's own: not it, not its sub-groups, and not the teams it sits inside.
  const family = new Set<string>([
    ...(editingId ? [editingId, ...teamDescendants(editingId, teams)] : []),
    ...(parent ? [parent, ...teamAncestors(parent, teams)] : []),
  ]);
  const elsewhereOf = (id: string) => teams.filter((t) => !family.has(t.id) && t.members.includes(id)).map((t) => t.name);
  const isPicked = (id: string) => inherited.has(id) || members.includes(id);
  // People on another team stay out of the way until asked for, or looked up by name. The count is of
  // those the toggle would bring in under the role being looked at; a name looked up finds them anyway.
  const hiddenCount = needle ? 0 : visible.filter((p) => !isPicked(p.id) && elsewhereOf(p.id).length > 0).length;
  const shown = visible
    .filter((p) => showOthers || needle || isPicked(p.id) || elsewhereOf(p.id).length === 0)
    // Those on the team first, in each role.
    .sort((a, b) => Number(isPicked(b.id)) - Number(isPicked(a.id)));
  const want = size ? seatsFor(size, makeup) : null;
  const pickCols = [...ROLES, ...(people.some((p) => primaryRole(p) === 'other') ? ['other'] : [])];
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
          <span>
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
            <div className="segmented small" role="radiogroup" onKeyDown={moveChoice} aria-label="Filter by role">
              {(['all', ...ROLES] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  role="radio"
                  tabIndex={roleFilter === r ? 0 : -1} aria-checked={roleFilter === r}
                  onClick={() => setRoleFilter(r)}
                >
                  {r}
                </button>
              ))}
            </div>
          </div>
        )}
        {hiddenCount > 0 && (
          <button type="button" className="toggle team-pick-others" aria-pressed={showOthers} onClick={() => setShowOthers(!showOthers)}>
            {plural(hiddenCount, 'person', 'people')} on other teams
          </button>
        )}
        <div className="team-pick-roles">
          {pickCols.map((role) => {
            const rows = shown.filter((p) => primaryRole(p) === role);
            const have = picked.filter((p) => primaryRole(p) === role).length;
            const target = want && role in want ? want[role as keyof typeof want] : undefined;
            const short = target !== undefined && have < target;
            return (
              <section key={role} className="team-pick-col" data-role={role} aria-label={ROLE_TITLES[role] ?? role}>
                <h4 className="team-role-head">
                  <RoleIcon role={role} />
                  <span>{ROLE_TITLES[role] ?? role}</span>
                  <span className={short ? 'team-role-count team-role-short' : 'team-role-count'}>
                    {have}
                    {target !== undefined && target > 0 ? `/${target}` : ''}
                  </span>
                </h4>
                <ul className="team-pick">
                  {rows.map((p) => {
                    const viaSub = editingId ? memberSubTeams(p.id, editingId, teams).map((t) => t.name) : [];
                    const elsewhere = elsewhereOf(p.id);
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
                          {viaSub.length > 0 && <span className="subgroup-tag">via {viaSub.join(', ')}</span>}
                          {elsewhere.length > 0 && <span className="muted">on {elsewhere.join(', ')}</span>}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
        </div>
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
