import { useState } from 'react';
import type { Person, Poll, PollState } from '../core/types';
import type { RaidOf } from '../core/event';
import { FIT_ORDER, type NightFit, type RaidFit, type ScheduleFit, scheduleFit } from '../core/fit';
import { type Team, teamMembers } from '../core/team';
import { ROLES } from '../core/classes';
import { seatsFor } from '../core/seating';
import { formatDate, formatRange, formatTime, plural, weekdayName } from '../core/format';
import { localTime } from '../core/time';
import { api } from './api';
import { NotJoined } from './AddPerson';
import { ClassName, classStyle } from './ClassPicker';
import { ClassIcon, RoleIcon } from './icons';
import { ROLE_TITLES, flexRoles, primaryRole } from './roles';

// For organizers, picking who to bring onto a team: how each person's marked hours fit the team's
// scheduled raids. Lists that rank people are for officers only, so nothing here is shown to anyone else.

const FIT_WORDS: Record<NightFit, string> = { free: 'free', 'if needed': 'if needed', busy: 'can’t', 'off chart': 'off chart' };

/** "thu", or "thu 8pm" when two of the raids fall on the same weekday, in the reader's zone. */
export function nightLabels(nights: RaidFit[], zone: string): string[] {
  const days = nights.map((n) => weekdayName(localTime(n.start, zone).weekday).toLowerCase());
  return days.map((d, i) => (days.indexOf(d) === days.lastIndexOf(d) ? d : `${d} ${formatTime(nights[i].start, zone)}`));
}

/** One chip for each scheduled raid: "thu free", "tue if needed", "sat can’t". */
export function FitChips({ fit, zone }: { fit: ScheduleFit; zone: string }) {
  const labels = nightLabels(fit.nights, zone);
  return (
    <span className="fit-chips">
      {fit.nights.map((n, i) => {
        const t = localTime(n.start, zone);
        return (
          <span
            key={n.owner}
            className="fit-chip"
            data-fit={n.fit}
            title={`${n.name}: ${weekdayName(t.weekday)} ${formatDate(t)}, ${formatRange(n.start, n.end, zone)}`}
          >
            {labels[i]} {FIT_WORDS[n.fit]}
          </span>
        );
      })}
    </span>
  );
}

/** "needs 1 healer, 2 dps": the seats of the team's make-up its people don't fill, by their main role. */
function shortOf(team: Team, members: Person[]): string {
  if (!team.size) return '';
  const want = seatsFor(team.size, team.makeup);
  const short = ROLES.map((role) => [role, (want[role] ?? 0) - members.filter((p) => primaryRole(p) === role).length] as const).filter(
    ([, n]) => n > 0,
  );
  return short.length ? `needs ${short.map(([role, n]) => (role === 'dps' ? `${n} dps` : plural(n, role))).join(', ')}` : '';
}

export function WhoFits({
  poll,
  state,
  team,
  schedule,
  zone,
  admin,
  onState,
}: {
  poll: Poll;
  state: PollState;
  team: Team;
  schedule: RaidOf[];
  zone: string;
  admin: string;
  onState: (state: PollState) => void;
}) {
  const [adding, setAdding] = useState<string | null>(null);
  const [error, setError] = useState('');
  // With a few teams the lists make a long page on a phone, so each starts folded.
  const [open, setOpen] = useState(state.teams.length <= 2);
  const on = new Set(teamMembers(team, state.teams));
  const members = state.people.filter((p) => on.has(p.id));
  const now = Date.now();
  const candidates = state.people
    .filter((p) => !on.has(p.id) && Object.keys(p.marks).length > 0)
    .map((p) => ({ p, role: primaryRole(p), fit: scheduleFit(p, schedule, poll, now) }))
    .sort((a, b) => FIT_ORDER.indexOf(a.fit.rank) - FIT_ORDER.indexOf(b.fit.rank) || a.p.name.localeCompare(b.p.name));
  const can = candidates.filter((c) => c.fit.rank !== 'none');
  const cannot = candidates.filter((c) => c.fit.rank === 'none');
  const columns = [...ROLES, ...(can.some((c) => c.role === 'other') ? ['other'] : [])];
  const needs = poll.roles.length || poll.classes.length ? shortOf(team, members) : '';

  // The Worker adds this one person to whoever is on the team by then, so a roster another organizer
  // just changed is never overwritten from this page's older copy.
  const add = async (personId: string) => {
    if (adding !== null) return;
    setAdding(personId);
    setError('');
    try {
      onState(await api.addTeamMember(poll.id, admin, team.id, personId));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAdding(null);
    }
  };

  const row = ({ p, role, fit }: (typeof candidates)[number]) => {
    const flex = flexRoles(p, role);
    const elsewhere = state.teams.filter((t) => t.id !== team.id && t.members.includes(p.id)).map((t) => t.name);
    return (
      <li key={p.id}>
        <span className="roster-icon" style={classStyle(p.cls)}>
          <ClassIcon cls={p.cls} />
        </span>
        <span className="roster-line">
          <span className="person-name">{p.name}</span>
          <ClassName cls={p.cls} specs={p.specs} spec={p.spec} />
          {flex.length > 0 && <span className="flex-tag">flex {flex.join('/')}</span>}
        </span>
        <button
          type="button"
          className="button small fit-add"
          aria-label={`Add ${p.name} to ${team.name}`}
          disabled={adding !== null}
          onClick={() => void add(p.id)}
        >
          {adding === p.id ? 'adding…' : 'add'}
        </button>
        <span className="roster-line who-fits-when">
          <FitChips fit={fit} zone={zone} />
          {p.level60 === false && <span className="levelling">levelling</span>}
          {elsewhere.length > 0 && <span className="fit-elsewhere">on {elsewhere.join(', ')}</span>}
          <NotJoined person={p} />
        </span>
      </li>
    );
  };

  return (
    <details className="who-fits" aria-label={`Who fits ${team.name}`} open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="who-fits-head">
        <span>Who fits{can.length > 0 ? ` (${can.length})` : ''}</span>
        {needs && <span className="who-fits-needs">{needs}</span>}
      </summary>
      {candidates.length === 0 ? (
        <p className="hint">No one else here has marked hours.</p>
      ) : (
        <>
          {can.length > 0 && (
            <div className="who-fits-roles">
              {columns.map((role) => {
                const list = can.filter((c) => c.role === role);
                return (
                  <div key={role} className="who-fits-role" data-role={role} data-empty={list.length === 0 || undefined}>
                    <h5 className="team-role-head">
                      <RoleIcon role={role} />
                      <span>{ROLE_TITLES[role]}</span>
                    </h5>
                    {list.length === 0 ? <p className="team-role-empty">—</p> : <ul className="who-fits-list">{list.map(row)}</ul>}
                  </div>
                );
              })}
            </div>
          )}
          {cannot.length > 0 && (
            <details className="who-fits-cannot">
              <summary>
                {plural(cannot.length, 'person', 'people')} can’t make any of it
              </summary>
              <ul className="who-fits-list who-fits-folded">{cannot.map(row)}</ul>
            </details>
          )}
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </details>
  );
}
