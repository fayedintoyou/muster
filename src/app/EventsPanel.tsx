import { useId, useState } from 'react';
import type { Poll, PollState } from '../core/types';
import { type OneOff, type RaidOf, eventTeamIds, nightsOf, raidsOf } from '../core/event';
import { POLL_RAID } from '../core/signup';
import { formatDate, formatDuration, formatMinute, formatRange, serverTime, weekdayName, zonePlace } from '../core/format';
import { MINUTE, addDays, dateKey, localTime, parseDate, today, zonedInstant } from '../core/time';
import { seatsFor } from '../core/seating';
import { api } from './api';
import { RaidBanner } from './RaidBanner';
import { RaidSize } from './RaidSize';
import { EventPanel } from './Signups';

// The guild's upcoming raids: recurring weekly raids (for teams or the whole guild) and one-off events
// (pug nights, attunement runs), sorted by what's coming next, each with sign-ups and groups.

type Draft = Omit<OneOff, 'id' | 'version'>;

const LENGTHS = Array.from({ length: 16 }, (_, i) => (i + 1) * 30);
const TIMES = Array.from({ length: 96 }, (_, i) => i * 15);

function sizeLine(o: Pick<OneOff, 'size' | 'makeup'>): string {
  if (!o.size) return 'any size';
  const s = seatsFor(o.size, o.makeup);
  return `${o.size} players: ${s.tank} tanks, ${s.healer} healers, ${s.dps} dps`;
}

/** "Sat Dec 12, 8:00–11:00pm". */
function whenLine(o: Pick<OneOff, 'at' | 'minutes'>, zone: string): string {
  const t = localTime(o.at, zone);
  return `${weekdayName(t.weekday, 'short')} ${formatDate(t, 'short')}, ${formatRange(o.at, o.at + o.minutes * MINUTE, zone)}`;
}

export function EventsPanel({
  poll,
  state,
  zone,
  admin,
  meId,
  token,
  onState,
}: {
  poll: Poll;
  state: PollState;
  zone: string;
  admin?: string;
  meId?: string;
  token?: string;
  onState: (state: PollState) => void;
}) {
  const [making, setMaking] = useState(false);
  const all = raidsOf(state, state.people.map((p) => p.id));
  const now = Date.now();
  const me = state.people.find((p) => p.id === meId);
  const coming = all
    .map((r) => {
      if (r.kind === 'event' && r.mode === 'dates') {
        const active = r.event!.at + r.event!.minutes * MINUTE >= now;
        return active ? { raid: r, at: r.event!.at } : null;
      }
      const next = nightsOf(poll, r, now, 4).find((n) => !n.off) ?? nightsOf(poll, r, now, 1)[0];
      return next ? { raid: r, at: next.start } : { raid: r, at: Infinity };
    })
    .filter((x): x is { raid: RaidOf; at: number } => x !== null)
    .sort((a, b) => a.at - b.at);
  // The zone events are made in: the server's, which is how a guild says "8pm".
  const makeZone = poll.realm || zone;

  return (
    <div className="events">
      <h2 className="panel-heading">Raids</h2>
      {coming.length === 0 &&
        (admin ? (
          <p className="hint">
            No raids scheduled yet. Add a weekly raid or one-off event below (or lock a team’s time on the teams tab)—each
            gets its own Discord sign-up post.
          </p>
        ) : (
          <p className="empty">No raids scheduled yet.</p>
        ))}
      {coming.map(({ raid: r }) =>
        r.kind === 'event' ? (
          <EventCard key={r.owner} of={r} poll={poll} state={state} zone={zone} makeZone={makeZone} admin={admin} meId={meId} token={token} onState={onState} />
        ) : (
          <ScheduledRaidCard key={r.owner} of={r} poll={poll} state={state} zone={zone} admin={admin} me={me} token={token} onState={onState} />
        ),
      )}
      {admin &&
        (making ? (
          <EventForm
            initial={{
              name: '',
              at: zonedInstant(addDays(today(makeZone), localTime(now, makeZone).minutes < 19 * 60 ? 0 : 1), 20 * 60, makeZone),
              minutes: poll.length,
              size: poll.size,
              makeup: poll.makeup,
              team: null,
              teams: [],
              repeat: undefined,
              skips: [],
              note: '',
              off: false,
            }}
            poll={poll}
            state={state}
            zone={makeZone}
            submitLabel="make the event"
            onCancel={() => setMaking(false)}
            onSubmit={async (draft) => {
              onState(await api.saveEvent(poll.id, admin, draft));
              setMaking(false);
            }}
          />
        ) : (
          <button type="button" className="button small" onClick={() => setMaking(true)}>
            new event
          </button>
        ))}
    </div>
  );
}

function ScheduledRaidCard({
  of,
  poll,
  state,
  zone,
  admin,
  me,
  token,
  onState,
}: {
  of: RaidOf;
  poll: Poll;
  state: PollState;
  zone: string;
  admin?: string;
  me?: PollState['people'][number];
  token?: string;
  onState: (state: PollState) => void;
}) {
  const team = of.team;
  const onChange = admin
    ? async (next: Parameters<typeof api.lockRaid>[2] | null) => {
        if (of.owner === POLL_RAID) {
          onState(next ? await api.lockRaid(poll.id, admin, next) : await api.unlockRaid(poll.id, admin));
        } else if (team) {
          onState(await api.lockTeamRaid(poll.id, admin, team.id, next));
        }
      }
    : undefined;

  return (
    <section className="team" aria-label={of.name}>
      <div className="team-head">
        <h3>{of.name}</h3>
        <p className="team-size">
          {sizeLine({ size: team ? team.size : poll.size, makeup: team ? team.makeup : poll.makeup })}
          {team ? (team.closed ? <span className="team-only"> · team only</span> : ' · weekly team raid') : ' · weekly guild raid'}
        </p>
      </div>
      <RaidBanner poll={poll} raid={of.raid} zone={zone} label={poll.mode === 'weekly' ? 'weekly:' : 'raid:'} onChange={onChange} />
      <EventPanel poll={poll} state={state} of={of} zone={zone} me={me} auth={{ token, admin }} onState={onState} />
    </section>
  );
}

function EventCard({
  of,
  poll,
  state,
  zone,
  makeZone,
  admin,
  meId,
  token,
  onState,
}: {
  of: RaidOf;
  poll: Poll;
  state: PollState;
  zone: string;
  makeZone: string;
  admin?: string;
  meId?: string;
  token?: string;
  onState: (state: PollState) => void;
}) {
  const o = of.event!;
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  const weekly = o.repeat === 'weekly';
  const server = serverTime(poll.realm, zone, o.at, o.at + o.minutes * MINUTE);
  const teams = of.teams && of.teams.length > 0 ? of.teams : of.team ? [of.team] : [];
  const teamLabel =
    teams.length === 0
      ? 'open to the guild'
      : `for ${teams.length === 1 ? teams[0].name : `${teams.slice(0, -1).map((t) => t.name).join(', ')} & ${teams[teams.length - 1].name}`}`;
  const draft = (): Draft => ({
    name: o.name,
    at: o.at,
    minutes: o.minutes,
    size: o.size,
    makeup: o.makeup,
    team: o.team,
    teams: eventTeamIds(o),
    repeat: o.repeat,
    skips: o.skips ?? [],
    note: o.note,
    off: o.off,
  });
  const run = async (work: () => Promise<void>) => {
    setError('');
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  if (editing && admin) {
    return (
      <section className="team" aria-label={o.name}>
        <EventForm
          initial={draft()}
          poll={poll}
          state={state}
          zone={makeZone}
          submitLabel="save the event"
          onCancel={() => setEditing(false)}
          onSubmit={async (next) => {
            onState(await api.saveEvent(poll.id, admin, next, o.id));
            setEditing(false);
          }}
        />
      </section>
    );
  }

  return (
    <section className="team" aria-label={o.name} data-off={o.off || undefined}>
      <div className="team-head">
        <h3>{o.name}</h3>
        <p className="team-size">
          {sizeLine(o)}
          {weekly && ' · weekly'}
          {` · ${teamLabel}`}
          {of.seats?.closed && <span className="team-only"> · team only</span>}
        </p>
      </div>
      {weekly ? (
        <RaidBanner
          poll={{ ...poll, mode: 'weekly' }}
          raid={of.raid}
          zone={zone}
          label="weekly:"
          allowUnlock={false}
          onChange={
            admin
              ? async (next) => {
                  if (!next) return;
                  onState(await api.saveEvent(poll.id, admin, { ...draft(), skips: next.skips }, o.id));
                }
              : undefined
          }
        />
      ) : (
        <p className="raid-when">
          {whenLine(o, zone)} <span className="muted">{zonePlace(zone)} time</span>
          {server && <span className="muted"> ({server} server)</span>}
          {o.off && <span className="raid-off"> called off</span>}
        </p>
      )}
      {o.note && <p className="poll-notes">{o.note}</p>}
      {(weekly || !o.off) && (
        <EventPanel poll={poll} state={state} of={of} zone={zone} me={state.people.find((p) => p.id === meId)} auth={{ token, admin }} onState={onState} />
      )}
      {admin && (
        <div className="team-actions">
          <button type="button" className="button small" onClick={() => setEditing(true)}>
            change event
          </button>
          {!weekly && (
            <button
              type="button"
              className="text-button"
              onClick={() => void run(async () => onState(await api.saveEvent(poll.id, admin, { ...draft(), off: !o.off }, o.id)))}
            >
              {o.off ? 'back on' : 'call off'}
            </button>
          )}
          {deleting ? (
            <span className="confirm">
              Delete {o.name} and its sign-ups?{' '}
              <button
                type="button"
                className="button small danger"
                onClick={() => void run(async () => onState(await api.deleteEvent(poll.id, admin, o.id)))}
              >
                delete it
              </button>{' '}
              <button type="button" className="text-button" onClick={() => setDeleting(false)}>
                keep it
              </button>
            </span>
          ) : (
            <button type="button" className="text-button danger" onClick={() => setDeleting(true)}>
              delete event
            </button>
          )}
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** An event's name, when (in `zone`, the server's), cadence, how long and big, who it's for, and a note. */
function EventForm({
  initial,
  poll,
  state,
  zone,
  submitLabel,
  onCancel,
  onSubmit,
}: {
  initial: Draft;
  poll: Poll;
  state: PollState;
  zone: string;
  submitLabel: string;
  onCancel: () => void;
  onSubmit: (draft: Draft) => Promise<void>;
}) {
  const start = localTime(initial.at, zone);
  const [name, setName] = useState(initial.name);
  const [date, setDate] = useState(dateKey(start));
  const [minute, setMinute] = useState(start.minutes - (start.minutes % 15));
  const [minutes, setMinutes] = useState(initial.minutes);
  const [repeat, setRepeat] = useState<'weekly' | undefined>(initial.repeat);
  const [size, setSize] = useState(initial.size);
  const [makeup, setMakeup] = useState(initial.makeup);
  const [teams, setTeams] = useState<string[]>(() => eventTeamIds(initial));
  const [note, setNote] = useState(initial.note);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const day = parseDate(date);
  const toggleTeam = (teamId: string) =>
    setTeams((list) => (list.includes(teamId) ? list.filter((x) => x !== teamId) : [...list, teamId]));

  return (
    <form
      className="team-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!day) return setError('Pick a date.');
        setBusy(true);
        setError('');
        try {
          await onSubmit({
            ...initial,
            name,
            at: zonedInstant(day, minute, zone),
            minutes,
            repeat,
            skips: repeat === 'weekly' ? initial.skips : undefined,
            size,
            makeup: size ? makeup : {},
            team: teams[0] ?? null,
            teams,
            note,
          });
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="field">
        <label htmlFor={`event-name-${id}`}>Raid or event name</label>
        <input
          id={`event-name-${id}`}
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={40}
          placeholder="Murky — Barrow Deeps, Guild — Hyjal Summit…"
          autoComplete="off"
        />
      </div>
      <fieldset className="field">
        <legend>How often?</legend>
        <div className="segmented" role="radiogroup" aria-label="Event repeat">
          <button type="button" role="radio" aria-checked={!repeat} onClick={() => setRepeat(undefined)}>
            one time
          </button>
          <button type="button" role="radio" aria-checked={repeat === 'weekly'} onClick={() => setRepeat('weekly')}>
            every week
          </button>
        </div>
      </fieldset>
      <fieldset className="field">
        <legend>
          {repeat === 'weekly' ? 'First night & time' : 'When?'}{' '}
          <span className="muted">{poll.realm ? 'server time' : `${zonePlace(zone)} time`}</span>
        </legend>
        <div className="time-row">
          <label className="select">
            <span className="visually-hidden">Date</span>
            <input type="date" value={date} min={repeat === 'weekly' ? undefined : dateKey(today(zone))} onChange={(e) => setDate(e.target.value)} required />
          </label>
          <label className="select">
            <span className="visually-hidden">Starts</span>
            <select value={minute} onChange={(e) => setMinute(Number(e.target.value))}>
              {TIMES.map((t) => (
                <option key={t} value={t}>
                  {formatMinute(t)}
                </option>
              ))}
            </select>
          </label>
          <label className="select">
            <span className="visually-hidden">How long</span>
            <select value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
              {LENGTHS.map((m) => (
                <option key={m} value={m}>
                  {formatDuration(m)}
                </option>
              ))}
            </select>
          </label>
        </div>
      </fieldset>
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
      {state.teams.length > 0 && (
        <fieldset className="field">
          <legend>Who’s it for?</legend>
          <div className="day-chips team-chips">
            <button type="button" className="chip small" aria-pressed={teams.length === 0} onClick={() => setTeams([])}>
              the guild (anyone)
            </button>
            {state.teams.map((t) => (
              <button
                key={t.id}
                type="button"
                className="chip small"
                aria-pressed={teams.includes(t.id)}
                onClick={() => toggleTeam(t.id)}
              >
                {t.name}
                {t.closed ? ' (team only)' : ''}
              </button>
            ))}
          </div>
          {teams.length > 0 && (
            <p className="hint">
              {teams.length > 1
                ? 'Members of these teams are seated first; pick as many teams as you like.'
                : state.teams.find((t) => t.id === teams[0])?.closed
                  ? 'Only members of this team can sign up.'
                  : 'Team members are seated first, then the rest of the guild.'}
            </p>
          )}
        </fieldset>
      )}
      <div className="field">
        <label htmlFor={`event-note-${id}`}>
          Note <span className="muted">optional</span>
        </label>
        <input
          id={`event-note-${id}`}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={200}
          placeholder="Bring fire resistance; meet at the summoning stone"
          autoComplete="off"
        />
      </div>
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
