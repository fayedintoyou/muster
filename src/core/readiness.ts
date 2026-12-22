import type { Person } from './types';
import type { RaidNight } from './raid';
import type { Seating } from './seating';
import { type EventSignups, type Roster, type Signup, type SignupStatus, playing } from './signup';

// Is a night ready, and who could fill it. Everything here reads what muster already holds (sign-ups, the
// roster, the poll's usual hours); nothing sends or asks. Usual hours are a hint for an officer, never a
// yes: only a sign-up counts toward a seat.

export interface Readiness {
  seated: number;
  /** Seats the raid holds; 0 for a raid of no set size. */
  size: number;
  /** Seats still empty, by role, only the short ones. */
  short: Record<string, number>;
}

export function readiness(seating: Seating): Readiness {
  const short: Record<string, number> = {};
  for (const [role, want] of Object.entries(seating.want)) {
    const gap = want - (seating.filled[role] ?? 0);
    if (gap > 0) short[role] = gap;
  }
  return { seated: seating.seated.length, size: Object.keys(seating.want).length ? seating.size : 0, short };
}

/** Why someone is listed as a possible fill, best bet first. */
export const FILL_REASONS = ['standby', 'maybe', 'usually free', 'free if needed', 'not usually free'] as const;
export type FillReason = (typeof FILL_REASONS)[number];

export interface Fill {
  id: string;
  reason: FillReason;
  /** Who they'd play: their main, or an alt (by id) that plays the role. */
  as?: string;
  name: string;
  cls: string;
  specs: string[];
  /** Their note for the night, in their words. */
  note?: string;
  /** Signed up already, so seating them is an officer's call, not a question to them. */
  seatable: boolean;
}

const USUALLY: Record<string, FillReason> = { free: 'usually free', 'if needed': 'free if needed', busy: 'not usually free' };

/**
 * The people who could take an empty `role` seat on one night, ranked: standby who play it, then maybes,
 * then those who haven't answered by what their usual hours say. Never listed: anyone seated, out, or away
 * on a dated absence; on a team-only raid, `roster` already leaves out everyone who isn't on the team.
 */
export function candidates(r: Roster, people: Person[], event: EventSignups | undefined, role: string, pollRoles: string[]): Fill[] {
  const byId = new Map(people.map((p) => [p.id, p]));
  const out: Fill[] = [];
  const signed = (id: string, reason: FillReason, seatable: boolean) => {
    const p = byId.get(id);
    if (!p) return;
    const s = event?.people[id];
    const now = playing(p, s, pollRoles, r.leads?.[id]);
    if (!now.roles.includes(role)) return;
    out.push({ id, reason, as: now.alt?.id, name: now.name, cls: now.cls, specs: now.specs, note: s?.note, seatable });
  };
  for (const id of r.standby) signed(id, 'standby', true);
  for (const id of r.tentative) signed(id, 'maybe', false);
  for (const reason of ['free', 'if needed', 'busy'] as const) {
    for (const { id, usually } of r.unanswered) {
      if (usually !== reason) continue;
      const p = byId.get(id);
      if (!p) continue;
      // Their main if it plays the role, else the first alt that does: alts share their main's hours.
      const alt = p.roles.includes(role) ? undefined : p.alts.find((a) => a.roles.includes(role));
      if (!alt && !p.roles.includes(role)) continue;
      const c = playing(p, alt && { as: alt.id }, pollRoles, r.leads?.[id]);
      out.push({ id, reason: USUALLY[reason], as: alt?.id, name: c.name, cls: c.cls, specs: c.specs, seatable: false });
    }
  }
  return out;
}

/** Where someone stands for a night: seated in a role, waiting on standby, or neither. */
export type Place = { kind: 'seated'; role: string } | { kind: 'standby' } | { kind: 'none' };

export function placeOf(r: Roster, id: string): Place {
  const seat = r.seating.seated.find((s) => s.id === id);
  if (seat) return { kind: 'seated', role: seat.role };
  if (r.standby.includes(id)) return { kind: 'standby' };
  return { kind: 'none' };
}

/**
 * Your answer and your seat, said apart, so "in, on standby" never reads as "in, seated": "in · seated as
 * healer", "30 min late · standby", "maybe", "out", "away", "not answered".
 */
export function standing(signup: Pick<Signup, 'status' | 'late'> | undefined, place: Place, away = false): { answer: string; seat: string } {
  const answer = answerWord(signup?.status, signup?.late, away);
  if (!signup || signup.status === 'out' || signup.status === 'tentative') return { answer, seat: '' };
  if (place.kind === 'seated') return { answer, seat: place.role ? `seated as ${place.role}` : 'seated' };
  if (place.kind === 'standby') return { answer, seat: 'standby' };
  return { answer, seat: '' };
}

function answerWord(status: SignupStatus | undefined, late: number | undefined, away: boolean): string {
  if (status === 'in') return 'in';
  if (status === 'late') return late ? `${late} min late` : 'late';
  if (status === 'tentative') return 'maybe';
  if (status === 'out') return 'out';
  return away ? 'away' : 'not answered';
}

/** One raid's night as the overview lists it. */
export interface AgendaNight {
  owner: string;
  night: RaidNight;
  /** False when the viewer can't sign up for it (a team-only raid they aren't on). */
  eligible: boolean;
  /** The viewer's answer, if they've given one. */
  status?: SignupStatus;
}

/**
 * The viewer's next raid: the soonest night they can sign up for that isn't called off and that they haven't
 * said they'll miss. Null when there's none, or no viewer.
 */
export function nextFor<T extends AgendaNight>(nights: readonly T[], now: number): T | null {
  return (
    [...nights]
      .filter((n) => n.night.end > now && n.eligible && !n.night.off && n.status !== 'out')
      .sort((a, b) => a.night.start - b.night.start)[0] ?? null
  );
}

/**
 * The coming nights across every raid, soonest first, for the next `days` days (and always at least the
 * soonest few), leaving out the one shown above them.
 */
export function agenda<T extends AgendaNight>(
  nights: readonly T[],
  now: number,
  { days = 14, least = 3, most = 8, skip }: { days?: number; least?: number; most?: number; skip?: T | null } = {},
): T[] {
  const until = now + days * 24 * 60 * 60 * 1000;
  const coming = [...nights]
    .filter((n) => n.night.end > now && !(skip && n.owner === skip.owner && n.night.night === skip.night.night))
    .sort((a, b) => a.night.start - b.night.start);
  return coming.filter((n, i) => i < least || n.night.start <= until).slice(0, most);
}
