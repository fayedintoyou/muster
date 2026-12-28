import { useContext, useMemo } from 'react';
import type { Grid } from '../core/grid';
import type { Person, Poll, PollState } from '../core/types';
import { awayOn } from '../core/absence';
import { type RaidOf } from '../core/event';
import { evenings, eveningHours } from '../core/evenings';
import { formatDate, formatMinute, formatRange, formatTime, serverTime, weekdayName } from '../core/format';
import { LOCKOUT, lockoutOf, lockoutStart } from '../core/lockout';
import type { RaidNight } from '../core/raid';
import { placeOf, readiness, standing } from '../core/readiness';
import { eventKey } from '../core/signup';
import { addDays, dateKey, localTime, weekdayOf, zonedInstant } from '../core/time';
import { AbsencesContext } from './Absences';
import { RoleSeats } from './Roster';
import { OutNames, rosterOf, shortWords } from './Signups';
import { Street } from './Street';

export type WeekNight = { owner: string; night: RaidNight; of: RaidOf; title: string; eligible: boolean };

/** Which evening an instant belongs to on the reader's clock: the small hours count with the night before. */
function eveningOf(at: number, zone: string): { date: string; hour: number } {
  const t = localTime(at, zone);
  const late = t.minutes < 6 * 60;
  return { date: dateKey(late ? addDays(t, -1) : t), hour: t.minutes / 60 + (late ? 24 : 0) };
}

/** This lockout as a street: how much of the guild is free each hour, with each raid a tall moonlit window. */
export function RaidStreet({
  grid,
  poll,
  people,
  nights,
  zone,
  now,
  onOpen,
  onMake,
}: {
  grid: Grid;
  poll: Poll;
  people: Person[];
  nights: WeekNight[];
  zone: string;
  now: number;
  onOpen: (owner: string, night: string) => void;
  onMake?: (at: number) => void;
}) {
  const marked = useMemo(() => people.filter((p) => Object.keys(p.marks).length > 0), [people]);
  const e = useMemo(() => evenings(grid, marked), [grid, marked]);
  const first = localTime(lockoutStart(now, poll.realm || poll.tz), zone);
  const days = Array.from({ length: 7 }, (_, i) => addDays(first, i));
  const raids = nights
    .filter((n) => !n.night.off)
    .map((n) => {
      const from = eveningOf(n.night.start, zone);
      return { ...n, ...from, end: from.hour + (n.night.end - n.night.start) / 3_600_000 };
    });
  const keep = raids.filter((r) => days.some((d) => dateKey(d) === r.date)).flatMap((r) => [Math.floor(r.hour), Math.ceil(r.end) - 1]);
  const hours = useMemo(() => eveningHours(e, 7, keep), [e, keep.join()]);
  if (marked.length < 2 && raids.length === 0) return null;
  return (
    <Street
      className="raid-street"
      zone={zone}
      realm={poll.realm}
      now={now}
      hours={hours}
      nights={days.map((d) => ({ weekday: weekdayOf(d), door: weekdayName(weekdayOf(d), 'short').toLowerCase(), lit: raids.some((r) => r.date === dateKey(d)) }))}
      tall={raids.flatMap((r) => {
        const night = days.findIndex((d) => dateKey(d) === r.date);
        if (night < 0) return [];
        const over = hours.filter((h) => r.hour < h + 1 && r.end > h);
        return [{
          night,
          from: r.hour,
          to: r.end,
          level: over.length ? over.reduce((n, h) => n + e.level(weekdayOf(days[night]), h), 0) / over.length : 0,
          label: `${r.title}, ${weekdayName(weekdayOf(days[night]), 'long')} ${formatDate(days[night], 'short')}, ${formatRange(r.night.start, r.night.end, zone)}`,
          onPress: () => onOpen(r.owner, r.night.night),
        }];
      })}
      pane={(i, h) => {
        const key = dateKey(days[i]);
        const level = e.level(weekdayOf(days[i]), h);
        const day = `${weekdayName(weekdayOf(days[i]), 'long')} ${formatDate(days[i], 'short')}`;
        // Wholly behind a raid's window: that is what gets pressed.
        if (raids.some((r) => r.date === key && r.hour <= h && r.end >= h + 1)) return { level };
        const at = zonedInstant(days[i], h * 60, zone);
        if (!onMake || at < now) return { level };
        return { level, label: `new raid ${day}, ${formatMinute(h * 60)}, ${e.free(weekdayOf(days[i]), h)} free`, onPress: () => onMake(at) };
      }}
    />
  );
}

/** The coming nights by lockout, soonest first: when, who for, how full and what it needs, and where you stand. */
export function RaidWeeks({
  nights,
  poll,
  state,
  zone,
  me,
  officer,
  now,
  more,
  onMore,
  onOpen,
  onQuiet,
}: {
  nights: WeekNight[];
  poll: Poll;
  state: PollState;
  zone: string;
  me?: Person;
  officer: boolean;
  now: number;
  more: boolean;
  onMore: () => void;
  onOpen: (owner: string, night: string) => void;
  onQuiet: () => void;
}) {
  const absences = useContext(AbsencesContext);
  const realm = poll.realm || poll.tz;
  const weeks = new Map<number, WeekNight[]>();
  for (const n of [...nights].sort((a, b) => a.night.start - b.night.start)) {
    const w = lockoutOf(n.night.start, now, realm);
    weeks.set(w, [...(weeks.get(w) ?? []), n]);
  }
  const all = [...weeks].sort((a, b) => a[0] - b[0]);
  const shown = more ? all : all.filter(([w]) => w <= 1).length ? all.filter(([w]) => w <= 1) : all.slice(0, 1);
  const day = (at: number) => {
    const t = localTime(at, zone);
    return `${weekdayName(t.weekday, 'short')} ${formatDate(t, 'short')}`;
  };
  const quiet = officer ? unanswered(nights.filter((n) => lockoutOf(n.night.start, now, realm) === 0), state, absences).length : 0;
  return (
    <>
      {shown.map(([w, list]) => {
        const start = lockoutStart(now, realm) + w * LOCKOUT;
        const reset = start + LOCKOUT;
        const server = serverTime(poll.realm, zone, reset);
        return (
          <section key={w} className="raid-week">
            <header>
              <h2>{w <= 0 ? 'This lockout' : w === 1 ? 'Next lockout' : `Lockout of ${formatDate(localTime(start, zone), 'short')}`}</h2>
              {w <= 0 && (
                <p className="muted">
                  until {day(reset)}, {formatTime(reset, zone)}
                  {server && ` (${server} server)`}
                </p>
              )}
              {w > 0 && (
                <p className="muted">
                  {formatDate(localTime(start, zone), 'short')} to {formatDate(localTime(reset - 1, zone), 'short')}
                </p>
              )}
            </header>
            {w === 0 && quiet > 0 && (
              <button type="button" className="text-button" onClick={onQuiet}>
                {quiet} still to answer
              </button>
            )}
            <ul>
              {list.map((n) => {
                const r = rosterOf(state, n.of, n.night, absences);
                const size = n.of.seats ? n.of.seats.size : poll.size;
                const ready = readiness(r.seating);
                const gap = shortWords(ready.short);
                const mine = me ? state.signups[eventKey(n.owner, n.night.night)]?.people[me.id] : undefined;
                const said = me ? standing(mine, placeOf(r, me.id), Boolean(!mine && awayOn(absences[me.id], n.night.night))) : null;
                const t = localTime(n.night.start, zone);
                const server = serverTime(poll.realm, zone, n.night.start, n.night.end);
                // Early on, who hasn't said matters more than which seats are empty.
                const early = officer && r.unanswered.length > ready.seated;
                const names = (n.of.teams ?? []).map((x) => x.name).join(' and ');
                return (
                  <li key={`${n.owner}/${n.night.night}`}>
                    <button type="button" className="raid-row" data-off={n.night.off || undefined} onClick={() => onOpen(n.owner, n.night.night)}>
                      <span className="raid-date">
                        <span className="muted">{weekdayName(t.weekday, 'short')}</span>
                        <b>{t.d}</b>
                      </span>
                      <span className="raid-what">
                        <span className="raid-row-name">{n.title}</span>
                        <span className="muted">
                          {[names && names !== n.title && names, formatRange(n.night.start, n.night.end, zone)].filter(Boolean).join(', ')}
                          {server && ` (${server} server)`}
                        </span>
                      </span>
                      <span className="raid-full">
                        {n.night.off ? (
                          'called off'
                        ) : (
                          <>
                            {size ? <RoleSeats have={r.seating.filled} want={r.seating.want} /> : <span>{ready.seated} coming</span>}
                            <span className={gap && !early ? 'lamp' : 'muted'}>{early ? `${ready.seated} in, ${r.unanswered.length} still to answer` : gap || (size ? 'full' : '')}</span>
                          </>
                        )}
                      </span>
                      {me && !n.night.off && (
                        <span className="raid-mine" data-answered={mine ? true : undefined}>
                          {n.eligible ? (said?.seat ? `${said.answer}, ${said.seat}` : said?.answer) : 'team only'}
                        </span>
                      )}
                      {!n.night.off && <OutNames ids={r.out} people={state.people} className="raid-out" />}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      {!more && shown.length < all.length && (
        <button type="button" className="text-button" onClick={onMore}>
          later raids
        </button>
      )}
    </>
  );
}

/** Who still owes an answer, and for which nights. */
export function unanswered(nights: WeekNight[], state: PollState, absences: React.ContextType<typeof AbsencesContext>): { person: Person; nights: WeekNight[] }[] {
  const owed = new Map<string, WeekNight[]>();
  for (const n of nights) {
    // A night for the whole guild isn't owed an answer by everyone in it.
    if (n.night.off || !(n.of.teams ?? []).length) continue;
    for (const u of rosterOf(state, n.of, n.night, absences).unanswered) owed.set(u.id, [...(owed.get(u.id) ?? []), n]);
  }
  return state.people.filter((p) => owed.has(p.id)).map((person) => ({ person, nights: owed.get(person.id)! }));
}
