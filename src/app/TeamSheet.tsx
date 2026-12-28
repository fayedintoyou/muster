import * as Effect from 'effect/Effect';
import { useId, useMemo, useState } from 'react';
import type { Person } from '../core/types';
import { bestWindows } from '../core/best';
import { ROLES } from '../core/classes';
import { type OneOff, eventTeamIds, nightsOf, raidsOf } from '../core/event';
import { evenings, eveningHours } from '../core/evenings';
import { formatDate, formatDuration, formatMinute, formatRange, plural, serverTime, weekdayName } from '../core/format';
import { nextOccurrence } from '../core/occurrence';
import { RAID_SIZES, seatsFor, usualMakeup } from '../core/seating';
import { type RecruitStatus, RECRUIT_LIMITS, TEAM_LIMITS, type Team, childTeams, orderedTeams, teamDescendants } from '../core/team';
import { type TeamRun, primaryRole } from '../core/teamview';
import { MINUTE, addDays, localTime, parseDate, today, weekdayOf, zonedInstant } from '../core/time';
import { api } from './api';
import { moveChoice } from './moveChoice';
import { RaidSize } from './RaidSize';
import { type Board, ROLE_WORDS, runWhen } from './Roster';
import { Fold, Sheet } from './Sheet';
import { Street } from './Street';
import { useSay } from './Toast';

const RECRUIT_LABELS: Record<RecruitStatus, string> = { recruiting: 'recruiting', subs: 'substitutes welcome', closed: 'closed' };

const WEEK = [1, 2, 3, 4, 5, 6, 0];
/** What raids of a size are usually for, offered as names. */
const RAIDS: Record<number, string[]> = { 10: ['Barrow Deeps'], 20: ['Hyjal Summit'], 40: ['Onyxia’s Lair'] };
const listed = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** One team: when it raids, how big it is, what it's looking for. An officer changes any of it here. */
export function TeamSheet({ board, team, onClose }: { board: Board; team: Team; onClose: () => void }) {
  const { state, poll, zone, admin } = board;
  const say = useSay();
  const [time, setTime] = useState<TeamRun | 'new' | null>(null);
  const [asking, setAsking] = useState(false);
  const [stopToo, setStopToo] = useState(false);
  const [name, setName] = useState(team.name);
  const [adding, setAdding] = useState(false);
  const runs = board.runs(team.id);
  const parent = state.teams.find((t) => t.id === team.parent);
  const inside = childTeams(team.id, state.teams);
  const attempt = async (work: () => Promise<void>) => {
    try {
      await work();
    } catch (err) {
      say(err instanceof Error ? err.message : String(err));
    }
  };
  // Only what's being changed, so this page's copy never puts back what another officer has changed since.
  const save = (patch: Partial<Pick<Team, 'name' | 'size' | 'makeup' | 'closed' | 'parent'>>, said: string) =>
    attempt(async () => {
      board.onState(await Effect.runPromise(api.saveTeam(poll.id, admin!, patch, team.id)));
      say(said);
    });
  const own = state.events.filter((o) => o.repeat === 'weekly' && eventTeamIds(o).length === 1 && eventTeamIds(o)[0] === team.id);
  const ownAnswers = Object.keys(state.signups).filter((k) => own.some((o) => k.startsWith(`${o.id}/`))).reduce((n, k) => n + Object.keys(state.signups[k].people).length, 0);
  const want = team.size ? seatsFor(team.size, team.makeup) : null;
  const rc = team.recruit;
  const contact = rc?.contact ? state.people.find((p) => p.id === rc.contact)?.name : undefined;
  const empty = Boolean(admin) && team.size > 0 && !team.makeup.tank && !team.makeup.healer;

  if (time) return <RegularTime board={board} team={team} run={time === 'new' ? undefined : time} onBack={() => setTime(null)} />;

  return (
    <Sheet
      key="team"
      title={team.name}
      sub={[team.size ? `${team.size} players` : 'any size', parent && `part of ${parent.name}`, team.closed && 'team only'].filter(Boolean).join(', ')}
      onClose={onClose}
    >
      <section className="pick">
        <h3>Regular times</h3>
        <ul className="lines">
          {runs.map((r) => (
            <li key={r.run.owner}>
              <span>
                {r.run.name}
                <br />
                <span className="muted">{runWhen(r, zone, poll.realm)}</span>
              </span>
              {admin && (
                <button type="button" className="text-button" onClick={() => setTime(r)}>
                  change
                </button>
              )}
            </li>
          ))}
          {runs.length === 0 && <li className="muted">None yet</li>}
        </ul>
        {admin && (
          <button type="button" className="button small" onClick={() => setTime('new')}>
            add a regular time
          </button>
        )}
      </section>
      {empty && (
        <p>
          This team is set to no tanks and no healers.{' '}
          <button type="button" className="text-button" onClick={() => void save({ makeup: usualMakeup(team.size) }, `${team.name} wants the usual ${team.size}`)}>
            use the usual ones
          </button>
        </p>
      )}
      {!admin && rc && rc.status !== 'closed' && (
        <p>
          {rc.status === 'subs' ? 'Substitutes welcome' : `Recruiting ${listed(rc.roles.map((r) => ROLE_WORDS[r])) || 'any role'}`}
          {rc.note && `. ${rc.note}`}
          {contact && ` Ask ${contact}.`}
        </p>
      )}
      <div className="folds">
        {admin && (
          <Fold label="Size, tanks and healers" value={want ? `${want.tank}, ${want.healer} and ${want.dps} dps` : 'any size'}>
            <RaidSize size={team.size} makeup={team.makeup} onChange={(size, makeup) => void save({ size, makeup: size ? makeup : {} }, `Saved ${team.name}’s size`)} />
          </Fold>
        )}
        {admin && (
          <>
            <Fold label="Recruiting" value={rc ? RECRUIT_LABELS[rc.status] : 'not said'}>
              <RecruitForm
                key={rc?.updated ?? 0}
                team={team}
                people={state.people}
                onCancel={onClose}
                onSubmit={async (recruit) => {
                  board.onState(await Effect.runPromise(api.saveRecruit(poll.id, admin, team.id, recruit)));
                  say('Saved recruiting');
                }}
              />
            </Fold>
            <Fold label="Who can sign up" value={team.closed ? 'only the team' : 'team first, then the guild'}>
              <div className="day-chips">
                <button type="button" className="chip" aria-pressed={!team.closed} onClick={() => team.closed && void save({ closed: false }, 'The guild can fill open seats')}>
                  team first, then the guild
                </button>
                <button type="button" className="chip" aria-pressed={team.closed} onClick={() => !team.closed && void save({ closed: true }, 'Only the team can sign up')}>
                  only the team
                </button>
              </div>
              {team.closed && <p className="hint">Other guild members can ask to sign up for one night. Review requests under Raids.</p>}
            </Fold>
            <Fold label="Name and place" value="change">
              <form
                className="sheet-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (name.trim() && name.trim() !== team.name) void save({ name: name.trim() }, `Renamed to ${name.trim()}`);
                }}
              >
                <input aria-label="Team name" value={name} maxLength={TEAM_LIMITS.name} onChange={(e) => setName(e.target.value)} />
                <button type="submit" className="button small" disabled={!name.trim() || name.trim() === team.name}>
                  rename
                </button>
              </form>
              <label className="line-field">
                <span>Part of</span>
                <select value={team.parent ?? ''} onChange={(e) => void save({ parent: e.target.value || null }, e.target.value ? 'Moved the team' : `${team.name} stands alone`)}>
                  <option value="">no other team</option>
                  {orderedTeams(state.teams)
                    .filter(({ team: t }) => t.id !== team.id && !teamDescendants(team.id, state.teams).has(t.id))
                    .map(({ team: t }) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                </select>
              </label>
              <button type="button" className="button small" onClick={() => setAdding(true)}>
                add {inside.length ? 'another group' : 'a group inside it'}
              </button>
              {adding && <DivideSheet board={board} team={team} more onClose={() => setAdding(false)} onDone={() => setAdding(false)} />}
            </Fold>
          </>
        )}
      </div>
      {admin && (
        <div className="sheet-foot">
          <button type="button" className="text-button danger" onClick={() => setAsking((a) => !a)}>
            delete team
          </button>
          {asking && (
            <div className="sheet-ask">
              <p>
                Delete {team.name}?{inside.length > 0 && ' The teams inside it stay, on their own.'}
              </p>
              {own.length > 0 && (
                <label className="check">
                  <input type="checkbox" checked={stopToo} onChange={(e) => setStopToo(e.target.checked)} />
                  <span>
                    Stop {listed(own.map((o) => o.name))} too{ownAnswers > 0 && `, with ${plural(ownAnswers, 'answer')}`}. Otherwise it’s for the whole guild.
                  </span>
                </label>
              )}
              <button
                type="button"
                className="button small danger"
                onClick={() =>
                  void attempt(async () => {
                    if (stopToo) for (const o of own) board.onState(await Effect.runPromise(api.deleteEvent(poll.id, admin, o.id)));
                    const next = await Effect.runPromise(api.deleteTeam(poll.id, admin, team.id));
                    onClose();
                    board.onState(next);
                    say(`Deleted ${team.name}`);
                  })
                }
              >
                delete it
              </button>
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}

/** A team's weekly time: which raid, and when, picked from the hours the team has marked. */
function RegularTime({ board, team, run, onBack }: { board: Board; team: Team; run?: TeamRun; onBack: () => void }) {
  const { state, poll, zone, grid, admin } = board;
  const say = useSay();
  const event = run?.run.event ?? null;
  const people = board.members(team.id);
  const offered = RAIDS[team.size] ?? Object.values(RAIDS).flat();
  const others = board.runs(team.id).filter((r) => r.run.owner !== run?.run.owner);
  const [name, setName] = useState(event?.name ?? offered.find((n) => !others.some((o) => o.run.name === n)) ?? offered[0]);
  const [minutes, setMinutes] = useState(run?.run.raid.minutes ?? poll.length);
  const [at, setAt] = useState<number | null>(run?.next?.start ?? null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<'day' | 'stop' | null>(null);
  const e = useMemo(() => evenings(grid, people), [grid, state.people, state.teams]);
  const picked = at === null ? null : localTime(at, zone);
  // The hour as the evening counts it: half past midnight is hour 24 of the night before.
  const evening = picked && (picked.minutes < 6 * 60 ? { weekday: (picked.weekday + 6) % 7, minute: picked.minutes + 1440 } : { weekday: picked.weekday, minute: picked.minutes });
  const hours = useMemo(() => eveningHours(e, 9, evening ? [Math.floor(evening.minute / 60)] : []), [e, evening?.minute]);
  const best = useMemo(() => {
    const some = people.filter((p) => Object.keys(p.marks).length > 0);
    if (some.length < 2) return [];
    return bestWindows(grid, { length: minutes, people: some, roles: poll.roles, limit: 3, raid: team.size ? { size: team.size, makeup: team.makeup } : undefined }).candidates.flatMap((c) => {
      const start = nextOccurrence(poll, grid.columns[c.col].slots[c.first].key);
      return start === null ? [] : [{ start, yes: c.yes.length, attend: c.attend }];
    });
  }, [grid, minutes, state.people, state.teams]);
  const short = (ids: string[]) => {
    if (!team.size) return [];
    const want = seatsFor(team.size, team.makeup);
    const there = people.filter((p) => ids.includes(p.id));
    return ['tank', 'healer'].flatMap((r) => {
      const gap = want[r] - there.filter((p) => primaryRole(p) === r).length;
      return gap > 0 ? [plural(gap, r)] : [];
    });
  };
  const when = (start: number) => {
    const t = localTime(start, zone);
    const server = serverTime(poll.realm, zone, start, start + minutes * MINUTE);
    return `${weekdayName(t.weekday, 'long')}s, ${formatRange(start, start + minutes * MINUTE, zone)}${server ? ` (${server} server)` : ''}`;
  };
  /** The next time the clock reads this in the reader's zone on that evening. */
  const next = (weekday: number, minute: number) => {
    const now = Date.now();
    for (let i = 0; i < 9; i++) {
      const date = addDays(today(zone, now), i - 1);
      if (weekdayOf(date) !== weekday) continue;
      const start = zonedInstant(date, minute, zone);
      if (start > now) return start;
    }
    return null;
  };
  /** The slot a time falls in: before the hub's evening starts, it's the small hours of the night before. */
  const slotAt = (start: number) => {
    const t = localTime(start, poll.tz);
    const late = t.minutes < poll.start;
    return { weekday: late ? (t.weekday + 6) % 7 : t.weekday, minute: late ? t.minutes + 1440 : t.minutes };
  };
  /** Whether a new time keeps the raid's night, and so its called-off nights and its answers. */
  const sameNight = (start: number) => {
    if (!run) return true;
    if (event) return localTime(start, poll.tz).weekday === localTime(event.at, poll.tz).weekday;
    const day = run.run.raid.start.split('/')[0];
    const date = parseDate(day);
    return slotAt(start).weekday === (date ? weekdayOf(date) : Number(day.slice(1)));
  };
  const answers = run ? Object.keys(state.signups).filter((k) => k.startsWith(`${run.run.owner}/`) && (run.next ? k.slice(run.run.owner.length + 1) >= run.next.night : true)).reduce((n, k) => n + Object.keys(state.signups[k].people).length, 0) : 0;
  const overlaps = at === null ? [] : raidsOf(state, []).filter((r) => {
    if (r.owner === run?.run.owner || r.event?.off) return false;
    const mine = new Set(people.map((p) => p.id));
    if (r.seats && r.teams?.length && !r.seats.members.some((id) => mine.has(id))) return false;
    return nightsOf(poll, r, at - 12 * 60 * MINUTE, 2).some((n) => n.start < at + minutes * MINUTE && n.end > at);
  });

  const save = async () => {
    if (at === null) return say('Pick a time first');
    setBusy(true);
    try {
      if (run && !event) {
        const slot = slotAt(at);
        const start = `w${slot.weekday}/${slot.minute}`;
        board.onState(await Effect.runPromise(api.lockTeamRaid(poll.id, admin!, team.id, { start, minutes, skips: sameNight(at) ? run.run.raid.skips : [] })));
      } else {
        const body: Omit<OneOff, 'id' | 'version'> = {
          name: name.trim(),
          at,
          minutes,
          size: event?.size ?? team.size,
          makeup: event?.makeup ?? team.makeup,
          team: event ? event.team : team.id,
          teams: event ? eventTeamIds(event) : [team.id],
          ...(event?.closed === undefined ? {} : { closed: event.closed }),
          repeat: 'weekly',
          skips: event?.skips ?? [],
          note: event?.note ?? '',
          off: event?.off ?? false,
        };
        board.onState(await Effect.runPromise(api.saveEvent(poll.id, admin!, body, event?.id)));
      }
      say(`${team.name}: ${name.trim()}, ${when(at)}`);
      onBack();
    } catch (err) {
      say(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const stop = async () => {
    setBusy(true);
    try {
      board.onState(event ? await Effect.runPromise(api.deleteEvent(poll.id, admin!, event.id)) : await Effect.runPromise(api.lockTeamRaid(poll.id, admin!, team.id, null)));
      say(`Stopped ${run!.run.name}`);
      onBack();
    } catch (err) {
      say(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };
  const moved = Boolean(run?.next && at !== null && !sameNight(at));

  return (
    <Sheet key="time" title={run ? 'Change the regular time' : 'Regular time'} sub={team.name} onClose={onBack}>
      {(!run || event) && (
        <section className="pick">
          <h3>Raid</h3>
          <div className="day-chips">
            {offered.map((n) => (
              <button key={n} type="button" className="chip" aria-pressed={name === n} onClick={() => setName(n)}>
                {n}
              </button>
            ))}
          </div>
          <input aria-label="Raid name" value={name} maxLength={40} onChange={(ev) => setName(ev.target.value)} />
        </section>
      )}
      <section className="pick">
        <h3>When {team.name} is free</h3>
        {best.map((b) => {
          const gap = short(b.attend);
          return (
            <button key={b.start} type="button" className="slot-pick" aria-pressed={at === b.start} onClick={() => setAt(b.start)}>
              <span>
                {when(b.start)}
                {gap.length > 0 && <span className="lamp slot-short">short {listed(gap)}</span>}
              </span>
              <span className="muted">
                {b.yes} of {people.length}
              </span>
            </button>
          );
        })}
        {best.length === 0 && <p className="muted">Not enough of the team has marked hours to suggest one.</p>}
        <Street
          zone={zone}
          realm={poll.realm}
          hours={hours}
          nights={WEEK.map((d) => ({ weekday: d, door: weekdayName(d, 'short').toLowerCase(), lit: evening?.weekday === d }))}
          tall={evening ? [{ night: WEEK.indexOf(evening.weekday), from: evening.minute / 60, to: (evening.minute + minutes) / 60, level: e.level(evening.weekday, Math.floor(evening.minute / 60)) }] : []}
          pane={(i, h) => ({
            level: e.level(WEEK[i], h),
            label: `${weekdayName(WEEK[i], 'long')} ${formatMinute(h * 60)}, ${e.free(WEEK[i], h)} free`,
            onPress: () => setAt(next(WEEK[i], h * 60)),
          })}
        />
      </section>
      <div className="two-fields">
        <label className="line-field">
          <span>Starts</span>
          <select
            value={evening ? evening.minute : ''}
            disabled={!evening}
            onChange={(ev) => evening && setAt(next(evening.weekday, Number(ev.target.value)))}
          >
            {!evening && <option value="">pick a night</option>}
            {Array.from({ length: 72 }, (_, i) => 12 * 60 + i * 15).map((m) => (
              <option key={m} value={m}>
                {formatMinute(m)}
              </option>
            ))}
          </select>
        </label>
        <label className="line-field">
          <span>Runs</span>
          <select value={minutes} onChange={(ev) => setMinutes(Number(ev.target.value))}>
            {Array.from({ length: 16 }, (_, i) => (i + 1) * 30).map((m) => (
              <option key={m} value={m}>
                {formatDuration(m)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {at !== null && (
        <div className="sheet-say">
          <p>
            {name.trim() || team.name}, {when(at)}
          </p>
          <p className="muted">
            {run ? 'Next' : 'First'} on {weekdayName(localTime(at, zone).weekday, 'short')} {formatDate(localTime(at, zone), 'short')}
          </p>
          {overlaps.length > 0 && <p className="lamp">Overlaps {listed(overlaps.map((r) => r.name))}</p>}
        </div>
      )}
      {asking === 'day' && (
        <p className="sheet-ask">
          {plural(answers, 'answer')} for the old night won’t carry over.{' '}
          <button type="button" className="button small" disabled={busy} onClick={() => void save()}>
            change it anyway
          </button>
        </p>
      )}
      {asking !== 'day' && (
        <button type="button" className="button primary" disabled={busy || at === null || (!run && !name.trim())} onClick={() => (moved && answers > 0 ? setAsking('day') : void save())}>
          {busy ? 'saving…' : 'save'}
        </button>
      )}
      {run && (
        <div className="sheet-foot">
          <button type="button" className="text-button danger" onClick={() => setAsking(asking === 'stop' ? null : 'stop')}>
            stop raiding this every week
          </button>
          {asking === 'stop' && (
            <p className="sheet-ask">
              {answers > 0 && `${plural(answers, 'answer')} will go with it. `}
              <button type="button" className="button small danger" disabled={busy} onClick={() => void stop()}>
                stop it
              </button>
            </p>
          )}
        </div>
      )}
    </Sheet>
  );
}

/** The size of raid that goes into this one `n` ways, or any size when none does. */
const shareOf = (size: number, n: number) => [...RAID_SIZES].reverse().find((x) => x * n <= size) ?? 0;

/** Groups inside a team: how many, how big and what they're called. With `more`, one more beside those it has. */
export function DivideSheet({ board, team, more, onClose, onDone }: { board: Board; team: Team; more?: boolean; onClose: () => void; onDone: () => void }) {
  const say = useSay();
  const had = childTeams(team.id, board.state.teams).length;
  const [n, setN] = useState(more ? 1 : 2);
  const [size, setSize] = useState(() => (more && had ? childTeams(team.id, board.state.teams)[0].size : shareOf(team.size, 2)));
  const [makeup, setMakeup] = useState(() => (size ? usualMakeup(size) : {}));
  const [names, setNames] = useState<string[]>(Array.from({ length: 4 }, (_, i) => `${team.name} ${had + i + 1}`));
  const [busy, setBusy] = useState(false);
  const count = (to: number) => {
    setN(to);
    const next = shareOf(team.size, to);
    setSize(next);
    setMakeup(next ? usualMakeup(next) : {});
  };
  const make = async () => {
    if (busy || names.slice(0, n).some((x) => !x.trim())) return;
    setBusy(true);
    try {
      for (const name of names.slice(0, n)) {
        board.onState(await Effect.runPromise(api.saveTeam(board.poll.id, board.admin!, { name: name.trim(), parent: team.id, members: [], size, makeup: size ? makeup : {}, closed: team.closed })));
      }
      say(`Added ${listed(names.slice(0, n).map((x) => x.trim()))}`);
      onDone();
    } catch (err) {
      say(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };
  return (
    <Sheet title={more ? 'Add a group' : `Divide ${team.name} into groups`} onClose={onClose}>
      <form
        className="sheet-stack"
        onSubmit={(e) => {
          e.preventDefault();
          void make();
        }}
      >
        {!more && (
          <section className="pick">
            <h3>How many</h3>
            <div className="day-chips" role="radiogroup" onKeyDown={moveChoice} aria-label="How many groups">
              {[2, 3, 4].map((x) => (
                <button key={x} type="button" role="radio" className="chip" aria-checked={n === x} aria-pressed={n === x} tabIndex={n === x ? 0 : -1} onClick={() => count(x)}>
                  {x}
                </button>
              ))}
            </div>
          </section>
        )}
        <section className="pick">
          <h3>Size</h3>
          <RaidSize size={size} makeup={makeup} onChange={(s, m) => { setSize(s); setMakeup(m); }} />
        </section>
        <section className="pick">
          <h3>{n === 1 ? 'Name' : 'Names'}</h3>
          {names.slice(0, n).map((x, i) => (
            <input key={i} aria-label={n === 1 ? 'Group name' : `Group ${i + 1} name`} value={x} maxLength={TEAM_LIMITS.name} onChange={(e) => setNames((l) => l.map((y, j) => (j === i ? e.target.value : y)))} />
          ))}
        </section>
        <button type="submit" className="button primary" disabled={busy || names.slice(0, n).some((x) => !x.trim())}>
          {busy ? 'adding…' : n === 1 ? 'add the group' : 'add the groups'}
        </button>
      </form>
    </Sheet>
  );
}

export function NewTeamSheet({ board, onClose, onMade }: { board: Board; onClose: () => void; onMade: (id: string, divide: boolean) => void }) {
  const { poll, admin, state } = board;
  const say = useSay();
  const [name, setName] = useState('');
  const [size, setSize] = useState(poll.size || 10);
  const [makeup, setMakeup] = useState(poll.size ? poll.makeup : usualMakeup(10));
  const [divide, setDivide] = useState(false);
  const [busy, setBusy] = useState(false);
  const make = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      const before = new Set(state.teams.map((t) => t.id));
      const next = await Effect.runPromise(api.saveTeam(poll.id, admin!, { name: name.trim(), members: [], size, makeup: size ? makeup : {}, closed: false }));
      const made = next.teams.find((t) => !before.has(t.id))!;
      board.onState(next);
      say(`Made ${name.trim()}`);
      onMade(made.id, divide);
    } catch (err) {
      say(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };
  return (
    <Sheet title="New team" onClose={onClose}>
      <form
        className="sheet-stack"
        onSubmit={(e) => {
          e.preventDefault();
          void make();
        }}
      >
        <label className="line-field">
          <span>Name</span>
          <input value={name} maxLength={TEAM_LIMITS.name} onChange={(e) => setName(e.target.value)} autoComplete="off" autoFocus />
        </label>
        <RaidSize size={size} makeup={makeup} onChange={(s, m) => { setSize(s); setMakeup(m); }} />
        <label className="check">
          <input type="checkbox" checked={divide} onChange={(e) => setDivide(e.target.checked)} />
          <span>It also raids in smaller groups</span>
        </label>
        <button type="submit" className="button primary" disabled={busy || !name.trim()}>
          {busy ? 'making it…' : 'make the team'}
        </button>
      </form>
    </Sheet>
  );
}

/**
 * What an officer says about taking people on: nothing said (the default, which claims nothing),
 * recruiting, substitutes welcome or closed; the roles wanted, a short note and someone to ask.
 */
export function RecruitForm({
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
