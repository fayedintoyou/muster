import * as Effect from 'effect/Effect';
import type { Alt, Marks, Person, PollSettings, PollState } from '../core/types';
import type { Raid } from '../core/raid';
import type { Recruit, Team } from '../core/team';
import type { RosterChange } from '../core/roster';
import type { OneOff } from '../core/event';
import type { GuestAction, GuestRequests, Move, SignupStatus } from '../core/signup';
import type { Absence } from '../core/absence';
import type { GroupMove } from '../core/groups';
import type { Roster } from '../core/crafting/types';
import type { BotLink, BotSettings } from '../core/bot';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** `state` comes with a roster change that conflicts (409): the hub as it is now. */
    readonly extra: { exists?: boolean; hasPassword?: boolean; discord?: boolean; discordOnly?: boolean; closed?: boolean; state?: PollState } = {},
  ) {
    super(message);
  }
}

// Requests are lazy. A mounted reader owns the fiber and can interrupt both fetch and
// body consumption. Mutations run once to completion, including pagehide keepalive saves.
export function call<T>(path: string, init: RequestInit & { token?: string; admin?: string } = {}): Effect.Effect<T, ApiError> {
  return Effect.tryPromise({
    try: async (signal) => {
      const { token, admin, ...options } = init;
      const headers = new Headers(options.headers);
      if (options.body) headers.set('content-type', 'application/json');
      if (token) headers.set('authorization', `Bearer ${token}`);
      if (admin) headers.set('x-admin-token', admin);
      const response = await fetch(path, { ...options, headers, signal });
      if (response.status === 204) return undefined as T;
      const body = await response.json().catch(() => undefined);
      if (!response.ok) {
        const { error, ...extra } = body ?? {};
        throw new ApiError(error ?? `Something went wrong (${response.status}).`, response.status, extra);
      }
      if (body === undefined) throw new ApiError('Couldn’t read the response. Try again.', response.status);
      return body as T;
    },
    catch: (cause) => cause instanceof ApiError ? cause : new ApiError('Couldn’t reach muster. Check your connection and try again.', 0),
  });
}

function takeSentState(id: string): PollState | undefined {
  try {
    const el = document.getElementById('hub-state');
    el?.remove();
    const state = JSON.parse(el?.textContent ?? '') as PollState;
    return state.poll.id === id ? state : undefined;
  } catch {
    return undefined;
  }
}

/** A guild's crafting page, as the Worker sent it in the HTML for the address being shown: taken once, and
 *  only by the page that address opened (the tag carries no key; the document's own path is what it was
 *  made for). Anything else asks. */
const openedAt = typeof location === 'undefined' ? '' : location.pathname;
export function takeSentRoster(id: string, key: string): Roster | undefined {
  try {
    const el = document.getElementById('guild-state');
    el?.remove();
    if (openedAt !== `/craft/${id}/${key}`) return undefined;
    const roster = JSON.parse(el?.textContent ?? '') as Roster;
    return Array.isArray(roster.characters) ? roster : undefined;
  } catch {
    return undefined;
  }
}

export const api = {
  create(settings: PollSettings) {
    return call<{ id: string; admin: string }>('/api/polls', { method: 'POST', body: JSON.stringify(settings) });
  },
  /** Resolves to undefined when nothing changed since `since`. The page's first full read takes the state
   *  the Worker put in the HTML (once); every other read asks. */
  read(id: string, since?: number) {
    return Effect.suspend(() => {
      const sent = since === undefined ? takeSentState(id) : undefined;
      if (sent) return Effect.succeed<PollState | undefined>(sent);
      const query = since === undefined ? '' : `?since=${since}`;
      return call<PollState | undefined>(`/api/polls/${id}${query}`);
    });
  },
  update(id: string, admin: string, patch: Partial<PollSettings>) {
    return call<PollState>(`/api/polls/${id}`, { method: 'PATCH', admin, body: JSON.stringify(patch) });
  },
  lockRaid(id: string, admin: string, raid: Pick<Raid, 'start' | 'minutes' | 'skips'>) {
    return call<PollState>(`/api/polls/${id}/raid`, { method: 'PUT', admin, body: JSON.stringify(raid) });
  },
  unlockRaid(id: string, admin: string) {
    return call<PollState>(`/api/polls/${id}/raid`, { method: 'DELETE', admin });
  },
  /** Makes a team, or changes one: a change sends only what it changes, and the rest stays as stored. */
  saveTeam(id: string, admin: string, team: Partial<Pick<Team, 'name' | 'size' | 'makeup' | 'closed' | 'parent' | 'spots' | 'members'>> & { specChanges?: Record<string, string> } | { specOnly: true; specChanges: Record<string, string> }, teamId?: string) {
    return call<PollState>(teamId ? `/api/polls/${id}/teams/${teamId}` : `/api/polls/${id}/teams`, {
      // Not PUT: a Worker from before this page takes a PUT as the whole team, and would empty the rest.
      method: teamId ? 'PATCH' : 'POST',
      admin,
      body: JSON.stringify(team),
    });
  },
  /** Moves people around a team and its sub-groups. A 409 saves nothing and carries the hub as it is in `extra.state`. */
  changeRoster(id: string, admin: string, change: RosterChange) {
    return call<PollState>(`/api/polls/${id}/roster`, { method: 'PATCH', admin, body: JSON.stringify(change) });
  },
  /** An officer's recruiting declaration for a team; null takes it back. */
  saveRecruit(id: string, admin: string, teamId: string, recruit: Pick<Recruit, 'status' | 'roles' | 'note' | 'contact'> | null) {
    return call<PollState>(`/api/polls/${id}/teams/${teamId}/recruit`, {
      method: recruit ? 'PUT' : 'DELETE',
      admin,
      ...(recruit ? { body: JSON.stringify(recruit) } : {}),
    });
  },
  deleteTeam(id: string, admin: string, teamId: string) {
    return call<PollState>(`/api/polls/${id}/teams/${teamId}`, { method: 'DELETE', admin });
  },
  lockTeamRaid(id: string, admin: string, teamId: string, raid: Pick<Raid, 'start' | 'minutes' | 'skips'> | null) {
    return call<PollState>(`/api/polls/${id}/teams/${teamId}/raid`, {
      method: raid ? 'PUT' : 'DELETE',
      admin,
      ...(raid ? { body: JSON.stringify(raid) } : {}),
    });
  },
  saveEvent(id: string, admin: string, event: Omit<OneOff, 'id' | 'version'>, eventId?: string) {
    return call<PollState>(eventId ? `/api/polls/${id}/events/${eventId}` : `/api/polls/${id}/events`, {
      method: eventId ? 'PUT' : 'POST',
      admin,
      body: JSON.stringify(event),
    });
  },
  deleteEvent(id: string, admin: string, eventId: string) {
    return call<PollState>(`/api/polls/${id}/events/${eventId}`, { method: 'DELETE', admin });
  },
  destroy(id: string, admin: string) {
    return call<{ ok: true }>(`/api/polls/${id}`, { method: 'DELETE', admin });
  },
  join(
    id: string,
    input: {
      name: string;
      password?: string;
      roles?: string[];
      cls?: string;
      specs?: string[];
      spec?: string;
      note?: string;
      level60?: boolean;
      marks?: Marks;
      claim?: boolean;
      discordTicket?: string;
    },
  ) {
    return call<{ person: Person; token: string; state: PollState }>(`/api/polls/${id}/people`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  /** An organizer adds someone who hasn't answered, for them to claim later. */
  addPerson(
    id: string,
    admin: string,
    input: { name: string; roles?: string[]; cls?: string; specs?: string[]; note?: string; level60?: boolean },
  ) {
    return call<{ person: Person; state: PollState }>(`/api/polls/${id}/people`, {
      method: 'POST',
      admin,
      body: JSON.stringify({ ...input, add: true }),
    });
  },
  save(
    id: string,
    personId: string,
    auth: { token?: string; admin?: string },
    input: {
      marks?: Marks;
      roles?: string[];
      cls?: string;
      specs?: string[];
      spec?: string;
      note?: string;
      level60?: boolean;
      name?: string;
      password?: string;
      discord?: null;
      alts?: Pick<Alt, 'id' | 'name' | 'cls' | 'specs'>[];
    },
    keepalive = false,
  ) {
    return call<{ person: Person; version: number }>(`/api/polls/${id}/people/${personId}`, {
      method: 'PUT',
      ...auth,
      keepalive,
      body: JSON.stringify(input),
    });
  },
  /** One person's answer for one raid night; status null takes it back. */
  signUp(
    id: string,
    event: { owner: string; night: string },
    personId: string,
    auth: { token?: string; admin?: string },
    signup: { status: SignupStatus | null; late?: number; as?: string | null; specs?: string[] | null; note?: string | null },
  ) {
    return call<PollState>(`/api/polls/${id}/signups/${event.owner}/${event.night}/${personId}`, {
      method: 'PUT',
      ...auth,
      body: JSON.stringify(signup),
    });
  },
  setSignupSpec(id: string, admin: string, owner: string, night: string, personId: string, version: number, spec: string | null) {
    return call<PollState>(`/api/polls/${id}/specs/${owner}/${night}/${personId}`, {
      method: 'PUT', admin, body: JSON.stringify({ version, spec }),
    });
  },
  /** An organizer seats or benches someone for one night; null leaves it to the usual order. */
  move(id: string, admin: string, event: { owner: string; night: string }, personId: string, move: Move | null) {
    return call<PollState>(`/api/polls/${id}/moves/${event.owner}/${event.night}/${personId}`, {
      method: 'PUT',
      admin,
      body: JSON.stringify({ move }),
    });
  },
  /** Someone seated into a group, out of one, or swapped with someone else. */
  group(id: string, admin: string, event: { owner: string; night: string }, personId: string, move: GroupMove) {
    return call<PollState>(`/api/polls/${id}/groups/${event.owner}/${event.night}/${personId}`, {
      method: 'PUT',
      admin,
      body: JSON.stringify(move),
    });
  },
  /** The raid's template laid over one night, or with `clear`, the night's groups emptied. */
  groups(id: string, admin: string, event: { owner: string; night: string }, clear = false) {
    return call<PollState>(`/api/polls/${id}/groups/${event.owner}/${event.night}`, {
      method: clear ? 'DELETE' : 'PUT',
      admin,
      body: clear ? undefined : JSON.stringify({ template: true }),
    });
  },
  /** One night's groups saved as the raid's template. */
  saveLayout(id: string, admin: string, event: { owner: string; night: string }) {
    return call<PollState>(`/api/polls/${id}/layouts/${event.owner}`, {
      method: 'PUT',
      admin,
      body: JSON.stringify({ night: event.night }),
    });
  },
  /** App-wide Discord session status for this browser. */
  authMe() {
    return call<{ user: { id: string; name: string } | null; ready: boolean }>('/api/auth/me');
  },
  /** Start an app-wide Discord sign-in, returning to `returnTo` (default `/`). */
  authDiscord(returnTo?: string, link?: { person: string; token?: string }) {
    return call<{ url: string }>('/api/auth/discord', {
      method: 'POST',
      token: link?.token,
      body: JSON.stringify({ returnTo, person: link?.person }),
    });
  },
  /** Clear the app-wide Discord session cookie on this browser. */
  authLogout() {
    return call<{ ok: true }>('/api/auth/logout', { method: 'POST' });
  },
  /** Apply the browser's app-wide Discord session to a poll: sign in, auto-link, or issue a join ticket. */
  discordSync(id: string, opts?: { person?: string; token?: string; alreadyLinked?: boolean; autoLink?: boolean }) {
    return call<{
      ready: boolean;
      user: { id: string; name: string } | null;
      outcome: 'signedout' | 'signedin' | 'linked' | 'taken' | 'none';
      person?: string;
      token?: string;
      as?: string;
      ticket?: string;
    }>(`/api/polls/${id}/discord/sync`, {
      method: 'POST',
      token: opts?.token,
      body: JSON.stringify({
        person: opts?.person,
        alreadyLinked: opts?.alreadyLinked,
        autoLink: opts?.autoLink,
      }),
    });
  },
  /** Where to send the browser to sign in with Discord, or with a person and their token, to link it. */
  discord(id: string, link?: { person: string; token?: string }) {
    return call<{ url: string }>(`/api/polls/${id}/discord`, {
      method: 'POST',
      token: link?.token,
      body: JSON.stringify(link ? { person: link.person } : {}),
    });
  },
  /** An owner's or officer's organizer token, from their own sign-in; `maker` says it's an owner's. */
  organize(id: string, token: string) {
    return call<{ admin: string; maker: boolean }>(`/api/polls/${id}/organize`, { method: 'POST', token });
  },
  /** The private link's holder, signed in with Discord, becomes an owner. */
  own(id: string, admin: string, token: string) {
    return call<PollState>(`/api/polls/${id}/owner`, { method: 'PUT', admin, token });
  },
  /** The maker makes someone an officer, or stands them down. */
  officer(id: string, personId: string, admin: string, officer: boolean) {
    return call<PollState>(`/api/polls/${id}/officers/${personId}`, { method: officer ? 'PUT' : 'DELETE', admin });
  },
  /** Takes off someone's password and Discord link, for an organizer helping them back in. */
  unlock(id: string, personId: string, admin: string) {
    return call<PollState>(`/api/polls/${id}/people/${personId}/unlock`, { method: 'POST', admin });
  },
  guestRequests(id: string, auth: { token?: string; admin?: string }) {
    return call<GuestRequests>(`/api/polls/${id}/requests`, auth);
  },
  changeGuest(id: string, auth: { token?: string; admin?: string }, key: string, person: string, action: GuestAction, requestId?: string) {
    return call<PollState>(`/api/polls/${id}/requests/${key}/${person}`, {
      ...auth, method: 'PUT', body: JSON.stringify({ action, requestId }),
    });
  },
  /** The dated absences this browser may see: everyone's for an organizer, or just your own. */
  absences(id: string, auth: { token?: string; admin?: string }) {
    return call<{ absences: Record<string, Absence[]> }>(`/api/polls/${id}/absences`, auth);
  },
  /** Someone's whole list of dated absences, replaced. */
  setAbsences(id: string, personId: string, auth: { token?: string; admin?: string }, absences: Absence[]) {
    return call<{ absences: Absence[]; version: number }>(`/api/polls/${id}/people/${personId}/absences`, {
      method: 'PUT',
      ...auth,
      body: JSON.stringify({ absences }),
    });
  },
  /** Where the bot posts, the guild's choices, the server's roles & channels, and how to add the bot. */
  bot(id: string, admin: string) {
    return call<{
      link: BotLink | null;
      problem: string | null;
      roles: { id: string; name: string }[];
      channels: { id: string; name: string }[];
      ready: boolean;
      invite: string;
    }>(`/api/polls/${id}/bot`, { admin });
  },
  /** A connect code; the page asks for no layout, so a first connection is the schedule. */
  botCode(id: string, admin: string, layout?: 'board' | 'cards') {
    return call<{ code: string }>(`/api/polls/${id}/bot/code`, { method: 'POST', admin, ...(layout ? { body: JSON.stringify({ layout }) } : {}) });
  },
  botSettings(id: string, admin: string, settings: Partial<BotSettings>) {
    return call<{ link: BotLink }>(`/api/polls/${id}/bot`, { method: 'PUT', admin, body: JSON.stringify(settings) });
  },
  /** Posts the next raid nights now, with a message of the officer's own after them when `words` is given. */
  botPostNow(id: string, admin: string, words?: { words: string; channel: string; ping: string }) {
    return call<{ ok: true; note?: string }>(`/api/polls/${id}/bot/post`, { method: 'POST', admin, ...(words ? { body: JSON.stringify(words) } : {}) });
  },
  /** Queues raid nights, a message and one role to post in a channel; the alarm sends it. */
  botAnnounce(id: string, admin: string, input: { words: string; nights: { owner: string; night: string }[]; channel: string; ping: string }) {
    return call<{ ok: true }>(`/api/polls/${id}/bot/announce`, { method: 'POST', admin, body: JSON.stringify(input) });
  },
  botDisconnect(id: string, admin: string) {
    return call<{ ok: true }>(`/api/polls/${id}/bot`, { method: 'DELETE', admin });
  },
  remove(id: string, personId: string, auth: { token?: string; admin?: string }) {
    return call<{ version: number }>(`/api/polls/${id}/people/${personId}`, { method: 'DELETE', ...auth });
  },
};
