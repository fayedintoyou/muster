import { useState } from 'react';
import { type RaidOf, nightsOf } from '../core/event';
import { formatDate, formatTime, weekdayName } from '../core/format';
import { eventKey } from '../core/signup';
import { addDays, compareDates, dateKey, localTime, today, weekdayOf } from '../core/time';
import type { Poll, PollState } from '../core/types';

const WEEK = [0, 1, 2, 3, 4, 5, 6];

interface Entry {
  owner: string;
  night: string;
  name: string;
  start: number;
  off: boolean;
  /** The viewer's own answer for that night, if they've given one. */
  mine?: string;
}

const OPEN_KEY = 'muster:raid-calendar';
function storedOpen(): boolean {
  try {
    return localStorage.getItem(OPEN_KEY) === 'open';
  } catch {
    return false;
  }
}

/**
 * The coming raids on a calendar, in the viewer's zone: whole weeks from this one to the last night
 * scheduled, so the shape of the next weeks shows at a glance. It folds under the list of coming nights,
 * since that list answers "what's next" first; it remembers being opened. A night opens its raid's card
 * below, on that night.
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
  const [open, setOpen] = useState(storedOpen);
  const days = new Map<string, Entry[]>();
  for (const r of raids) {
    for (const n of nightsOf(poll, r, now, r.mode === 'weekly' ? 4 : 1)) {
      const key = dateKey(localTime(n.start, zone));
      const mine = meId ? state.signups[eventKey(r.owner, n.night)]?.people[meId]?.status : undefined;
      days.set(key, [...(days.get(key) ?? []), { owner: r.owner, night: n.night, name: r.name, start: n.start, off: n.off, mine }]);
    }
  }
  const first = today(zone, now);
  const keys = [...days.keys()].sort();
  // This week's Sunday, or last week's when a night that began before it is still under way.
  const thisSunday = addDays(first, -weekdayOf(first));
  const sunday = keys.length > 0 && keys[0] < dateKey(thisSunday) ? addDays(thisSunday, -7) : thisSunday;
  // A night past the six weeks shown doesn't stretch the calendar out to reach it.
  const shown = keys.filter((k) => k <= dateKey(addDays(sunday, 41)));
  if (shown.length === 0) return null;
  const last = shown.at(-1)!;
  const weeks: string[][] = [];
  for (let w = 0; w < 6; w++) {
    const week = WEEK.map((d) => dateKey(addDays(sunday, w * 7 + d)));
    if (w >= 2 && week[0] > last) break;
    weeks.push(week);
  }
  const todayKey = dateKey(first);

  return (
    <details
      className="cal-details"
      open={open}
      onToggle={(e) => {
        const next = e.currentTarget.open;
        setOpen(next);
        try {
          localStorage.setItem(OPEN_KEY, next ? 'open' : 'shut');
        } catch {
          // A private window: it just starts folded next time.
        }
      }}
    >
      <summary>
        calendar <span className="cal-weeks">· {weeks.length} weeks</span>
      </summary>
    <div className="cal" role="group" aria-label="Calendar of coming raids">
      <div className="cal-week cal-head" aria-hidden="true">
        {WEEK.map((d) => (
          <span key={d}>{weekdayName(d)}</span>
        ))}
      </div>
      {weeks.map((week, w) => (
        <div className="cal-week" key={week[0]}>
          {week.map((key, i) => {
            const date = addDays(sunday, w * 7 + i);
            const entries = (days.get(key) ?? []).sort((a, b) => a.start - b.start);
            return (
              <div
                className="cal-day"
                key={key}
                data-today={key === todayKey || undefined}
                data-past={compareDates(date, first) < 0 || undefined}
              >
                <span className="cal-date">{date.d === 1 || (i === 0 && w === 0) ? formatDate(date) : date.d}</span>
                {entries.map((e) => (
                  <button
                    type="button"
                    className="cal-entry"
                    key={`${e.owner}/${e.start}`}
                    data-mine={e.mine}
                    data-off={e.off || undefined}
                    aria-label={`${e.name}, ${weekdayName(i, 'long')} ${formatDate(date)}, ${formatTime(e.start, zone)}${e.off ? ', called off' : e.mine ? `, you’re ${e.mine === 'tentative' ? 'a maybe' : e.mine}` : ''}`}
                    onClick={() => onPick(e.owner, e.night)}
                  >
                    <i className="cal-dot" aria-hidden="true" />
                    <span className="cal-time">{formatTime(e.start, zone)}</span> <span className="cal-name">{e.name}</span>
                  </button>
                ))}
              </div>
            );
          })}
        </div>
      ))}
    </div>
      {/* On a phone a night is a dot; what the dot says is written here, not left to its colour. */}
      <p className="cal-legend" aria-hidden="true">
        {meId && (
          <>
            <span><i className="cal-dot" data-mine="in" /> you’re in</span>
            <span><i className="cal-dot" data-mine="tentative" /> maybe</span>
            <span><i className="cal-dot" /> not answered</span>
            <span><i className="cal-dot" data-mine="out" /> out or called off</span>
          </>
        )}
        {!meId && <span><i className="cal-dot" data-mine="out" /> called off</span>}
      </p>
    </details>
  );
}
