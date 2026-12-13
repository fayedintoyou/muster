import type { DiscordMessage, EmojiMap } from '../src/core/card';
import { retryAfterMs } from '../src/core/outbox';

// The bot's side of Discord's REST API, with its own token. Discord limits each channel to about five
// edits every five seconds; on a 429 this waits as long as Discord asks (a few seconds at most) and tries
// once more.

let cachedEmojis: { app: string; origin: string; at: number; map: EmojiMap } | null = null;
const EMOJI_TTL_MS = 10 * 60_000;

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

/** Counts the fetches one alarm makes, since the Workers Free plan allows 50 in an invocation. */
export interface Meter {
  n: number;
}

/** Where the bot keeps the channel it opened to each person, so the next message to them costs one call. */
export interface DmChannels {
  get(user: string): string | undefined;
  set(user: string, channel: string): void;
  delete(user: string): void;
}

export function botReady(env: Env): boolean {
  return Boolean(env.DISCORD_BOT_TOKEN);
}

async function call<T>(env: Env, method: string, path: string, body?: unknown, retry = true, meter?: Meter): Promise<T> {
  const url = new URL(`/api/v10/${path}`, env.DISCORD_ORIGIN);
  if (meter) meter.n++;
  const response = await fetch(url, {
    method,
    headers: {
      authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
      'content-type': 'application/json',
      'user-agent': 'DiscordBot (https://muster.fayelore.com, 1)',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const detail = (await response.json().catch(() => ({}))) as { message?: string; code?: number };
    const retryAfter = response.status === 429 ? retryAfterMs(detail, response.headers.get('retry-after')) : undefined;
    if (response.status === 429 && retry) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(5_000, Math.max(200, retryAfter ?? 1_000))));
      return call(env, method, path, body, false, meter);
    }
    throw new DiscordError(
      response.status,
      detail.message ?? `Discord said ${response.status}.`,
      typeof detail.code === 'number' ? detail.code : undefined,
      retryAfter,
    );
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

export const discord = {
  post(env: Env, channel: string, message: DiscordMessage, meter?: Meter) {
    return call<{ id: string }>(env, 'POST', `channels/${channel}/messages`, message, true, meter);
  },
  edit(env: Env, channel: string, message: string, body: DiscordMessage, meter?: Meter) {
    return call<{ id: string }>(env, 'PATCH', `channels/${channel}/messages/${message}`, body, true, meter);
  },
  remove(env: Env, channel: string, message: string, meter?: Meter) {
    return call<void>(env, 'DELETE', `channels/${channel}/messages/${message}`, undefined, true, meter);
  },
  /**
   * A private message: one call to a person whose channel is cached, two to open it first. A cached channel
   * Discord no longer knows (10003) is forgotten and opened afresh once. A 429 isn't waited out here: it
   * comes back as an error for the queue to hold on.
   */
  async dm(env: Env, user: string, message: DiscordMessage, channels: DmChannels, meter?: Meter) {
    const cached = channels.get(user);
    if (cached) {
      try {
        return await call<{ id: string }>(env, 'POST', `channels/${cached}/messages`, message, false, meter);
      } catch (e) {
        if (!(e instanceof DiscordError && e.code === 10003)) throw e;
        channels.delete(user);
      }
    }
    const opened = await call<{ id: string }>(env, 'POST', 'users/@me/channels', { recipient_id: user }, false, meter);
    channels.set(user, opened.id);
    return call<{ id: string }>(env, 'POST', `channels/${opened.id}/messages`, message, false, meter);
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
  /** Custom Application Emojis named `muster_<class|role>`, cached per Worker isolate. */
  async emojis(env: Env, meter?: Meter): Promise<EmojiMap> {
    if (!botReady(env) || !env.DISCORD_CLIENT_ID) return {};
    const now = Date.now();
    if (
      cachedEmojis &&
      cachedEmojis.app === env.DISCORD_CLIENT_ID &&
      cachedEmojis.origin === env.DISCORD_ORIGIN &&
      now - cachedEmojis.at < EMOJI_TTL_MS
    ) {
      return cachedEmojis.map;
    }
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
    } catch {
      return {};
    }
  },
};
