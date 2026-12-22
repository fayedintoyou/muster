import * as Effect from 'effect/Effect';
import { Fragment, useMemo, useState, type ReactNode } from 'react';
import type { Person } from '../core/types';
import { raidsOf, nightsOf } from '../core/event';
import { classLabel, rolesFor } from '../core/classes';
import { evenings, eveningHours } from '../core/evenings';
import { absenceRange, formatDate, weekdayName } from '../core/format';
import { eventKey } from '../core/signup';
import { type Team, childTeams, teamMembers } from '../core/team';
import { hoursFit, primaryRole, onTeam } from '../core/teamview';
import { localTime } from '../core/time';
import { AbsenceEditor } from './Absences';
import { api } from './api';
import { PersonForm } from './Organizer';
import { type Board, Who } from './Roster';
import { Fold, Sheet } from './Sheet';
import { Street } from './Street';
import { useSay } from './Toast';

const WEEK = [1, 2, 3, 4, 5, 6, 0];
const ANSWERS: Record<string, string> = { in: 'in', late: 'late', tentative: 'maybe', out: 'out' };

/** Everything about one person in one place. Anyone sees who they are and where they play; an officer changes it. */
export function PersonSheet({ board, person: p, onClose }: { board: Board; person: Person; onClose: () => void }) {
  const { state, poll, zone, admin, maker, meId, absences } = board;
  const say = useSay();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<'remove' | 'unlock' | null>(null);
  const isMe = p.id === meId;
  const { teams } = state;
  const tops = teams.filter((t) => !t.parent || !teams.some((x) => x.id === t.parent));
  const officer = state.officers.includes(p.id);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (err) {
      say(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const roleIn = (id: string) => primaryRole(onTeam(p, teams.find((t) => t.id === id)?.specByMember?.[p.id]));
  const rolePills = (id: string) =>
    p.specs.length > 1 && (
      <section className="pick">
        <h3>In {teams.find((t) => t.id === id)!.name}</h3>
        <div className="day-chips">
          {p.specs.map((s) => {
            const on = (teams.find((t) => t.id === id)!.specByMember?.[p.id] ?? p.specs[0]) === s;
            return (
              <button key={s} type="button" className="chip" aria-pressed={on} onClick={() => !on && void board.setSpec(p, id, s)}>
                {rolesFor(p.cls, [s])[0]}, {s}
              </button>
            );
          })}
        </div>
      </section>
    );

  /** Someone's role on a roster, then which of its groups they're in and the same again there. */
  const within = (t: Team): ReactNode => {
    const groups = childTeams(t.id, teams);
    const at = groups.find((g) => teamMembers(g, teams).includes(p.id));
    const first = board.runs(t.id)[0];
    const fit = first ? hoursFit(p.marks, first.run.raid, first.next, poll).kind : 'free';
    return (
      <Fragment key={t.id}>
        {rolePills(t.id)}
        {(fit === 'busy' || fit === 'partial') && first?.next && (
          <p className="lamp">
            {fit === 'busy' ? 'busy' : 'free for part of'} {weekdayName(localTime(first.next.start, zone).weekday, 'long')}s, when {t.name} raids
          </p>
        )}
        {groups.length > 0 && (
          <section className="pick">
            <h3>Group in {t.name}</h3>
            <div className="day-chips">
              {groups.map((g) => (
                <button key={g.id} type="button" className="chip" aria-pressed={at === g} onClick={() => at !== g && void board.put(p, g.id)}>
                  {g.name}
                </button>
              ))}
              <button type="button" className="chip" aria-pressed={!at} onClick={() => at && void board.put(p, t.id)}>
                no group
              </button>
            </div>
          </section>
        )}
        {at && within(at)}
      </Fragment>
    );
  };

  const now = Date.now();
  const nights = raidsOf(state, state.people.map((x) => x.id))
    .filter((r) => !r.event?.off && (r.seats?.members.includes(p.id) ?? true))
    .flatMap((r) => nightsOf(poll, r, now, r.mode === 'weekly' ? 2 : 1).filter((n) => !n.off && n.end > now).map((n) => ({ r, n, said: state.signups[eventKey(r.owner, n.night)]?.people[p.id] })))
    .sort((a, b) => a.n.start - b.n.start)
    .slice(0, 6);
  const said = (x: (typeof nights)[number]) => (x.said ? ANSWERS[x.said.status] : 'no answer');
  const day = (at: number) => {
    const t = localTime(at, zone);
    return `${weekdayName(t.weekday, 'short')} ${formatDate(t, 'short')}`;
  };
  const e = useMemo(() => evenings(board.grid, [p]), [board.grid, p]);
  const hours = useMemo(() => eveningHours(e, 9), [e]);
  const marked = WEEK.filter((d) => hours.some((h) => e.level(d, h) > 0));
  const away = absences[p.id] ?? [];

  return (
    <Sheet title={<Who p={p} />} sub={[p.cls ? classLabel(p.cls, p.specs) : p.spec, officer && 'officer', p.level60 === false && 'levelling'].filter(Boolean).join(', ')} onClose={onClose}>
      {p.note && <p className="sheet-note">“{p.note}”</p>}
      {admin
        ? tops.length > 0 && (
            <div className="person-team">
              <section className="pick">
                <h3>{tops.length > 1 ? 'Teams' : 'Team'}</h3>
                <div className="day-chips">
                  {tops.map((t) => {
                    const on = teamMembers(t, teams).includes(p.id);
                    return (
                      <button key={t.id} type="button" className="chip" aria-pressed={on} onClick={() => void (on ? board.leave(p, t.id) : board.put(p, t.id))}>
                        {t.name}
                      </button>
                    );
                  })}
                </div>
              </section>
              {tops.filter((t) => teamMembers(t, teams).includes(p.id)).map((t) => within(t))}
            </div>
          )
        : tops.some((t) => teamMembers(t, teams).includes(p.id)) && (
            <p>
              {teams.filter((t) => t.members.includes(p.id)).map((t) => `${t.name}, ${roleIn(t.id)}`).join('; ')}
            </p>
          )}

      <div className="folds">
        {admin && nights.length > 0 && (
          <Fold label="Coming up" value={`${day(nights[0].n.start)}, ${said(nights[0])}`}>
            <ul className="lines">
              {nights.map((x) => (
                <li key={`${x.r.owner}/${x.n.night}`}>
                  <button type="button" className="text-button" onClick={() => board.onOpenRaid(x.r.owner, x.n.night)}>
                    {x.r.name}, {day(x.n.start)}
                  </button>
                  <span className="muted">{said(x)}</span>
                </li>
              ))}
            </ul>
          </Fold>
        )}
        <Fold label="Hours" value={marked.length ? marked.map((d) => weekdayName(d, 'short')).join(', ') : 'not said yet'}>
          {marked.length > 0 && (
            <Street zone={zone} realm={poll.realm} hours={hours} nights={WEEK.map((d) => ({ weekday: d, door: weekdayName(d, 'short').toLowerCase(), lit: marked.includes(d) }))} pane={(i, h) => ({ level: e.level(WEEK[i], h) })} />
          )}
          {isMe && (
            <button type="button" className="button small" onClick={board.onHours}>
              change your hours
            </button>
          )}
        </Fold>
        {p.alts.length > 0 && (
          <Fold label="Alts" value={p.alts.map((a) => a.name).join(', ')}>
            <ul className="lines">
              {p.alts.map((a) => (
                <li key={a.id}>
                  <Who p={a} />
                  <span className="muted">{classLabel(a.cls, a.specs)}</span>
                </li>
              ))}
            </ul>
          </Fold>
        )}
        {(admin || isMe) && (
          <Fold label="Dates away" value={away.length ? away.map(absenceRange).join(', ') : 'none'}>
            {admin && <AbsenceEditor poll={poll} personId={p.id} auth={{ admin }} absences={away} onSaved={(list) => board.onAbsences(p.id, list)} intro={`${p.name} sees these too.`} />}
          </Fold>
        )}
        {admin && (
          <Fold label="Name, class and note" value="change">
            <PersonForm
              key={p.updated}
              poll={poll}
              person={p}
              submitLabel="save"
              onCancel={onClose}
              onSubmit={async (input) => {
                const saved = (await Effect.runPromise(api.save(poll.id, p.id, { admin }, input))).person;
                board.onPerson(saved);
                say(`Saved ${saved.name}`);
              }}
            />
          </Fold>
        )}
      </div>

      {admin && (
        <div className="sheet-foot">
          {maker && !state.owners.includes(p.id) && (p.discord || officer) && (
            <button type="button" className="text-button" disabled={busy} onClick={() => void run(async () => {
              board.onState(await Effect.runPromise(api.officer(poll.id, p.id, admin, !officer)));
              say(officer ? `${p.name} is no longer an officer` : `${p.name} is an officer`);
            })}>
              {officer ? 'stand down as officer' : 'make officer'}
            </button>
          )}
          {(p.hasPassword || p.discord) && !isMe && (
            <button type="button" className="text-button" onClick={() => setAsking(asking === 'unlock' ? null : 'unlock')}>
              reset sign-in
            </button>
          )}
          <button type="button" className="text-button danger" onClick={() => setAsking(asking === 'remove' ? null : 'remove')}>
            remove from the guild
          </button>
          {asking && (
            <p className="sheet-ask">
              {asking === 'remove' ? `This deletes ${p.name}’s hours and answers, and can’t be undone. ` : `This signs ${p.name} out everywhere. They sign back in by typing their name. `}
              <button
                type="button"
                className={`button small ${asking === 'remove' ? 'danger' : ''}`}
                disabled={busy}
                onClick={() => void run(async () => {
                  if (asking === 'remove') {
                    onClose();
                    await board.onRemove(p.id);
                    say(`Removed ${p.name}`);
                  } else {
                    board.onState(await Effect.runPromise(api.unlock(poll.id, p.id, admin)));
                    setAsking(null);
                    say(`${p.name} can sign in again`);
                  }
                })}
              >
                {asking === 'remove' ? 'remove them' : 'reset it'}
              </button>
            </p>
          )}
        </div>
      )}
    </Sheet>
  );
}
