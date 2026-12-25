// Small helpers for the Worker's responses and requests.

import type { Failure } from './poll-object';

export function json(body: unknown, status = 200, headers: HeadersInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

/** JSON for an inert `<script type="application/json">` tag in a page. User-written text can hold `</script>`
 *  or `<!--`, and the two line separators end a line in older script parsers: each is written as a `\u` escape,
 *  which JSON.parse reads back as the same text. */
export function jsonForScript(value: unknown): string {
  return JSON.stringify(value).replace(/[<\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/** Text for a tag's attribute. HTMLRewriter throws on half an emoji (a name cut at its limit), so that becomes the
 *  usual replacement mark; a page's title takes the same `toWellFormed`. */
export function escapeAttr(text: string): string {
  return text.toWellFormed().replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function error(status: number, message: string, extra: object = {}): Response {
  return json({ error: message, ...extra }, status);
}

export function fromFailure(f: Failure): Response {
  const { ok: _ok, status, error: message, ...extra } = f;
  return error(status, message, extra);
}

export function auth(request: Request) {
  const bearer = request.headers.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
  return { token: bearer ?? undefined, admin: request.headers.get('x-admin-token') ?? undefined };
}
