import * as Result from 'effect/Result';
import type { Alt, Marks, Mode, PollSettings, SlotSize } from './types';
import { rolesFor, savedSpecsFor, specsFor } from './classes';
import { WEEK_ORDER, slotKeys } from './slots';
import { addDays, compareDates, dateKey, isValidTimeZone, parseDate, today, windowLength } from './time';

// One set of rules for the Worker (which enforces them) and the page (which explains them early).

export const LIMITS = {
  title: 80,
  notes: 600,
  dates: 31,
  slots: 1000,
  roles: 6,
  classes: 12,
  role: 16,
  name: 32,
  spec: 40,
  specs: 2,
  note: 200,
  password: 64,
  people: 150,
  minLength: 15,
  maxLength: 720,
  size: 40,
} as const;

export const SLOT_SIZES: SlotSize[] = [15, 30, 60];

export type Validation<T> = Result.Result<T, string>;

const ok = Result.succeed;
const fail = Result.fail;

/** Cut to `max`, dropping the half an emoji leaves when the limit falls in the middle of it. */
const cutTo = (text: string, max: number) => text.slice(0, max).replace(/[\ud800-\udbff]$/, '');

export function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return cutTo(value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim(), max);
}

/** Single-line text with runs of whitespace collapsed. */
export function cleanLine(value: unknown, max: number): string {
  return cutTo(cleanText(value, max * 2).replace(/\s+/g, ' '), max).trim();
}

export function nameKey(name: string): string {
  return name.normalize('NFKC').toLocaleLowerCase('en-US');
}

export function cleanRoles(value: unknown): Validation<string[]> {
  return cleanList(value, LIMITS.roles, 'roles');
}

export function cleanClasses(value: unknown): Validation<string[]> {
  return cleanList(value, LIMITS.classes, 'classes');
}

/** A short list of lowercase names, such as roles or classes, without repeats. */
function cleanList(value: unknown, max: number, what: string): Validation<string[]> {
  if (value === undefined || value === null) return ok([]);
  if (!Array.isArray(value)) return fail(`The ${what} must be a list.`);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    const role = cleanLine(raw, LIMITS.role).toLocaleLowerCase('en-US');
    if (!role) continue;
    if (seen.has(role)) continue;
    seen.add(role);
    out.push(role);
  }
  if (out.length > max) return fail(`At most ${max} ${what}.`);
  return ok(out);
}

/** Checks a whole poll definition. `now` bounds how far back or ahead dates may be. */
export function validateSettings(input: unknown, now = Date.now()): Validation<PollSettings> {
  return Result.gen(function* () {
    if (!input || typeof input !== 'object') return yield* Result.fail('Missing poll details.');
    const raw = input as Record<string, unknown>;

    const title = cleanLine(raw.title, LIMITS.title);
    if (!title) return yield* Result.fail('Give the poll a name.');
    const notes = cleanText(raw.notes, LIMITS.notes);

    const mode = raw.mode as Mode;
    if (mode !== 'weekly' && mode !== 'dates') return yield* Result.fail('Pick weekly or specific dates.');

    const tz = raw.tz;
    if (!isValidTimeZone(tz)) return yield* Result.fail('Unknown time zone.');

    const realm = raw.realm === undefined || raw.realm === '' ? '' : raw.realm;
    if (realm !== '' && !isValidTimeZone(realm)) return yield* Result.fail('Unknown server time zone.');

    const slot = Number(raw.slot) as SlotSize;
    if (!SLOT_SIZES.includes(slot)) return yield* Result.fail('Slots are 15, 30 or 60 minutes.');

    const start = Number(raw.start);
    const end = Number(raw.end);
    for (const t of [start, end]) {
      if (!Number.isInteger(t) || t < 0 || t >= 1440 || t % slot !== 0) {
        return yield* Result.fail(`Start and end times must fall on the ${slot}-minute grid.`);
      }
    }

    if (!Array.isArray(raw.days) || raw.days.length === 0) {
      return yield* Result.fail(mode === 'weekly' ? 'Pick at least one day of the week.' : 'Pick at least one date.');
    }
    let days: string[];
    if (mode === 'weekly') {
      const chosen = new Set(raw.days.filter((d): d is string => typeof d === 'string'));
      days = WEEK_ORDER.filter((d) => chosen.has(d));
      if (days.length !== chosen.size || days.length === 0) return yield* Result.fail('Unknown day of the week.');
    } else {
      const parsed = [];
      const seen = new Set<string>();
      for (const d of raw.days) {
        const date = typeof d === 'string' ? parseDate(d) : null;
        if (!date) return yield* Result.fail('Unknown date.');
        const key = dateKey(date);
        if (seen.has(key)) continue;
        seen.add(key);
        parsed.push(date);
      }
      if (parsed.length > LIMITS.dates) return yield* Result.fail(`At most ${LIMITS.dates} dates.`);
      const t = today(tz, now);
      const earliest = addDays(t, -400);
      const latest = addDays(t, 800);
      if (parsed.some((d) => compareDates(d, earliest) < 0 || compareDates(d, latest) > 0)) {
        return yield* Result.fail('Dates must be within about two years of today.');
      }
      parsed.sort(compareDates);
      days = parsed.map(dateKey);
    }

    if (windowLength(start, end) < slot) return yield* Result.fail('The time window is shorter than one slot.');
    if (slotKeys({ days, start, end, slot }).length > LIMITS.slots) {
      return yield* Result.fail('That is a lot of slots: pick fewer days, a shorter window or bigger slots.');
    }

    const roles = yield* cleanRoles(raw.roles);
    const classes = yield* cleanClasses(raw.classes);

    let length = Number(raw.length);
    if (!Number.isFinite(length)) length = 180;
    length = Math.round(length / 15) * 15;
    if (length < LIMITS.minLength || length > LIMITS.maxLength) {
      return yield* Result.fail('Raid length must be between 15 minutes and 12 hours.');
    }

    const raid = yield* validateRaidSize(raw.size, raw.makeup);
    const { size, makeup } = raid;

    const discordOnly = raw.discordOnly === true;
    const closed = raw.closed === true;

    return {
      title,
      notes,
      mode,
      days,
      start,
      end,
      slot,
      tz,
      realm: realm as string,
      size,
      makeup,
      discordOnly,
      closed,
      roles,
      classes,
      length,
    };
  });
}

/** A raid's size (0: any) and, with a size, the tanks and healers it wants. */
export function validateRaidSize(rawSize: unknown, rawMakeup: unknown): Validation<{ size: number; makeup: Record<string, number> }> {
  const size = rawSize === undefined ? 0 : Number(rawSize);
  if (!Number.isInteger(size) || size < 0 || size === 1 || size > LIMITS.size) {
    return fail(`A raid holds between 2 and ${LIMITS.size} people.`);
  }
  const makeup: Record<string, number> = {};
  if (size > 0) {
    const given = (rawMakeup ?? {}) as Record<string, unknown>;
    for (const role of ['tank', 'healer']) {
      const n = given[role] === undefined ? 0 : Number(given[role]);
      if (!Number.isInteger(n) || n < 0) return fail('Tanks and healers are whole numbers.');
      makeup[role] = n;
    }
    if (makeup.tank + makeup.healer > size) return fail(`A raid of ${size} can’t have that many tanks and healers.`);
  }
  return ok({ size, makeup });
}

export function validateName(input: unknown): Validation<string> {
  const name = cleanLine(input, LIMITS.name);
  if (!name) return fail('Enter a name.');
  return ok(name);
}

export function validatePassword(input: unknown): Validation<string> {
  if (input === undefined || input === null || input === '') return ok('');
  if (typeof input !== 'string') return fail('Password must be text.');
  if (input.length > LIMITS.password) return fail(`Passwords are at most ${LIMITS.password} characters.`);
  return ok(input);
}

/** Keeps only marks for slots the poll has, with a known value. */
export function cleanMarks(input: unknown, validKeys: ReadonlySet<string>): Validation<Marks> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('Availability must be an object.');
  const out: Marks = {};
  let n = 0;
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (++n > LIMITS.slots * 2) return fail('Too many slots.');
    if (!validKeys.has(key)) continue;
    if (value === 1 || value === 2) out[key] = value;
  }
  return ok(out);
}

/** A person's class, spec or anything else they'd like next to their name. Optional. */
export function cleanSpec(input: unknown): string {
  return cleanLine(input, LIMITS.spec);
}

/** A person's note to the organizer. Optional; line breaks are kept. */
export function cleanNote(input: unknown): string {
  return cleanText(input, LIMITS.note);
}

const listOr = (xs: string[]) => xs.join(' or ');

/**
 * A class and its specs as someone answers them: a class from the poll's list, and one or two of that
 * class's specs (any short name, for a class muster has no specs for). Both are required. The specs keep
 * the order given: the first is their main, which decides the role they're counted under on a team.
 */
export function validateClass(cls: unknown, specs: unknown, pollClasses: string[], kept: string[] = []): Validation<{ cls: string; specs: string[] }> {
  const c = cleanPersonClass(cls, pollClasses);
  if (!c) return fail('Pick your class.');
  // A retired spec (a druid's old "feral") stays only where it's already saved; nobody picks it anew.
  const known = [...specsFor(c), ...savedSpecsFor(c).filter((s) => kept.includes(s))];
  const list = Array.isArray(specs) ? specs : [];
  const out: string[] = [];
  for (const raw of list) {
    const s = cleanLine(raw, LIMITS.spec).toLocaleLowerCase('en-US');
    if (!s || out.includes(s)) continue;
    if (known.length && !known.includes(s)) return fail(savedSpecsFor(c).includes(s) ? `Pick ${listOr(specsFor(c).filter((x) => x.startsWith(s)))} instead of ${s}.` : `${s} isn’t a ${c} spec.`);
    out.push(s);
  }
  if (out.length === 0) return fail('Pick your spec.');
  if (out.length > LIMITS.specs) return fail(`Pick at most ${LIMITS.specs} specs.`);
  return ok({ cls: c, specs: out });
}

/** The class a person picked, if it's one of the poll's; otherwise none. */
export function cleanPersonClass(input: unknown, pollClasses: string[]): string {
  const cls = cleanLine(input, LIMITS.role).toLocaleLowerCase('en-US');
  return pollClasses.includes(cls) ? cls : '';
}

/** Roles a person picked, kept to the poll's own. */
export function cleanPersonRoles(input: unknown, pollRoles: string[]): string[] {
  const r = cleanRoles(input);
  if (Result.isFailure(r)) return [];
  return r.success.filter((role) => pollRoles.includes(role));
}

export const ALT_LIMIT = 4;

/**
 * Someone's alts: a name, a class and a spec or two each. An alt that kept its id is the same alt (so
 * sign-ups on it still point at it); a new one comes back with an empty id for the Worker to fill.
 */
export function validateAlts(input: unknown, poll: Pick<PollSettings, 'classes' | 'roles'>, before: Alt[]): Validation<Alt[]> {
  if (!Array.isArray(input)) return fail('Missing the alts.');
  if (input.length > ALT_LIMIT) return fail(`Add at most ${ALT_LIMIT} alts.`);
  const out: Alt[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') return fail('Missing an alt’s details.');
    const r = raw as Record<string, unknown>;
    const name = validateName(r.name);
    if (Result.isFailure(name)) return fail('Give each alt a name.');
    if (out.some((a) => nameKey(a.name) === nameKey(name.success))) return fail(`${name.success} is there twice.`);
    const was = before.find((a) => a.id === r.id);
    const picked = validateClass(r.cls, r.specs, poll.classes, was?.specs);
    if (Result.isFailure(picked)) return fail(`${name.success}: ${picked.failure.charAt(0).toLowerCase()}${picked.failure.slice(1)}`);
    // An id sent twice keeps it once; the other is a new alt.
    const id = typeof r.id === 'string' && before.some((a) => a.id === r.id) && !out.some((a) => a.id === r.id) ? r.id : '';
    out.push({ id, name: name.success, ...picked.success, roles: rolesFor(picked.success.cls, picked.success.specs).filter((x) => poll.roles.includes(x)) });
  }
  return ok(out);
}
