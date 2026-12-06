import { useEffect, useId, useMemo, useState } from 'react';
import type { Poll, PollState } from '../core/types';
import { attendanceForWindow, bestWindows } from '../core/best';
import { buildGrid } from '../core/grid';
import { type OneOff, type RaidOf, eventTeamIds, nightsOf, raidsOf } from '../core/event';
import { orderedTeams, teamMembers } from '../core/team';
import { type RaidNight, raidCalendar } from '../core/raid';
import { POLL_RAID, eventKey, roster } from '../core/signup';
import { formatDate, formatDuration, formatMinute, formatRange, serverTime, weekdayName, zonePlace } from '../core/format';
import { MINUTE, addDays, dateKey, localTime, parseDate, today, zonedInstant } from '../core/time';
import { seatsFor } from '../core/seating';
import { discordTimestamps, nextOccurrence } from '../core/occurrence';
import { api } from './api';
import { useCopied } from './copy';
import { RaidSize } from './RaidSize';
import { EventPanel, SignupButtons } from './Signups';

// The guild's upcoming raids: recurring weekly raids (for teams or the whole guild) and one-off events
// (pug nights, attunement runs), sorted by what's coming next, each with compact RSVP-first sign-ups.

type Draft = Omit<OneOff, 'id' | 'version'>;

const LENGTHS = Array.from({ length: 16 }, (_, i) => (i + 1) * 30);
const TIMES = Array.from({ length: 96 }, (_, i) => i * 15);

function sizeLine(o: Pick<OneOff, 'size' | 'makeup'>): string {
  if (!o.size) return 'any size';
  const s = seatsFor(o.size, o.makeup);
  return `${o.size} players: ${s.tank} tanks, ${s.healer} healers, ${s.dps} dps`;
}

/** "Fridays, 9–11pm" for weekly, "Sat Dec 12, 9–11pm" for one-off. */
function nightWhen(start: number, end: number, weekly: boolean, zone: string): string {
  const t = localTime(start, zone);
  const day = weekly ? `${weekdayName(t.weekday, 'long')}s` : `${weekdayName(t.weekday, 'short')} ${formatDate(t, 'short')}`;
  return `${day}, ${formatRange(start, end, zone)}`;
}

function downloadIcs(poll: Poll, title: string, of: RaidOf) {
  const ics = raidCalendar({ ...poll, title, mode: of.mode }, of.raid, `${location.origin}/e/${poll.id}?raid=${of.owner}`);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }));
  link.download = `${title.replace(/[^\w -]+/g, '').trim() || 'raid'}.ics`;
  link.click();
  URL.revokeObjectURL(link.href);
}

export function EventsPanel({
  poll,
  state,
  zone,
  admin,
  meId,
  token,
  focusRaid,
  initialDraft,
  onDraftConsumed,
  onSignIn,
  onState,
}: {
  poll: Poll;
  state: PollState;
  zone: string;
  admin?: string;
  meId?: string;
  token?: string;
  focusRaid?: { owner: string; night?: string } | null;
  initialDraft?: { at: number; minutes: number } | null;
  onDraftConsumed?: () => void;
  onSignIn?: () => void;
  onState: (state: PollState) => void;
}) {
  const [making, setMaking] = useState(Boolean(initialDraft));
  const [seed, setSeed] = useState<{ at: number; minutes: number } | null>(initialDraft ?? null);
  useEffect(() => {
    if (!initialDraft) return;
    setSeed(initialDraft);
    setMaking(true);
    onDraftConsumed?.();
  }, [initialDraft, onDraftConsumed]);
  const all = raidsOf(state, state.people.map((p) => p.id));
  const now = Date.now();
  const me = state.people.find((p) => p.id === meId);
  const coming = all
    .map((r) => {
      if (r.kind === 'event' && r.mode === 'dates') {
        const active = r.event!.at + r.event!.minutes * MINUTE >= now;
        const n = nightsOf(poll, r, now, 1)[0];
        return active && n ? { raid: r, at: r.event!.at, next: n } : null;
      }
      const next = nightsOf(poll, r, now, 4).find((n) => !n.off) ?? nightsOf(poll, r, now, 1)[0];
      return next ? { raid: r, at: next.start, next } : null;
    })
    .filter((x): x is { raid: RaidOf; at: number; next: RaidNight } => x !== null)
    .sort((a, b) => a.at - b.at);

  useEffect(() => {
    if (!focusRaid) return;
    const el = document.getElementById(`raid-${focusRaid.owner}`);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [focusRaid]);

  // Quick-RSVP rows for signed-in members when there are 2+ open upcoming raids.
  const quickRows = me
    ? coming.filter(({ raid: r, next }) => !next.off && (!r.seats?.closed || r.seats.members.includes(me.id)))
    : [];
  // The zone events are made in: the server's, which is how a guild says "8pm".
  const makeZone = poll.realm || zone;

  return (
    <div className="events">
      <div className="teams-bar">
        <h2 className="panel-heading">Raids</h2>
        {admin && !making && (
          <button type="button" className="button small" onClick={() => setMaking(true)}>
            new event
          </button>
        )}
      </div>

      {admin && making && (
        <section className="team">
          <EventForm
            key={seed ? `${seed.at}-${seed.minutes}` : 'new'}
            initial={{
              name: '',
              at:
                seed?.at ??
                zonedInstant(addDays(today(makeZone), localTime(now, makeZone).minutes < 19 * 60 ? 0 : 1), 20 * 60, makeZone),
              minutes: seed?.minutes ?? poll.length,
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
            viewerZone={zone}
            submitLabel="make the event"
            onCancel={() => {
              setMaking(false);
              setSeed(null);
            }}
            onSubmit={async (draft) => {
              onState(await api.saveEvent(poll.id, admin, draft));
              setMaking(false);
              setSeed(null);
            }}
          />
        </section>
      )}

      {me && quickRows.length >= 2 && (
        <section className="week-strip" aria-label="Your upcoming raids">
          <p className="week-strip-head">Your upcoming raids</p>
          <ul className="week-list">
            {quickRows.map(({ raid: r, next }) => {
              const title = r.owner === POLL_RAID ? 'Guild raid' : r.name;
              const t = localTime(next.start, zone);
              const ev = state.signups[eventKey(r.owner, next.night)];
              const seated = roster(state.people, ev, r.raid, r.seats, poll).seating.seated.length;
              const size = r.seats ? r.seats.size : poll.size;
              return (
                <li key={r.owner} className="week-row">
                  <a
                    href={`#raid-${r.owner}`}
                    className="week-info"
                    onClick={(e) => {
                      e.preventDefault();
                      document.getElementById(`raid-${r.owner}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    }}
                  >
                    <span className="week-name">{title}</span>
                    <span className="muted week-meta">
                      {weekdayName(t.weekday, 'short')} {formatDate(t, 'short')}, {formatRange(next.start, next.end, zone)} ·{' '}
                      {size ? `${seated}/${size}` : seated}
                    </span>
                  </a>
                  <SignupButtons
                    key={`${r.owner}/${next.night}`}
                    pollId={poll.id}
                    owner={r.owner}
                    night={next.night}
                    me={me}
                    current={ev?.people[me.id]}
                    auth={{ token, admin }}
                    compact
                    onState={onState}
                  />
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {coming.length === 0 &&
        (admin ? (
          <p className="hint">
            No raids scheduled yet. Click <strong>new event</strong> above to add a weekly raid or one-off run (or lock
            a team’s time on the teams tab)—each gets its own Discord sign-up post.
          </p>
        ) : (
          <p className="empty">No raids scheduled yet.</p>
        ))}

      {coming.map(({ raid: r, next }) =>
        r.kind === 'event' ? (
          <EventCard
            key={r.owner}
            of={r}
            first={next}
            poll={poll}
            state={state}
            zone={zone}
            makeZone={makeZone}
            admin={admin}
            me={me}
            token={token}
            initialNight={focusRaid?.owner === r.owner ? focusRaid.night : undefined}
            onSignIn={onSignIn}
            onState={onState}
          />
        ) : (
          <ScheduledRaidCard
            key={r.owner}
            of={r}
            first={next}
            poll={poll}
            state={state}
            zone={zone}
            admin={admin}
            me={me}
            token={token}
            initialNight={focusRaid?.owner === r.owner ? focusRaid.night : undefined}
            onSignIn={onSignIn}
            onState={onState}
          />
        ),
      )}
    </div>
  );
}

function ScheduledRaidCard({
  of,
  first,
  poll,
  state,
  zone,
  admin,
  me,
  token,
  initialNight,
  onSignIn,
  onState,
}: {
  of: RaidOf;
  first: RaidNight;
  poll: Poll;
  state: PollState;
  zone: string;
  admin?: string;
  me?: PollState['people'][number];
  token?: string;
  initialNight?: string;
  onSignIn?: () => void;
  onState: (state: PollState) => void;
}) {
  const team = of.team;
  const title = of.owner === POLL_RAID ? 'Guild raid' : of.name;
  const [copied, copy] = useCopied();
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState('');
  const weekly = of.mode === 'weekly';
  const server = serverTime(poll.realm, zone, first.start, first.end);

  const saveRaid = async (next: Parameters<typeof api.lockRaid>[2] | null) => {
    if (!admin) return;
    setError('');
    try {
      if (of.owner === POLL_RAID) {
        onState(next ? await api.lockRaid(poll.id, admin, next) : await api.unlockRaid(poll.id, admin));
      } else if (team) {
        onState(await api.lockTeamRaid(poll.id, admin, team.id, next));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <section className="team" id={`raid-${of.owner}`} aria-label={of.name}>
      <div className="team-head">
        <h3>{title}</h3>
        <p className="team-size">
          {sizeLine({ size: team ? team.size : poll.size, makeup: team ? team.makeup : poll.makeup })}
          {weekly && ' · weekly'}
          {team ? (team.closed ? <span className="team-only"> · team only</span> : ` · for ${team.name}`) : ' · guild raid'}
        </p>
      </div>
      <p className="raid-when">
        {nightWhen(first.start, first.end, weekly, zone)} <span className="muted">{zonePlace(zone)} time</span>
        {server && <span className="muted"> ({server} server)</span>}
      </p>
      <EventPanel
        poll={poll}
        state={state}
        of={of}
        zone={zone}
        me={me}
        auth={{ token, admin }}
        initialNight={initialNight}
        onSignIn={onSignIn}
        onState={onState}
        renderFooter={(night) => (
          <div className="raid-foot">
            <button type="button" className="text-button" onClick={() => downloadIcs(poll, title, of)}>
              add to calendar
            </button>
            {!night.off && (
              <button
                type="button"
                className="text-button"
                onClick={() => copy('raid', discordTimestamps(title, night.start, night.end))}
              >
                {copied === 'raid' ? 'copied for discord' : 'copy for discord'}
              </button>
            )}
            {admin && weekly && (
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  const skips = of.raid.skips.includes(night.night)
                    ? of.raid.skips.filter((s) => s !== night.night)
                    : [...of.raid.skips, night.night];
                  void saveRaid({ start: of.raid.start, minutes: of.raid.minutes, skips });
                }}
              >
                {night.off ? 'back on' : 'call off night'}
              </button>
            )}
            {admin &&
              (removing ? (
                <span className="confirm">
                  Remove {title}?{' '}
                  <button type="button" className="button small danger" onClick={() => void saveRaid(null)}>
                    remove it
                  </button>{' '}
                  <button type="button" className="text-button" onClick={() => setRemoving(false)}>
                    keep it
                  </button>
                </span>
              ) : (
                <button type="button" className="text-button danger" onClick={() => setRemoving(true)}>
                  remove weekly raid
                </button>
              ))}
          </div>
        )}
      />
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function EventCard({
  of,
  first,
  poll,
  state,
  zone,
  makeZone,
  admin,
  me,
  token,
  initialNight,
  onSignIn,
  onState,
}: {
  of: RaidOf;
  first: RaidNight;
  poll: Poll;
  state: PollState;
  zone: string;
  makeZone: string;
  admin?: string;
  me?: PollState['people'][number];
  token?: string;
  initialNight?: string;
  onSignIn?: () => void;
  onState: (state: PollState) => void;
}) {
  const o = of.event!;
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  const [copied, copy] = useCopied();
  const weekly = o.repeat === 'weekly';
  const server = serverTime(poll.realm, zone, first.start, first.end);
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
      <section className="team" id={`raid-${o.id}`} aria-label={o.name}>
        <EventForm
          initial={draft()}
          poll={poll}
          state={state}
          zone={makeZone}
          viewerZone={zone}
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
    <section className="team" id={`raid-${o.id}`} aria-label={o.name} data-off={o.off || undefined}>
      <div className="team-head">
        <h3>{o.name}</h3>
        <p className="team-size">
          {sizeLine(o)}
          {weekly && ' · weekly'}
          {` · ${teamLabel}`}
          {of.seats?.closed && <span className="team-only"> · team only</span>}
        </p>
      </div>
      <p className="raid-when">
        {nightWhen(first.start, first.end, weekly, zone)} <span className="muted">{zonePlace(zone)} time</span>
        {server && <span className="muted"> ({server} server)</span>}
        {o.off && <span className="raid-off"> called off</span>}
      </p>
      {o.note && <p className="poll-notes">{o.note}</p>}
      <EventPanel
        poll={poll}
        state={state}
        of={of}
        zone={zone}
        me={me}
        auth={{ token, admin }}
        initialNight={initialNight}
        onSignIn={onSignIn}
        onState={onState}
        renderFooter={(night) => (
          <div className="raid-foot">
            <button type="button" className="text-button" onClick={() => downloadIcs(poll, o.name, of)}>
              add to calendar
            </button>
            {!night.off && (
              <button
                type="button"
                className="text-button"
                onClick={() => copy('event', discordTimestamps(o.name, night.start, night.end))}
              >
                {copied === 'event' ? 'copied for discord' : 'copy for discord'}
              </button>
            )}
            {admin && (
              <>
                <button type="button" className="text-button" onClick={() => setEditing(true)}>
                  change event
                </button>
                <button
                  type="button"
                  className="text-button"
                  onClick={() =>
                    void run(async () => {
                      if (weekly) {
                        const prev = o.skips ?? [];
                        const skips = prev.includes(night.night) ? prev.filter((s) => s !== night.night) : [...prev, night.night];
                        onState(await api.saveEvent(poll.id, admin, { ...draft(), skips }, o.id));
                      } else {
                        onState(await api.saveEvent(poll.id, admin, { ...draft(), off: !o.off }, o.id));
                      }
                    })
                  }
                >
                  {weekly ? (night.off ? 'back on' : 'call off night') : o.off ? 'back on' : 'call off'}
                </button>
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
              </>
            )}
          </div>
        )}
      />
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

const ROLE_SHORT: Record<string, string> = { tank: 'T', healer: 'H', dps: 'D' };
function roleSummary(roles: Record<string, number>): string {
  const entries = Object.entries(roles);
  if (entries.length === 0) return '';
  return entries
    .map(([r, n]) => (ROLE_SHORT[r] ? `${n}${ROLE_SHORT[r]}` : `${n} ${r}`))
    .join(' · ');
}

/** An event's name, when (in `zone`, the server's), cadence, how long and big, who it's for, and a note. */
function EventForm({
  initial,
  poll,
  state,
  zone,
  viewerZone,
  submitLabel,
  onCancel,
  onSubmit,
}: {
  initial: Draft;
  poll: Poll;
  state: PollState;
  zone: string;
  viewerZone: string;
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

  const grid = useMemo(() => buildGrid(poll, zone), [poll, zone]);
  const targetPeople = useMemo(() => {
    if (teams.length === 0) return state.people;
    const ids = new Set(
      teams.flatMap((tid) => {
        const found = state.teams.find((t) => t.id === tid);
        return found ? teamMembers(found, state.teams) : [];
      }),
    );
    const matched = state.people.filter((p) => ids.has(p.id));
    return matched.length > 0 ? matched : state.people;
  }, [teams, state.teams, state.people]);
  const answeredCount = useMemo(
    () => targetPeople.filter((p) => Object.keys(p.marks).length > 0).length,
    [targetPeople],
  );
  const audienceLabel = useMemo(() => {
    if (teams.length === 0) return 'whole guild';
    const names = teams
      .map((tid) => state.teams.find((t) => t.id === tid)?.name)
      .filter((x): x is string => Boolean(x));
    return names.length > 0 ? names.join(' + ') : 'whole guild';
  }, [teams, state.teams]);

  const suggestions = useMemo(() => {
    if (answeredCount < 2) return [];
    const res = bestWindows(grid, {
      length: minutes,
      people: targetPeople,
      roles: poll.roles,
      limit: 5,
      raid: size ? { size, makeup } : undefined,
    });
    return res.candidates
      .map((c) => {
        const first = grid.columns[c.col].slots[c.first];
        const at = nextOccurrence(poll, first.key);
        if (at === null) return null;
        const end = at + minutes * MINUTE;
        const lt = localTime(at, zone);
        return {
          key: first.key,
          at,
          end,
          date: dateKey(lt),
          minute: lt.minutes - (lt.minutes % 15),
          yes: c.yes.length,
          maybe: c.attend.length - c.yes.length,
          roles: c.roles,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }, [answeredCount, grid, minutes, targetPeople, poll, size, makeup, zone]);

  const pickedAttendance = useMemo(() => {
    if (!day || answeredCount === 0) return null;
    return attendanceForWindow(poll, grid, targetPeople, zonedInstant(day, minute, zone), minutes);
  }, [day, answeredCount, poll, grid, targetPeople, minute, zone, minutes]);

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
        {pickedAttendance && (
          <p className="hint event-picked-avail">
            {pickedAttendance.inGrid ? (
              <>
                <strong>{pickedAttendance.yes.length} free</strong>
                {pickedAttendance.maybe.length > 0 && ` (+${pickedAttendance.maybe.length} maybe)`}
                {` of ${answeredCount}`}
                {roleSummary(pickedAttendance.roles) && ` · ${roleSummary(pickedAttendance.roles)}`}
              </>
            ) : (
              'Outside the availability chart’s days or hours.'
            )}
          </p>
        )}
        {suggestions.length > 0 && (
          <div className="event-suggest" aria-label="Best times from availability">
            <p className="event-suggest-head">
              Best {formatDuration(minutes)} windows ({audienceLabel}) — tap to fill:
            </p>
            <div className="event-suggest-list">
              {suggestions.map((s) => {
                const lt = localTime(s.at, zone);
                const active = date === s.date && minute === s.minute;
                const local = serverTime(viewerZone, zone, s.at, s.end);
                const roles = roleSummary(s.roles);
                return (
                  <button
                    type="button"
                    key={s.key}
                    className="event-suggest-btn"
                    aria-pressed={active}
                    onClick={() => {
                      setDate(s.date);
                      setMinute(s.minute);
                    }}
                  >
                    <span className="event-suggest-when">
                      {weekdayName(lt.weekday, 'short')} {formatDate(lt, 'short')} · {formatRange(s.at, s.end, zone)}
                      {local && <span className="muted"> ({local} local)</span>}
                    </span>
                    <span className="event-suggest-stats">
                      <strong>{s.yes} free</strong>
                      {s.maybe > 0 && ` (+${s.maybe})`}
                      {roles && ` · ${roles}`}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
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
            {orderedTeams(state.teams).map(({ team: t, depth }) => (
              <button
                key={t.id}
                type="button"
                className="chip small"
                aria-pressed={teams.includes(t.id)}
                onClick={() => toggleTeam(t.id)}
              >
                {depth > 0 ? `${'↳ '.repeat(depth)}${t.name}` : t.name}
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
