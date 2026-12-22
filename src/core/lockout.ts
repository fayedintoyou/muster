import { DAY_MINUTES, MINUTE } from './time';

// Raid lockouts: the week a raid's save lasts. Forever's raids all reset together, once a week, at a moment
// that depends on the region: Tuesday 15:00 UTC in the Americas and Oceania, Wednesday 04:00 UTC in Europe. The realm's time zone
// says the region. A raid belongs to the lockout its start falls in, so one after midnight is in the right one.

const WEEK = 7 * DAY_MINUTES * MINUTE;
/** A Tuesday 15:00 UTC, and a Wednesday 04:00 UTC. */
const AMERICAS = Date.UTC(2026, 11, 8, 15);
const EUROPE = Date.UTC(2026, 11, 9, 4);

/** When the lockout holding `instant` began. */
export function lockoutStart(instant: number, realm: string): number {
  const anchor = realm.startsWith('Europe/') ? EUROPE : AMERICAS;
  return anchor + Math.floor((instant - anchor) / WEEK) * WEEK;
}

/** Which lockout `instant` is in, counting from the one holding `now`: 0 is this one, 1 the next. */
export function lockoutOf(instant: number, now: number, realm: string): number {
  return Math.round((lockoutStart(instant, realm) - lockoutStart(now, realm)) / WEEK);
}

export const LOCKOUT = WEEK;
