import type { DiscordMessage, EmojiMap } from '../src/core/card';
import { retryAfterMs } from '../src/core/outbox';

// The bot's side of Discord's REST API, with its own token. Discord limits each channel to about five
// edits every five seconds; on a 429 this waits as long as Discord asks (a few seconds at most) and tries
// once more.

let cachedEmojis: { app: string; origin: string; at: number; map: EmojiMap } | null = null;
const EMOJI_TTL_MS = 10 * 60_000;

function freshEmojis(env: Env): EmojiMap | null {
  if (
    cachedEmojis &&
    cachedEmojis.app === env.DISCORD_CLIENT_ID &&
    cachedEmojis.origin === env.DISCORD_ORIGIN &&
    Date.now() - cachedEmojis.at < EMOJI_TTL_MS
  ) {
    return cachedEmojis.map;
  }
  return null;
}

/**
 * Discord said no. `code` is its JSON error code (10003 unknown channel, 10008 unknown message, 50007 cannot
 * send messages to this user, 50001 and 50013 missing access or permissions), and `retryAfter` is a 429's
 * wait in milliseconds, from the body's `retry_after` and the `Retry-After` header.
 */
export class DiscordError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: number,
    readonly retryAfter?: number,
  ) {
    super(message);
  }
}

/**
 * Counts the fetches one alarm makes, since the Workers Free plan allows 50 in an invocation. Every Discord
 * call of one run takes this one meter. `run` names the run: it goes out as the `x-muster-run` header, which
 * Discord ignores, so the end-to-end run's stand-in can tell which calls belong to one alarm.
 */
export interface Meter {
  n: number;
  run?: string;
}

/** The connection changed (Discord was disconnected or reconnected) while a call waited: nothing more is written or sent. */
export class Abandoned extends Error {}

/** Where the bot keeps the channel it opened to each person, so the next message to them costs one call. */
export interface DmChannels {
  get(user: string): string | undefined;
  set(user: string, channel: string): void;
  delete(user: string): void;
}

export function botReady(env: Env): boolean {
  return Boolean(env.DISCORD_BOT_TOKEN);
}

async function call<T>(env: Env, method: string, path: string, body?: unknown, retry = true, meter?: Meter, read = true): Promise<T> {
  const url = new URL(`/api/v10/${path}`, env.DISCORD_ORIGIN);
  if (meter) meter.n++;
  const response = await fetch(url, {
    method,
    headers: {
      authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
      'content-type': 'application/json',
      'user-agent': 'DiscordBot (https://muster.fayelore.com, 1)',
      ...(meter?.run ? { 'x-muster-run': meter.run } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const detail = (await response.json().catch(() => ({}))) as { message?: string; code?: number };
    const retryAfter = response.status === 429 ? retryAfterMs(detail, response.headers.get('retry-after')) : undefined;
    if (response.status === 429 && retry) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(5_000, Math.max(200, retryAfter ?? 1_000))));
      return call(env, method, path, body, false, meter, read);
    }
    throw new DiscordError(
      response.status,
      detail.message ?? `Discord said ${response.status}.`,
      typeof detail.code === 'number' ? detail.code : undefined,
      retryAfter,
    );
  }
  // A caller that doesn't need the answer isn't kept waiting for it to be read.
  if (!read) {
    void response.body?.cancel();
    return undefined as T;
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

export const discord = {
  /**
   * Posts a message. With a `nonce` (at most 25 characters) Discord is asked to answer a second post with the
   * same nonce, from the same bot within a few minutes, with the first message instead of making another: a
   * post whose answer was lost can be sent again without a double.
   */
  post(env: Env, channel: string, message: DiscordMessage, meter?: Meter, nonce?: string) {
    const body = nonce ? { ...message, nonce, enforce_nonce: true } : message;
    return call<{ id: string }>(env, 'POST', `channels/${channel}/messages`, body, true, meter);
  },
  edit(env: Env, channel: string, message: string, body: DiscordMessage, meter?: Meter) {
    return call<{ id: string }>(env, 'PATCH', `channels/${channel}/messages/${message}`, body, true, meter);
  },
  remove(env: Env, channel: string, message: string, meter?: Meter) {
    return call<void>(env, 'DELETE', `channels/${channel}/messages/${message}`, undefined, true, meter);
  },
  /**
   * Pins a message with Discord's own pin route (the old `channels/<id>/pins/<id>` one is deprecated). It needs
   * the Pin Messages permission, which was split out of Manage Messages. One call, never retried: a pin is a
   * courtesy, so a 429 just means try later.
   */
  pin(env: Env, channel: string, message: string, meter?: Meter) {
    return call<void>(env, 'PUT', `channels/${channel}/messages/pins/${message}`, undefined, false, meter, false);
  },
  /**
   * A private message: one call to a person whose channel is cached, two to open it first. A cached channel
   * Discord no longer knows (10003) is forgotten and opened afresh once. A 429 isn't waited out here: it
   * comes back as an error for the queue to hold on. `proceed` says whether the connection is still the one
   * the caller began under; it is asked after each wait on Discord and before anything is written or sent,
   * and when it says no the call stops with `Abandoned`. The message's own POST doesn't read Discord's reply,
   * so the caller can mark it delivered the moment Discord has taken it.
   */
  async dm(env: Env, user: string, message: DiscordMessage, channels: DmChannels, proceed: () => boolean, meter?: Meter): Promise<void> {
    const cached = channels.get(user);
    if (cached) {
      try {
        await call<void>(env, 'POST', `channels/${cached}/messages`, message, false, meter, false);
        return;
      } catch (e) {
        if (!(e instanceof DiscordError && e.code === 10003)) throw e;
        if (!proceed()) throw new Abandoned();
        channels.delete(user);
      }
    }
    const opened = await call<{ id: string }>(env, 'POST', 'users/@me/channels', { recipient_id: user }, false, meter);
    if (!proceed()) throw new Abandoned();
    channels.set(user, opened.id);
    await call<void>(env, 'POST', `channels/${opened.id}/messages`, message, false, meter, false);
  },
  channel(env: Env, channel: string) {
    return call<{ id: string; name?: string; guild_id?: string }>(env, 'GET', `channels/${channel}`);
  },
  guild(env: Env, guild: string) {
    return call<{ id: string; name: string }>(env, 'GET', `guilds/${guild}`);
  },
  roles(env: Env, guild: string) {
    return call<{ id: string; name: string; managed?: boolean; position: number }[]>(env, 'GET', `guilds/${guild}/roles`);
  },
  channels(env: Env, guild: string) {
    return call<{ id: string; name?: string; type: number; position?: number }[]>(env, 'GET', `guilds/${guild}/channels`);
  },
  /**
   * The emojis already fetched in this isolate and still fresh, or null. For an answer that must not wait on
   * Discord (an interaction has three seconds): it renders without custom emojis rather than fetch them.
   */
  cachedEmojis(env: Env): EmojiMap | null {
    return freshEmojis(env);
  },
  /** Custom Application Emojis named `muster_<class|role>`, cached per Worker isolate. */
  async emojis(env: Env, meter?: Meter, refused = false): Promise<EmojiMap> {
    if (!botReady(env) || !env.DISCORD_CLIENT_ID) return {};
    const now = Date.now();
    const known = freshEmojis(env);
    if (known) return known;
    try {
      const res = await call<{ items?: { id: string; name: string }[] }>(
        env,
        'GET',
        `applications/${env.DISCORD_CLIENT_ID}/emojis`,
        undefined,
        false,
        meter,
      );
      const map: EmojiMap = {};
      for (const e of res.items ?? []) {
        if (e.name.startsWith('muster_')) map[e.name.slice('muster_'.length)] = { id: e.id, name: e.name };
      }
      cachedEmojis = { app: env.DISCORD_CLIENT_ID, origin: env.DISCORD_ORIGIN, at: now, map };
      return map;
    } catch (e) {
      // A caller that asks (`refused`) hears of a refused token, since it must stop; any other trouble, and a
      // refusal nobody asked about, just means no custom emojis.
      if (refused && e instanceof DiscordError && e.status === 401) throw e;
      return {};
    }
  },
};
