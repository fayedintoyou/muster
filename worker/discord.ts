import { rpc } from './rpc';
import * as Effect from 'effect/Effect';
import { ID_PATTERN, randomToken, sha256, signed, unsigned } from './crypto';
import { auth, error, json } from './http';

// Signing in with Discord: OAuth2 with only the `identify` scope, so muster learns someone's Discord id
// and name and nothing else. Signing in anywhere on muster sets a signed HttpOnly session cookie across
// the whole site, so any hub you visit automatically recognizes your Discord account and links or signs
// you in without another OAuth round-trip.

const COOKIE = 'muster_discord';
const SESSION_COOKIE = 'muster_session';
const STATE_MS = 10 * 60_000;
/** How long someone signed in with Discord, but not yet in a poll, has to save their answers via a ticket. */
const TICKET_MS = 60 * 60_000;
/** App-wide Discord session duration (90 days). */
const SESSION_MS = 90 * 24 * 60 * 60_000;

export interface DiscordUser {
  id: string;
  name: string;
}

interface Session extends DiscordUser {
  exp: number;
}

interface Ticket {
  poll: string;
  id: string;
  name: string;
  exp: number;
}

function cookieValue(request: Request, name: string): string | undefined {
  return request.headers.get('cookie')?.match(new RegExp(`(?:^|;\\s*)${name}=([^;\\s]+)`))?.[1];
}

function origin(env: Env, url: URL): string {
  return env.SITE_ORIGIN ?? url.origin;
}

function redirectUri(env: Env, url: URL): string {
  return `${origin(env, url)}/auth/discord/callback`;
}

function safeReturnPath(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.startsWith('//')) return '/';
  return raw;
}

export const discordSession = Effect.fnUntraced(function* (request: Request, env: Env): Effect.fn.Return<DiscordUser | null> {
  const secret = env.DISCORD_CLIENT_SECRET;
  if (!secret) return null;
  const raw = cookieValue(request, SESSION_COOKIE);
  if (!raw) return null;
  const session = yield* Effect.promise(() => unsigned<Session>(raw, secret));
  if (!session || session.exp < Date.now() || !/^\d{5,25}$/.test(session.id)) return null;
  return { id: session.id, name: session.name };
});

export const discordSessionCookie = Effect.fnUntraced(function* (env: Env, url: URL, user: DiscordUser): Effect.fn.Return<string> {
  const value = yield* Effect.promise(() => signed({ id: user.id, name: user.name, exp: Date.now() + SESSION_MS } satisfies Session, env.DISCORD_CLIENT_SECRET!));
  const secure = origin(env, url).startsWith('https:') ? '; Secure' : '';
  return `${SESSION_COOKIE}=${value}; Path=/; Max-Age=${Math.floor(SESSION_MS / 1000)}; HttpOnly; SameSite=Lax${secure}`;
});

export function clearDiscordSessionCookie(env: Env, url: URL): string {
  const secure = origin(env, url).startsWith('https:') ? '; Secure' : '';
  return `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`;
}

/** Who a ticket from signing in with Discord says this is, if it's this poll's and still good. */
export const discordTicket = Effect.fnUntraced(function* (env: Env, value: string, pollId: string): Effect.fn.Return<DiscordUser | null> {
  const secret = env.DISCORD_CLIENT_SECRET;
  if (!secret) return null;
  const ticket = yield* Effect.promise(() => unsigned<Ticket>(value, secret));
  if (!ticket || ticket.poll !== pollId || ticket.exp < Date.now()) return null;
  return { id: ticket.id, name: ticket.name };
});

interface State {
  poll?: string;
  returnTo?: string;
  /** Set when linking: the person to link the account to. */
  person?: string;
  /** And the hash of that browser's token, which stays signed in when the others are signed out. */
  keep?: string;
  nonce: string;
  exp: number;
}

const oauthStartResponse = Effect.fnUntraced(function* (env: Env, url: URL, statePayload: Omit<State, 'nonce' | 'exp'>): Effect.fn.Return<Response> {
  const nonce = randomToken();
  const state = yield* Effect.promise(() => signed(
    { ...statePayload, nonce, exp: Date.now() + STATE_MS } satisfies State,
    env.DISCORD_CLIENT_SECRET!,
  ));
  const authorize = new URL('/oauth2/authorize', env.DISCORD_ORIGIN);
  authorize.search = new URLSearchParams({
    client_id: env.DISCORD_CLIENT_ID,
    response_type: 'code',
    redirect_uri: redirectUri(env, url),
    scope: 'identify',
    state,
    // Someone who has already allowed muster goes straight back, without the consent screen again.
    prompt: 'none',
  }).toString();
  const secure = origin(env, url).startsWith('https:') ? '; Secure' : '';
  return json({ url: authorize.toString() }, 200, {
    'set-cookie': `${COOKIE}=${nonce}; Path=/auth/discord; Max-Age=${STATE_MS / 1000}; HttpOnly; SameSite=Lax${secure}`,
  });
});

/** POST /api/auth/discord with { returnTo? }: app-wide Discord sign-in from any page. */
export const discordAuthStart = Effect.fnUntraced(function* (request: Request, env: Env, url: URL, body: Record<string, unknown>): Effect.fn.Return<Response> {
  if (!env.DISCORD_CLIENT_SECRET) return error(503, 'Discord sign-in isn’t set up here.');
  const returnTo = safeReturnPath(body.returnTo);
  const pollMatch = /^\/e\/([23456789abcdefghjkmnpqrstuvwxyz]{8})(?:$|[/?#])/.exec(returnTo);
  const pollId = pollMatch?.[1];
  if (pollId && !(yield* rpc(() => env.POLLS.getByName(pollId).headcount(null, null)))) {
    return yield* oauthStartResponse(env, url, { returnTo: '/' });
  }
  const person = pollId && typeof body.person === 'string' && ID_PATTERN.test(body.person) ? body.person : undefined;
  const token = auth(request).token;
  const owns = pollId && person ? yield* rpc(() => env.POLLS.getByName(pollId).owns(person, token)) : false;
  const keep = owns && token ? yield* Effect.promise(() => sha256(token)) : undefined;
  return yield* oauthStartResponse(env, url, { poll: pollId, returnTo, person: owns ? person : undefined, keep });
});

/** POST /api/polls/:id/discord with { person? }: where to send the browser, and the cookie for its return. */
export const discordStart = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  url: URL,
  pollId: string,
  body: Record<string, unknown>,
): Effect.fn.Return<Response> {
  if (!env.DISCORD_CLIENT_SECRET) return error(503, 'Discord sign-in isn’t set up here.');
  const poll = env.POLLS.getByName(pollId);
  const person = typeof body.person === 'string' ? body.person : undefined;
  if (person !== undefined) {
    if (!ID_PATTERN.test(person) || !(yield* rpc(() => poll.owns(person, auth(request).token)))) {
      return error(403, 'Sign in as this person to link their Discord account.');
    }
  } else if (!(yield* rpc(() => poll.headcount(null, null)))) {
    return error(404, 'This hub doesn’t exist.');
  }
  const token = auth(request).token;
  const keep = person && token ? yield* Effect.promise(() => sha256(token)) : undefined;
  return yield* oauthStartResponse(env, url, { poll: pollId, returnTo: `/e/${pollId}`, person, keep });
});

/** POST /api/polls/:id/discord/sync: apply the app-wide Discord session to this poll (sign in, auto-link, or issue a join ticket). */
export const discordSync = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  pollId: string,
  body: Record<string, unknown>,
): Effect.fn.Return<Response> {
  const ready = Boolean(env.DISCORD_CLIENT_SECRET);
  if (!ready) return json({ ready: false, user: null, outcome: 'signedout' });
  const user = yield* discordSession(request, env);
  if (!user) return json({ ready: true, user: null, outcome: 'signedout' });

  const poll = env.POLLS.getByName(pollId);
  const person = typeof body.person === 'string' && ID_PATTERN.test(body.person) ? body.person : undefined;
  if (body.alreadyLinked === true && person) {
    return json({ ready: true, user, outcome: 'linked', person });
  }

  const signedIn = yield* rpc(() => poll.discordSignIn(user.id));
  if (signedIn.ok) {
    return json({ ready: true, user, outcome: 'signedin', person: signedIn.personId, token: signedIn.token });
  }

  if (person && body.autoLink !== false) {
    const token = auth(request).token;
    if (yield* rpc(() => poll.owns(person, token))) {
      const keep = token ? yield* Effect.promise(() => sha256(token)) : undefined;
      const linked = yield* rpc(() => poll.linkDiscord(person, user, keep));
      return json({ ready: true, user, outcome: linked.ok ? 'linked' : 'taken', person });
    }
  }

  const ticket = yield* Effect.promise(() => signed(
    { poll: pollId, id: user.id, name: user.name, exp: Date.now() + TICKET_MS } satisfies Ticket,
    env.DISCORD_CLIENT_SECRET!,
  ));
  return json({ ready: true, user, outcome: 'none', as: user.name, ticket });
});

/** Back to the page, with the outcome in the hash, where the page reads it and then clears it. */
function back(
  env: Env,
  url: URL,
  returnPath: string,
  outcome: Record<string, string>,
  sessionCookie?: string,
): Response {
  const target = new URL(safeReturnPath(returnPath), origin(env, url));
  if (Object.keys(outcome).length > 0) target.hash = new URLSearchParams(outcome).toString();
  const headers = new Headers({
    location: target.toString(),
    'cache-control': 'no-store',
  });
  headers.append('set-cookie', `${COOKIE}=; Path=/auth/discord; Max-Age=0; HttpOnly; SameSite=Lax`);
  if (sessionCookie) headers.append('set-cookie', sessionCookie);
  return new Response(null, { status: 302, headers });
}

/** Who Discord says this is, from the code it sent back. */
const discordUser = Effect.fnUntraced(function* (env: Env, url: URL, code: string): Effect.fn.Return<DiscordUser | null> {
  const api = new URL('/api/v10/', env.DISCORD_ORIGIN);
  const tokenResponse = yield* Effect.promise(() => fetch(new URL('oauth2/token', api), {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      authorization: `Basic ${btoa(`${env.DISCORD_CLIENT_ID}:${env.DISCORD_CLIENT_SECRET}`)}`,
    },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri(env, url) }),
  }));
  if (!tokenResponse.ok) return null;
  const { access_token: accessToken } = (yield* Effect.promise(() => tokenResponse.json())) as { access_token?: string };
  if (!accessToken) return null;
  const me = yield* Effect.promise(() => fetch(new URL('users/@me', api), { headers: { authorization: `Bearer ${accessToken}` } }));
  if (!me.ok) return null;
  const user = (yield* Effect.promise(() => me.json())) as { id?: string; username?: string; global_name?: string | null };
  if (!user.id || !/^\d{5,25}$/.test(user.id)) return null;
  return { id: user.id, name: (user.global_name || user.username || 'Discord').slice(0, 40) };
});

/** GET /auth/discord/callback?code&state, where Discord sends the browser back. */
export const discordCallback = Effect.fnUntraced(function* (request: Request, env: Env, url: URL): Effect.fn.Return<Response> {
  const secret = env.DISCORD_CLIENT_SECRET;
  if (!secret) return back(env, url, '/', { discord: 'error' });
  const state = yield* Effect.promise(() => unsigned<State>(url.searchParams.get('state') ?? '', secret));
  const pollId = state?.poll && ID_PATTERN.test(state.poll) ? state.poll : null;
  const returnPath = state?.returnTo ? safeReturnPath(state.returnTo) : pollId ? `/e/${pollId}` : '/';
  const nonce = cookieValue(request, COOKIE);
  if (!state || state.exp < Date.now() || !nonce || nonce !== state.nonce) {
    return back(env, url, returnPath, { discord: 'error' });
  }
  // They said no, or closed the consent screen.
  const code = url.searchParams.get('code');
  if (!code) return back(env, url, returnPath, { discord: 'cancelled' });
  const user = yield* discordUser(env, url, code);
  if (!user) return back(env, url, returnPath, { discord: 'error' });

  const sessionCookie = yield* discordSessionCookie(env, url, user);
  if (!pollId) {
    return back(env, url, returnPath, { discord: 'app', as: user.name }, sessionCookie);
  }

  const poll = env.POLLS.getByName(pollId);
  const { person } = state;
  if (person) {
    const linked = yield* rpc(() => poll.linkDiscord(person, user, state.keep));
    return back(env, url, returnPath, linked.ok ? { discord: 'linked', as: user.name } : { discord: 'taken' }, sessionCookie);
  }
  const signedIn = yield* rpc(() => poll.discordSignIn(user.id));
  if (signedIn.ok) {
    return back(
      env,
      url,
      returnPath,
      { discord: 'signedin', person: signedIn.personId, token: signedIn.token },
      sessionCookie,
    );
  }
  // Not in this poll yet, as far as Discord goes: a ticket lets them answer, or claim their name, linked.
  const ticket = yield* Effect.promise(() => signed(
    { poll: pollId, id: user.id, name: user.name, exp: Date.now() + TICKET_MS } satisfies Ticket,
    secret,
  ));
  return back(env, url, returnPath, { discord: 'none', as: user.name, ticket }, sessionCookie);
});
