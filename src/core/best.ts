import { type Seating, seat } from './seating';
import type { Grid, GridSlot } from './grid';
import type { Marks, Person, PollSettings } from './types';
import { WEEK_ORDER } from './slots';
import { DAY_MINUTES, MINUTE, addDays, compareDates, dateKey, localTime, parseDate, weekdayOf } from './time';

// Who is free when, and the best windows of a given length: the part when2meet leaves to squinting.

export interface Tally {
  /** Available. */
  yes: string[];
  /** If needed. */
  maybe: string[];
}

export function tallySlots(grid: Grid, people: Person[]): Map<string, Tally> {
  const out = new Map<string, Tally>();
  for (const key of grid.byKey.keys()) out.set(key, { yes: [], maybe: [] });
  for (const p of people) {
    for (const [key, mark] of Object.entries(p.marks)) {
      const t = out.get(key);
      if (!t) continue;
      (mark === 2 ? t.yes : t.maybe).push(p.id);
    }
  }
  return out;
}

/** How many of the grid's slots both people marked free, available or if needed. */
export function sharedSlots(grid: Grid, a: Marks, b: Marks): number {
  let n = 0;
  for (const key of Object.keys(a)) if (b[key] && grid.byKey.has(key)) n++;
  return n;
}

export interface Candidate {
  col: number;
  /** Index, within the column, of the earliest start that gives these people. */
  first: number;
  /** Latest start (same column) that gives exactly the same people: any start in between works. */
  last: number;
  /** Slots in the window. */
  span: number;
  /** Free for the whole window, available or if needed. */
  attend: string[];
  /** Of `attend`, those available throughout without needing "if needed". */
  yes: string[];
  /** Not free throughout, but free for at least half of the earliest window. */
  partly: { id: string; slots: number }[];
  missing: string[];
  roles: Record<string, number>;
  /** With a raid size: who takes which seat. */
  seating?: Seating;
}

export interface BestOptions {
  /** Window length in minutes. */
  length: number;
  people: Person[];
  /** People every window must include. */
  required?: ReadonlySet<string>;
  roles?: string[];
  /** How many windows to return. */
  limit?: number;
  /** The raid's size and its tanks and healers: windows are then ranked by how full a raid they seat. */
  raid?: { size: number; makeup: Record<string, number> };
}

export interface BestResult {
  candidates: Candidate[];
  span: number;
  /** The window was cut down to the poll's whole column. */
  clamped: boolean;
  /** Required people never overlap for the whole window. */
  requiredUnmet: boolean;
}

// With a raid size, the most seats filled comes first, then the fewest of them only if needed.
const seatedSure = (c: Candidate) => (c.seating ? c.seating.seated.length - c.seating.ifNeeded.length : 0);
const better = (a: Candidate, b: Candidate) =>
  (b.seating?.seated.length ?? 0) - (a.seating?.seated.length ?? 0) ||
  seatedSure(b) - seatedSure(a) ||
  b.attend.length - a.attend.length ||
  b.yes.length - a.yes.length ||
  b.last - b.first - (a.last - a.first) ||
  a.col - b.col ||
  a.first - b.first;

/** When a column covers all 24 hours and the next calendar/week day is also in the grid, return its index so windows can cross midnight. */
function nextContiguousCol(grid: Grid, col: number): number {
  const column = grid.columns[col];
  if (column.slots.length * grid.slotMinutes !== DAY_MINUTES) return -1;
  if (grid.mode === 'weekly') {
    const i = WEEK_ORDER.indexOf(column.day as (typeof WEEK_ORDER)[number]);
    if (i < 0) return -1;
    const nextDay = WEEK_ORDER[(i + 1) % WEEK_ORDER.length];
    return grid.columns.findIndex((c) => c.day === nextDay && c.slots.length * grid.slotMinutes === DAY_MINUTES);
  }
  const date = parseDate(column.day);
  const next = grid.columns[col + 1];
  const nextDate = next ? parseDate(next.day) : null;
  if (!date || !nextDate || next.slots.length * grid.slotMinutes !== DAY_MINUTES) return -1;
  return compareDates(addDays(date, 1), nextDate) === 0 ? col + 1 : -1;
}

export function bestWindows(grid: Grid, opts: BestOptions): BestResult {
  const limit = opts.limit ?? 5;
  const required = opts.required ?? new Set<string>();
  const columnLength = Math.max(0, ...grid.columns.map((c) => c.slots.length));
  const wanted = Math.max(1, Math.ceil(opts.length / grid.slotMinutes));
  const span = Math.min(wanted, columnLength);
  const all: Candidate[] = [];
  let sawRequiredMiss = false;
  const nextCols = grid.columns.map((_, col) => nextContiguousCol(grid, col));

  grid.columns.forEach((column, col) => {
    const n = column.slots.length;
    if (n < span || span === 0) return;
    const nextCol = nextCols[col];
    const slots: GridSlot[] =
      nextCol >= 0 && span > 1
        ? [...column.slots, ...grid.columns[nextCol].slots.slice(0, span - 1)]
        : column.slots;
    const totalSlots = slots.length;
    // Per person, prefix counts of slots they're free (≥ if needed) and available.
    const free: number[][] = [];
    const avail: number[][] = [];
    for (const p of opts.people) {
      const f = [0], a = [0];
      for (let k = 0; k < totalSlots; k++) {
        const mark = p.marks[slots[k].key];
        f.push(f[k] + (mark ? 1 : 0));
        a.push(a[k] + (mark === 2 ? 1 : 0));
      }
      free.push(f);
      avail.push(a);
    }

    let run: Candidate | null = null;
    let runSignature = '';
    const close = () => {
      if (run && run.attend.length > 0) all.push(run);
      run = null;
      runSignature = '';
    };

    const maxStart = nextCol >= 0 ? n - 1 : n - span;
    for (let i = 0; i <= maxStart; i++) {
      const attend: string[] = [];
      const yes: string[] = [];
      opts.people.forEach((p, pi) => {
        if (free[pi][i + span] - free[pi][i] === span) {
          attend.push(p.id);
          if (avail[pi][i + span] - avail[pi][i] === span) yes.push(p.id);
        }
      });
      if (required.size > 0 && ![...required].every((id) => attend.includes(id))) {
        sawRequiredMiss = true;
        close();
        continue;
      }
      const signature = attend.join(',') + '|' + yes.join(',');
      if (run && signature === runSignature) {
        (run as Candidate).last = i;
        continue;
      }
      close();
      const missing: string[] = [];
      const partly: { id: string; slots: number }[] = [];
      opts.people.forEach((p, pi) => {
        if (attend.includes(p.id)) return;
        missing.push(p.id);
        const covered = free[pi][i + span] - free[pi][i];
        if (covered * 2 >= span) partly.push({ id: p.id, slots: covered });
      });
      const roles: Record<string, number> = {};
      for (const role of opts.roles ?? []) roles[role] = 0;
      for (const p of opts.people) {
        if (!attend.includes(p.id)) continue;
        for (const role of p.roles) if (role in roles) roles[role]++;
      }
      const seating = opts.raid
        ? seat(
            opts.people.filter((p) => attend.includes(p.id)),
            new Set(yes),
            opts.raid.size,
            opts.raid.makeup,
          )
        : undefined;
      run = { col, first: i, last: i, span, attend, yes, partly, missing, roles, seating };
      runSignature = signature;
    }
    close();
  });

  all.sort(better);

  const slices = (c: Candidate): [number, number, number][] => {
    const n = grid.columns[c.col].slots.length;
    const end = c.last + c.span;
    const out: [number, number, number][] = [[c.col, c.first, Math.min(end, n)]];
    if (end > n && nextCols[c.col] >= 0) out.push([nextCols[c.col], 0, end - n]);
    return out;
  };
  const overlaps = (a: Candidate, b: Candidate) =>
    slices(a).some(([ac, as, ae]) => slices(b).some(([bc, bs, be]) => ac === bc && as < be && bs < ae));

  // The best window of each night first, so the list offers different nights; then more windows,
  // apart from those already chosen, if there are fewer nights than places.
  const picked: Candidate[] = [];
  const seenColumns = new Set<number>();
  for (const c of all) {
    if (picked.length >= limit) break;
    if (seenColumns.has(c.col)) continue;
    seenColumns.add(c.col);
    picked.push(c);
  }
  for (const c of all) {
    if (picked.length >= limit) break;
    if (picked.includes(c)) continue;
    const clashes = picked.some((p) => overlaps(p, c));
    if (!clashes) picked.push(c);
  }
  picked.sort(better);

  return {
    candidates: picked,
    span,
    clamped: span < wanted,
    requiredUnmet: required.size > 0 && all.length === 0 && sawRequiredMiss,
  };
}

export interface WindowAttendance {
  /** False if any part of the chosen window falls outside the availability chart's days or hours. */
  inGrid: boolean;
  yes: Person[];
  maybe: Person[];
  attend: Person[];
  roles: Record<string, number>;
  yesRoles: Record<string, number>;
}

/** Evaluates how many of `people` are free across `[startInstant, startInstant + minutes)` against `grid`. */
export function attendanceForWindow(
  poll: Pick<PollSettings, 'mode' | 'tz' | 'slot' | 'roles'>,
  grid: Grid,
  people: Person[],
  startInstant: number,
  minutes: number,
): WindowAttendance {
  const count = Math.max(1, Math.ceil(minutes / poll.slot));
  const keys: string[] = [];
  for (let k = 0; k < count; k++) {
    const lt = localTime(startInstant + k * poll.slot * MINUTE, poll.tz);
    const day = poll.mode === 'weekly' ? `w${weekdayOf(lt)}` : dateKey(lt);
    const m = lt.minutes - (lt.minutes % poll.slot);
    keys.push(`${day}/${m}`);
  }
  const inGrid = keys.every((k) => grid.byKey.has(k));
  const roles: Record<string, number> = {};
  const yesRoles: Record<string, number> = {};
  for (const r of poll.roles) {
    roles[r] = 0;
    yesRoles[r] = 0;
  }
  if (!inGrid) return { inGrid: false, yes: [], maybe: [], attend: [], roles, yesRoles };
  const yes: Person[] = [];
  const maybe: Person[] = [];
  for (const p of people) {
    let allYes = true;
    let allFree = true;
    for (const k of keys) {
      const m = p.marks[k];
      if (!m) {
        allFree = false;
        allYes = false;
        break;
      }
      if (m !== 2) allYes = false;
    }
    if (!allFree) continue;
    if (allYes) {
      yes.push(p);
      for (const r of p.roles) if (r in yesRoles) yesRoles[r]++;
    } else {
      maybe.push(p);
    }
    for (const r of p.roles) if (r in roles) roles[r]++;
  }
  return { inGrid: true, yes, maybe, attend: [...yes, ...maybe], roles, yesRoles };
}
