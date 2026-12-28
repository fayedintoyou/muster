import { postsTo } from '../src/core/bot';
import { parseManageId } from '../src/core/manage';
import { rpc } from './rpc';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import { ID_PATTERN } from './crypto';
import { auth, error, fromFailure, json } from './http';
import { botReady, discord } from './discord-api';
import { RAIDER_WELCOME, parseCustomId, parseOnboardId } from '../src/core/card';
import { DISCORD_AHEAD_MS, parseAnnounceOpenId, parseBoardOpenId, parseBoardSelectId, parseEntryValue, parsePanelId } from '../src/core/discordBoard';
import type { PressReply } from './poll-object';
import { craft } from './crafting/handlers';
import type { Interaction as CraftInteraction } from './crafting/discord';

// Discord sends slash commands and button presses here as web requests (POST /discord/interactions), so no
// bot program has to keep running. Each request is signed with the app's Ed25519 key, checked against the
// raw body before anything else is read.

const PING = 1;
const COMMAND = 2;
const COMPONENT = 3;
const AUTOCOMPLETE = 4;
const MODAL_SUBMIT = 5;
const PONG = 1;
const REPLY = 4;
const UPDATE = 7;
const MODAL = 9;
const EPHEMERAL = 64;

function hex(text: string): Uint8Array | null {
  if (!/^(?:[0-9a-f]{2})+$/i.test(text)) return null;
  return new Uint8Array(text.match(/../g)!.map((h) => parseInt(h, 16)));
}

async function verified(env: Env, request: Request, body: string): Promise<boolean> {
  const signature = hex(request.headers.get('x-signature-ed25519') ?? '');
  const timestamp = request.headers.get('x-signature-timestamp') ?? '';
  const key = hex(env.DISCORD_PUBLIC_KEY ?? '');
  if (!signature || !timestamp || !key) return false;
  // Discord sends each interaction as it happens; an old one is a replay.
  if (!(Math.abs(Date.now() / 1000 - Number(timestamp)) <= 5 * 60)) return false;
  try {
    const publicKey = await crypto.subtle.importKey('raw', key, { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'Ed25519' }, publicKey, signature, new TextEncoder().encode(timestamp + body));
  } catch {
    return false;
  }
}

const say = (content: string) => json({ type: REPLY, data: { content, flags: EPHEMERAL, allowed_mentions: { parse: [] } } });

interface InteractionUser {
  id: string;
  username?: string;
  global_name?: string | null;
}

interface Interaction {
  id?: string;
  application_id?: string;
  token?: string;
  type: number;
  guild_id?: string;
  channel_id?: string;
  member?: { nick?: string | null; user?: InteractionUser };
  user?: InteractionUser;
  data?: {
    name?: string;
    custom_id?: string;
    values?: string[];
    options?: { name: string; value?: string; options?: { name: string; value?: string | number }[] }[];
    components?: { components?: { custom_id?: string; value?: string }[] }[];
  };
}

function actorOf(i: Interaction): { id: string; name: string } | null {
  const u = i.member?.user ?? i.user;
  if (!u?.id) return null;
  const name = (i.member?.nick || u.global_name || u.username || 'Raider').trim();
  return { id: u.id, name };
}

/** What the Durable Object answered, in Discord's words: a modal, an update of the message pressed, or a new private message. */
function responseFor(result: PressReply): Response {
  if ('modal' in result) return json({ type: MODAL, data: result.modal });
  if ('card' in result) return json({ type: UPDATE, data: result.card });
  // A press on someone's own "how late?", "which spec?" or "which character?" row replaces that row.
  if ('replace' in result) return json({ type: UPDATE, data: result.replace });
  return json({ type: REPLY, data: result.reply });
}

/** Discord keeps a custom id to 100 characters; anything longer didn't come from a muster button. */
const MAX_ID = 100;

/** The night a board's menu choice or one-night button names, with the channel the board is in. */
function boardChoice(id: string, values: string[] | undefined): { channel: string; owner: string; night: string; poll: string } | null {
  const menu = parseBoardSelectId(id);
  if (menu) {
    const night = typeof values?.[0] === 'string' ? parseEntryValue(values[0]) : null;
    return night && { channel: menu.channel, ...night };
  }
  return parseBoardOpenId(id);
}

export function origin(env: Env, url: URL): string {
  return env.SITE_ORIGIN ?? url.origin;
}

export const interactions = Effect.fnUntraced(function* (request: Request, env: Env, url: URL, ctx: Pick<ExecutionContext, 'waitUntil'>): Effect.fn.Return<Response> {
  if (request.method !== 'POST') return error(405, 'Method not allowed.');
  const body = yield* Effect.promise(() => request.text());
  if (!(yield* Effect.promise(() => verified(env, request, body)))) return new Response('Bad signature.', { status: 401 });
  let i: Interaction;
  try {
    i = JSON.parse(body);
  } catch {
    return error(400, 'Expected JSON.');
  }
  if (i.type === PING) return json({ type: PONG });

  // Crafting's: the `/craft` command, its autocomplete, and any button or form whose id starts with `craft:`.
  // Nothing of muster's own starts that way, and no id carries a server's id: the object is chosen by the
  // interaction's own `guild_id`.
  const own = i.data?.custom_id ?? '';
  if (
    ((i.type === COMMAND || i.type === AUTOCOMPLETE) && i.data?.name === 'craft') ||
    ((i.type === COMPONENT || i.type === MODAL_SUBMIT) && own.startsWith('craft:') && own.length <= MAX_ID)
  ) {
    return json(yield* craft(env, i as unknown as CraftInteraction, origin(env, url), (work) => ctx.waitUntil(work)));
  }
  const { guild_id: guildId, channel_id: channelId } = i;
  const actor = actorOf(i);
  if (!actor) return say('Something went wrong. Try again.');
  const user = actor.id;

  // Only a new private reply owns a disposable original. Updates may target the public
  // post, and a refresh of a private message keeps the timer it already has.
  const answer = (result: PressReply) => {
    if ('reply' in result && result.snapshot && result.reply.flags === EPHEMERAL &&
        i.id && i.token && i.application_id === env.DISCORD_CLIENT_ID) {
      const { id, token } = i;
      const opened = Number(request.headers.get('x-signature-timestamp')) * 1000;
      // Failure to schedule must never delay or lose a signup response.
      ctx.waitUntil(Promise.resolve().then(() =>
        env.GUILDS.getByName(`roster-reply:${id}`).expireRoster(token, opened),
      ).catch(() => {}));
    }
    return responseFor(result);
  };

  const control = i.data?.custom_id ?? '';
  const postMenu = i.type === COMMAND && i.data?.name === 'raider-menu';
  const help = (i.type === COMMAND && i.data?.name === 'raider-help') || (i.type === COMPONENT && control === 'raider-help');
  const shortcut = i.type === COMPONENT && (control === 'raider-mine' || control === 'raider-signups');
  const launch = shortcut || help || (i.type === COMMAND && i.data?.name === 'raider') || (i.type === COMPONENT && control === 'raider');
  if (postMenu || launch || ((i.type === COMPONENT || i.type === MODAL_SUBMIT) && control.startsWith('r:') && control.length <= MAX_ID)) {
    if (!guildId || !channelId) return say('Use this in your guild’s raid channel.');
    const pollId = yield* rpc(() => env.GUILDS.getByName(guildId).pollFor(channelId, true));
    if (!pollId) return say('Open the Raider menu in a connected raid channel.');
    if (postMenu) {
      // Discord restricts this command to event managers. Never include the caller’s own menu here.
      return json({
        type: REPLY,
        data: {
          content: [
            '**Raid signups**',
            RAIDER_WELCOME,
            'New here? Choose **Getting started**. Both buttons open privately.',
          ].join('\n\n'),
          components: [{ type: 1, components: [
            { type: 2, style: 1, label: 'Raider menu', custom_id: 'raider' },
            { type: 2, style: 2, label: 'Getting started', custom_id: 'raider-help' },
          ] }],
          allowed_mentions: { parse: [] },
        },
      });
    }
    const hub = env.POLLS.getByName(pollId);
    const fields =
      i.type === MODAL_SUBMIT
        ? Object.fromEntries(
            (i.data?.components ?? []).flatMap((row) => row.components ?? []).map((c) => [c.custom_id ?? '', c.value ?? '']),
          )
        : undefined;
    if (control === 'r:addaway' && fields)
      return answer(
        yield* rpc(() => hub.awayFromDiscord(actor, guildId, { add: { first: fields.first, last: fields.last, note: fields.note } })),
      );
    const result = yield* rpc(() => hub.raiderMenu(actor, guildId, shortcut ? control.slice(7) : help ? 'help' : launch ? 'home' : control.slice(2), i.data?.values?.[0], fields));
    // Public launch buttons always create a private reply. Only private controls may edit their message.
    return answer(launch && 'replace' in result ? { reply: result.replace } : result);
  }

  if (i.type === COMMAND && i.data?.name === 'muster') {
    const sub = i.data.options?.[0];
    if (!guildId || !channelId) return say('Use this in the server channel where raid posts should go.');
    const option = (name: string) => sub?.options?.find((o) => o.name === name)?.value;
    if (sub?.name === 'event') return yield* makeEvent(env, guildId, channelId, option);
    if (sub?.name !== 'connect') return say('Try `/muster connect` with the code from your guild chart’s guild tab.');
    const code = String(option('code') ?? '').trim();
    const m = code.match(/^([a-z0-9]{8})-([\w-]{12})$/);
    if (!m || !ID_PATTERN.test(m[1])) return say('That doesn’t look like a muster code. Copy it again from the guild tab.');
    // Names for the guild tab. A channel the bot can't see means it can't post there either.
    const lookup = yield* Effect.result(Effect.all([
      Effect.tryPromise(() => discord.guild(env, guildId)),
      Effect.tryPromise(() => discord.channel(env, channelId)),
    ], { concurrency: 2 }));
    if (Result.isFailure(lookup)) {
      return say('muster can’t see this channel. Give the muster role permission to view the channel, send messages and embed links here, then try again.');
    }
    const [{ name: guildName }, channel] = lookup.success;
    const channelName = channel.name ?? '';
    const result = yield* rpc(() => env.POLLS.getByName(m[1]).botConnect(
      m[2],
      { guild: guildId, guildName, channel: channelId, channelName, by: user },
      origin(env, url),
    ));
    if (!result.ok) return say(result.error);
    yield* rpc(() => env.GUILDS.getByName(guildId).link(channelId, m[1]));
    const title = result.title.replace(/[*_~`|]/g, '');
    return json({
      type: REPLY,
      data: {
        content:
          result.layout === 'board'
            ? `Connected. The schedule goes up here in a moment, and it keeps itself up to date.`
            : `Connected: raid posts for **${title}** go here. Each night’s post goes up ahead of time with sign-up buttons; change timing, channels, reminders and pings on the guild tab.`,
        allowed_mentions: { parse: [] },
      },
    });
  }

  if (i.type === COMMAND && i.data?.name === 'who') {
    if (!guildId || !channelId) return say('Use this in your guild’s server channel.');
    const option = (name: string) => {
      const value = i.data?.options?.find((o) => o.name === name)?.value;
      return value === undefined ? undefined : String(value);
    };
    const asked = { name: option('name'), member: option('member') };
    if (asked.name !== undefined && asked.member !== undefined) return say('Give a **name** or a **member**, not both.');
    const pollId = yield* rpc(() => env.GUILDS.getByName(guildId).pollFor(channelId));
    if (!pollId) return say('muster can’t tell which guild this is for. Use /who in a connected raid channel.');
    return answer(yield* rpc(() => env.POLLS.getByName(pollId).whoFromDiscord(actor, guildId, asked)));
  }

  if (i.type === COMMAND && i.data?.name === 'away') {
    if (!guildId || !channelId) return say('Use this in your guild’s server channel.');
    const option = (name: string) => i.data?.options?.find((o) => o.name === name)?.value;
    const pollId = yield* rpc(() => env.GUILDS.getByName(guildId).pollFor(channelId));
    if (!pollId) return say('This server isn’t connected to a guild availability chart yet.');
    const text = (name: string) => (option(name) === undefined ? undefined : String(option(name)));
    return answer(yield* rpc(() => env.POLLS.getByName(pollId).awayFromDiscord(actor, guildId, { add: { first: text('first') ?? '', last: text('last'), note: text('note') } })));
  }

  if (i.type === COMPONENT && i.data?.custom_id) {
    const id = i.data.custom_id;
    // A remove button on /away's reply. Who presses it is who it removes for; the id only names the dates.
    if (id.startsWith('aw:')) {
      const m = id.length <= MAX_ID ? id.match(/^aw:([a-z0-9]{8}):(\d{4}-\d{2}-\d{2}):(\d{4}-\d{2}-\d{2})$/) : null;
      if (!m || !ID_PATTERN.test(m[1])) return say('That button is from an older muster. Run `/away` again.');
      return answer(yield* rpc(() => env.POLLS.getByName(m[1]).awayFromDiscord(actor, guildId, { remove: { from: m[2], to: m[3] } })));
    }
    const onboard = parseOnboardId(id);
    if (onboard) {
      return answer(yield* rpc(() => env.POLLS.getByName(onboard.poll).onboard(actor, onboard, i.data?.values?.[0], guildId)));
    }
    // The schedule board: its menu or one-night button opens a night as a private panel.
    if (id.startsWith('bs:')) {
      const choice = id.length <= MAX_ID ? boardChoice(id, i.data.values) : null;
      if (!choice) return say('That menu is from an older muster. Open the guild hub instead.');
      return answer(yield* rpc(() => env.POLLS.getByName(choice.poll).openNight(actor, { guild: guildId, channel: choice.channel }, choice.owner, choice.night)));
    }
    // A night's button on an officer's announcement: its panel, from the linked server.
    if (id.startsWith('an:')) {
      const night = id.length <= MAX_ID ? parseAnnounceOpenId(id) : null;
      if (!night) return say('That button is from an older muster. Open the guild hub instead.');
      return answer(yield* rpc(() => env.POLLS.getByName(night.poll).openAnnounced(actor, guildId, night.owner, night.night)));
    }
    // An organizer's Manage signups views, on their private panel.
    if (id.startsWith('ms:')) {
      const press = id.length <= MAX_ID ? parseManageId(id) : null;
      if (!press) return say('That button is from an older muster. Open the night again.');
      return answer(yield* rpc(() => env.POLLS.getByName(press.poll).manageSignups(actor, guildId, press, i.data?.values?.[0])));
    }
    // Featured buttons start a private panel. Never replace the public post with personal data.
    if (id.startsWith('f:')) {
      const panel = id.length <= MAX_ID ? parsePanelId('b:' + id.slice(2)) : null;
      if (!panel || !['in', 'late', 'tentative', 'out', 'refresh'].includes(panel.press))
        return say('Open the current schedule instead.');
      const result = yield* rpc(() => env.POLLS.getByName(panel.poll).press(actor, panel.owner, panel.night, panel.press, 'panel', guildId));
      // A featured signup can start with a private question that turns into the roster in place.
      return answer('replace' in result ? { snapshot: true, reply: { ...result.replace, flags: EPHEMERAL } } : result);
    }
    // A press on a private panel.
    if (id.startsWith('b:')) {
      const panel = id.length <= MAX_ID ? parsePanelId(id) : null;
      if (!panel) return say('That button is from an older muster. Open the guild hub instead.');
      return answer(yield* rpc(() => env.POLLS.getByName(panel.poll).press(actor, panel.owner, panel.night, panel.press, 'panel', guildId)));
    }
    const parsed = parseCustomId(id);
    if (!parsed) return say('That button is from an older muster. Open the guild hub instead.');
    return answer(yield* rpc(() => env.POLLS.getByName(parsed.poll).press(actor, parsed.owner, parsed.night, parsed.press)));
  }

  if (i.type === MODAL_SUBMIT && i.data?.custom_id) {
    const id = i.data.custom_id;
    const note = () => i.data?.components?.flatMap((row) => row.components ?? []).find((c) => c.custom_id === 'note')?.value ?? '';
    // The note form a panel opened is answered on the panel (an update is valid for a form opened from a component).
    const panel = id.startsWith('b:') && id.length <= MAX_ID ? parsePanelId(id) : null;
    if (panel && panel.press === 'note') {
      return answer(yield* rpc(() => env.POLLS.getByName(panel.poll).saveSignupNote(actor, panel.owner, panel.night, note(), 'panel', guildId)));
    }
    const parsed = parseCustomId(id);
    if (!parsed || parsed.press !== 'note') return say('That form is from an older muster. Try again.');
    const result = yield* rpc(() => env.POLLS.getByName(parsed.poll).saveSignupNote(actor, parsed.owner, parsed.night, note()));
    if ('reply' in result) return json({ type: REPLY, data: result.reply });
    return say('Saved.');
  }

  return say('muster doesn’t know that one.');
});

/** `/muster event`: a one-off event for the poll this server's channel posts for. Its post follows in a moment. */
const makeEvent = Effect.fnUntraced(function* (env: Env, guild: string, channel: string, option: (name: string) => string | number | undefined): Effect.fn.Return<Response> {
  const pollId = yield* rpc(() => env.GUILDS.getByName(guild).pollFor(channel));
  if (!pollId) return say('This server isn’t connected to a guild availability chart yet. Use `/muster connect` with the code from the guild tab first.');
  const text = (name: string) => (option(name) === undefined ? undefined : String(option(name)));
  const number = (name: string) => (option(name) === undefined ? undefined : Number(option(name)));
  const result = yield* rpc(() => env.POLLS.getByName(pollId).botEvent(guild, {
    name: text('name') ?? '',
    date: text('date') ?? '',
    time: text('time') ?? '',
    minutes: number('length'),
    size: number('size'),
    team: text('team'),
    repeat: text('repeat') === 'weekly' ? 'weekly' : undefined,
    note: text('note'),
  }));
  if (!result.ok) return say(result.error);
  const s = Math.floor(result.event.at / 1000);
  const cadence = result.event.repeat === 'weekly' ? ' (every week)' : '';
  const opens = result.event.at - DISCORD_AHEAD_MS;
  const when = opens > Date.now() ? `seven days before it starts (<t:${Math.ceil(opens / 1000)}:F>)` : 'in a moment';
  return json({
    type: REPLY,
    data: {
      content: `Made **${result.title.replace(/[*_~`|]/g, '')}**${cadence} for <t:${s}:F> (<t:${s}:R>). Its sign-up post goes up in the raid channel ${when}; change it on the raids tab.`,
      flags: EPHEMERAL,
      allowed_mentions: { parse: [] },
    },
  });
});

/** /api/polls/:id/bot…, for organizers: the code, the settings and roles, posting now, disconnecting. */
export const botApi = Effect.fnUntraced(function* (request: Request, env: Env, id: string, rest: string[], body: () => Effect.Effect<Record<string, unknown>, Response>): Effect.fn.Return<Response, Response> {
  const poll = env.POLLS.getByName(id);
  const admin = auth(request).admin;
  const method = request.method;
  if (rest.length === 0) {
    if (method === 'GET') {
      const info = yield* rpc(() => poll.botInfo(admin));
      if (!info.ok) return fromFailure(info);
      let roles: { id: string; name: string }[] = [];
      let channels: { id: string; name: string }[] = [];
      const link = info.link;
      if (link && botReady(env)) {
        const [rList, cList] = yield* Effect.promise(() => Promise.all([
          discord.roles(env, link.guild).catch(() => null),
          discord.channels(env, link.guild).catch(() => null),
        ]));
        if (rList) {
          roles = rList
            .filter((r) => !r.managed && r.id !== link.guild)
            .sort((a, b) => b.position - a.position)
            .map((r) => ({ id: r.id, name: r.name }));
        }
        if (cList) {
          channels = cList
            .filter((c) => c.type === 0 || c.type === 5)
            .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
            .map((c) => ({ id: c.id, name: c.name ?? c.id }));
        }
      }
      return json({ link: info.link, problem: info.problem, roles, channels, ready: botReady(env), invite: invite(env) });
    }
    if (method === 'PUT') {
      const input = yield* body();
      const result = yield* rpc(() => poll.botSettings(admin, input));
      if (!result.ok) return fromFailure(result);
      const allChannels = [result.link.channel, ...Object.values(result.link.settings.channels ?? {})];
      yield* rpc(() => env.GUILDS.getByName(result.link.guild).link(allChannels, id));
      return json({ link: result.link });
    }
    if (method === 'DELETE') {
      const result = yield* rpc(() => poll.botDisconnect(admin));
      if (!result.ok) return fromFailure(result);
      const { guild } = result;
      if (guild) yield* rpc(() => env.GUILDS.getByName(guild).unlink(id));
      return json({ ok: true });
    }
    return error(405, 'Method not allowed.');
  }
  if (rest.length === 1 && rest[0] === 'code' && method === 'POST') {
    // The layout a first connection starts with is optional: a request with no body gets the schedule.
    const input = yield* body();
    const result = yield* rpc(() => poll.botCode(admin, Object.keys(input).length ? input : undefined));
    return result.ok ? json({ code: result.code }) : fromFailure(result);
  }
  if (rest.length === 1 && rest[0] === 'announce' && method === 'POST') {
    const input = yield* body();
    const info = yield* rpc(() => poll.botInfo(admin));
    if (!info.ok) return fromFailure(info);
    const link = info.link;
    if (!link) return error(409, 'Connect Discord first.');
    const channel = input.channel;
    let chat: string | undefined;
    if (typeof channel === 'string' && channel && !postsTo(link, channel)) {
      const list = yield* Effect.promise(() => discord.channels(env, link.guild).catch(() => null));
      if (!list) return error(503, 'Couldn’t check Discord channels. Try again.');
      if (!list.some(c => c.id === channel && (c.type === 0 || c.type === 5))) {
        return error(400, 'Choose a text channel in the connected Discord server.');
      }
      chat = channel;
    }
    const result = yield* rpc(() => poll.botAnnounce(admin, input, { guild: link.guild, chat }));
    return result.ok ? json({ ok: true }) : fromFailure(result);
  }
  if (rest.length === 1 && rest[0] === 'post' && method === 'POST') {
    // A message to go with the posts is optional: a request with no body is the plain post.
    const input = yield* body();
    const result = yield* rpc(() => poll.botPostNow(admin, Object.keys(input).length ? input : undefined));
    return result.ok ? json({ ok: true, ...(result.note ? { note: result.note } : {}) }) : fromFailure(result);
  }
  return error(404, 'Not found.');
});

/**
 * Adding the bot to a server: view channels, send messages, embed links, read message history (to edit its
 * own posts), mention roles that aren't mentionable by everyone, and pin messages (the schedule's).
 */
const PERMISSIONS = (1n << 10n) | (1n << 11n) | (1n << 14n) | (1n << 16n) | (1n << 17n) | (1n << 51n);

function invite(env: Env): string {
  const u = new URL('/oauth2/authorize', 'https://discord.com');
  u.search = new URLSearchParams({
    client_id: env.DISCORD_CLIENT_ID,
    scope: 'bot applications.commands',
    permissions: String(PERMISSIONS),
  }).toString();
  return u.toString();
}
