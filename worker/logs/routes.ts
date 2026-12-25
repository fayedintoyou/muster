import { allowed } from './access';
import * as Effect from 'effect/Effect';
import { escapeAttr, json } from '../http';
import { origin } from '../bot';
import { rpc } from '../rpc';

// The addresses the logs comparison adds to the Worker (worker/index.ts hands them over):
//   /logs/<guild>/<key>[/<report>/<fight>/<actor>]       the page's shell, served noindex
//   /api/logs/<guild>/<key>                              the guild's nights
//   /api/logs/<guild>/<key>/<report>                     one night: its fights and players, no numbers
//   /api/logs/<guild>/<key>/<report>?review=1            that night read as a whole; ?raider=<actor>, one raider's part in it
//   /api/logs/<guild>/<key>/<report>/<fight>             the raid's view of one fight, kill or wipe
//   /api/logs/<guild>/<key>/<report>/<fight>/<actor>     one comparison (?pick=<n>, from 0, compares with one of the ten;
//                                                        ?gear=1, ?targets=1 and ?presses=1 ask for one more reading of it;
//                                                        ?since=<report> sets it beside their own kill of that boss on that earlier night)
// <guild> is a Warcraft Logs guild id. Which guilds, and the key each one's page needs, is `LOGS_GUILDS`, a secret of
// `id:key` pairs: a pair that doesn't match gets "this page doesn't exist", before anything else is looked at.
// Every answer is either the data, a waiting state (what is being fetched, and when the budget is why, the reset
// time), or a refusal. Nothing here reaches Warcraft Logs: requests read what is kept and add jobs.

const REPORT_CODE = /^[A-Za-z0-9]{8,24}$/;
const SMALL_INT = /^\d{1,7}$/;
const PICK = /^\d{1,2}$/;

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
  if (fight === undefined && actor === undefined) {
    const raider = url.searchParams.get('raider');
    if (raider !== null && !SMALL_INT.test(raider)) return bad();
    if (raider !== null || url.searchParams.get('review') === '1') return respond(yield* rpc(() => object.review(guild, report, raider === null ? null : Number(raider))));
    return respond(yield* rpc(() => object.night(guild, report)));
  }
  if (fight === undefined || !SMALL_INT.test(fight)) return bad();
  // A fight without a player is the raid's view of it (docs/logs-deeper.md).
  if (actor === undefined) return respond(yield* rpc(() => object.raid(guild, report, Number(fight), url.searchParams.get('replay') === '1')));
  if (!SMALL_INT.test(actor)) return bad();
  const since = url.searchParams.get('since');
  if (since !== null) return REPORT_CODE.test(since) ? respond(yield* rpc(() => object.since(guild, report, Number(fight), Number(actor), since))) : bad();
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
        url.searchParams.get('presses') === '1',
        url.searchParams.get('practice') === 'ranked' ? 'ranked' : url.searchParams.get('practice') === '1' ? 'cached' : undefined,
      ),
    ),
  );
});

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
    .on('title', { element: (el) => void el.setInnerContent(`${title.toWellFormed()} · muster`) })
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
