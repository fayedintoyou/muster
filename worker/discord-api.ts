import * as Effect from 'effect/Effect';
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

// Only an explicit rate limit permits one replay. Each attempt consumes the run's budget.
export function rateLimited<A>(attempt: Effect.Effect<A, unknown>) {
  return Effect.catch(attempt, error => {
    if (!(error instanceof DiscordError) || error.status !== 429) return Effect.fail(error);
    const delay = Math.min(5_000, Math.max(200, error.retryAfter ?? 1_000));
    return Effect.andThen(Effect.sleep(delay), attempt);
  });
}

function call<T>(env: Env, method: string, path: string, body?: unknown, retry = true, meter?: Meter, read = true): Promise<T> {
  const attempt = Effect.tryPromise({
    try: () => request<T>(env, method, path, body, meter, read),
    catch: error => error,
  });
  return Effect.runPromise(retry ? rateLimited(attempt) : attempt);
}

async function request<T>(env: Env, method: string, path: string, body: unknown, meter: Meter | undefined, read: boolean): Promise<T> {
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

/** The calls that put something on Discord or take it off. Private: the alarm reaches them only through `Calls`. */
const send = {
  /**
   * Posts a message. With a `nonce` (at most 25 characters) Discord is asked to answer a second post with the
   * same nonce, from the same bot within a few minutes, with the first message instead of making another: a
   * post whose answer was lost can be sent again without a double.
   */
  post(env: Env, channel: string, message: DiscordMessage, meter: Meter, nonce?: string) {
    const body = nonce ? { ...message, nonce, enforce_nonce: true } : message;
    return call<{ id: string }>(env, 'POST', `channels/${channel}/messages`, body, true, meter);
  },
  edit(env: Env, channel: string, message: string, body: DiscordMessage, meter: Meter) {
    return call<{ id: string }>(env, 'PATCH', `channels/${channel}/messages/${message}`, body, true, meter);
  },
  remove(env: Env, channel: string, message: string, meter: Meter) {
    return call<void>(env, 'DELETE', `channels/${channel}/messages/${message}`, undefined, true, meter);
  },
  // The short-lived interaction token can delete only its own reply here. Never send bot
  // credentials or propagate an exception containing the webhook URL.
  async dismiss(env: Env, token: string, meter: Meter): Promise<void> {
    const path = `/api/v10/webhooks/${env.DISCORD_CLIENT_ID}/${encodeURIComponent(token)}/messages/@original`;
    meter.n++;
    const res = await fetch(new URL(path, env.DISCORD_ORIGIN), {
      method: 'DELETE', redirect: 'manual', signal: AbortSignal.timeout(10_000),
      headers: { 'user-agent': 'DiscordBot (https://muster.fayelore.com, 1)' },
    }).catch(() => { throw new DiscordError(503, 'Could not dismiss the private reply.'); });
    if (res.ok) return;
    const retry = res.status === 429 ? retryAfterMs(await res.json().catch(() => ({})), res.headers.get('retry-after')) : undefined;
    throw new DiscordError(res.status, 'Could not dismiss the private reply.', undefined, retry);
  },
  /**
   * Pins a message with Discord's own pin route (the old `channels/<id>/pins/<id>` one is deprecated). It needs
   * the Pin Messages permission, which was split out of Manage Messages. One call, never retried: a pin is a
   * courtesy, so a 429 just means try later.
   */
  pin(env: Env, channel: string, message: string, meter: Meter) {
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
  async dm(env: Env, user: string, message: DiscordMessage, channels: DmChannels, proceed: () => boolean, meter: Meter): Promise<void> {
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
};

/**
 * A further message after replying to an interaction, through the interaction's own token: no bot token, and
 * good for fifteen minutes. Unlike an edit it pings whoever `mention` lists (and only them). Failing to send
 * it is not an error for the reply that came first, so it never throws.
 */
export async function followUp(
  env: Env,
  interaction: { application_id?: string; token?: string },
  content: string,
  mention: string[],
  meter?: Meter,
): Promise<void> {
  if (!interaction.application_id || !interaction.token) return;
  if (meter) meter.n++;
  const url = new URL(`/api/v10/webhooks/${interaction.application_id}/${interaction.token}`, env.DISCORD_ORIGIN);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'DiscordBot (https://muster.fayelore.com, 1)' },
      body: JSON.stringify({ content, allowed_mentions: { parse: [], users: mention } }),
    });
    void response.body?.cancel();
  } catch (e) {
    console.error(e);
  }
}

/**
 * Reads, and the custom emojis. Nothing here writes to a channel: the bot posts, edits, removes, pins and
 * messages only through `Calls`, which an alarm builds from its meter.
 */
export const discord = {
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

/**
 * The connection changed under a run (a disconnect, a reconnect, a move to another channel, or, for work
 * that follows the settings, a settings save) while it waited on Discord: it writes and sends nothing more.
 */
export class Unlinked extends Error {}

/**
 * What a run asks of the connection after each wait on Discord, before it records anything or calls again:
 * `live` for work decided from the run's copy of the settings, `here` for recording something already sent
 * (it stays recorded after a settings save, or the next run would send it again, but not after a disconnect,
 * a reconnect or a move). `regardless` is for work that is done whatever happened to the connection, such as
 * taking down a message the bot posted; every use of it is read in review.
 */
export type Guard = 'live' | 'here' | 'regardless';
export interface Guards {
  live(): boolean;
  here(): boolean;
}

/**
 * One run's way to Discord: it holds the run's meter, so every call is counted. `emojis` is the only call
 * that comes before the run has a connection to check. `under` hands back `Calls` once it has.
 */
export class Wire {
  constructor(
    private readonly env: Env,
    private readonly meter: Meter,
  ) {}

  emojis(refused: boolean): Promise<EmojiMap> {
    return discord.emojis(this.env, this.meter, refused);
  }

  under(guards: Guards): Calls {
    return new Calls(this.env, this.meter, guards);
  }
}

/**
 * Every write the alarm makes to Discord. Each method awaits Discord and then asks the guard the caller
 * named, throwing `Unlinked` when it fails, so the code after the call can't reach storage, or call Discord
 * again, past a connection that changed. A failure of the call itself is thrown as it is, for the caller's
 * own `catch`; one that writes there checks the connection first. `stale` runs when the call went through
 * but the guard fails, for what must still be done about it (a board posted just as the bot disconnected).
 */
export class Calls {
  constructor(
    private readonly env: Env,
    private readonly meter: Meter,
    private readonly guards: Guards,
  ) {}

  /** Calls made so far in this run, for working out what still fits. */
  get spent(): number {
    return this.meter.n;
  }

  private holds(guard: Guard): boolean {
    return guard === 'regardless' || this.guards[guard]();
  }

  private async after<T>(guard: Guard, call: Promise<T>, stale?: (result: T) => void): Promise<T> {
    const result = await call;
    if (!this.holds(guard)) {
      stale?.(result);
      throw new Unlinked();
    }
    return result;
  }

  post(guard: Guard, channel: string, message: DiscordMessage, opts: { nonce?: string; stale?: (sent: { id: string }) => void } = {}) {
    return this.after(guard, send.post(this.env, channel, message, this.meter, opts.nonce), opts.stale);
  }

  edit(guard: Guard, channel: string, message: string, body: DiscordMessage) {
    return this.after(guard, send.edit(this.env, channel, message, body, this.meter));
  }

  remove(guard: Guard, channel: string, message: string) {
    return this.after(guard, send.remove(this.env, channel, message, this.meter));
  }

  dismiss(guard: 'regardless', token: string) {
    return this.after(guard, send.dismiss(this.env, token, this.meter));
  }

  pin(guard: Guard, channel: string, message: string) {
    return this.after(guard, send.pin(this.env, channel, message, this.meter));
  }

  /** `also` is the caller's own test that the message is still wanted; it joins the guard at every step. */
  dm(guard: Guard, user: string, message: DiscordMessage, channels: DmChannels, also: () => boolean = () => true) {
    return this.after(guard, send.dm(this.env, user, message, channels, () => this.holds(guard) && also(), this.meter));
  }
}
