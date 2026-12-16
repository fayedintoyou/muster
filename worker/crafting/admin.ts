import * as Effect from 'effect/Effect';
import { auth, json } from '../http';
import { origin } from '../bot';
import { rpc } from '../rpc';
import { MAX_DUMP_BYTES } from './dump';

// /api/craft/admin/…: the routes that move a server's crafting data into muster (docs/crafting-migration.md). They
// exist only while the Worker secret CRAFT_MIGRATE_KEY is set, and answer 404 to anyone who doesn't present it as
// `Authorization: Bearer <key>`, before a body is read or an object is touched. The key is never logged, echoed or
// put in an error. Once the move is over, the secret is deleted, which closes them.
//   POST /api/craft/admin/import/<server>[?board=1]   the export from anvil as the body: copies it into an empty server
//   POST /api/craft/admin/clear/<server>              empties the server: for undoing a move, and after a rehearsal
//   GET  /api/craft/admin/status/<server>             what the server holds (counts, and whether a board is up): reads only

const GUILD_ID = /^\d{5,25}$/;
const NOT_FOUND = () => json({ error: 'Not found.' }, 404);

const sha256 = async (text: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));

/** Whether this request carries the key. Both sides are hashed first, so the comparison is of two 32-byte digests
 *  whatever was sent, and takes as long for a near miss as for a far one. */
async function holdsKey(request: Request, env: Env): Promise<boolean> {
  const key = env.CRAFT_MIGRATE_KEY;
  if (!key) return false;
  const [expected, given] = await Promise.all([sha256(key), sha256(auth(request).token ?? '')]);
  return crypto.subtle.timingSafeEqual(expected, given);
}

export const craftAdmin = Effect.fnUntraced(function* (request: Request, env: Env, url: URL): Effect.fn.Return<Response> {
  if (!(yield* Effect.promise(() => holdsKey(request, env)))) return NOT_FOUND();
  const parts = url.pathname.split('/'); // '', 'api', 'craft', 'admin', <action>, <server>
  const [, , , , action, server] = parts;
  if (parts.length !== 6 || (action !== 'import' && action !== 'clear' && action !== 'status') || !GUILD_ID.test(server)) return NOT_FOUND();
  if (request.method !== (action === 'status' ? 'GET' : 'POST')) return json({ error: 'Method not allowed.' }, 405);
  const g = env.CRAFTING.getByName(server);
  if (action === 'status') return json({ server, ...(yield* rpc(() => g.status())) });
  if (action === 'clear') return json({ server, ...(yield* rpc(() => g.clear())) });
  const tooLarge = () => json({ error: `A dump is at most ${MAX_DUMP_BYTES} bytes.` }, 413);
  if (Number(request.headers.get('content-length') ?? 0) > MAX_DUMP_BYTES) return tooLarge();
  // The text goes to the object as it is: it is parsed once, there.
  const text = yield* Effect.promise(() => request.text());
  if (new TextEncoder().encode(text).length > MAX_DUMP_BYTES) return tooLarge();
  const answer = yield* rpc(() => g.importFromAnvil(server, text, { board: url.searchParams.get('board') === '1', origin: origin(env, url) }));
  return answer.ok ? json(answer) : json({ error: answer.error }, answer.status);
});
