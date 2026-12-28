import * as Effect from 'effect/Effect';
import { awayOn } from '../core/absence';
import { moveChoice } from './moveChoice';
import { Fragment, type ReactNode, useContext, useEffect, useId, useMemo, useState } from 'react';
import type { Poll, PollState } from '../core/types';
import { attendanceForWindow, bestWindows } from '../core/best';
import { buildGrid } from '../core/grid';
import { type OneOff, type RaidOf, eventTeamIds, nightsOf, raidsOf } from '../core/event';
import { RaidCalendar } from './RaidCalendar';
import type { Grid } from '../core/grid';
import { RaidStreet, RaidWeeks, unanswered } from './RaidWeeks';
import { lockoutOf } from '../core/lockout';
import { Who } from './Roster';
import { Sheet } from './Sheet';
import { orderedTeams, teamMembers } from '../core/team';
import { type RaidNight, raidCalendar } from '../core/raid';
import { POLL_RAID, eventKey, leadSpec, maySignUp, playing } from '../core/signup';
import { type AgendaNight, nextFor, placeOf, readiness, standing } from '../core/readiness';
import { classLabel } from '../core/classes';
import { formatDate, formatDuration, formatMinute, formatRange, plural, serverTime, weekdayName, zonePlace } from '../core/format';
import { MINUTE, addDays, dateKey, localTime, parseDate, today, zonedInstant } from '../core/time';
import { seatsFor } from '../core/seating';
import { discordTimestamps, nextOccurrence } from '../core/occurrence';
import { api } from './api';
import { useCopied } from './copy';
import { RaidSize } from './RaidSize';
import { ClashWarning, EventPanel, OutNames, SignupButtons, StandbyNote, needs, rosterOf, shortWords, useRoster } from './Signups';
import { AbsencesContext } from './Absences';
import { RequestList, RequestsContext, useRequests } from './GuestRequests';
import './raids.css';

// The guild's upcoming raids: recurring weekly raids (for teams or the whole guild) and one-off events
// (pug nights, attunement runs), sorted by what's coming next. It opens on you: your next raid, your answer
// and your seat said apart, and the answer buttons under it. Then upcoming nights as a calendar or list, and one card per raid: a head with its next night and your answer, and a
// body that opens. The soonest starts open.

type Draft = Omit<OneOff, 'id' | 'version'>;

const LENGTHS = Array.from({ length: 16 }, (_, i) => (i + 1) * 30);
const TIMES = Array.from({ length: 96 }, (_, i) => i * 15);

function sizeLine(o: Pick<OneOff, 'size' | 'makeup'>): string {
  if (!o.size) return 'any size';
  const s = seatsFor(o.size, o.makeup);
  // The head says how many; this says of what.
  return `${plural(s.tank, 'tank')}, ${plural(s.healer, 'healer')}, ${s.dps} dps`;
}

/** "Fridays, 9–11pm" for weekly, "Sat Dec 12, 9–11pm" for one-off. */
function nightWhen(start: number, end: number, weekly: boolean, zone: string): string {
  const t = localTime(start, zone);
  const day = weekly ? `${weekdayName(t.weekday, 'long')}s` : `${weekdayName(t.weekday, 'short')} ${formatDate(t, 'short')}`;
  return `${day}, ${formatRange(start, end, zone)}`;
}

/**
 * What the head doesn't say, in one quiet line: the seats, who it's for and the time on the server. A
 * weekly raid also keeps its cadence, since the head shows only one night, and the server's time goes there.
 */
function RaidMeta({ facts, first, weekly, zone, realm }: { facts: ReactNode[]; first: RaidNight; weekly: boolean; zone: string; realm: string }) {
  const server = serverTime(realm, zone, first.start, first.end);
  const serverPart = server && <span className="raid-when-server">{server} server time</span>;
  return (
    <>
      <p className="team-size raid-meta">
        {[...facts, !weekly && serverPart].filter(Boolean).map((fact, i) => (
          <Fragment key={i}>
            {i > 0 && '\u00a0· '}
            {fact}
          </Fragment>
        ))}
      </p>
      {weekly && (
        <p className="raid-when">
          {nightWhen(first.start, first.end, weekly, zone)}
          {serverPart && (
            <>
              {'\u00a0· '}
              {serverPart}
            </>
          )}
        </p>
      )}
    </>
  );
}

function downloadIcs(poll: Poll, title: string, of: RaidOf) {
  const ics = raidCalendar({ ...poll, title, mode: of.mode }, of.raid, `${location.origin}/e/${poll.id}?raid=${of.owner}`);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }));
  link.download = `${title.replace(/[^\w -]+/g, '').trim() || 'raid'}.ics`;
  link.click();
  URL.revokeObjectURL(link.href);
}

/** "Thu Dec 17" in the viewer's zone. */
function dayLabel(instant: number, zone: string): string {
  const t = localTime(instant, zone);
  return `${weekdayName(t.weekday, 'short')} ${formatDate(t, 'short')}`;
}

type Coming = AgendaNight & { of: RaidOf; title: string };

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
  onGo,
  grid,
  onOpenRaid,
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
  onSignIn?: (owner: string, night: string) => void;
  /** Another tab, for a guild with no raids yet or a member looking for a team. Left out, no links. */
  onGo?: (to: 'teams' | 'availability') => void;
  grid: Grid;
  /** One raid's page, or with nothing the list. */
  onOpenRaid: (raid?: { owner: string; night?: string }) => void;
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

  const card = (owner: string) => ({ open: true, onOpen: () => undefined, pick: focusRaid?.owner === owner && focusRaid.night ? { night: focusRaid.night, n: 0 } : undefined });
  const show = (owner: string, night: string) => {
    onOpenRaid({ owner, night });
    window.scrollTo(0, 0);
  };
  const [more, setMore] = useState(false);
  const [quiet, setQuiet] = useState(false);
  const absences = useContext(AbsencesContext);

  // Every coming night of every raid, with whether you can sign up for it and what you said.
  const nights: Coming[] = coming.flatMap(({ raid: r }) =>
    nightsOf(poll, r, now, r.mode === 'weekly' ? 4 : 1).map((night) => ({
      owner: r.owner,
      night,
      of: r,
      title: r.owner === POLL_RAID ? 'Guild raid' : r.name,
      eligible: !!me && maySignUp(r.seats, state.signups[eventKey(r.owner, night.night)], me.id),
      status: me ? state.signups[eventKey(r.owner, night.night)]?.people[me.id]?.status : undefined,
    })),
  );
  const next = me ? nextFor(nights, now) : null;
  const [preferList, setPreferList] = useState(() => {
    try {
      const view = localStorage.getItem('muster:raid-view');
      return view !== 'month';
    } catch { return true; }
  });
  const chooseList = (list: boolean) => {
    setPreferList(list);
    try { localStorage.setItem('muster:raid-view', list ? 'list' : 'month'); }
    catch { /* Keep the choice for this visit. */ }
  };
  const onTeam = Boolean(me && state.teams.some((t) => t.members.includes(me.id)));

  // The zone events are made in: the server's, which is how a guild says "8pm".
  const makeZone = poll.realm || zone;

  const requests = useRequests(poll.id, token, admin, state.version, all.some(r => r.seats?.closed));
  const focused = focusRaid ? coming.find((c) => c.raid.owner === focusRaid.owner) : undefined;
  if (focused) {
    const { raid: r, next: first } = focused;
    const common = { of: r, first, poll, state, zone, admin, me, token, initialNight: focusRaid?.night, onSignIn, onState, ...card(r.owner) };
    return (
      <RequestsContext.Provider value={requests}>
        <div className="events raid-alone">
          <button type="button" className="text-button raid-back" onClick={() => onOpenRaid()}>
            all raids
          </button>
          {r.kind === 'event' ? (
            <EventCard key={`${r.owner}/${focusRaid?.night}`} {...common} makeZone={makeZone} />
          ) : (
            <ScheduledRaidCard key={`${r.owner}/${focusRaid?.night}`} {...common} />
          )}
        </div>
      </RequestsContext.Provider>
    );
  }

  return (
    <div className="events">
      <div className="page-head">
        <h1>Raids</h1>
        <div className="page-tools">
          {nights.length > 0 && (
            <div className="segmented raid-view" data-calendar={!preferList || undefined} role="radiogroup" onKeyDown={moveChoice} aria-label="Show raids as">
              <button type="button" role="radio" tabIndex={preferList ? 0 : -1} aria-checked={preferList} onClick={() => chooseList(true)}>list</button>
              <button type="button" role="radio" tabIndex={preferList ? -1 : 0} aria-checked={!preferList} onClick={() => chooseList(false)}>calendar</button>
            </div>
          )}
          {admin && (
            <button type="button" className="button primary" onClick={() => setMaking(true)}>
              new raid
            </button>
          )}
        </div>
      </div>
      {admin && <RequestList requests={requests} state={state} show={show} />}
      {poll.notes && <p className="poll-notes">{poll.notes}</p>}

      {admin && making && (
        <Sheet title="New raid" onClose={() => { setMaking(false); setSeed(null); }}>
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
            mine={me ? state.teams.filter((t) => t.members.includes(me.id)).map((t) => t.id) : []}
            submitLabel="create raid"
            onCancel={() => {
              setMaking(false);
              setSeed(null);
            }}
            onSubmit={async (draft) => {
              onState(await Effect.runPromise(api.saveEvent(poll.id, admin, draft)));
              setMaking(false);
              setSeed(null);
            }}
          />
        </Sheet>
      )}

      {coming.length === 0 &&
        (admin ? (
          <p className="hint">No raids yet. Give a team a regular time on the roster, or make one here.</p>
        ) : (
          <p className="empty">No raids scheduled yet.</p>
        ))}
      {coming.length === 0 && onGo && (
        <p className="raids-go">
          {state.teams.length > 0 && (
            <button type="button" className="text-button" onClick={() => onGo('teams')}>
              browse teams
            </button>
          )}
          <button type="button" className="text-button" onClick={() => onGo('availability')}>
            add your hours
          </button>
        </p>
      )}

      {coming.length + state.people.length > 0 && (
        <RaidStreet
          grid={grid}
          poll={poll}
          people={state.people}
          nights={nights}
          zone={zone}
          now={now}
          onOpen={show}
          onMake={admin ? (at) => { setSeed({ at, minutes: poll.length }); setMaking(true); } : undefined}
        />
      )}

      {next && me && (
        <NextRaid
          key={`${next.owner}/${next.night.night}`}
          next={next}
          poll={poll}
          state={state}
          zone={zone}
          me={me}
          auth={{ token, admin }}
          onShow={() => show(next.owner, next.night.night)}
          onState={onState}
        />
      )}

      {!preferList && nights.length > 0 ? (
        <RaidCalendar poll={poll} state={state} raids={coming.map((c) => c.raid)} zone={zone} meId={meId} now={now} onPick={show} />
      ) : (
        <RaidWeeks nights={next ? nights.filter((n) => n !== next) : nights} poll={poll} state={state} zone={zone} me={me} officer={Boolean(admin)} now={now} more={more} onMore={() => setMore(true)} onOpen={show} onQuiet={() => setQuiet(true)} />
      )}
      {quiet && (
        <Sheet title="Still to answer" sub="This lockout" onClose={() => setQuiet(false)}>
          <ul className="lines">
            {unanswered(nights.filter((n) => lockoutOf(n.night.start, now, poll.realm || poll.tz) === 0), state, absences).map(({ person, nights: owed }) => (
              <li key={person.id}>
                <Who p={person} />
                <span className="muted">{owed.map((n) => `${weekdayName(localTime(n.night.start, zone).weekday, 'short')} ${n.title}`).join(', ')}</span>
              </li>
            ))}
          </ul>
        </Sheet>
      )}
      {coming.length > 0 && me && !onTeam && state.teams.length > 0 && onGo && (
        <p className="raids-go">
          Looking for a regular spot?{' '}
          <button type="button" className="text-button" onClick={() => onGo('teams')}>
            browse teams
          </button>
        </p>
      )}

    </div>
  );
}

type CardOpen = { open: boolean; onOpen: (open: boolean) => void; pick?: { night: string; n: number } };

type NightPick = {
  night: RaidNight;
  nights: RaidNight[];
  onPick: (night: string) => void;
  sending: [boolean, (busy: boolean) => void];
};

/** One raid on its own page: its name, night, how many and your answer, then everything about it. */
function RaidCard({
  of,
  title,
  first,
  poll,
  state,
  zone,
  me,
  auth,
  initialNight,
  open,
  onOpen,
  pick,
  onState,
  children,
}: CardOpen & {
  of: RaidOf;
  title: string;
  first: RaidNight;
  poll: Poll;
  state: PollState;
  zone: string;
  me?: PollState['people'][number];
  auth: { token?: string; admin?: string };
  initialNight?: string;
  onState: (state: PollState) => void;
  children: (pick: NightPick) => ReactNode;
}) {
  const { owner, seats: team } = of;
  const bodyId = useId();
  const [picked, setPicked] = useState<string | null>(initialNight ?? null);
  // A night picked from outside the card (the list of coming nights, the calendar) shows here.
  const [seen, setSeen] = useState(pick?.n);
  if (pick && pick.n !== seen) {
    setSeen(pick.n);
    setPicked(pick.night);
  }
  const sending = useState(false);
  // A request can come from the longer Discord browse list. Keep its exact date selected.
  const nights = nightsOf(poll, of, Date.now(), of.mode === 'weekly' ? 4 : 1);
  if (initialNight && !nights.some(n => n.night === initialNight)) {
    const extra = nightsOf(poll, of, Date.now(), 8).find(n => n.night === initialNight);
    if (extra) nights.push(extra);
  }
  const night = (picked ? nights.find((n) => n.night === picked) : null) ?? nights.find((n) => !n.off) ?? nights[0] ?? first;
  const key = eventKey(owner, night.night);
  const { seating } = useRoster(state, of, night);
  const seated = seating.seated.length;
  const size = team ? team.size : poll.size;
  const need = size ? needs(seating) : '';

  // An answer from a closed card that still leaves a role or a character to choose opens it.
  const answered = (next: PollState) => {
    const before = me && state.signups[key]?.people[me.id];
    const after = me && next.signups[key]?.people[me.id];
    const choice = me && (me.specs.length > 1 || me.alts.length > 0);
    if (!open && choice && after && after.status !== 'out' && after.status !== before?.status && !after.as && !after.specs)
      onOpen(true);
    onState(next);
  };

  return (
    <section
      className="team raid-card"
      id={`raid-${owner}`}
      aria-label={of.name}
      data-open={open || undefined}
      data-off={of.event?.off || undefined}
    >
      <div className="raid-head">
        <div className="raid-title">
          <h3>
            <span className="raid-name">{title}</span>
          </h3>
          <p className="raid-summary">
            {nightWhen(night.start, night.end, false, zone)}
            {!night.off && `\u00a0· ${size ? `${seated}/${size}` : `${seated} coming`}`}
            {!night.off && need && (
              <>
                <span className="raid-needs-dot">{'\u00a0· '}</span>
                <span className="raid-needs">{need}</span>
              </>
            )}
          </p>
        </div>
        {night.off ? (
          <p className="raid-answer raid-off">called off</p>
        ) : (
          me &&
          maySignUp(team, state.signups[key], me.id) && (
            <div className="raid-answer">
              <SignupButtons
                key={night.night}
                part="answer"
                sending={sending}
                pollId={poll.id}
                owner={owner}
                night={night.night}
                me={me}
                current={state.signups[key]?.people[me.id]}
                auth={auth}
                onState={answered}
              />
            </div>
          )
        )}
      </div>
      {me && <ClashWarning state={state} of={of} night={night} me={me} zone={zone} />}
      <div id={bodyId} className="raid-body" hidden={!open}>
        {children({ night, nights, onPick: setPicked, sending })}
      </div>
    </section>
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
  open,
  onOpen,
  pick,
  onSignIn,
  onState,
}: CardOpen & {
  of: RaidOf;
  first: RaidNight;
  poll: Poll;
  state: PollState;
  zone: string;
  admin?: string;
  me?: PollState['people'][number];
  token?: string;
  initialNight?: string;
  onSignIn?: (owner: string, night: string) => void;
  onState: (state: PollState) => void;
}) {
  const team = of.team;
  const title = of.owner === POLL_RAID ? 'Guild raid' : of.name;
  const [copied, copy] = useCopied();
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState('');
  const weekly = of.mode === 'weekly';

  const saveRaid = async (next: Parameters<typeof api.lockRaid>[2] | null) => {
    if (!admin) return;
    setError('');
    try {
      if (of.owner === POLL_RAID) {
        onState(next ? await Effect.runPromise(api.lockRaid(poll.id, admin, next)) : await Effect.runPromise(api.unlockRaid(poll.id, admin)));
      } else if (team) {
        onState(await Effect.runPromise(api.lockTeamRaid(poll.id, admin, team.id, next)));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <RaidCard
      of={of}
      title={title}
      first={first}
      poll={poll}
      state={state}
      zone={zone}
      me={me}
      auth={{ token, admin }}
      initialNight={initialNight}
      open={open}
      onOpen={onOpen}
      pick={pick}
      onState={onState}
    >
      {({ night, nights, onPick, sending }) => (
        <>
          <RaidMeta
            facts={[
              sizeLine({ size: team ? team.size : poll.size, makeup: team ? team.makeup : poll.makeup }),
              weekly && 'weekly',
              team ? team.closed ? <span className="team-only">team only</span> : `for ${team.name}` : 'guild raid',
            ]}
            first={first}
            weekly={weekly}
            zone={zone}
            realm={poll.realm}
          />
          <EventPanel
            poll={poll}
            state={state}
            of={of}
            zone={zone}
            me={me}
            auth={{ token, admin }}
            night={night}
            nights={nights}
            onPick={onPick}
            sending={sending}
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
        </>
      )}
    </RaidCard>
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
  open,
  onOpen,
  pick,
  onSignIn,
  onState,
}: CardOpen & {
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
  onSignIn?: (owner: string, night: string) => void;
  onState: (state: PollState) => void;
}) {
  const o = of.event!;
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  const [copied, copy] = useCopied();
  const weekly = o.repeat === 'weekly';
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
    closed: o.closed,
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
            onState(await Effect.runPromise(api.saveEvent(poll.id, admin, next, o.id)));
            setEditing(false);
          }}
        />
      </section>
    );
  }

  return (
    <RaidCard
      of={of}
      title={o.name}
      first={first}
      poll={poll}
      state={state}
      zone={zone}
      me={me}
      auth={{ token, admin }}
      initialNight={initialNight}
      open={open}
      onOpen={onOpen}
      pick={pick}
      onState={onState}
    >
      {({ night, nights, onPick, sending }) => (
        <>
          <RaidMeta
            facts={[
              sizeLine(o),
              weekly && 'weekly',
              teamLabel,
              of.seats?.closed && <span className="team-only">team only</span>,
              o.off && <span className="raid-off">called off</span>,
            ]}
            first={first}
            weekly={weekly}
            zone={zone}
            realm={poll.realm}
          />
          {o.note && <p className="poll-notes">{o.note}</p>}
          <EventPanel
            poll={poll}
            state={state}
            of={of}
            zone={zone}
            me={me}
            auth={{ token, admin }}
            night={night}
            nights={nights}
            onPick={onPick}
            sending={sending}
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
                            onState(await Effect.runPromise(api.saveEvent(poll.id, admin, { ...draft(), skips }, o.id)));
                          } else {
                            onState(await Effect.runPromise(api.saveEvent(poll.id, admin, { ...draft(), off: !o.off }, o.id)));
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
                          onClick={() => void run(async () => onState(await Effect.runPromise(api.deleteEvent(poll.id, admin, o.id))))}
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
        </>
      )}
    </RaidCard>
  );
}

/**
 * Your next raid, first: when, your answer and your seat said apart ("in · standby" is not "in · seated"),
 * and the same answer buttons as its card, right under it.
 */
function NextRaid({
  next,
  poll,
  state,
  zone,
  me,
  auth,
  onShow,
  onState,
}: {
  next: Coming;
  poll: Poll;
  state: PollState;
  zone: string;
  me: PollState['people'][number];
  auth: { token?: string; admin?: string };
  onShow: () => void;
  onState: (state: PollState) => void;
}) {
  const absences = useContext(AbsencesContext);
  const sending = useState(false);
  const headingId = useId();
  const { of, night, title } = next;
  const r = rosterOf(state, of, night, absences);
  const mine = state.signups[eventKey(of.owner, night.night)]?.people[me.id];
  const place = placeOf(r, me.id);
  const { answer, seat } = standing(mine, place, Boolean(!mine && awayOn(absences[me.id], night.night)));
  const as = mine && mine.status !== 'out' && me.cls ? playing(me, mine, poll.roles, leadSpec(of.seats, me)) : null;
  const server = serverTime(poll.realm, zone, night.start, night.end);
  const size = of.seats ? of.seats.size : poll.size;
  const ready = readiness(r.seating);
  const gap = shortWords(ready.short);
  return (
    <section className="next-raid" aria-labelledby={headingId}>
      <h2 className="next-label" id={headingId}>
        Your next raid
      </h2>
      <div className="next-top">
        <div className="next-what">
          <p className="next-day">
            {dayLabel(night.start, zone)} · {formatRange(night.start, night.end, zone)}
          </p>
          <h3 className="next-name">{title}</h3>
          {server && <p className="next-server">{server} server time</p>}
        </div>
        <p className="next-standing" data-answered={mine ? true : undefined} data-seat={seat ? place.kind : undefined}>
          <span className="next-answer">{answer}</span>
          {seat && (
            <>
              <span aria-hidden="true">{' · '}</span>
              <span className="next-seat">{seat}</span>
            </>
          )}
          {as && <span className="next-as">{`${as.name}, ${classLabel(as.cls, as.specs)}`}</span>}
        </p>
      </div>
      {place.kind === 'standby' && (
        <StandbyNote benched={state.signups[eventKey(of.owner, night.night)]?.moves?.[me.id] === 'bench'} />
      )}
      <div className="next-buttons">
        <SignupButtons
          key={night.night}
          part="answer"
          sending={sending}
          pollId={poll.id}
          owner={of.owner}
          night={night.night}
          me={me}
          current={mine}
          auth={auth}
          onState={onState}
        />
      </div>
      <ClashWarning state={state} of={of} night={night} me={me} zone={zone} />
      <OutNames ids={r.out} people={state.people} className="next-out" />
      <p className="next-foot">
        <span>
          {size ? `${ready.seated}/${size} seated` : `${ready.seated} coming`}
          {gap && <span className="next-needs">{` · ${gap}`}</span>}
        </span>
        <button type="button" className="text-button" onClick={onShow}>
          roster and details
        </button>
      </p>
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
  mine,
  submitLabel,
  onCancel,
  onSubmit,
}: {
  initial: Draft;
  /** For a new event: the teams the organizer is on. Left out when changing one, whose choice is made. */
  mine?: string[];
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
  const [named, setNamed] = useState(Boolean(initial.name));
  const [sized, setSized] = useState(false);
  const [date, setDate] = useState(dateKey(start));
  const [minute, setMinute] = useState(start.minutes - (start.minutes % 15));
  const [minutes, setMinutes] = useState(initial.minutes);
  const [repeat, setRepeat] = useState<'weekly' | undefined>(initial.repeat);
  const [size, setSize] = useState(initial.size);
  const [makeup, setMakeup] = useState(initial.makeup);
  // Who gets pinged: teams, or none of them for the whole guild. A new event doesn't start on the guild:
  // it starts on the organizer's own team if they're on just one, and otherwise waits to be told.
  const [teams, setTeams] = useState<string[]>(() => (mine ? (mine.length === 1 ? mine : []) : eventTeamIds(initial)));
  const [chosen, setChosen] = useState(() => !mine || mine.length === 1 || state.teams.length === 0);
  // Who can sign up. Until it's set here, the teams picked decide: team only if every one of them is.
  const [only, setOnly] = useState<boolean | undefined>(initial.closed);
  const closed = only ?? (teams.length > 0 && teams.every((tid) => state.teams.find((t) => t.id === tid)?.closed));
  const [note, setNote] = useState(initial.note);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const day = parseDate(date);
  const toggleTeam = (teamId: string) => {
    const next = teams.includes(teamId) ? teams.filter((x) => x !== teamId) : [...teams, teamId];
    setTeams(next);
    // With no team left, who can sign up starts over from the next team picked.
    if (next.length === 0) setOnly(undefined);
    setError('');
    // Taking the last team off leaves nothing picked, not the whole guild.
    setChosen(next.length > 0);
    // A new raid takes its size, seats and name from the first team picked, until they're changed by hand.
    const team = mine && next.length === 1 ? state.teams.find((t) => t.id === next[0]) : undefined;
    if (team && !sized) {
      setSize(team.size);
      setMakeup(team.makeup);
    }
    if (team && !named) setName(state.events.find((e) => eventTeamIds(e)[0] === team.id)?.name ?? (team.size === 10 ? 'Barrow Deeps' : team.size === 20 ? 'Hyjal Summit' : team.size === 40 ? 'Onyxia’s Lair' : ''));
  };
  const teamNames = teams.map((tid) => state.teams.find((t) => t.id === tid)?.name).filter((x): x is string => Boolean(x));
  const teamList = teamNames.length > 1 ? `${teamNames.slice(0, -1).join(', ')} & ${teamNames[teamNames.length - 1]}` : (teamNames[0] ?? '');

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
      limit: 3,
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

  const pickedAt = day ? zonedInstant(day, minute, zone) : null;
  const pickedAttendance = useMemo(() => {
    if (pickedAt === null || answeredCount === 0) return null;
    return attendanceForWindow(poll, grid, targetPeople, pickedAt, minutes);
  }, [pickedAt, answeredCount, poll, grid, targetPeople, minutes]);

  return (
    <form
      className="team-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (pickedAt === null) return setError('Pick a date.');
        if (!chosen && state.teams.length > 0) return setError('Pick who it’s for: a team, or the whole guild.');
        setBusy(true);
        setError('');
        try {
          await onSubmit({
            ...initial,
            name,
            at: pickedAt,
            minutes,
            repeat,
            skips: repeat === 'weekly' ? initial.skips : undefined,
            size,
            makeup: size ? makeup : {},
            team: teams[0] ?? null,
            teams,
            closed: teams.length > 0 ? closed : undefined,
            note,
          });
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      {state.teams.length > 0 && (
        <fieldset className="field">
          <legend>Who’s it for?</legend>
          <div className="day-chips team-chips">
            {orderedTeams(state.teams).map(({ team: t, depth }) => (
              <button
                key={t.id}
                type="button"
                className="chip small"
                aria-pressed={teams.includes(t.id)}
                onClick={() => toggleTeam(t.id)}
              >
                {depth > 0 ? `${'↳ '.repeat(depth)}${t.name}` : t.name}
              </button>
            ))}
            <button
              type="button"
              className="chip small"
              aria-pressed={chosen && teams.length === 0}
              onClick={() => {
                setTeams([]);
                setOnly(undefined);
                setChosen(true);
                setError('');
              }}
            >
              the whole guild
            </button>
          </div>
        </fieldset>
      )}
      {teams.length > 0 && (
        <fieldset className="field">
          <legend>Who can sign up?</legend>
          <div className="segmented" role="radiogroup" onKeyDown={moveChoice} aria-label="Who can sign up">
            <button type="button" role="radio" tabIndex={!closed ? 0 : -1} aria-checked={!closed} onClick={() => setOnly(false)}>
              anyone
            </button>
            <button type="button" role="radio" tabIndex={closed ? 0 : -1} aria-checked={closed} onClick={() => setOnly(true)}>
              only {teamList}
            </button>
          </div>
          {closed && <p className="hint">Other guild members can ask to sign up for one night. An organizer has to approve each request.</p>}
          {!closed && <p className="hint">{teamList} {teamNames.length > 1 ? 'are' : 'is'} seated first.</p>}
        </fieldset>
      )}
      <div className="field">
        <label htmlFor={`event-name-${id}`}>Raid or event name</label>
        <input
          id={`event-name-${id}`}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setNamed(Boolean(e.target.value));
          }}
          maxLength={40}
          placeholder="Barrow Deeps"
          autoComplete="off"
        />
      </div>
      <fieldset className="field">
        <legend>How often?</legend>
        <div className="segmented" role="radiogroup" onKeyDown={moveChoice} aria-label="Event repeat">
          <button type="button" role="radio" tabIndex={!repeat ? 0 : -1} aria-checked={!repeat} onClick={() => setRepeat(undefined)}>
            one time
          </button>
          <button type="button" role="radio" tabIndex={repeat === 'weekly' ? 0 : -1} aria-checked={repeat === 'weekly'} onClick={() => setRepeat('weekly')}>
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
        {pickedAt !== null && viewerZone !== zone && (
          <p className="hint" aria-live="polite">
            {repeat === 'weekly' ? 'First night in your time' : 'Your time'} · {nightWhen(pickedAt, pickedAt + minutes * MINUTE, false, viewerZone)}
          </p>
        )}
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
            setSized(true);
            setSize(n);
            setMakeup(m);
          }}
        />
      </fieldset>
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
