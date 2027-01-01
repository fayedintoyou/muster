import * as Result from 'effect/Result';
import { teamAncestors, type Team } from './team';
import { parseDate } from './time';
import { type Validation, cleanText } from './validate';

// The widest layouts a channel can have: one schedule message, or a card per raid night.
export type BotLayout = 'board' | 'cards';

/** What a connect code asks for when it is made: left out is the schedule. */
export function validateLayout(input: unknown): Validation<BotLayout> {
  if (input === undefined || input === null) return Result.succeed('board');
  if (typeof input !== 'object' || Array.isArray(input)) return Result.fail('Pick the schedule or a card per raid.');
  const layout = (input as Record<string, unknown>).layout;
  if (layout === undefined) return Result.succeed('board');
  return layout === 'board' || layout === 'cards' ? Result.succeed(layout) : Result.fail('Pick the schedule or a card per raid.');
}

/** A first connection's settings: a schedule board in the connected channel, or cards when asked for. */
export function firstSettings(layout: BotLayout, channel: string): BotSettings {
  return { ...DEFAULT_SETTINGS, pings: {}, channels: {}, ...(layout === 'board' ? { boards: [channel] } : {}) };
}


// The bot's settings for one poll: which Discord server and channel its raid posts go to, and the guild's
// own choices about when posts go up, reminders, and who each raid pings. Every choice has a default and
// each guild can change it; none are decided by muster.

export interface BotLink {
  guild: string;
  guildName: string;
  channel: string;
  channelName: string;
  /** The Discord account that connected it. */
  by: string;
  at: number;
  settings: BotSettings;
}

export interface BotSettings {
  /** Manual announcements only. Until customized the composer offers signup channels. */
  announcementChannels?: string[];
  /** Days before a night that its post goes up. */
  lead: number;
  /** Minutes before a night that those coming are reminded in the channel. 0: no reminder. */
  remind: number;
  /** Hours before a night that people in the raid who haven't answered get a private nudge. 0: none. */
  nudge: number;
  /** Who a new post pings, by raid ('raid' or a team's id): a role's id, 'members' or 'none'. */
  pings: Record<string, string>;
  /** Optional channel override per raid ('raid' or a team's id); omitted uses the poll's connected channel. */
  channels?: Record<string, string>;
  /**
   * Channels whose posts are one living board message instead of a card per night (see
   * docs/ux/discord-board.md). Each is the poll's connected channel or one of the `channels` overrides.
   * Left out or empty: every channel gets cards, as before. 
   */
  boards?: string[];
  /** Show all guild-wide events and each team's next raid in the main channel. Team channels show all their raids. */
  featured?: boolean;
}

export const LEAD_DAYS = [1, 2, 3, 4, 5, 6, 7];
export const REMIND_MINUTES = [0, 15, 30, 60, 120];
export const NUDGE_HOURS = [0, 12, 24, 48];

/** The most board channels one poll can name; it also bounds the list a request may carry. */
export const MAX_BOARDS = 25;

export const DEFAULT_SETTINGS: BotSettings = { lead: 6, remind: 0, nudge: 0, pings: {}, channels: {} };

/** Ids Discord uses for servers, channels, roles and people. */
export const SNOWFLAKE = /^\d{5,25}$/;

/** Who a raid's new posts ping: its team's people linked to Discord unless the guild picked otherwise. */
export function pingOf(settings: BotSettings, owner: string): string {
  return settings.pings[owner] ?? 'members';
}

/** Which channel a raid's new posts go to: explicit override, nearest configured ancestor, then the guild default. */
export function channelOf(link: Pick<BotLink, 'channel' | 'settings'>, owner: string, teams: Team[] = []): string {
  const channels = link.settings.channels;
  if (channels?.[owner]) return channels[owner];
  if (channels && teams.length) {
    for (const parent of teamAncestors(owner, teams)) if (channels[parent]) return channels[parent];
  }
  return link.channel;
}

/** Whether a channel is one this poll's raids go to: its connected channel or a team's override. */
export function postsTo(link: Pick<BotLink, 'channel' | 'settings'>, channel: string): boolean {
  return channel === link.channel || Object.values(link.settings.channels ?? {}).includes(channel);
}

/**
 * The settings for a poll that connects again, in `mainChannel`: a main channel that had a board keeps one in the new
 * channel, and any board whose channel is no longer the main channel or an override is taken out.
 */
export function movedSettings(settings: BotSettings, before: string, mainChannel: string): BotSettings {
  const boards = settings.boards;
  if (!boards || before === mainChannel || !boards.includes(before)) return withKnownBoards(settings, mainChannel);
  // The old main channel keeps its board only while a team still posts there.
  const stillPosted = Object.values(settings.channels ?? {}).includes(before);
  const kept = boards.filter((ch) => ch !== before || stillPosted);
  return withKnownBoards({ ...settings, boards: kept.includes(mainChannel) ? kept : [...kept, mainChannel] }, mainChannel);
}

/** The settings with any board whose channel is no longer the main channel or an override taken out. */
export function withKnownBoards(settings: BotSettings, mainChannel: string): BotSettings {
  if (!settings.boards) return settings;
  const known = new Set([mainChannel, ...Object.values(settings.channels ?? {})]);
  const { boards: _before, featured, ...rest } = settings;
  const boards = settings.boards.filter((ch) => known.has(ch));
  return boards.length ? { ...rest, boards, ...(featured && boards.includes(mainChannel) ? { featured: true } : {}) } : rest;
}

/**
 * Checks and merges a settings change into the stored settings; a field the change leaves out keeps its stored
 * value. `mainChannel` is the poll's connected channel, which a board may be in beside the overrides; left out,
 * only an override channel can be a board.
 *
 * `boards` follows the same rule as `pings` and `channels`: absent keeps what is stored (so the page, which
 * doesn't know the field, can't erase it by saving another setting), and `[]` clears it. A board is dropped
 * when its channel is no longer the main channel or an override, so removing an override removes its board;
 * a request that names a channel that isn't one is refused.
 */
export function validateBotSettings(
  input: unknown,
  owners: ReadonlySet<string>,
  before: BotSettings,
  mainChannel?: string,
): Validation<BotSettings> {
  if (!input || typeof input !== 'object') return Result.fail('Missing the settings.');
  const raw = input as Record<string, unknown>;
  const pick = (value: unknown, fallback: number) => (value === undefined ? fallback : Number(value));
  const lead = pick(raw.lead, before.lead);
  if (!LEAD_DAYS.includes(lead)) return Result.fail('Posts go up 1 to 7 days ahead.');
  const remind = pick(raw.remind, before.remind);
  if (!REMIND_MINUTES.includes(remind)) return Result.fail('Unknown reminder time.');
  const nudge = pick(raw.nudge, before.nudge);
  if (!NUDGE_HOURS.includes(nudge)) return Result.fail('Unknown nudge time.');
  const pings: Record<string, string> = {};
  for (const [owner, ping] of Object.entries({ ...before.pings, ...(raw.pings && typeof raw.pings === 'object' ? raw.pings : {}) })) {
    if (!owners.has(owner)) continue;
    if (ping !== 'members' && ping !== 'none' && !(typeof ping === 'string' && SNOWFLAKE.test(ping))) {
      return Result.fail('Ping a role, the raid’s people, or no one.');
    }
    if (ping !== 'members') pings[owner] = ping as string;
  }
  const channels: Record<string, string> = {};
  for (const [owner, ch] of Object.entries({
    ...(before.channels ?? {}),
    ...(raw.channels && typeof raw.channels === 'object' ? raw.channels : {}),
  })) {
    if (!owners.has(owner)) continue;
    if (ch === '' || ch === 'default' || ch === null) continue;
    if (!(typeof ch === 'string' && SNOWFLAKE.test(ch))) {
      return Result.fail('Pick a Discord channel or the default.');
    }
    channels[owner] = ch;
  }
  const known = new Set([...(mainChannel ? [mainChannel] : []), ...Object.values(channels)]);
  let boards: string[] = [];
  if (raw.boards === undefined) {
    boards = (before.boards ?? []).filter((ch) => known.has(ch));
  } else {
    if (!Array.isArray(raw.boards) || raw.boards.length > MAX_BOARDS) return Result.fail('Pick up to 25 Discord channels for a schedule board.');
    for (const ch of raw.boards) {
      if (!(typeof ch === 'string' && SNOWFLAKE.test(ch))) return Result.fail('Pick Discord channels for a schedule board.');
      if (!known.has(ch)) return Result.fail('A schedule board goes in the connected channel or a team’s own channel.');
      if (!boards.includes(ch)) boards.push(ch);
    }
  }
  // An absent or empty list is left out, so settings stored before the field existed come back unchanged.
  const featured = raw.featured === undefined ? before.featured : raw.featured;
  if (featured !== undefined && typeof featured !== 'boolean') return Result.fail('Choose whether to show team rosters.');
  const selected = raw.announcementChannels ?? before.announcementChannels;
  if (selected !== undefined && (!Array.isArray(selected) || selected.length > 500 ||
    selected.some(id => typeof id !== 'string' || !SNOWFLAKE.test(id)))) return Result.fail('Choose Discord channels for announcements.');
  return Result.succeed({ lead, remind, nudge, pings, channels, ...(selected ? { announcementChannels: [...new Set<string>(selected)] } : {}), ...(featured && mainChannel && boards.includes(mainChannel) ? { featured: true } : {}), ...(boards.length ? { boards } : {}) });
}

/** The most characters an officer's message to post with the raid nights can have. */
export const WORDS_MAX = 1000;

/** A message of the officer's own, posted in one channel after the raid nights, optionally pinging one role. */
export interface Words {
  words: string;
  /** A channel this poll posts to. */
  channel: string;
  /** A role's id, or 'none'. */
  ping: string;
}

/**
 * Checks an officer's message to go up with the raid nights, or null when there is none. The words keep their line
 * breaks and lose other control characters; the channel is one this poll posts to (the connected one when left out);
 * the ping is `none` or a role's id, never the server's own id, which is the role that reaches everyone.
 */
export function validateWords(input: unknown, link: Pick<BotLink, 'guild' | 'channel' | 'settings'>): Validation<Words | null> {
  if (input === undefined || input === null) return Result.succeed(null);
  if (typeof input !== 'object' || Array.isArray(input)) return Result.fail('Missing the message.');
  const raw = input as Record<string, unknown>;
  const words = cleanText(raw.words, Infinity);
  if (!words) return Result.fail('Write the message first.');
  if (words.length > WORDS_MAX) return Result.fail(`Keep the message to ${WORDS_MAX} characters.`);
  const channel = raw.channel === undefined || raw.channel === '' ? link.channel : raw.channel;
  if (typeof channel !== 'string' || !postsTo(link, channel)) return Result.fail('Pick a channel the raid nights are posted in.');
  const ping = raw.ping === undefined || raw.ping === '' ? 'none' : raw.ping;
  if (ping !== 'none' && !(typeof ping === 'string' && SNOWFLAKE.test(ping))) return Result.fail('Ping a role, or no one.');
  if (ping === link.guild) return Result.fail('Ping a role, or no one: the server’s own role reaches everyone.');
  return Result.succeed({ words, channel, ping });
}

/** The most nights one announcement can name. */
export const ANNOUNCE_NIGHTS = 8;

/** The most announcements and messages that wait to go up in one channel; a sixth is refused until one has gone. */
export const WORDS_QUEUE = 5;

/** One raid night an announcement names. */
export interface NightRef {
  owner: string;
  night: string;
}

/** An announcement: some raid nights, words and one role to ping, for one channel. Either the words or a night may be empty, not both. */
export interface Announcement {
  words: string;
  nights: NightRef[];
  channel: string;
  /** A role's id, or 'none'. */
  ping: string;
}

const NIGHT_REF = /^[a-z0-9]{4,8}$/;

/**
 * Checks an announcement from the guild tab: the words as `validateWords` cleans them (but they may be empty when a night
 * is named), at most `ANNOUNCE_NIGHTS` nights with duplicates dropped, a signup channel or a server-verified chat, and a role or no one.
 * Whether the nights are still coming up is the Worker's check, with `announceable`.
 */
export function validateAnnouncement(input: unknown, link: Pick<BotLink, 'guild' | 'channel' | 'settings'>, verifiedChat?: string): Validation<Announcement> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return Result.fail('Write a message or pick a raid first.');
  const raw = input as Record<string, unknown>;
  const words = cleanText(raw.words, Infinity);
  if (words.length > WORDS_MAX) return Result.fail(`Keep the message to ${WORDS_MAX} characters.`);
  if (raw.nights !== undefined && !Array.isArray(raw.nights)) return Result.fail('Pick raid nights from the list.');
  const given = (raw.nights as unknown[] | undefined) ?? [];
  if (given.length > ANNOUNCE_NIGHTS * 2) return Result.fail(`Pick up to ${ANNOUNCE_NIGHTS} nights.`);
  const nights: NightRef[] = [];
  for (const n of given) {
    const o = n && typeof n === 'object' ? (n as Record<string, unknown>) : null;
    if (!o || typeof o.owner !== 'string' || typeof o.night !== 'string' || !NIGHT_REF.test(o.owner) || !parseDate(o.night)) {
      return Result.fail('Pick raid nights from the list.');
    }
    if (!nights.some((x) => x.owner === o.owner && x.night === o.night)) nights.push({ owner: o.owner, night: o.night });
  }
  if (nights.length > ANNOUNCE_NIGHTS) return Result.fail(`Pick up to ${ANNOUNCE_NIGHTS} nights.`);
  const hasRoster = typeof raw.rosterKey === 'string' && !!raw.rosterKey;
  if (!hasRoster && !words && !nights.length) return Result.fail('Write a message or pick a raid first.');
  const channel = raw.channel === undefined || raw.channel === '' ? link.channel : raw.channel;
  if (typeof channel !== 'string' || (link.settings.announcementChannels && !link.settings.announcementChannels.includes(channel)) || (!postsTo(link, channel) && channel !== verifiedChat)) return Result.fail('Choose a Discord channel.');
  const ping = raw.ping === undefined || raw.ping === '' ? 'none' : raw.ping;
  if (ping !== 'none' && !(hasRoster && ping === 'roster') && !(typeof ping === 'string' && SNOWFLAKE.test(ping))) return Result.fail('Ping a role, or no one.');
  if (ping === link.guild) return Result.fail('Ping a role, or no one: the server’s own role reaches everyone.');
  return Result.succeed({ words, nights, channel, ping });
}
