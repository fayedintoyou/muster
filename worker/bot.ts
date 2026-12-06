import { ID_PATTERN } from './crypto';
import { auth, error, fromFailure, json } from './http';
import { botReady, discord } from './discord-api';
import { parseCustomId, parseOnboardId } from '../src/core/card';

// Discord sends slash commands and button presses here as web requests (POST /discord/interactions), so no
// bot program has to keep running. Each request is signed with the app's Ed25519 key, checked against the
// raw body before anything else is read.

const PING = 1;
const COMMAND = 2;
const COMPONENT = 3;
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

function origin(env: Env, url: URL): string {
  return env.SITE_ORIGIN ?? url.origin;
}

export async function interactions(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method !== 'POST') return error(405, 'Method not allowed.');
  const body = await request.text();
  if (!(await verified(env, request, body))) return new Response('Bad signature.', { status: 401 });
  let i: Interaction;
  try {
    i = JSON.parse(body);
  } catch {
    return error(400, 'Expected JSON.');
  }
  if (i.type === PING) return json({ type: PONG });
  const actor = actorOf(i);
  if (!actor) return say('Something went wrong. Try again.');
  const user = actor.id;

  if (i.type === COMMAND && i.data?.name === 'muster') {
    const sub = i.data.options?.[0];
    if (!i.guild_id || !i.channel_id) return say('Use this in the server channel where raid posts should go.');
    const option = (name: string) => sub?.options?.find((o) => o.name === name)?.value;
    if (sub?.name === 'event') return makeEvent(env, i.guild_id, i.channel_id, option);
    if (sub?.name !== 'connect') return say('Try `/muster connect` with the code from your guild chart’s organizer tab.');
    const code = String(option('code') ?? '').trim();
    const m = code.match(/^([a-z0-9]{8})-([\w-]{12})$/);
    if (!m || !ID_PATTERN.test(m[1])) return say('That doesn’t look like a muster code. Copy it again from the organizer tab.');
    // Names for the organizer tab. A channel the bot can't see means it can't post there either.
    let guildName = '';
    let channelName = '';
    try {
      const [g, c] = await Promise.all([discord.guild(env, i.guild_id), discord.channel(env, i.channel_id)]);
      guildName = g.name;
      channelName = c.name ?? '';
    } catch {
      return say('muster can’t see this channel. Give the muster role permission to view the channel, send messages and embed links here, then try again.');
    }
    const result = await env.POLLS.getByName(m[1]).botConnect(
      m[2],
      { guild: i.guild_id, guildName, channel: i.channel_id, channelName, by: user },
      origin(env, url),
    );
    if (!result.ok) return say(result.error);
    await env.GUILDS.getByName(i.guild_id).link(i.channel_id, m[1]);
    return json({
      type: REPLY,
      data: {
        content: `Connected: raid posts for **${result.title.replace(/[*_~`|]/g, '')}** go here. Each night’s post goes up ahead of time with sign-up buttons; change timing, channels, reminders and pings on the organizer tab.`,
        allowed_mentions: { parse: [] },
      },
    });
  }

  if (i.type === COMPONENT && i.data?.custom_id) {
    const onboard = parseOnboardId(i.data.custom_id);
    if (onboard) {
      const result = await env.POLLS.getByName(onboard.poll).onboard(actor, onboard, i.data.values?.[0]);
      if ('modal' in result) return json({ type: MODAL, data: result.modal });
      if ('card' in result) return json({ type: UPDATE, data: result.card });
      if ('replace' in result) return json({ type: UPDATE, data: result.replace });
      return json({ type: REPLY, data: result.reply });
    }
    const parsed = parseCustomId(i.data.custom_id);
    if (!parsed) return say('That button is from an older muster. Open the guild hub instead.');
    const result = await env.POLLS.getByName(parsed.poll).press(actor, parsed.owner, parsed.night, parsed.press);
    if ('modal' in result) return json({ type: MODAL, data: result.modal });
    if ('card' in result) return json({ type: UPDATE, data: result.card });
    // A press on someone's own "how late?", "which spec?" or "which character?" row replaces that row.
    if ('replace' in result) return json({ type: UPDATE, data: result.replace });
    return json({ type: REPLY, data: result.reply });
  }

  if (i.type === MODAL_SUBMIT && i.data?.custom_id) {
    const parsed = parseCustomId(i.data.custom_id);
    if (!parsed || parsed.press !== 'note') return say('That form is from an older muster. Try again.');
    const note = i.data.components?.flatMap((row) => row.components ?? []).find((c) => c.custom_id === 'note')?.value ?? '';
    const result = await env.POLLS.getByName(parsed.poll).saveSignupNote(actor, parsed.owner, parsed.night, note);
    if ('reply' in result) return json({ type: REPLY, data: result.reply });
    return say('Saved.');
  }

  return say('muster doesn’t know that one.');
}

/** `/muster event`: a one-off event for the poll this server's channel posts for. Its post follows in a moment. */
async function makeEvent(env: Env, guild: string, channel: string, option: (name: string) => string | number | undefined): Promise<Response> {
  const pollId = await env.GUILDS.getByName(guild).pollFor(channel);
  if (!pollId) return say('This server isn’t connected to a guild availability chart yet. Use `/muster connect` with the code from the organizer tab first.');
  const text = (name: string) => (option(name) === undefined ? undefined : String(option(name)));
  const number = (name: string) => (option(name) === undefined ? undefined : Number(option(name)));
  const result = await env.POLLS.getByName(pollId).botEvent(guild, {
    name: text('name') ?? '',
    date: text('date') ?? '',
    time: text('time') ?? '',
    minutes: number('length'),
    size: number('size'),
    team: text('team'),
    repeat: text('repeat') === 'weekly' ? 'weekly' : undefined,
    note: text('note'),
  });
  if (!result.ok) return say(result.error);
  const s = Math.floor(result.event.at / 1000);
  const cadence = result.event.repeat === 'weekly' ? ' (every week)' : '';
  return json({
    type: REPLY,
    data: {
      content: `Made **${result.title.replace(/[*_~`|]/g, '')}**${cadence} for <t:${s}:F> (<t:${s}:R>). Its sign-up post goes up in the raid channel in a moment; change it on the raids tab.`,
      flags: EPHEMERAL,
      allowed_mentions: { parse: [] },
    },
  });
}

/** /api/polls/:id/bot…, for organizers: the code, the settings and roles, posting now, disconnecting. */
export async function botApi(request: Request, env: Env, id: string, rest: string[], body: () => Promise<Record<string, unknown> | Response>): Promise<Response> {
  const poll = env.POLLS.getByName(id);
  const admin = auth(request).admin;
  const method = request.method;
  if (rest.length === 0) {
    if (method === 'GET') {
      const info = await poll.botInfo(admin);
      if (!info.ok) return fromFailure(info);
      let roles: { id: string; name: string }[] = [];
      let channels: { id: string; name: string }[] = [];
      if (info.link && botReady(env)) {
        const [rList, cList] = await Promise.all([
          discord.roles(env, info.link.guild).catch(() => null),
          discord.channels(env, info.link.guild).catch(() => null),
        ]);
        if (rList) {
          roles = rList
            .filter((r) => !r.managed && r.id !== info.link!.guild)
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
      const input = await body();
      if (input instanceof Response) return input;
      const result = await poll.botSettings(admin, input);
      if (!result.ok) return fromFailure(result);
      const allChannels = [result.link.channel, ...Object.values(result.link.settings.channels ?? {})];
      await env.GUILDS.getByName(result.link.guild).link(allChannels, id);
      return json({ link: result.link });
    }
    if (method === 'DELETE') {
      const result = await poll.botDisconnect(admin);
      if (!result.ok) return fromFailure(result);
      if (result.guild) await env.GUILDS.getByName(result.guild).unlink(id);
      return json({ ok: true });
    }
    return error(405, 'Method not allowed.');
  }
  if (rest.length === 1 && rest[0] === 'code' && method === 'POST') {
    const result = await poll.botCode(admin);
    return result.ok ? json({ code: result.code }) : fromFailure(result);
  }
  if (rest.length === 1 && rest[0] === 'post' && method === 'POST') {
    const result = await poll.botPostNow(admin);
    return result.ok ? json({ ok: true }) : fromFailure(result);
  }
  return error(404, 'Not found.');
}

/**
 * Adding the bot to a server: view channels, send messages, embed links, read message history (to edit its
 * own posts), and mention roles that aren't mentionable by everyone.
 */
const PERMISSIONS = (1n << 10n) | (1n << 11n) | (1n << 14n) | (1n << 16n) | (1n << 17n);

function invite(env: Env): string {
  const u = new URL('/oauth2/authorize', 'https://discord.com');
  u.search = new URLSearchParams({
    client_id: env.DISCORD_CLIENT_ID,
    scope: 'bot applications.commands',
    permissions: String(PERMISSIONS),
  }).toString();
  return u.toString();
}
