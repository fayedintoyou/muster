import type { Grid } from './grid';
import type { Person } from './types';
import { localTime } from './time';

// Hours as a street of houses reads them: a night of the week on the reader's clock, with the small hours
// after midnight belonging to the evening before, and one window an hour.

export interface Evenings {
  /** 0 (nobody) to 1 (everyone, for sure) for a weekday and an hour; 24 and later are after midnight. */
  level(weekday: number, hour: number): number;
  /** How many are free for all of that hour, for sure. */
  free(weekday: number, hour: number): number;
  /** The slot key at a weekday and minute of the evening, or undefined outside the hub's hours. */
  key(weekday: number, minute: number): string | undefined;
}

export function evenings(grid: Grid, people: Pick<Person, 'marks'>[]): Evenings {
  const at = new Map<string, string>();
  for (const slot of grid.byKey.values()) {
    const t = localTime(slot.instant, grid.tz);
    at.set(`${t.weekday}/${t.minutes}`, slot.key);
  }
  const key = (weekday: number, minute: number) => at.get(`${(weekday + Math.floor(minute / 1440)) % 7}/${minute % 1440}`);
  const slots = (weekday: number, hour: number) => {
    const out: string[] = [];
    for (let m = hour * 60; m < (hour + 1) * 60; m += grid.slotMinutes) {
      const k = key(weekday, m);
      if (k) out.push(k);
    }
    return out;
  };
  return {
    key,
    level(weekday, hour) {
      const keys = slots(weekday, hour);
      if (!keys.length || !people.length) return 0;
      let sum = 0;
      for (const p of people) for (const k of keys) sum += p.marks[k] ?? 0;
      return sum / (2 * keys.length * people.length);
    },
    free(weekday, hour) {
      const keys = slots(weekday, hour);
      return keys.length ? people.filter((p) => keys.every((k) => p.marks[k] === 2)).length : 0;
    },
  };
}

/**
 * The hours worth a window: from the first to the last that a fair share of people are free for on some night,
 * or that `keep` names, held to `rows` around the busiest. An evening with no hours marked reads 7pm to midnight.
 */
export function eveningHours(e: Evenings, rows: number, keep: number[] = []): number[] {
  const all = Array.from({ length: 18 }, (_, i) => i + 12);
  const best = all.map((h) => Math.max(...[0, 1, 2, 3, 4, 5, 6].map((d) => e.level(d, h))));
  const top = Math.max(...best);
  const wanted = all.filter((h, i) => (top > 0 && best[i] >= top * 0.3) || keep.includes(h));
  if (wanted.length === 0) return [19, 20, 21, 22, 23, 24].slice(0, rows);
  let from = Math.min(...wanted);
  let to = Math.max(...wanted);
  const must = keep.length ? keep : [all[best.indexOf(top)]];
  while (to - from + 1 > rows) {
    const low = best[from - 12];
    const high = best[to - 12];
    if ((low <= high && !must.includes(from)) || must.includes(to)) from++;
    else to--;
    if (must.includes(from) && must.includes(to)) break;
  }
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}
