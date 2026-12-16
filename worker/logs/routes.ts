import * as Effect from 'effect/Effect';
import { json } from '../http';
import { origin } from '../bot';
import { rpc } from '../rpc';

// The addresses the logs comparison adds to the Worker (worker/index.ts hands them over):
//   /logs/<guild>/<key>[/<report>/<fight>/<actor>]       the page's shell, served noindex
//   /api/logs/<guild>/<key>                              the guild's nights
//   /api/logs/<guild>/<key>/<report>                     one night: its fights and players, no numbers
//   /api/logs/<guild>/<key>/<report>/<fight>/<actor>     one comparison (?pick=<n>, from 0, compares with one of the ten)
// <guild> is a Warcraft Logs guild id. Which guilds, and the key each one's page needs, is `LOGS_GUILDS`, a secret of
// `id:key` pairs: a pair that doesn't match gets "this page doesn't exist", before anything else is looked at.
// Every answer is either the data, a waiting state (what is being fetched, and when the budget is why, the reset
// time), or a refusal. Nothing here reaches Warcraft Logs: requests read what is kept and add jobs.

const GUILD_ID = /^\d{1,10}$/;
const PAGE_KEY = /^[a-z0-9]{12}$/;
const REPORT_CODE = /^[A-Za-z0-9]{8,24}$/;
const SMALL_INT = /^\d{1,7}$/;
const PICK = /^\d{1,2}$/;
const MAX_GUILD = 2 ** 31 - 1;

/** Equal strings, in time that doesn't depend on where they first differ. */
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** The guild's id as a number, if `LOGS_GUILDS` lists this id with this key. */
function allowed(env: Env, id: string | undefined, key: string | undefined): number | undefined {
  if (!GUILD_ID.test(id ?? '') || !PAGE_KEY.test(key ?? '') || Number(id) > MAX_GUILD) return undefined;
  let found = false;
  for (const pair of (env.LOGS_GUILDS ?? '').split(/[\s,;]+/)) {
    const [pairId, pairKey] = pair.split(':');
    if (pairId === id && pairKey !== undefined && same(pairKey, key!)) found = true;
  }
  return found ? Number(id) : undefined;
}

const notThere = () => json({ error: 'This page doesn’t exist.' }, 404);
const notSetUp = () => json({ status: 'not-set-up', message: 'Logs aren’t set up yet.' }, 503);

type Answer = { status: string; code?: number };
const respond = (a: Answer): Response => {
  switch (a.status) {
    case 'ready':
      return json(a);
    case 'waiting':
      return json(a, 202);
    case 'not-set-up':
      return json(a, 503);
    case 'refused':
      return json(a, a.code ?? 422);
    default:
      return json(a, 422);
  }
};

/** /api/logs/…: the nights, a night, a comparison. */
export const logsApi = Effect.fnUntraced(function* (request: Request, env: Env, url: URL): Effect.fn.Return<Response> {
  const [, , id, key, report, fight, actor, ...rest] = url.pathname.split('/').filter(Boolean); // 'api', 'logs', …
  const guild = allowed(env, id, key);
  if (guild === undefined) return notThere();
  if (!env.WCL_CLIENT_SECRET) return notSetUp();
  if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'Method not allowed.' }, 405);
  const object = env.LOGS.getByName(id!);
  if (report === undefined) return respond(yield* rpc(() => object.nights(guild)));
  const bad = () => json({ status: 'refused', message: 'That address isn’t one of this page’s.' }, 404);
  if (!REPORT_CODE.test(report) || rest.length) return bad();
  if (fight === undefined && actor === undefined) return respond(yield* rpc(() => object.night(guild, report)));
  if (fight === undefined || actor === undefined || !SMALL_INT.test(fight) || !SMALL_INT.test(actor)) return bad();
  const picked = url.searchParams.get('pick');
  if (picked !== null && !PICK.test(picked)) return bad();
  return respond(
    yield* rpc(() =>
      object.comparison(
        guild,
        report,
        Number(fight),
        Number(actor),
        picked === null ? null : Number(picked),
        url.searchParams.get('gear') === '1',
        url.searchParams.get('targets') === '1',
      ),
    ),
  );
});

function escapeAttr(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * /logs/…: the app's own page, never indexed. A guild's page gets a preview title of "raid logs · <guild name>" and a
 * line that names no player and no finding, whatever the address goes on to say.
 */
export const logsPage = Effect.fnUntraced(function* (request: Request, env: Env, url: URL): Effect.fn.Return<Response> {
  const parts = url.pathname.split('/').filter(Boolean).slice(1); // after 'logs'
  const shell = yield* Effect.promise(() => env.ASSETS.fetch(new Request(new URL('/', url), request)));
  const headers = new Headers(shell.headers);
  headers.set('cache-control', 'no-store');
  headers.set('x-robots-tag', 'noindex');
  headers.set('referrer-policy', 'no-referrer');
  const guild = allowed(env, parts[0], parts[1]);
  if (guild === undefined) return new Response(shell.body, { status: 404, headers });
  const name = env.WCL_CLIENT_SECRET ? yield* rpc(() => env.LOGS.getByName(parts[0]!).pageName(guild)) : null;
  const title = name ? `raid logs · ${name}` : 'raid logs';
  const description = 'Compare a raid night with top-ranked players of the same class and spec.';
  const site = origin(env, url);
  const address = `${site}/logs/${parts[0]}/${parts[1]}`;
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
