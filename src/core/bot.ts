import type { Result } from './validate';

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
   * Left out or empty: every channel gets cards, as before. Nothing reads this yet.
   */
  boards?: string[];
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

/** Which channel a raid's new posts go to: its team override, or the poll's connected channel. */
export function channelOf(link: Pick<BotLink, 'channel' | 'settings'>, owner: string): string {
  return link.settings.channels?.[owner] || link.channel;
}

/** Whether a channel is one this poll's raids go to: its connected channel or a team's override. */
export function postsTo(link: Pick<BotLink, 'channel' | 'settings'>, channel: string): boolean {
  return channel === link.channel || Object.values(link.settings.channels ?? {}).includes(channel);
}

/** The settings with any board whose channel is no longer the main channel or an override taken out. */
export function withKnownBoards(settings: BotSettings, mainChannel: string): BotSettings {
  if (!settings.boards) return settings;
  const known = new Set([mainChannel, ...Object.values(settings.channels ?? {})]);
  const { boards: _before, ...rest } = settings;
  const boards = settings.boards.filter((ch) => known.has(ch));
  return boards.length ? { ...rest, boards } : rest;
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
): Result<BotSettings> {
  if (!input || typeof input !== 'object') return { ok: false, error: 'Missing the settings.' };
  const raw = input as Record<string, unknown>;
  const pick = (value: unknown, fallback: number) => (value === undefined ? fallback : Number(value));
  const lead = pick(raw.lead, before.lead);
  if (!LEAD_DAYS.includes(lead)) return { ok: false, error: 'Posts go up 1 to 7 days ahead.' };
  const remind = pick(raw.remind, before.remind);
  if (!REMIND_MINUTES.includes(remind)) return { ok: false, error: 'Unknown reminder time.' };
  const nudge = pick(raw.nudge, before.nudge);
  if (!NUDGE_HOURS.includes(nudge)) return { ok: false, error: 'Unknown nudge time.' };
  const pings: Record<string, string> = {};
  for (const [owner, ping] of Object.entries({ ...before.pings, ...(raw.pings && typeof raw.pings === 'object' ? raw.pings : {}) })) {
    if (!owners.has(owner)) continue;
    if (ping !== 'members' && ping !== 'none' && !(typeof ping === 'string' && SNOWFLAKE.test(ping))) {
      return { ok: false, error: 'Ping a role, the raid’s people, or no one.' };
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
      return { ok: false, error: 'Pick a Discord channel or the default.' };
    }
    channels[owner] = ch;
  }
  const known = new Set([...(mainChannel ? [mainChannel] : []), ...Object.values(channels)]);
  let boards: string[] = [];
  if (raw.boards === undefined) {
    boards = (before.boards ?? []).filter((ch) => known.has(ch));
  } else {
    if (!Array.isArray(raw.boards) || raw.boards.length > MAX_BOARDS) return { ok: false, error: 'Pick up to 25 Discord channels for a schedule board.' };
    for (const ch of raw.boards) {
      if (!(typeof ch === 'string' && SNOWFLAKE.test(ch))) return { ok: false, error: 'Pick Discord channels for a schedule board.' };
      if (!known.has(ch)) return { ok: false, error: 'A schedule board goes in the connected channel or a team’s own channel.' };
      if (!boards.includes(ch)) boards.push(ch);
    }
  }
  // An absent or empty list is left out, so settings stored before the field existed come back unchanged.
  return { ok: true, value: { lead, remind, nudge, pings, channels, ...(boards.length ? { boards } : {}) } };
}
