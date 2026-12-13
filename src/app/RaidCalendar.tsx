import { useId, useState } from 'react';
import { type RaidOf, nightsOf } from '../core/event';
import { formatDate, formatTime, weekdayName } from '../core/format';
import { eventKey } from '../core/signup';
import { type YMD, addDays, compareDates, dateKey, localTime, today, weekdayOf } from '../core/time';
import type { Poll, PollState } from '../core/types';
import './board.css';

const WEEK = [0, 1, 2, 3, 4, 5, 6];
/** A day on the wide board shows this many nights; past it, the first two and "+N more". */
const DAY_LIMIT = 3;

export interface CalendarEntry {
  owner: string;
  night: string;
  name: string;
  start: number;
  end: number;
  off: boolean;
  /** The viewer's own answer for that night, if they've given one. */
  mine?: string;
}

export interface CalendarDay {
  key: string;
  date: YMD;
  weekday: number;
  today: boolean;
  past: boolean;
  entries: CalendarEntry[];
}

export interface CalendarWeek {
  key: string;
  /** "this week", "next week" or "last week"; empty further out, where the dates alone say it. */
  label: string;
  /** "Dec 13 – 19", or "Dec 27 – Jan 2" across a month. */
  range: string;
  days: CalendarDay[];
  count: number;
}

export interface CalendarBoard {
  weeks: CalendarWeek[];
  /** Nights shown, called-off ones included. */
  total: number;
  /** The soonest night still to come or under way that isn't called off. */
  next?: CalendarEntry;
  /** Nights past the six weeks shown, and the first of them, so the grid never hides them silently. */
  beyond: { count: number; first?: CalendarEntry; date?: YMD };
}

/** The word a night's row shows for the viewer: their answer, or that it's called off. */
export function entryState(e: Pick<CalendarEntry, 'off' | 'mine'>): string | undefined {
  if (e.off) return 'called off';
  if (e.mine === 'tentative') return 'maybe';
  return e.mine;
}

function weekRange(sunday: YMD): string {
  const saturday = addDays(sunday, 6);
  return `${formatDate(sunday)} – ${saturday.m === sunday.m ? saturday.d : formatDate(saturday)}`;
}

function weekLabel(offset: number): string {
  if (offset === 0) return 'this week';
  if (offset === 1) return 'next week';
  if (offset === -1) return 'last week';
  return '';
}

/**
 * The coming raids as weeks of days, in the viewer's zone: whole weeks from this one to the last night
 * scheduled (at least two, at most six). Null when there's nothing to show.
 */
export function calendarBoard({
  poll,
  state,
  raids,
  zone,
  meId,
  now,
}: {
  poll: Poll;
  state: PollState;
  raids: RaidOf[];
  zone: string;
  meId?: string;
  now: number;
}): CalendarBoard | null {
  const days = new Map<string, CalendarEntry[]>();
  for (const r of raids) {
    for (const n of nightsOf(poll, r, now, r.mode === 'weekly' ? 4 : 1)) {
      const key = dateKey(localTime(n.start, zone));
      const mine = meId ? state.signups[eventKey(r.owner, n.night)]?.people[meId]?.status : undefined;
      days.set(key, [
        ...(days.get(key) ?? []),
        { owner: r.owner, night: n.night, name: r.name, start: n.start, end: n.end, off: n.off, mine },
      ]);
    }
  }
  const first = today(zone, now);
  const keys = [...days.keys()].sort();
  // This week's Sunday, or last week's when a night that began before it is still under way.
  const thisSunday = addDays(first, -weekdayOf(first));
  const earlier = keys.length > 0 && keys[0] < dateKey(thisSunday);
  const sunday = earlier ? addDays(thisSunday, -7) : thisSunday;
  const offset = earlier ? -1 : 0;
  // A night past the six weeks shown doesn't stretch the calendar out to reach it.
  const horizon = dateKey(addDays(sunday, 41));
  const shown = keys.filter((k) => k <= horizon);
  if (shown.length === 0) return null;
  const past = keys.filter((k) => k > horizon);
  const soonest = past.length > 0 ? [...days.get(past[0])!].sort((a, b) => a.start - b.start)[0] : undefined;
  const beyond = {
    count: past.reduce((n, k) => n + days.get(k)!.length, 0),
    first: soonest,
    date: soonest && localTime(soonest.start, zone),
  };
  const last = shown.at(-1)!;
  const todayKey = dateKey(first);
  const weeks: CalendarWeek[] = [];
  let total = 0;
  let next: CalendarEntry | undefined;
  for (let w = 0; w < 6; w++) {
    const start = addDays(sunday, w * 7);
    if (w >= 2 && dateKey(start) > last) break;
    const week: CalendarDay[] = WEEK.map((d) => {
      const date = addDays(start, d);
      const key = dateKey(date);
      const entries = [...(days.get(key) ?? [])].sort((a, b) => a.start - b.start || a.name.localeCompare(b.name));
      for (const e of entries) if (!e.off && e.end > now && (!next || e.start < next.start)) next = e;
      return { key, date, weekday: d, today: key === todayKey, past: compareDates(date, first) < 0, entries };
    });
    const count = week.reduce((n, d) => n + d.entries.length, 0);
    total += count;
    weeks.push({ key: dateKey(start), label: weekLabel(w + offset), range: weekRange(start), days: week, count });
  }
  return { weeks, total, next, beyond };
}

/**
 * The coming raids on a board of weeks, in the viewer's zone, so the shape of the next weeks shows at a
 * glance. Wide, it's a month-style grid, each night its time, name and the viewer's answer in words; on a
 * phone the same weeks become lists of the days that have something on. It's always open: the page offers
 * it beside a list, so folding it too would leave nothing. A night opens its raid's card, on that night.
 */
export function RaidCalendar({
  poll,
  state,
  raids,
  zone,
  meId,
  now,
  onPick,
}: {
  poll: Poll;
  state: PollState;
  raids: RaidOf[];
  zone: string;
  meId?: string;
  now: number;
  onPick: (owner: string, night: string) => void;
}) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const id = useId();
  const board = calendarBoard({ poll, state, raids, zone, meId, now });
  if (!board) return null;

  const toggleDay = (key: string) =>
    setExpanded((was) => {
      const next = new Set(was);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  return (
    <div className="cal-details board">
      <div className="cal" role="group" aria-label="Calendar of coming raids">
        <div className="cal-week cal-head" aria-hidden="true">
          {WEEK.map((d) => (
            <span key={d}>{weekdayName(d)}</span>
          ))}
        </div>
        {board.weeks.map((week, w) => (
          <div
            className="cal-block"
            key={week.key}
            role="group"
            aria-labelledby={`${id}-w${w}`}
            data-now={week.label === 'this week' || undefined}
          >
            <p className="cal-week-label" id={`${id}-w${w}`} data-dates={!week.label || undefined}>
              {week.label && `${week.label} `}
              <span className="cal-range">{week.range}</span>
            </p>
            {week.count === 0 && <p className="cal-none">nothing planned</p>}
            <div className="cal-week">
              {week.days.map((day, i) => {
                const { date, entries } = day;
                const many = entries.length > DAY_LIMIT;
                const open = expanded.has(day.key);
                const hidden = many && !open ? entries.length - (DAY_LIMIT - 1) : 0;
                const when = `${weekdayName(i, 'long')} ${formatDate(date)}`;
                return (
                  <div
                    className="cal-day"
                    key={day.key}
                    data-today={day.today || undefined}
                    data-past={day.past || undefined}
                    data-empty={entries.length === 0 || undefined}
                  >
                    <span className="cal-date">
                      <span className="cal-wd">{weekdayName(i)} </span>
                      {date.d === 1 || (i === 0 && w === 0) ? formatDate(date) : date.d}
                    </span>
                    {entries.length > 0 && (
                      <div className="cal-entries">
                        {entries.map((e, j) => {
                          const word = entryState(e);
                          return (
                            <button
                              type="button"
                              className="cal-entry"
                              key={`${e.owner}/${e.start}`}
                              data-mine={e.mine}
                              data-off={e.off || undefined}
                              data-next={e === board.next || undefined}
                              data-extra={(hidden > 0 && j >= DAY_LIMIT - 1) || undefined}
                              aria-label={`${e.name}, ${when}, ${formatTime(e.start, zone)}${e.off ? ', called off' : e.mine ? `, you’re ${e.mine === 'tentative' ? 'a maybe' : e.mine}` : ''}`}
                              onClick={() => onPick(e.owner, e.night)}
                            >
                              <span className="cal-time">{formatTime(e.start, zone)}</span>{' '}
                              <span className="cal-name">{e.name}</span>
                              {word && <span className="cal-state">{word}</span>}
                            </button>
                          );
                        })}
                        {many && (
                          <button
                            type="button"
                            className="text-button cal-more"
                            aria-expanded={open}
                            aria-label={open ? `fewer on ${when}` : `${hidden} more on ${when}`}
                            onClick={() => toggleDay(day.key)}
                          >
                            {open ? 'fewer' : `+${hidden} more`}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      {board.beyond.first && board.beyond.date && (
        <p className="cal-beyond">
          Later:{' '}
          <button
            type="button"
            className="text-button"
            onClick={() => onPick(board.beyond.first!.owner, board.beyond.first!.night)}
          >
            {board.beyond.first.name}, {formatDate(board.beyond.date)}
          </button>
          {board.beyond.count > 1 && <span className="cal-range"> and {board.beyond.count - 1} more</span>}
        </p>
      )}
    </div>
  );
}
