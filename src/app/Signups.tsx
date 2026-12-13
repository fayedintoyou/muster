import { type ReactNode, useContext, useState } from 'react';
import type { Person, Poll, PollState } from '../core/types';
import { type RaidOf, teamNamesOf } from '../core/event';
import type { RaidNight } from '../core/raid';
import { formatDate, plural, weekdayName } from '../core/format';
import { localTime } from '../core/time';
import { LATE_STEPS, SIGNUP_NOTE_MAX, type Move, type Signup, type SignupStatus, type Usually, eventKey, playing, roster } from '../core/signup';
import type { Seating } from '../core/seating';
import { ROLES, classLabel, rolesFor, specsFor } from '../core/classes';
import { api } from './api';
import { classStyle } from './ClassPicker';
import { RoleIcon } from './icons';
import { AbsencesContext } from './Absences';
import { Groups } from './Groups';

// Sign-ups for a locked-in raid's nights: your answer for a night, and who's seated, on standby, maybe,
// out, away or still to answer. The raid's team is seated first, then anyone else, first come.

type Auth = { token?: string; admin?: string };

const LABELS: Record<SignupStatus, string> = { in: 'in', late: 'late', tentative: 'maybe', out: 'out' };

/** One night's roster, dated absences counted: the card's head and the panel under it read the same one. */
export function useRoster(poll: Poll, state: PollState, of: RaidOf, night: string) {
  const absences = useContext(AbsencesContext);
  return roster(state.people, state.signups[eventKey(of.owner, night)], of.raid, of.seats, poll, { night, of: absences });
}

/** "needs 1 tank, 3 healers, 1 dps" while seats are short, else nothing. */
export function needs(seating: Seating): string {
  const short = Object.entries(seating.want)
    .map(([role, n]) => [role, n - (seating.filled[role] ?? 0)] as const)
    .filter(([, n]) => n > 0);
  if (short.length === 0) return '';
  return `needs ${short.map(([role, n]) => (role === 'dps' ? `${n} dps` : plural(n, role))).join(', ')}`;
}

function nightLabel(instant: number, zone: string): string {
  const t = localTime(instant, zone);
  return `${weekdayName(t.weekday, 'short')} ${formatDate(t, 'short')}`;
}

/** "main:" for their main as usual, "main:holy" for a spec this night, "<alt id>:" for an alt, and so on. */
const playValue = (s: Pick<Signup, 'as' | 'specs'> | undefined) => `${s?.as ?? 'main'}:${s?.specs?.join('+') ?? ''}`;

/**
 * Your answer for one night, in two parts that share `sending`: `answer` is in · late · maybe · out and how
 * late once late; `details` is who they're playing once coming, and a note. Buttons say they're busy with
 * aria-disabled, which, unlike disabled, leaves the keyboard where it was.
 */
export function SignupButtons({
  pollId,
  owner,
  night,
  me,
  current,
  auth,
  part,
  sending: [busy, setBusy],
  onState,
}: {
  pollId: string;
  owner: string;
  night: string;
  me: Person;
  current: Signup | undefined;
  auth: Auth;
  part: 'answer' | 'details';
  sending: [boolean, (busy: boolean) => void];
  onState: (state: PollState) => void;
}) {
  const [error, setError] = useState('');
  const [noting, setNoting] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const send = async (
    status: SignupStatus | null,
    late?: number,
    extra?: { as?: string | null; specs?: string[] | null; note?: string | null },
  ) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      onState(await api.signUp(pollId, { owner, night }, me.id, auth, { status, late, ...extra }));
      if (extra && 'note' in extra) setNoting(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="signup">
      {part === 'answer' ? (
        <>
          <span className="segmented small" role="group" aria-label="Coming?">
            {(Object.keys(LABELS) as SignupStatus[]).map((status) => (
              <button
                key={status}
                type="button"
                aria-pressed={current?.status === status}
                aria-disabled={busy}
                onClick={() =>
                  void (current?.status === status ? send(null) : send(status, status === 'late' ? LATE_STEPS[0] : undefined))
                }
              >
                {LABELS[status]}
              </button>
            ))}
          </span>
          {current?.status === 'late' && (
            <select
              aria-label="How late"
              value={current.late}
              aria-disabled={busy}
              onChange={(e) => void send('late', Number(e.target.value))}
            >
              {LATE_STEPS.map((m) => (
                <option key={m} value={m}>
                  {m} min late
                </option>
              ))}
            </select>
          )}
        </>
      ) : (
        <>
          {(!current || current.status !== 'out') && !current?.as && me.cls && me.specs.length > 1 && (
            <span className="signup-roles" role="group" aria-label="Sign up as role">
              <span className="muted">as:</span>
              {me.specs.map((spec) => {
                const r = rolesFor(me.cls, [spec]);
                const primary = r[0] ?? 'dps';
                const active = Boolean(current) && current?.specs?.length === 1 && current.specs[0] === spec;
                return (
                  <button
                    key={spec}
                    type="button"
                    className="chip small signup-role-btn"
                    aria-pressed={active}
                    aria-disabled={busy}
                    onClick={() =>
                      void send(current ? current.status : 'in', current?.late, { as: null, specs: [spec] })
                    }
                  >
                    <RoleIcon role={primary} />
                    {r.length ? `${r.join('/')} · ${spec}` : spec}
                  </button>
                );
              })}
              <button
                type="button"
                className="chip small signup-role-btn"
                aria-pressed={Boolean(current && current.status !== 'out' && !current.specs?.length)}
                aria-disabled={busy}
                onClick={() =>
                  void send(current ? current.status : 'in', current?.late, { as: null, specs: null })
                }
              >
                either
              </button>
            </span>
          )}
          {current && current.status !== 'out' && (me.alts.length > 0 || specsFor(me.cls).length > 0) && (
            <select
              aria-label="Playing"
              className="signup-playing"
              value={playValue(current)}
              aria-disabled={busy}
              onChange={(e) => {
                const [as, specs] = e.target.value.split(':');
                void send(current.status, current.late, { as: as === 'main' ? null : as, specs: specs ? specs.split('+') : null });
              }}
            >
              {[{ id: 'main', name: me.name, cls: me.cls, specs: me.specs }, ...me.alts].map((c) => (
                <optgroup key={c.id} label={c.id === 'main' ? `${c.name} (main)` : c.name}>
                  <option value={`${c.id}:`}>
                    {c.name}, {classLabel(c.cls, c.specs)}
                  </option>
                  {specsFor(c.cls)
                    .filter((spec) => c.specs.join() !== spec)
                    .map((spec) => (
                      <option key={spec} value={`${c.id}:${spec}`}>
                        {c.name}, {spec} {c.cls} this night
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
          )}
          {current &&
            (noting ? (
              <form
                className="signup-note-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void send(current.status, current.late, { note: noteDraft.trim() || null });
                }}
              >
                <input
                  aria-label="Sign-up note"
                  value={noteDraft}
                  maxLength={SIGNUP_NOTE_MAX}
                  placeholder="Optional note (e.g. can flex heal, hard stop at 11)"
                  disabled={busy}
                  autoFocus
                  onChange={(e) => setNoteDraft(e.target.value)}
                />
                <button type="submit" className="button small" disabled={busy}>
                  save
                </button>
                <button type="button" className="text-button" onClick={() => setNoting(false)}>
                  cancel
                </button>
              </form>
            ) : (
              <button
                type="button"
                className="text-button signup-note-toggle"
                aria-disabled={busy}
                onClick={() => {
                  if (busy) return;
                  setNoteDraft(current.note ?? '');
                  setNoting(true);
                }}
              >
                {current.note ? 'edit note' : '+ note'}
              </button>
            ))}
        </>
      )}
      {error && (
        <span className="error" role="alert">
          {' '}
          {error}
        </span>
      )}
    </span>
  );
}

/** A raid's coming nights: pick one, say who you'll play, and see its roster. */
export function EventPanel({
  poll,
  state,
  of,
  zone,
  me,
  auth,
  night,
  nights,
  onPick,
  sending,
  onSignIn,
  renderFooter,
  onState,
}: {
  poll: Poll;
  state: PollState;
  /** The poll's raid, a team's or an event. */
  of: RaidOf;
  zone: string;
  me?: Person;
  auth: Auth;
  /** The night shown, one of `nights`; the card's head shows the same one. */
  night: RaidNight;
  nights: RaidNight[];
  onPick: (night: string) => void;
  sending: [boolean, (busy: boolean) => void];
  onSignIn?: () => void;
  renderFooter?: (night: RaidNight) => ReactNode;
  onState: (state: PollState) => void;
}) {
  const { owner, seats: team } = of;
  const [error, setError] = useState('');
  // Which nights have their seat controls showing: off until the organizer asks, and kept through refreshes.
  const [seatsOpen, setSeatsOpen] = useState<Record<string, boolean>>({});
  const editing = Boolean(seatsOpen[night.night]);
  const event = state.signups[eventKey(owner, night.night)];
  const byId = new Map(state.people.map((p) => [p.id, p]));
  const r = useRoster(poll, state, of, night.night);
  const meAway = me && r.away.find((a) => a.id === me.id);
  const members = new Set(team?.members ?? []);
  const moves = event?.moves ?? {};
  const signup = (id: string) => event?.people[id];
  const seatedIds = new Set(r.seating.seated.map((s) => s.id));
  const placedCount = (state.groups?.[eventKey(owner, night.night)] ?? []).flat().filter((id) => seatedIds.has(id)).length;

  const move = async (id: string, to: Move | null) => {
    if (!auth.admin) return;
    setError('');
    try {
      onState(await api.move(poll.id, auth.admin, { owner, night: night.night }, id, to));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const name = (id: string) => {
    const p = byId.get(id);
    const s = signup(id);
    const now = p && playing(p, s, poll.roles);
    return (
      <span className="roster-name" style={classStyle(now?.cls ?? '')}>
        {now?.alt ? now.name : (p?.name ?? 'someone')}
        {now?.alt && <span className="muted"> ({p!.name}’s alt)</span>}
        {now?.changed && <span className="muted"> {classLabel(now.cls, now.specs)}</span>}
        {id === me?.id && <span className="muted"> (you)</span>}
        {p?.level60 === false && (
          <>
            {' '}
            <span className="levelling">levelling</span>
          </>
        )}
        {s?.status === 'late' && <span className="muted"> {s.late} min late</span>}
        {team && !members.has(id) && <span className="muted"> guild</span>}
        {s?.note && (
          <>
            {' '}
            <span className="signup-note">{s.note}</span>
          </>
        )}
      </span>
    );
  };
  // Beside a seated or standby name: the action while seats are being edited; otherwise, for someone the
  // organizer has moved, a word that says so.
  const seatControl = (id: string, seated: boolean) => {
    if (!auth.admin) return null;
    const moved = moves[id];
    if (!editing) {
      if (!moved) return null;
      const word = moved === 'bench' ? 'benched' : seated ? 'seated by hand' : 'moved by hand';
      return <span className="muted seat-moved">{word}</span>;
    }
    return moved ? (
      <button type="button" className="text-button" onClick={() => void move(id, null)}>
        undo {moved}
      </button>
    ) : (
      <button type="button" className="text-button" onClick={() => void move(id, seated ? 'bench' : 'seat')}>
        {seated ? 'bench' : 'seat'}
      </button>
    );
  };

  const size = team ? team.size : poll.size;
  const roles = [...ROLES, ...new Set(r.seating.seated.map((s) => s.role).filter((x) => !ROLES.includes(x)))];
  const groups: Record<Usually, string> = {
    free: 'usually free',
    'if needed': 'free if needed',
    busy: 'not usually free',
  };
  // A row where someone left a note lists one person to a line, so each note is plainly theirs.
  const noted = (ids: string[]) => ids.some((id) => signup(id)?.note) || undefined;
  const usuallyFreeCount = r.unanswered.filter((x) => x.usually === 'free').length;
  const buckets = (['free', 'if needed', 'busy'] as const)
    .map((u) => [u, r.unanswered.filter((x) => x.usually === u)] as const)
    .filter(([, list]) => list.length > 0)
    .map(([u, list]) => (
      <span key={u} className="event-bucket">
        {list.map((x) => byId.get(x.id)?.name).join(', ')} <span className="muted">({groups[u]})</span>
      </span>
    ));

  return (
    <div className="event">
      {nights.length > 1 && (
        <div className="event-nights" role="group" aria-label="Night">
          {nights.map((n) => (
            <button
              key={n.night}
              type="button"
              className="chip small"
              aria-pressed={n.night === night.night}
              data-off={n.off || undefined}
              onClick={() => onPick(n.night)}
            >
              {nightLabel(n.start, zone)}
              {n.off && ' · off'}
            </button>
          ))}
        </div>
      )}
      {night.off ? (
        <p className="event-me muted">
          <span className="raid-off">called off</span> for {nightLabel(night.start, zone)}.
        </p>
      ) : me && team?.closed && !members.has(me.id) ? (
        <p className="event-me muted">Team only: for the people on {teamNamesOf(of, '&') || 'the team'}.</p>
      ) : me ? (
        (meAway || signup(me.id) || (me.cls && me.specs.length > 1)) && (
          <div className="event-me">
            <span className="muted">You, {nightLabel(night.start, zone)}:</span>{' '}
            {meAway && <span className="event-away">away{meAway.note && ` (${meAway.note})`}, unless you sign up</span>}
            <SignupButtons
              key={night.night}
              part="details"
              sending={sending}
              pollId={poll.id}
              owner={owner}
              night={night.night}
              me={me}
              current={signup(me.id)}
              auth={auth}
              onState={onState}
            />
          </div>
        )
      ) : (
        onSignIn && (
          <div className="event-me">
            <button type="button" className="button small primary" onClick={onSignIn}>
              sign in to sign up
            </button>
          </div>
        )
      )}
      {!night.off && (
        <>
          {auth.admin && (r.seating.seated.length > 0 || r.standby.length > 0) && (
            <button
              type="button"
              className="text-button event-seats"
              aria-expanded={editing}
              onClick={() => setSeatsOpen((open) => ({ ...open, [night.night]: !editing }))}
            >
              {editing ? 'done' : 'edit seats'}
            </button>
          )}
          {r.seating.seated.length > 0 && (
            <ul className="event-roster" aria-label="Seated">
              {roles.map((role) => {
                const seated = r.seating.seated.filter((s) => s.role === role);
                if (seated.length === 0) return null;
                return (
                  <li key={role}>
                    <span className="event-role">{role}</span>
                    <span className="event-people">
                      {seated.map((s) => (
                        <span key={s.id} className="event-person">
                          {name(s.id)} {seatControl(s.id, true)}
                        </span>
                      ))}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          {r.standby.length > 0 && (
            <p className="event-line">
              <span className="event-role">standby</span>
              <span className="event-people" data-list={noted(r.standby)}>
                {r.standby.map((id) => (
                  <span key={id} className="event-person">
                    {name(id)} {seatControl(id, false)}
                  </span>
                ))}
              </span>
            </p>
          )}
          {r.tentative.length > 0 && (
            <p className="event-line">
              <span className="event-role">maybe</span>
              <span className="event-people" data-list={noted(r.tentative)}>
                {r.tentative.map((id) => (
                  <span key={id} className="event-person" data-back>
                    {name(id)}
                  </span>
                ))}
              </span>
            </p>
          )}
          {r.out.length > 0 && (
            <p className="event-line">
              <span className="event-role">out</span>
              <span className="event-people" data-list={noted(r.out)}>
                {r.out.map((id) => (
                  <span key={id} className="event-person" data-back>
                    {name(id)}
                  </span>
                ))}
              </span>
            </p>
          )}
          {r.away.length > 0 && (
            <p className="event-line">
              <span className="event-role">away</span>
              <span className="event-people" data-list={r.away.some((a) => a.note) || undefined}>
                {r.away.map((a) => (
                  <span key={a.id} className="event-person" data-back>
                    {name(a.id)}
                    {a.note && <span className="signup-note">{a.note}</span>}
                  </span>
                ))}
              </span>
            </p>
          )}
          {r.unanswered.length > 5 ? (
            // A guild's worth of names is folded to a count, and each night starts folded.
            <details key={`unanswered ${night.night}`} className="event-quiet event-quiet-details">
              <summary>
                not answered ({r.unanswered.length}
                {usuallyFreeCount > 0 && ` · ${usuallyFreeCount} usually free`})
              </summary>
              <div className="event-people">{buckets}</div>
            </details>
          ) : (
            r.unanswered.length > 0 && (
              <p className="event-line event-quiet">
                <span className="event-role">not answered</span>
                <span className="event-people">{buckets}</span>
              </p>
            )
          )}
          {r.seating.seated.length > 0 &&
            (placedCount > 0 ? (
              <Groups
                key={night.night}
                pollId={poll.id}
                owner={owner}
                night={night.night}
                seated={r.seating.seated}
                size={size}
                byId={byId}
                stored={state.groups?.[eventKey(owner, night.night)]}
                layout={state.layouts?.[owner]}
                me={me}
                admin={auth.admin}
                onState={onState}
              />
            ) : (
              auth.admin && (
                <details className="event-groups-details">
                  <summary>arrange groups ({r.seating.seated.length} seated)</summary>
                  <Groups
                    key={night.night}
                    pollId={poll.id}
                    owner={owner}
                    night={night.night}
                    seated={r.seating.seated}
                    size={size}
                    byId={byId}
                    stored={state.groups?.[eventKey(owner, night.night)]}
                    layout={state.layouts?.[owner]}
                    me={me}
                    admin={auth.admin}
                    onState={onState}
                  />
                </details>
              )
            ))}
        </>
      )}
      {renderFooter?.(night)}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
