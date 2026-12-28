import * as Effect from 'effect/Effect';
import { type ReactNode, useContext, useState } from 'react';
import type { Person, Poll, PollState } from '../core/types';
import { type RaidOf, teamNamesOf } from '../core/event';
import type { RaidNight } from '../core/raid';
import { formatDate, formatRange, plural, weekdayName } from '../core/format';
import { localTime } from '../core/time';
import { LATE_STEPS, SIGNUP_NOTE_MAX, type EventSignups, type Move, type Roster, type Signup, type SignupStatus, type Usually, eventKey, leadSpec, maySignUp, playing } from '../core/signup';
import { clashesFor, rosterFor } from '../core/clash';
import type { Seating } from '../core/seating';
import { type Absence, awayOn } from '../core/absence';
import { type Fill, candidates, readiness } from '../core/readiness';
import { fillPool } from '../core/fillPool';
import { ROLES, classLabel, rolesFor, specsFor } from '../core/classes';
import { api } from './api';
import { notLinked, usesDiscord } from '../core/linked';
import { classStyle } from './ClassPicker';
import { RoleIcon } from './icons';
import { AbsencesContext } from './Absences';
import { GuestControls } from './GuestRequests';
import { Groups } from './Groups';
import { NightRoster } from './NightRoster';

// Sign-ups for a locked-in raid's nights: your answer for a night, and who's seated, on standby, maybe,
// out, away or still to answer. The raid's team is seated first, then anyone else, first come.

type Auth = { token?: string; admin?: string };

const LABELS: Record<SignupStatus, string> = { in: 'in', late: 'late', tentative: 'maybe', out: 'out' };

/** One night's roster, dated absences counted: the card's head and the panel under it read the same one. */
export function useRoster(state: PollState, of: RaidOf, night: RaidNight) {
  return rosterOf(state, of, night, useContext(AbsencesContext));
}

/** The same roster outside a component, for a list of nights: dated absences count only where they're known. */
export function rosterOf(state: PollState, of: RaidOf, night: RaidNight, absences: Record<string, readonly Absence[]>): Roster {
  return rosterFor(state, of, night, absences);
}

/** "needs 1 tank, 3 healers, 1 dps" while seats are short, else nothing. */
export function needs(seating: Seating): string {
  return shortWords(readiness(seating).short);
}

/** The same words from the seats short, by role. */
export function shortWords(short: Record<string, number>): string {
  const roles = Object.entries(short);
  if (roles.length === 0) return '';
  return `needs ${roles.map(([role, n]) => (role === 'dps' ? `${n} dps` : plural(n, role))).join(', ')}`;
}

const FILL_VERB: Record<string, string> = { tank: 'could tank', healer: 'could heal', dps: 'could dps' };
/** How many possible fills show before "more": the rest, and anyone not usually free, wait behind it. */
const FILL_SHOWN = 4;

/**
 * For an officer, under a short night: who could take each empty seat, best bet first, and why they're
 * listed. Someone on standby can be seated here with the same move as edit seats; everyone else is only a
 * name to ask, since usual hours are a hint and never a yes.
 */
function CouldFill({
  r,
  people,
  event,
  pollRoles,
  moving,
  onSeat,
}: {
  r: Roster;
  people: Person[];
  event: EventSignups | undefined;
  pollRoles: string[];
  moving: boolean;
  onSeat: (id: string) => void;
}) {
  const short = Object.entries(readiness(r.seating).short);
  if (short.length === 0) return null;
  const byId = new Map(people.map((p) => [p.id, p]));
  const row = (c: Fill) => {
    const main = byId.get(c.id);
    const benched = event?.moves[c.id] === 'bench';
    const action = benched ? 'undo bench' : 'seat';
    return (
      <li key={`${c.id}/${c.as ?? ''}`} className="fill-row">
        <span className="fill-who">
          <span className="roster-name" style={classStyle(c.cls)}>
            {c.name}
            {c.as && main && <span className="muted"> ({main.name}’s alt)</span>}
          </span>
          <span className="fill-why">
            {[c.cls && classLabel(c.cls, c.specs), benched ? 'benched by an officer' : REASON_WORDS[c.reason]].filter(Boolean).join(' · ')}
          </span>
          {c.note && <span className="signup-note">{c.note}</span>}
        </span>
        {c.seatable && (
          <button type="button" className="button small" disabled={moving} aria-label={`${action} · ${c.name}`} onClick={() => onSeat(c.id)}>
            {action}
          </button>
        )}
      </li>
    );
  };
  return (
    <aside className="fill" aria-label="Who could fill">
      {short.map(([role, n]) => {
        const all = candidates(r, people, event, role, pollRoles);
        const likely = all.filter((c) => c.reason !== 'not usually free');
        const shown = likely.slice(0, FILL_SHOWN);
        const more = all.filter((c) => !shown.includes(c));
        return (
          <section key={role} className="fill-role">
            <h4 className="fill-head">
              {FILL_VERB[role] ?? `could play ${role}`} <span className="fill-count">· {n} short</span>
            </h4>
            {shown.length > 0 && <ul className="fill-list">{shown.map(row)}</ul>}
            {more.length > 0 && (
              <details className="fill-more">
                <summary>{shown.length > 0 ? `more (${more.length})` : `not usually free (${more.length})`}</summary>
                <ul className="fill-list">{more.map(row)}</ul>
              </details>
            )}
            {all.length === 0 && <p className="fill-none">No other {role} available to suggest.</p>}
          </section>
        );
      })}
      <p className="fill-hint">Usual hours aren’t a yes: only a sign-up takes a seat.</p>
    </aside>
  );
}

const REASON_WORDS: Record<Fill['reason'], string> = {
  standby: 'on standby',
  maybe: 'maybe',
  'usually free': 'usually free, hasn’t answered',
  'free if needed': 'free if needed, hasn’t answered',
  'not usually free': 'not usually free, hasn’t answered',
};

function nightLabel(instant: number, zone: string): string {
  const t = localTime(instant, zone);
  return `${weekdayName(t.weekday, 'short')} ${formatDate(t, 'short')}`;
}

/** Who has said they're out, by main name, on a card that doesn't show its roster. */
export function OutNames({ ids, people, className }: { ids: string[]; people: Person[]; className: string }) {
  if (ids.length === 0) return null;
  const names = ids.map((id) => people.find((p) => p.id === id)?.name ?? 'someone');
  return (
    <span className={className}>
      {ids.length} out: {names.join(', ')}
    </span>
  );
}

/** Only for you: the other raids you're in or late for that run over this one. Both sign-ups stand. */
export function ClashWarning({ state, of, night, me, zone }: { state: PollState; of: RaidOf; night: RaidNight; me: Person; zone: string }) {
  const event = state.signups[eventKey(of.owner, night.night)];
  const status = event?.people[me.id]?.status;
  const coming = !night.off && (status === 'in' || status === 'late') && maySignUp(of.seats, event, me.id);
  const others = coming ? clashesFor(state, of.owner, night, me.id) : [];
  // The live region stays in the page, so a warning that appears is read out.
  return (
    <div role="status">
      {others.length > 0 && (
        <p className="signup-clash">
          This overlaps {others.length > 1 ? 'other raids' : 'another raid'} you’re signed up for:
          {others.map((o) => (
            <span key={eventKey(o.owner, o.night)} className="signup-clash-night">
              <b>{o.name}</b>, {nightLabel(o.start, zone)}, {formatRange(o.start, o.end, zone)}
            </span>
          ))}
          {others.length > 1 ? 'All' : 'Both'} sign-ups are saved.
        </p>
      )}
    </div>
  );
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
      onState(await Effect.runPromise(api.signUp(pollId, { owner, night }, me.id, auth, { status, late, ...extra })));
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

export function StandbyNote({ benched }: { benched: boolean }) {
  return (
    <p className="muted standby-note">
      {benched
        ? 'A raid lead put you on standby.'
        : 'You’re signed up. There’s no open seat for your roles right now, so you’re on standby. Nobody benched you.'}
    </p>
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
  onSignIn?: (owner: string, night: string) => void;
  renderFooter?: (night: RaidNight) => ReactNode;
  onState: (state: PollState) => void;
}) {
  const { owner, seats: team } = of;
  const [error, setError] = useState('');
  const absences = useContext(AbsencesContext);
  // Which nights have their seat controls showing: off until the organizer asks, and kept through refreshes.
  const [seatsOpen, setSeatsOpen] = useState<Record<string, boolean>>({});
  const editing = Boolean(auth.admin && seatsOpen[night.night]);
  const event = state.signups[eventKey(owner, night.night)];
  const byId = new Map(state.people.map((p) => [p.id, p]));
  const r = useRoster(state, of, night);
  const meAway = me && !Boolean(event?.people[me.id]) ? awayOn(absences[me.id], night.night) : undefined;
  const members = new Set(team?.members ?? []);
  const moves = event?.moves ?? {};
  const signup = (id: string) => event?.people[id];
  const seatedIds = new Set(r.seating.seated.map((s) => s.id));
  const placedCount = (state.groups?.[eventKey(owner, night.night)] ?? []).flat().filter((id) => seatedIds.has(id)).length;

  const [moving, setMoving] = useState(false);
  const move = async (id: string, to: Move | null) => {
    if (!auth.admin || moving) return;
    setMoving(true);
    setError('');
    try {
      onState(await Effect.runPromise(api.move(poll.id, auth.admin, { owner, night: night.night }, id, to)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setMoving(false);
    }
  };

  const hubDiscord = usesDiscord(poll, state.people);
  const name = (id: string) => {
    const p = byId.get(id);
    const s = signup(id);
    const now = p && playing(p, s, poll.roles, leadSpec(team, p));
    return (
      <span className="roster-name" style={classStyle(now?.cls ?? '')}>
        {now?.alt ? now.name : (p?.name ?? 'someone')}
        {now?.alt && <span className="muted"> ({p!.name}’s alt)</span>}
        {now?.changed && !(editing && (s?.status === 'in' || s?.status === 'late')) && <span className="muted"> {classLabel(now.cls, now.specs)}</span>}
        {id === me?.id && <span className="muted"> (you)</span>}
        {p?.level60 === false && (
          <>
            {' '}
            <span className="levelling">levelling</span>
          </>
        )}
        {s?.status === 'late' && <span className="muted"> {s.late} min late</span>}
        {team && !members.has(id) && <span className="muted"> guild</span>}
        {auth.admin && p && notLinked(p, hubDiscord) && (
          <>
            {' '}
            <span className="unlinked-tag">not linked</span>
          </>
        )}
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
      <button type="button" className="text-button" disabled={moving} onClick={() => void move(id, null)}>
        undo {moved}
      </button>
    ) : (
      <button type="button" className="text-button" disabled={moving} onClick={() => void move(id, seated ? 'bench' : 'seat')}>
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

  const fill =
    auth.admin && size && !night.off && needs(r.seating) ? (
      <CouldFill
        r={fillPool(state, of, night, r, absences)}
        people={state.people}
        event={event}
        pollRoles={poll.roles}
        moving={moving}
        onSeat={(id) => void move(id, moves[id] === 'bench' ? null : 'seat')}
      />
    ) : null;

  return (
    <div className="event">
      {nights.length > 1 && (
        <div className="event-nights" role="group" aria-label="Night">
          {nights.map((n) => {
            // For officers, each night says how ready it is, so the one that needs work shows at a glance.
            // Nobody else sees it: to a raider it would read as pressure.
            const ready = auth.admin && size && !n.off ? readiness(rosterOf(state, of, n, absences).seating) : null;
            const short = ready ? Object.keys(ready.short).length > 0 : false;
            return (
              <button
                key={n.night}
                type="button"
                className="chip small"
                aria-pressed={n.night === night.night}
                data-off={n.off || undefined}
                data-short={short || undefined}
                onClick={() => onPick(n.night)}
              >
                {nightLabel(n.start, zone)}
                {n.off && ' · off'}
                {ready && (
                  <span className="night-ready">
                    {' · '}
                    {ready.seated}/{ready.size}
                    {short && <span className="visually-hidden">, {shortWords(ready.short)}</span>}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
      {team?.closed && !night.off && (
        <GuestControls key={eventKey(owner, night.night)} state={state} nightKey={eventKey(owner, night.night)}
          auth={auth} me={me} blocked={!!me && !maySignUp(team, event, me.id)} teams={teamNamesOf(of, '&')} onState={onState} />
      )}
      {night.off ? (
        <p className="event-me muted">
          <span className="raid-off">called off</span> for {nightLabel(night.start, zone)}.
        </p>
      ) : me && !maySignUp(team, event, me.id) ? null : me ? (
        (meAway || signup(me.id) || (me.cls && me.specs.length > 1)) && (
          <div className="event-me">
            <span className="muted">You, {nightLabel(night.start, zone)}:</span>{' '}
            {r.standby.includes(me.id) && <StandbyNote benched={moves[me.id] === 'bench'} />}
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
            <button type="button" className="button small primary" onClick={() => onSignIn(owner, night.night)}>
              sign in to sign up
            </button>
          </div>
        )
      )}
      {!night.off && (
        <>
          <div className="event-split" data-fill={fill && !editing ? true : undefined} data-editing={editing || undefined}>
            {fill}
            <div className="event-lineup">
              {auth.admin && (r.seating.seated.length > 0 || r.standby.length > 0) && (
                <button
                  type="button"
                  className="text-button event-seats"
                  aria-expanded={editing}
                  onClick={() => setSeatsOpen((open) => ({ ...open, [night.night]: !editing }))}
                >
                  {editing ? 'done' : 'edit seats and specs'}
                </button>
              )}
              {editing && auth.admin && event && (r.seating.seated.length > 0 || r.standby.length > 0) && (
                <NightRoster key={eventKey(owner, night.night)} state={state} of={of} night={night.night}
                  date={nightLabel(night.start, zone)} lineup={r} admin={auth.admin} moving={moving}
                  name={name} control={seatControl} onState={onState} />
              )}
              {!editing && r.seating.seated.length > 0 && (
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
              {!editing && r.standby.length > 0 && (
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
              {r.elsewhere.length > 0 && (
                <p className="event-line">
                  <span className="event-role">in another raid then</span>
                  <span className="event-people">
                    {r.elsewhere.map((id) => (
                      <span key={id} className="event-person" data-back>
                        {name(id)}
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
            </div>
          </div>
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
