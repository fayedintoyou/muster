import { rpc } from './rpc';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import { PollObject } from './poll-object';
import { ID_PATTERN, TEAM_ID, randomId, randomToken, sha256 } from './crypto';
import {
  clearDiscordSessionCookie,
  discordAuthStart,
  discordCallback,
  discordSession,
  discordStart,
  discordSync,
  discordTicket,
} from './discord';
import { auth, error, escapeAttr, fromFailure, json, jsonForScript } from './http';
import { validateSettings } from '../src/core/validate';
import { POLL_RAID } from '../src/core/signup';
import { describePoll } from './describe';
import { currentEvents } from '../src/core/event';
import { botApi, interactions } from './bot';
import { craftApi, craftPage } from './crafting/routes';
import { logsApi, logsPage } from './logs/routes';

export { PollObject };
export { GuildObject } from './guild-object';
export { CraftingObject } from './crafting/object';
export { LogsObject } from './logs/object';

const MAX_BODY = 64 * 1024;

const readJson = Effect.fnUntraced(function* (request: Request): Effect.fn.Return<Record<string, unknown>, Response> {
  const tooLarge = () => error(413, 'That request is too large.');
  if (Number(request.headers.get('content-length')) > MAX_BODY) return yield* Effect.fail(tooLarge());
  const text = yield* Effect.promise(() => request.text());
  if (text.length > MAX_BODY) return yield* Effect.fail(tooLarge());
  const body = yield* Effect.try({ try: () => JSON.parse(text || '{}') as unknown, catch: () => error(400, 'Expected JSON.') });
  if (!body || typeof body !== 'object' || Array.isArray(body)) return yield* Effect.fail(error(400, 'Expected a JSON object.'));
  return body as Record<string, unknown>;
});

const api = Effect.fnUntraced(function* (request: Request, env: Env, url: URL): Effect.fn.Return<Response, Response> {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', 'polls' | 'auth', ...]
  const method = request.method;

  if (parts[1] === 'auth') {
    if (parts.length === 3 && parts[2] === 'me') {
      if (method !== 'GET') return error(405, 'Method not allowed.');
      return json({ user: yield* discordSession(request, env), ready: Boolean(env.DISCORD_CLIENT_SECRET) });
    }
    if (parts.length === 3 && parts[2] === 'discord') {
      if (method !== 'POST') return error(405, 'Method not allowed.');
      const body = yield* readJson(request);
      return yield* discordAuthStart(request, env, url, body);
    }
    if (parts.length === 3 && parts[2] === 'logout') {
      if (method !== 'POST') return error(405, 'Method not allowed.');
      return json({ ok: true }, 200, { 'set-cookie': clearDiscordSessionCookie(env, url) });
    }
    return error(404, 'Not found.');
  }

  if (parts[1] !== 'polls') return error(404, 'Not found.');

  if (parts.length === 2) {
    if (method !== 'POST') return error(405, 'Method not allowed.');
    const body = yield* readJson(request);
    const settings = validateSettings(body);
    if (Result.isFailure(settings)) return error(400, settings.failure);
    const admin = randomToken();
    const adminHash = yield* Effect.promise(() => sha256(admin));
    for (let attempt = 0; attempt < 4; attempt++) {
      const id = randomId();
      if (yield* rpc(() => env.POLLS.getByName(id).create(id, settings.success, adminHash))) {
        return json({ id, admin }, 201);
      }
    }
    return error(503, 'Couldn’t find a free address for this hub. Try again.');
  }

  const id = parts[2];
  if (!ID_PATTERN.test(id)) return error(404, 'This hub doesn’t exist.');
  const poll = env.POLLS.getByName(id);

  if (parts.length === 3) {
    if (method === 'GET') {
      const since = url.searchParams.has('since') ? Number(url.searchParams.get('since')) : undefined;
      const state = yield* rpc(() => poll.read(Number.isFinite(since) ? since : undefined));
      if (state === 'unchanged') return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
      return state ? json(state) : error(404, 'This hub doesn’t exist.');
    }
    if (method === 'PATCH') {
      const body = yield* readJson(request);
      const result = yield* rpc(() => poll.update(auth(request).admin, body));
      return result.ok ? json(result.state) : fromFailure(result);
    }
    if (method === 'DELETE') {
      const result = yield* rpc(() => poll.destroy(auth(request).admin));
      return result.ok ? json({ ok: true }) : fromFailure(result);
    }
    return error(405, 'Method not allowed.');
  }

  if (parts[3] === 'bot') return yield* botApi(request, env, id, parts.slice(4), () => readJson(request));

  if (parts[3] === 'discord' && parts.length === 4) {
    if (method !== 'POST') return error(405, 'Method not allowed.');
    const body = yield* readJson(request);
    return yield* discordStart(request, env, url, id, body);
  }

  if (parts[3] === 'discord' && parts[4] === 'sync' && parts.length === 5) {
    if (method !== 'POST') return error(405, 'Method not allowed.');
    const body = yield* readJson(request);
    return yield* discordSync(request, env, id, body);
  }

  if (parts[3] === 'requests' && parts.length === 4) {
    if (method !== 'GET') return error(405, 'Method not allowed.');
    const result = yield* rpc(() => poll.guestRequests(auth(request)));
    return result.ok ? json(result.requests) : fromFailure(result);
  }

  // /signups/<raid or team>/<night>/<person>: someone's answer for one night; /moves/…: an organizer's call;
  // /specs/…: the spec an organizer has them play.
  if ((parts[3] === 'requests' || parts[3] === 'signups' || parts[3] === 'moves' || parts[3] === 'specs') && parts.length === 7) {
    const [, , , kind, owner, night, personId] = parts;
    if ((owner !== POLL_RAID && !TEAM_ID.test(owner)) || !/^\d{4}-\d{2}-\d{2}$/.test(night) || !ID_PATTERN.test(personId)) {
      return error(404, 'Not found.');
    }
    if (method !== 'PUT') return error(405, 'Method not allowed.');
    const body = yield* readJson(request);
    const result =
      kind === 'requests'
        ? yield* rpc(() => poll.changeGuest(auth(request), owner, night, personId, body.action, body.requestId))
        : kind === 'signups'
          ? yield* rpc(() => poll.signUp(auth(request), owner, night, personId, body))
          : kind === 'specs'
            ? yield* rpc(() => poll.setSignupSpec(auth(request).admin, owner, night, personId, body.version, body.spec))
            : yield* rpc(() => poll.moveSignup(auth(request).admin, owner, night, personId, body.move ?? null));
    return result.ok ? json(result.state) : fromFailure(result);
  }

  // /groups/<raid or team>/<night>[/<person>]: an organizer arranging a night's groups; /layouts/<raid or
  // team>: saving one night's groups as that raid's template.
  if ((parts[3] === 'groups' && (parts.length === 6 || parts.length === 7)) || (parts[3] === 'layouts' && parts.length === 5)) {
    const [, , , kind, owner, night, personId] = parts;
    if (
      (owner !== POLL_RAID && !TEAM_ID.test(owner)) ||
      (night !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(night)) ||
      (personId !== undefined && !ID_PATTERN.test(personId))
    ) {
      return error(404, 'Not found.');
    }
    const admin = auth(request).admin;
    if (method === 'DELETE' && kind === 'groups' && !personId) {
      const result = yield* rpc(() => poll.setGroups(admin, owner, night, null));
      return result.ok ? json(result.state) : fromFailure(result);
    }
    if (method !== 'PUT') return error(405, 'Method not allowed.');
    const body = yield* readJson(request);
    const result =
      kind === 'layouts'
        ? yield* rpc(() => poll.saveLayout(admin, owner, body.night))
        : personId
          ? yield* rpc(() => poll.moveToGroup(admin, owner, night, personId, body))
          : yield* rpc(() => poll.setGroups(admin, owner, night, body));
    return result.ok ? json(result.state) : fromFailure(result);
  }

  // /organize: an officer's organizer token; /officers/<person>: the maker picking officers.
  if (parts[3] === 'organize' && parts.length === 4) {
    if (method !== 'POST') return error(405, 'Method not allowed.');
    const result = yield* rpc(() => poll.organize(auth(request).token));
    return result.ok ? json({ admin: result.admin, maker: result.maker }) : fromFailure(result);
  }
  // /owner: the private link's holder, signed in with Discord, takes the hub as their own.
  if (parts[3] === 'owner' && parts.length === 4) {
    if (method !== 'PUT') return error(405, 'Method not allowed.');
    const who = auth(request);
    const result = yield* rpc(() => poll.own(who.admin, who.token));
    return result.ok ? json(result.state) : fromFailure(result);
  }
  if (parts[3] === 'officers' && parts.length === 5) {
    if (!ID_PATTERN.test(parts[4])) return error(404, 'Not found.');
    if (method !== 'PUT' && method !== 'DELETE') return error(405, 'Method not allowed.');
    const result = yield* rpc(() => poll.setOfficer(auth(request).admin, parts[4], method === 'PUT'));
    return result.ok ? json(result.state) : fromFailure(result);
  }

  // /absences: the dated absences this caller may see (an organizer's, or their own).
  if (parts[3] === 'absences' && parts.length === 4) {
    if (method !== 'GET') return error(405, 'Method not allowed.');
    const result = yield* rpc(() => poll.absences(auth(request)));
    return result.ok ? json({ absences: result.absences }) : fromFailure(result);
  }

  if (parts[3] === 'raid' && parts.length === 4) {
    if (method === 'PUT') {
      const body = yield* readJson(request);
      const result = yield* rpc(() => poll.lockRaid(auth(request).admin, body));
      return result.ok ? json(result.state) : fromFailure(result);
    }
    if (method === 'DELETE') {
      const result = yield* rpc(() => poll.unlockRaid(auth(request).admin));
      return result.ok ? json(result.state) : fromFailure(result);
    }
    return error(405, 'Method not allowed.');
  }

  // /roster: moving people around a team and its sub-groups, against where they were.
  if (parts[3] === 'roster' && parts.length === 4) {
    if (method !== 'PATCH') return error(405, 'Method not allowed.');
    const body = yield* readJson(request);
    const result = yield* rpc(() => poll.changeRoster(auth(request).admin, body));
    return result.ok ? json(result.state) : fromFailure(result);
  }

  if (parts[3] === 'teams') {
    const admin = auth(request).admin;
    const teamId = parts[4];
    if (parts.length === 4 && method === 'POST') {
      const body = yield* readJson(request);
      const result = yield* rpc(() => poll.saveTeam(admin, undefined, body));
      return result.ok ? json(result.state, 201) : fromFailure(result);
    }
    if (parts.length === 5 && TEAM_ID.test(teamId)) {
      // PATCH is what the page sends; PUT is still taken from pages opened before it did.
      if (method === 'PATCH' || method === 'PUT' || method === 'DELETE') {
        const result = method === 'DELETE' ? yield* rpc(() => poll.deleteTeam(admin, teamId)) : yield* readJson(request).pipe(Effect.flatMap((body) => rpc(() => poll.saveTeam(admin, teamId, body))));
        return result.ok ? json(result.state) : fromFailure(result);
      }
      return error(405, 'Method not allowed.');
    }
    // /teams/<team>/recruit: an officer's recruiting declaration; DELETE takes it back.
    if (parts.length === 6 && parts[5] === 'recruit' && TEAM_ID.test(teamId)) {
      if (method === 'PUT' || method === 'DELETE') {
        const body = method === 'PUT' ? yield* readJson(request) : null;
        const result = yield* rpc(() => poll.saveRecruit(admin, teamId, body));
        return result.ok ? json(result.state) : fromFailure(result);
      }
      return error(405, 'Method not allowed.');
    }
    if (parts.length === 6 && parts[5] === 'raid' && TEAM_ID.test(teamId)) {
      if (method === 'PUT' || method === 'DELETE') {
        const body = method === 'PUT' ? yield* readJson(request) : null;
        const result = yield* rpc(() => poll.lockTeamRaid(admin, teamId, body));
        return result.ok ? json(result.state) : fromFailure(result);
      }
      return error(405, 'Method not allowed.');
    }
    return error(404, 'Not found.');
  }

  if (parts[3] === 'events') {
    const admin = auth(request).admin;
    const eventId = parts[4];
    if (parts.length === 4 && method === 'POST') {
      const body = yield* readJson(request);
      const result = yield* rpc(() => poll.saveEvent(admin, undefined, body));
      return result.ok ? json(result.state, 201) : fromFailure(result);
    }
    if (parts.length === 5 && TEAM_ID.test(eventId)) {
      if (method === 'PUT' || method === 'DELETE') {
        const body = method === 'PUT' ? yield* readJson(request) : null;
        const result = method === 'PUT' ? yield* rpc(() => poll.saveEvent(admin, eventId, body)) : yield* rpc(() => poll.deleteEvent(admin, eventId));
        return result.ok ? json(result.state) : fromFailure(result);
      }
      return error(405, 'Method not allowed.');
    }
    return error(404, 'Not found.');
  }

  if (parts[3] !== 'people') return error(404, 'Not found.');

  if (parts.length === 4) {
    if (method !== 'POST') return error(405, 'Method not allowed.');
    const body = yield* readJson(request);
    // An organizer adding someone else: no one is signed in as them, and no Discord account is linked.
    if (body.add === true) {
      const added = yield* rpc(() => poll.addPerson(auth(request).admin, body));
      return added.ok ? json({ person: added.person, state: added.state }, 201) : fromFailure(added);
    }
    // Signed in with Discord (via ticket or app-wide session): automatically links their Discord account.
    let discord: { id: string; name: string } | undefined;
    if (typeof body.discordTicket === 'string') {
      const ticket = yield* discordTicket(env, body.discordTicket, id);
      if (!ticket) return error(400, 'Your Discord sign-in has expired. Sign in with Discord again.');
      discord = ticket;
    } else if (body.skipDiscord !== true) {
      const session = yield* discordSession(request, env);
      if (session) discord = session;
    }
    const result = yield* rpc(() => poll.join(body, discord));
    return result.ok ? json({ person: result.person, token: result.token, state: result.state }, 201) : fromFailure(result);
  }

  const personId = parts[4];
  if (!ID_PATTERN.test(personId)) return error(404, 'Not found.');
  // /people/<id>/unlock: the organizer helping someone locked out.
  if (parts.length === 6 && parts[5] === 'unlock') {
    if (method !== 'POST') return error(405, 'Method not allowed.');
    const result = yield* rpc(() => poll.resetLock(auth(request).admin, personId));
    return result.ok ? json(result.state) : fromFailure(result);
  }
  // /people/<id>/absences: their whole list of dated absences.
  if (parts.length === 6 && parts[5] === 'absences') {
    if (method !== 'PUT') return error(405, 'Method not allowed.');
    const body = yield* readJson(request);
    const result = yield* rpc(() => poll.setAbsences(personId, auth(request), body.absences));
    return result.ok ? json({ absences: result.absences, version: result.version }) : fromFailure(result);
  }
  if (parts.length !== 5) return error(404, 'Not found.');
  if (method === 'PUT') {
    const body = yield* readJson(request);
    const result = yield* rpc(() => poll.save(personId, auth(request), body));
    return result.ok ? json({ person: result.person, version: result.version }) : fromFailure(result);
  }
  if (method === 'DELETE') {
    const result = yield* rpc(() => poll.removePerson(personId, auth(request)));
    return result.ok ? json({ version: result.version }) : fromFailure(result);
  }
  return error(405, 'Method not allowed.');
});

/** A poll's page: the app's own HTML, with the poll's name and times in its tags so the link unfurls
 *  in Discord (and anywhere else) as something worth clicking. It also carries the state `GET /api/polls/<id>`
 *  would give (the page's first read takes it instead of asking). Hub text is written by users: every `<`
 *  and the two line separators are escaped, so nothing in it can close the script or open a comment. */
const pollPage = Effect.fnUntraced(function* (request: Request, env: Env, url: URL): Effect.fn.Return<Response> {
  const shell = yield* Effect.promise(() => env.ASSETS.fetch(new Request(new URL('/', url), request)));
  const id = url.pathname.split('/')[2] ?? '';
  const read = ID_PATTERN.test(id) ? yield* rpc(() => env.POLLS.getByName(id).read()) : null;
  const state = read && read !== 'unchanged' ? read : null;
  const headers = new Headers(shell.headers);
  headers.set('cache-control', 'no-store');
  headers.set('x-robots-tag', 'noindex');
  if (!state) {
    return new Response(shell.body, { status: 404, headers });
  }
  const focus = { raid: url.searchParams.get('raid'), night: url.searchParams.get('night') };
  const summary = {
    poll: state.poll,
    count: state.people.filter((p) => Object.keys(p.marks).length > 0).length,
    people: state.people.length,
    raid: state.raid,
    teams: state.teams,
    events: currentEvents(state.events),
  };
  const { title, description } = describePoll(summary, Date.now(), focus);
  const canonical = focus.raid ? `https://${url.host}/e/${id}${url.search}` : `https://${url.host}/e/${id}`;
  const ogImage = `https://${url.host}/og.png?v=2`;
  const setContent = (value: string) => ({
    element(el: Element) {
      el.setAttribute('content', escapeAttr(value));
    },
  });
  const rewritten = new HTMLRewriter()
    .on('title', { element: (el) => void el.setInnerContent(`${title.toWellFormed()} · muster`) })
    .on('meta[name="description"]', setContent(description))
    .on('meta[property="og:title"]', setContent(title))
    .on('meta[property="og:description"]', setContent(description))
    .on('meta[property="og:url"]', setContent(canonical))
    .on('meta[property="og:image"]', setContent(ogImage))
    .on('meta[name="twitter:title"]', setContent(title))
    .on('meta[name="twitter:description"]', setContent(description))
    .on('meta[name="twitter:image"]', setContent(ogImage))
    .on('body', {
      element(el) {
        el.append(`<script type="application/json" id="hub-state">${jsonForScript(state)}</script>`, { html: true });
      },
    })
    .transform(new Response(shell.body, { status: 200, headers }));
  return rewritten;
});

const route = Effect.fnUntraced(function* (request: Request, env: Env, ctx: ExecutionContext): Effect.fn.Return<Response, Response> {
  const url = new URL(request.url);
  if (url.pathname.startsWith('/api/craft/')) return yield* craftApi(request, env, url);
  if (url.pathname.startsWith('/api/logs/')) return yield* logsApi(request, env, url);
  if (url.pathname.startsWith('/api/')) return yield* api(request, env, url);
  if (url.pathname === '/auth/discord/callback') return yield* discordCallback(request, env, url);
  if (url.pathname === '/discord/interactions') return yield* interactions(request, env, url, ctx);
  if (request.method === 'GET' || request.method === 'HEAD') {
    // Only the public landing page can run Cloudflare's injected analytics script.
    // Private routes fetch the same shell directly from ASSETS with the original policy.
    if (url.pathname === '/' && !url.search) {
      const home = yield* Effect.promise(() => env.ASSETS.fetch(request));
      const policy = home.headers.get('content-security-policy');
      if (!policy || !home.ok) return home;
      const headers = new Headers(home.headers);
      headers.set('content-security-policy', policy.replace("script-src 'self';", "script-src 'self' https://static.cloudflareinsights.com/beacon.min.js/;"));
      return new Response(home.body, { status: home.status, headers });
    }
    if (url.pathname.startsWith('/e/')) return yield* pollPage(request, env, url);
    if (url.pathname.startsWith('/craft/')) return yield* craftPage(request, env, url);
    if (url.pathname.startsWith('/logs/')) return yield* logsPage(request, env, url);
  }
  const file = yield* Effect.promise(() => env.ASSETS.fetch(request));
  // While a new version goes out, its files can be asked for where only the last one is: the answer is then the
  // page itself, marked to be kept for a year in the file's place. Say it isn't there, and that nobody should keep that.
  if (url.pathname.startsWith('/assets/') && file.headers.get('content-type')?.startsWith('text/html')) {
    return new Response('Not found.', { status: 404, headers: { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' } });
  }
  return file;
});

export default {
  async fetch(request, env, ctx): Promise<Response> {
    try {
      return await Effect.runPromise(route(request, env, ctx).pipe(Effect.catch((response) => Effect.succeed(response))));
    } catch (e) {
      console.error(e);
      return error(500, 'Something went wrong. Try again in a moment.');
    }
  },
} satisfies ExportedHandler<Env>;
