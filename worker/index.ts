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
import { auth, error, fromFailure, json } from './http';
import { validateSettings } from '../src/core/validate';
import { POLL_RAID } from '../src/core/signup';
import { describePoll } from './describe';
import { botApi, interactions } from './bot';
import { craftApi, craftPage } from './crafting/routes';

export { PollObject };
export { GuildObject } from './guild-object';
export { CraftingObject } from './crafting/object';

const MAX_BODY = 64 * 1024;

async function readJson(request: Request): Promise<Record<string, unknown> | Response> {
  const length = Number(request.headers.get('content-length') ?? 0);
  if (length > MAX_BODY) return error(413, 'That request is too large.');
  const text = await request.text();
  if (text.length > MAX_BODY) return error(413, 'That request is too large.');
  try {
    const body = JSON.parse(text || '{}');
    return body && typeof body === 'object' && !Array.isArray(body) ? body : error(400, 'Expected a JSON object.');
  } catch {
    return error(400, 'Expected JSON.');
  }
}

async function api(request: Request, env: Env, url: URL): Promise<Response> {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', 'polls' | 'auth', ...]
  const method = request.method;

  if (parts[1] === 'auth') {
    if (parts.length === 3 && parts[2] === 'me') {
      if (method !== 'GET') return error(405, 'Method not allowed.');
      return json({ user: await discordSession(request, env), ready: Boolean(env.DISCORD_CLIENT_SECRET) });
    }
    if (parts.length === 3 && parts[2] === 'discord') {
      if (method !== 'POST') return error(405, 'Method not allowed.');
      const body = await readJson(request);
      if (body instanceof Response) return body;
      return discordAuthStart(request, env, url, body);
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
    const body = await readJson(request);
    if (body instanceof Response) return body;
    const settings = validateSettings(body);
    if (!settings.ok) return error(400, settings.error);
    const admin = randomToken();
    const adminHash = await sha256(admin);
    for (let attempt = 0; attempt < 4; attempt++) {
      const id = randomId();
      if (await env.POLLS.getByName(id).create(id, settings.value, adminHash)) {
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
      const state = await poll.read(Number.isFinite(since) ? since : undefined);
      if (state === 'unchanged') return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
      return state ? json(state) : error(404, 'This hub doesn’t exist.');
    }
    if (method === 'PATCH') {
      const body = await readJson(request);
      if (body instanceof Response) return body;
      const result = await poll.update(auth(request).admin, body);
      return result.ok ? json(result.state) : fromFailure(result);
    }
    if (method === 'DELETE') {
      const result = await poll.destroy(auth(request).admin);
      return result.ok ? json({ ok: true }) : fromFailure(result);
    }
    return error(405, 'Method not allowed.');
  }

  if (parts[3] === 'bot') return botApi(request, env, id, parts.slice(4), () => readJson(request));

  if (parts[3] === 'discord' && parts.length === 4) {
    if (method !== 'POST') return error(405, 'Method not allowed.');
    const body = await readJson(request);
    if (body instanceof Response) return body;
    return discordStart(request, env, url, id, body);
  }

  if (parts[3] === 'discord' && parts[4] === 'sync' && parts.length === 5) {
    if (method !== 'POST') return error(405, 'Method not allowed.');
    const body = await readJson(request);
    if (body instanceof Response) return body;
    return discordSync(request, env, id, body);
  }

  // /signups/<raid or team>/<night>/<person>: someone's answer for one night; /moves/…: an organizer's call.
  if ((parts[3] === 'signups' || parts[3] === 'moves') && parts.length === 7) {
    const [, , , kind, owner, night, personId] = parts;
    if ((owner !== POLL_RAID && !TEAM_ID.test(owner)) || !/^\d{4}-\d{2}-\d{2}$/.test(night) || !ID_PATTERN.test(personId)) {
      return error(404, 'Not found.');
    }
    if (method !== 'PUT') return error(405, 'Method not allowed.');
    const body = await readJson(request);
    if (body instanceof Response) return body;
    const result =
      kind === 'signups'
        ? await poll.signUp(auth(request), owner, night, personId, body)
        : await poll.moveSignup(auth(request).admin, owner, night, personId, body.move ?? null);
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
      const result = await poll.setGroups(admin, owner, night, null);
      return result.ok ? json(result.state) : fromFailure(result);
    }
    if (method !== 'PUT') return error(405, 'Method not allowed.');
    const body = await readJson(request);
    if (body instanceof Response) return body;
    const result =
      kind === 'layouts'
        ? await poll.saveLayout(admin, owner, body.night)
        : personId
          ? await poll.moveToGroup(admin, owner, night, personId, body)
          : await poll.setGroups(admin, owner, night, body);
    return result.ok ? json(result.state) : fromFailure(result);
  }

  // /organize: an officer's organizer token; /officers/<person>: the maker picking officers.
  if (parts[3] === 'organize' && parts.length === 4) {
    if (method !== 'POST') return error(405, 'Method not allowed.');
    const result = await poll.organize(auth(request).token);
    return result.ok ? json({ admin: result.admin }) : fromFailure(result);
  }
  if (parts[3] === 'officers' && parts.length === 5) {
    if (!ID_PATTERN.test(parts[4])) return error(404, 'Not found.');
    if (method !== 'PUT' && method !== 'DELETE') return error(405, 'Method not allowed.');
    const result = await poll.setOfficer(auth(request).admin, parts[4], method === 'PUT');
    return result.ok ? json(result.state) : fromFailure(result);
  }

  // /absences: the dated absences this caller may see (an organizer's, or their own).
  if (parts[3] === 'absences' && parts.length === 4) {
    if (method !== 'GET') return error(405, 'Method not allowed.');
    const result = await poll.absences(auth(request));
    return result.ok ? json({ absences: result.absences }) : fromFailure(result);
  }

  if (parts[3] === 'raid' && parts.length === 4) {
    if (method === 'PUT') {
      const body = await readJson(request);
      if (body instanceof Response) return body;
      const result = await poll.lockRaid(auth(request).admin, body);
      return result.ok ? json(result.state) : fromFailure(result);
    }
    if (method === 'DELETE') {
      const result = await poll.unlockRaid(auth(request).admin);
      return result.ok ? json(result.state) : fromFailure(result);
    }
    return error(405, 'Method not allowed.');
  }

  if (parts[3] === 'teams') {
    const admin = auth(request).admin;
    const teamId = parts[4];
    if (parts.length === 4 && method === 'POST') {
      const body = await readJson(request);
      if (body instanceof Response) return body;
      const result = await poll.saveTeam(admin, undefined, body);
      return result.ok ? json(result.state, 201) : fromFailure(result);
    }
    if (parts.length === 5 && TEAM_ID.test(teamId)) {
      if (method === 'PUT' || method === 'DELETE') {
        const body = method === 'PUT' ? await readJson(request) : null;
        if (body instanceof Response) return body;
        const result = method === 'PUT' ? await poll.saveTeam(admin, teamId, body) : await poll.deleteTeam(admin, teamId);
        return result.ok ? json(result.state) : fromFailure(result);
      }
      return error(405, 'Method not allowed.');
    }
    // /teams/<team>/recruit: an officer's recruiting declaration; DELETE takes it back.
    if (parts.length === 6 && parts[5] === 'recruit' && TEAM_ID.test(teamId)) {
      if (method === 'PUT' || method === 'DELETE') {
        const body = method === 'PUT' ? await readJson(request) : null;
        if (body instanceof Response) return body;
        const result = await poll.saveRecruit(admin, teamId, body);
        return result.ok ? json(result.state) : fromFailure(result);
      }
      return error(405, 'Method not allowed.');
    }
    if (parts.length === 6 && parts[5] === 'raid' && TEAM_ID.test(teamId)) {
      if (method === 'PUT' || method === 'DELETE') {
        const body = method === 'PUT' ? await readJson(request) : null;
        if (body instanceof Response) return body;
        const result = await poll.lockTeamRaid(admin, teamId, body);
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
      const body = await readJson(request);
      if (body instanceof Response) return body;
      const result = await poll.saveEvent(admin, undefined, body);
      return result.ok ? json(result.state, 201) : fromFailure(result);
    }
    if (parts.length === 5 && TEAM_ID.test(eventId)) {
      if (method === 'PUT' || method === 'DELETE') {
        const body = method === 'PUT' ? await readJson(request) : null;
        if (body instanceof Response) return body;
        const result = method === 'PUT' ? await poll.saveEvent(admin, eventId, body) : await poll.deleteEvent(admin, eventId);
        return result.ok ? json(result.state) : fromFailure(result);
      }
      return error(405, 'Method not allowed.');
    }
    return error(404, 'Not found.');
  }

  if (parts[3] !== 'people') return error(404, 'Not found.');

  if (parts.length === 4) {
    if (method !== 'POST') return error(405, 'Method not allowed.');
    const body = await readJson(request);
    if (body instanceof Response) return body;
    // An organizer adding someone else: no one is signed in as them, and no Discord account is linked.
    if (body.add === true) {
      const added = await poll.addPerson(auth(request).admin, body);
      return added.ok ? json({ person: added.person, state: added.state }, 201) : fromFailure(added);
    }
    // Signed in with Discord (via ticket or app-wide session): automatically links their Discord account.
    let discord: { id: string; name: string } | undefined;
    if (typeof body.discordTicket === 'string') {
      const ticket = await discordTicket(env, body.discordTicket, id);
      if (!ticket) return error(400, 'Your Discord sign-in has expired. Sign in with Discord again.');
      discord = ticket;
    } else if (body.skipDiscord !== true) {
      const session = await discordSession(request, env);
      if (session) discord = session;
    }
    const result = await poll.join(body, discord);
    return result.ok ? json({ person: result.person, token: result.token, state: result.state }, 201) : fromFailure(result);
  }

  const personId = parts[4];
  if (!ID_PATTERN.test(personId)) return error(404, 'Not found.');
  // /people/<id>/unlock: the organizer helping someone locked out.
  if (parts.length === 6 && parts[5] === 'unlock') {
    if (method !== 'POST') return error(405, 'Method not allowed.');
    const result = await poll.resetLock(auth(request).admin, personId);
    return result.ok ? json(result.state) : fromFailure(result);
  }
  // /people/<id>/absences: their whole list of dated absences.
  if (parts.length === 6 && parts[5] === 'absences') {
    if (method !== 'PUT') return error(405, 'Method not allowed.');
    const body = await readJson(request);
    if (body instanceof Response) return body;
    const result = await poll.setAbsences(personId, auth(request), body.absences);
    return result.ok ? json({ absences: result.absences, version: result.version }) : fromFailure(result);
  }
  if (parts.length !== 5) return error(404, 'Not found.');
  if (method === 'PUT') {
    const body = await readJson(request);
    if (body instanceof Response) return body;
    const result = await poll.save(personId, auth(request), body);
    return result.ok ? json({ person: result.person, version: result.version }) : fromFailure(result);
  }
  if (method === 'DELETE') {
    const result = await poll.removePerson(personId, auth(request));
    return result.ok ? json({ version: result.version }) : fromFailure(result);
  }
  return error(405, 'Method not allowed.');
}

function escapeAttr(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** A poll's page: the app's own HTML, with the poll's name and times in its tags so the link unfurls
 *  in Discord (and anywhere else) as something worth clicking. */
async function pollPage(request: Request, env: Env, url: URL): Promise<Response> {
  const shell = await env.ASSETS.fetch(new Request(new URL('/', url), request));
  const id = url.pathname.split('/')[2] ?? '';
  const summary = ID_PATTERN.test(id) ? await env.POLLS.getByName(id).summary() : null;
  const headers = new Headers(shell.headers);
  headers.set('cache-control', 'no-store');
  headers.set('x-robots-tag', 'noindex');
  if (!summary) {
    return new Response(shell.body, { status: 404, headers });
  }
  const focus = { raid: url.searchParams.get('raid'), night: url.searchParams.get('night') };
  const { title, description } = describePoll(summary, Date.now(), focus);
  const canonical = focus.raid ? `https://${url.host}/e/${id}${url.search}` : `https://${url.host}/e/${id}`;
  const ogImage = `https://${url.host}/og.png?v=2`;
  const setContent = (value: string) => ({
    element(el: Element) {
      el.setAttribute('content', escapeAttr(value));
    },
  });
  const rewritten = new HTMLRewriter()
    .on('title', { element: (el) => void el.setInnerContent(`${title} · muster`) })
    .on('meta[name="description"]', setContent(description))
    .on('meta[property="og:title"]', setContent(title))
    .on('meta[property="og:description"]', setContent(description))
    .on('meta[property="og:url"]', setContent(canonical))
    .on('meta[property="og:image"]', setContent(ogImage))
    .on('meta[name="twitter:title"]', setContent(title))
    .on('meta[name="twitter:description"]', setContent(description))
    .on('meta[name="twitter:image"]', setContent(ogImage))
    .transform(new Response(shell.body, { status: 200, headers }));
  return rewritten;
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    try {
      // Crafting's data routes come first: api() answers 404 to anything but polls and sign-in.
      if (url.pathname.startsWith('/api/craft/')) return await craftApi(request, env, url);
      if (url.pathname.startsWith('/api/')) return await api(request, env, url);
      if (url.pathname === '/auth/discord/callback') return await discordCallback(request, env, url);
      if (url.pathname === '/discord/interactions') return await interactions(request, env, url, ctx);
      if (url.pathname.startsWith('/e/') && (request.method === 'GET' || request.method === 'HEAD')) {
        return await pollPage(request, env, url);
      }
      if (url.pathname.startsWith('/craft/') && (request.method === 'GET' || request.method === 'HEAD')) {
        return await craftPage(request, env, url);
      }
      return env.ASSETS.fetch(request);
    } catch (e) {
      console.error(e);
      return error(500, 'Something went wrong. Try again in a moment.');
    }
  },
} satisfies ExportedHandler<Env>;
