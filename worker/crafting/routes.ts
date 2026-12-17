import { rpc } from '../rpc';
import * as Effect from 'effect/Effect';
import { json } from '../http';
import { origin } from '../bot';
import { craftAdmin } from './admin';
import { matchCrafters, type HubCrafting } from '../../src/core/crafting/hub';
import type { PageRoster } from '../../src/core/crafting/types';
import { isProfessionId } from '../../src/core/crafting/professions';
import { MAX_SKILL, PROFESSIONS } from '../../src/core/crafting/types';

// The addresses crafting adds to the Worker (worker/index.ts hands them over):
//   /craft/<server>/<key>            the guild's crafting page, made by `/craft page`; its key keeps it unlisted
//   /api/craft/g/<server>/<key>      that page's data
//   /craft/edit/<server>/<token>     one character's private checklist, made by `/craft recipe edit`
//   /api/craft/e/<server>/<token>    its data, read and saved as the person who asked, until the link expires
// The checklist's token stands in for a person, so it is treated like a password: nothing keeps the page or its
// answers, nothing indexes them, and the page sends no referrer.

const GUILD_ID = /^\d{5,25}$/;
const MAX_BODY = 64 * 1024;
const PAGE_KEY = /^[a-z0-9]{12}$/;
const EDIT_TOKEN = /^[a-z0-9]{24}$/;

const guildFor = Effect.fnUntraced(function* (env: Env, id: string | undefined, key: string | undefined) {
  if (!GUILD_ID.test(id ?? '') || !PAGE_KEY.test(key ?? '')) return undefined;
  const g = env.CRAFTING.getByName(id!);
  return (yield* rpc(() => g.checkPageKey(key!))) ? g : undefined;
});

/** /api/craft/…: the page's roster, and a checklist's view and saves. */
export const craftApi = Effect.fnUntraced(function* (request: Request, env: Env, url: URL): Effect.fn.Return<Response> {
  const [, , , kind, id, key] = url.pathname.split('/'); // '', 'api', 'craft', …
  if (kind === 'admin') return yield* craftAdmin(request, env, url);
  if (kind === 'g' && request.method === 'GET') {
    const g = yield* guildFor(env, id, key);
    if (!g) return json({ error: 'This page doesn’t exist.' }, 404);
    // Not the owners: a character's owner is a Discord user id, which nothing on the page reads.
    const roster = yield* rpc(() => g.roster());
    return json({ ...roster, characters: roster.characters.map(({ owner: _owner, ...character }) => character) } satisfies PageRoster);
  }
  if (kind !== 'e') return json({ error: 'Not found.' }, 404);
  if (!GUILD_ID.test(id ?? '') || !EDIT_TOKEN.test(key ?? '')) return json({ error: 'expired' }, 404);
  const g = env.CRAFTING.getByName(id);
  if (request.method === 'GET') {
    const view = yield* rpc(() => g.editView(key));
    return view ? json(view) : json({ error: 'expired' }, 404);
  }
  if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
  // The most a save can carry (3,000 ids each way) is well under this; nothing larger is read or parsed.
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY) return json({ error: 'That request is too large.' }, 413);
  const text = yield* Effect.promise(() => request.text());
  if (text.length > MAX_BODY) return json({ error: 'That request is too large.' }, 413);
  let body: { add?: unknown; remove?: unknown; skills?: unknown } | null = null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === 'object') body = parsed;
  } catch {
    body = null;
  }
  const ids = (v: unknown) => (Array.isArray(v) ? v.filter((n): n is number => Number.isInteger(n)).slice(0, 3000) : []);
  if (!body) return json({ error: 'Bad request.' }, 400);
  // Skills the page read from a pasted game text: profession id to level, each checked by the Worker.
  // Only a profession of ours with a whole level in range goes on: anything else is a bad request, not a guess.
  const given = body.skills && typeof body.skills === 'object' && !Array.isArray(body.skills) ? Object.entries(body.skills) : [];
  if (given.length > PROFESSIONS.length || given.some(([k, v]) => !isProfessionId(k) || !Number.isInteger(v) || v < 1 || v > MAX_SKILL)) {
    return json({ error: 'Bad request.' }, 400);
  }
  const skills = Object.fromEntries(given);
  const result = yield* rpc(() => g.editSave(key, ids(body.add), ids(body.remove), skills));
  if (!result.ok) return json({ error: result.error }, result.error === 'expired' ? 404 : 403);
  return json({ ...result, view: yield* rpc(() => g.editView(key)) });
});

function escapeAttr(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * /craft/…: the app's own page. A checklist link gets only the headers; a guild's page also gets its name and
 * counts in every tag a link preview reads, so it unfurls as itself and not with a hub's title or picture.
 */
export const craftPage = Effect.fnUntraced(function* (request: Request, env: Env, url: URL): Effect.fn.Return<Response> {
  const parts = url.pathname.split('/').slice(2);
  const edit = parts[0] === 'edit';
  if ((edit && parts.length !== 3) || (!edit && parts.length !== 2)) return yield* Effect.promise(() => env.ASSETS.fetch(request));
  const shell = yield* Effect.promise(() => env.ASSETS.fetch(new Request(new URL('/', url), request)));
  const headers = new Headers(shell.headers);
  headers.set('cache-control', 'no-store');
  headers.set('x-robots-tag', 'noindex');
  if (edit) {
    // A private link: never indexed or kept by a cache.
    headers.set('referrer-policy', 'no-referrer');
    return new Response(shell.body, { status: shell.status, headers });
  }
  const g = yield* guildFor(env, parts[0], parts[1]);
  if (!g) return new Response(shell.body, { status: 404, headers });
  const roster = yield* rpc(() => g.roster());
  const title = roster.guildName || 'Guild crafters';
  const people = roster.characters.length;
  const description = `${people} character${people === 1 ? '' : 's'} logged. Who can craft what, and which recipes nobody has yet.`;
  const site = origin(env, url);
  const address = `${site}${url.pathname}`;
  const picture = `${site}/og.png?v=2`;
  const setContent = (value: string) => ({
    element(el: Element) {
      el.setAttribute('content', escapeAttr(value));
    },
  });
  return new HTMLRewriter()
    .on('title', { element: (el) => void el.setInnerContent(`${title} · muster`) })
    .on('meta[name="description"]', setContent(description))
    .on('meta[property="og:title"]', setContent(title))
    .on('meta[property="og:description"]', setContent(description))
    .on('meta[property="og:url"]', setContent(address))
    .on('meta[property="og:image"]', setContent(picture))
    .on('meta[name="twitter:title"]', setContent(title))
    .on('meta[name="twitter:description"]', setContent(description))
    .on('meta[name="twitter:image"]', setContent(picture))
    .transform(new Response(shell.body, { status: 200, headers }));
});

/**
 * GET /api/polls/:id/crafting: which of a hub's people have which professions, from the crafting of the Discord
 * server the hub is connected to. The matching is here so no Discord id, and no Discord name, reaches the page:
 * the answer holds hub person ids, alt ids, profession ids and skill levels, the names of characters that are
 * neither a main nor an alt, and the crafting page's path. Two reads and no write: neither object's method
 * changes anything, makes the page's key, or sets an alarm. A hub that isn't connected, or a server with nothing
 * logged, is an answer with no people.
 */
export const hubCrafting = Effect.fnUntraced(function* (env: Env, pollId: string): Effect.fn.Return<Response> {
  const source = yield* rpc(() => env.POLLS.getByName(pollId).craftingSource());
  if (!source) return json({ people: {} } satisfies HubCrafting);
  const { pageKey, characters } = yield* rpc(() => env.CRAFTING.getByName(source.guild).forHub());
  const answer: HubCrafting = {
    ...(pageKey && characters.length > 0 && GUILD_ID.test(source.guild) && PAGE_KEY.test(pageKey) ? { path: `/craft/${source.guild}/${pageKey}` } : {}),
    people: matchCrafters(source.people, characters),
  };
  return json(answer);
});
