import { onTeam, primaryRole } from './teamview';
import { manageId } from './manage';
import { teamMembers, type Team } from './team';
import type { Person, PollSettings } from './types';
import type { Raid, RaidNight } from './raid';
import { type EventSignups, LATE_STEPS, type Seats, type Signup, type SignupStatus, leadSpec, maySignUp, playing, roster } from './signup';
import { type DiscordMessage, type EmojiMap, EPHEMERAL, viewOnMuster, RAIDER_WELCOME, type Press, classIcon, plain, roleIcon } from './card';
import { SNOWFLAKE } from './bot';
import { classLabel } from './classes';
import { formatRange } from './format';
import { type RaidOf, nightsOf, raidsOf } from './event';
import { addDays, compareDates, dateKey, localTime, parseDate, today, zonedInstant } from './time';

// The Worker's alarm posts and keeps these (PollObject.boardStep); a channel gets a board only when it is in
// `settings.boards`. See docs/ux/discord-board.md.
//
// The board: one living message per Discord channel in place of a card per night. It lists the next seven
// days of that channel's raids and events by day, with counts and needs but no names and no mentions, and
// a menu to open any one of them. Opening one replies privately (ephemeral) with that night's details,
// the opener's own answer, the roster and the sign-up buttons, so in, late, maybe, out, role / spec, alt
// and note still work, without eight buttons per night in the channel.
//
// A night can be open (today's rule: whoever is coming is seated, team first, first come) or curated:
// signing up says "I'm available", and officers pick the roster, which is shown once they publish it.

/**
 * How long before it starts a night shows in Discord: its card, its line on a board, a button for it or an ask
 * about it. Exactly seven times 24 hours, whatever the guild's clocks do in between.
 */
export const DISCORD_AHEAD_MS = 7 * 24 * 3_600_000;

/** Discord's limits that the board is built to stay under. */
export const LIMITS = { options: 25, rows: 5, fields: 25, field: 1024, embed: 6000, label: 100, content: 2000 } as const;

const ROW = 1;
const BUTTON = 2;
const SELECT = 3;
const STYLE = { primary: 1, secondary: 2, success: 3, danger: 4, link: 5 } as const;
const LAMP = 0xf2c46d;

export type Selection = 'open' | 'curated';

/** One night of one raid or event, as the board shows it: counts only, never who. */
export interface BoardEntry {
  poll: string;
  owner: string;
  night: string;
  name: string;
  start: number;
  end: number;
  /** Called off, or moved since the board last showed it (shown until the night passes). */
  state: 'on' | 'off' | 'moved';
  /** "Ember Hall only" for a team-only night. */
  only?: string;
  selection: Selection;
  /** 0: any number. */
  size: number;
  /** Seats per role and how many are taken, for a set size. */
  want: Record<string, number>;
  filled: Record<string, number>;
  /** Open: seated. Curated: picked (0 until published). */
  seated: number;
  /** Open: coming but not seated. Curated: available, not picked yet. */
  waiting: number;
  maybe: number;
  /** Curated only: whether the roster has been published. */
  published?: boolean;
  /** Curated only: when officers expect to publish it. */
  rosterBy?: number;
}

/** Which of a curated night's available people officers picked, and whether everyone can see it yet. */
export interface Curation {
  published: boolean;
  rosterBy?: number;
}

export interface EntryInput {
  poll: Pick<PollSettings, 'size' | 'makeup' | 'slot' | 'roles' | 'mode'> & { id: string };
  owner: string;
  name: string;
  people: Person[];
  team: Seats | null;
  /** The team a team-only night is for. */
  only?: string;
  raid: Pick<Raid, 'start' | 'minutes'>;
  night: RaidNight;
  event: EventSignups | undefined;
  moved?: boolean;
  /** Set for a curated night; left out, the night is open. */
  curation?: Curation;
}

const coming = (s: Signup | undefined) => s?.status === 'in' || s?.status === 'late';

/** In a curated night, someone's standing: moves record the officers' picks (seat: picked, bench: standby). */
export type Standing = 'picked' | 'standby' | 'not picked' | 'pending' | 'seated' | 'maybe' | 'out' | 'none';

function curatedPicks(input: Pick<EntryInput, 'event' | 'people' | 'team'> & { poll: Pick<PollSettings, 'roles'> }) {
  const signups = input.event?.people ?? {};
  const moves = input.event?.moves ?? {};
  const byId = new Map(input.people.map((p) => [p.id, p]));
  const available = Object.entries(signups)
    .filter(([id, s]) => maySignUp(input.team, input.event, id) && byId.has(id) && coming(s))
    .sort((a, b) => a[1].at - b[1].at)
    .map(([id]) => id);
  const roleOf = (id: string) => playing(byId.get(id)!, signups[id], input.poll.roles, leadSpec(input.team, byId.get(id)!)).roles[0] ?? '';
  return {
    picked: available.filter((id) => moves[id] === 'seat').map((id) => ({ id, role: roleOf(id) })),
    standby: available.filter((id) => moves[id] === 'bench'),
    pending: available.filter((id) => !moves[id]),
    roleOf,
  };
}

function seatsWanted(size: number, makeup: Record<string, number>): Record<string, number> {
  if (!size) return {};
  const tank = makeup.tank ?? 0;
  const healer = makeup.healer ?? 0;
  return { tank, healer, dps: Math.max(0, size - tank - healer) };
}

/** The board's summary of one night, from the same roster the card and the page use. */
export function entryFrom(input: EntryInput): BoardEntry {
  const { poll, night, team } = input;
  const size = team ? team.size : poll.size;
  const makeup = team ? team.makeup : poll.makeup;
  const base = {
    poll: poll.id,
    owner: input.owner,
    night: night.night,
    name: input.name,
    start: night.start,
    end: night.end,
    state: night.off ? ('off' as const) : input.moved ? ('moved' as const) : ('on' as const),
    ...(input.only ? { only: input.only } : {}),
    size,
  };
  const r = roster(input.people, input.event, input.raid, team, poll, null);
  if (!input.curation) {
    return {
      ...base,
      selection: 'open',
      want: r.seating.want,
      filled: r.seating.filled,
      seated: r.seating.seated.length,
      waiting: r.standby.length,
      maybe: r.tentative.length,
    };
  }
  const c = curatedPicks(input);
  const want = seatsWanted(size, makeup);
  const filled: Record<string, number> = {};
  if (input.curation.published) for (const p of c.picked) filled[p.role] = (filled[p.role] ?? 0) + 1;
  return {
    ...base,
    selection: 'curated',
    want,
    filled,
    seated: input.curation.published ? c.picked.length : 0,
    waiting: input.curation.published ? c.standby.length + c.pending.length : c.picked.length + c.standby.length + c.pending.length,
    maybe: r.tentative.length,
    published: input.curation.published,
    ...(input.curation.rosterBy ? { rosterBy: input.curation.rosterBy } : {}),
  };
}

const ROLE_WORD: Record<string, [string, string]> = { tank: ['tank', 'tanks'], healer: ['healer', 'healers'], dps: ['dps', 'dps'] };

/** "needs 1 healer, 2 dps", "full", "6 coming": what a night still wants. */
export function needsText(entry: BoardEntry): string {
  if (entry.selection === 'curated' && !entry.published) {
    return `${entry.waiting} available${entry.size ? ` for ${entry.size}` : ''}`;
  }
  if (!entry.size) return `${entry.seated} coming`;
  const short = Object.entries(entry.want)
    .map(([role, n]) => [role, n - (entry.filled[role] ?? 0)] as const)
    .filter(([, n]) => n > 0)
    .map(([role, n]) => `${n} ${(ROLE_WORD[role] ?? [role, role])[n === 1 ? 0 : 1]}`);
  return short.length ? `needs ${short.join(', ')}` : 'full';
}

/** One line on the board: local time for each viewer, server time, name, count and need. */
export function entryLine(entry: BoardEntry, realm: string, compact = false): string {
  const s = Math.floor(entry.start / 1000);
  const server = realm ? ` (${formatRange(entry.start, entry.end, realm, true)} server)` : '';
  const name = `**${plain(entry.name)}**`;
  if (entry.state === 'off') return `~~<t:${s}:t> ${plain(entry.name)}~~ · called off`;
  const parts = [`<t:${s}:t>${server} ${name}`];
  if (entry.state === 'moved') parts.push('new time');
  if (entry.only) parts.push(`${plain(entry.only)} only`);
  if (entry.selection === 'curated') {
    if (entry.published) parts.push(`roster posted · ${entry.seated}${entry.size ? `/${entry.size}` : ''}`);
    else parts.push(entry.rosterBy ? `roster <t:${Math.floor(entry.rosterBy / 1000)}:R>` : 'roster to come');
  } else if (entry.size) {
    parts.push(`${entry.seated}/${entry.size}`);
  }
  if (!compact || !entry.size || (entry.selection === 'curated' && !entry.published)) parts.push(needsText(entry));
  if (!compact && entry.maybe) parts.push(`${entry.maybe} maybe`);
  return parts.join(' · ');
}

export interface BoardDay {
  /** 'YYYY-MM-DD' in the guild's zone. */
  date: string;
  entries: BoardEntry[];
}

/** The date a night is shown under: its own day, or today for one still under way from yesterday. Null when it is over or more than a week off. */
function shownDate(e: Pick<BoardEntry, 'start' | 'end'>, tz: string, now: number): ReturnType<typeof today> | null {
  if (!inDiscordWindow(e, now)) return null;
  const first = today(tz, now);
  const t = localTime(e.start, tz);
  const date = { y: t.y, m: t.m, d: t.d };
  return compareDates(date, first) < 0 ? first : date;
}

/** Whether Discord shows a night now: from a week before it starts until it ends. */
export function inDiscordWindow(e: Pick<BoardEntry, 'start' | 'end'>, now: number): boolean {
  return e.start - DISCORD_AHEAD_MS <= now && e.end > now;
}

/** Each day, in the guild's zone, with a night Discord shows now, today first. Empty days are left out. */
export function boardDays(entries: BoardEntry[], tz: string, now: number): BoardDay[] {
  const byDate = new Map<string, BoardEntry[]>();
  for (const e of entries) {
    const shown = shownDate(e, tz, now);
    if (!shown) continue;
    const key = dateKey(shown);
    byDate.set(key, [...(byDate.get(key) ?? []), e]);
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([date, list]) => ({ date, entries: list.sort((a, b) => a.start - b.start || a.name.localeCompare(b.name)) }));
}

/** "Mon Dec 14": a date's own name, the same whenever it is read. */
export function dayLabel(date: string, tz: string): string {
  const ymd = parseDate(date)!;
  // Noon on the day, so the label is that day in every zone's formatter.
  const noon = zonedInstant(ymd, 12 * 60, tz);
  return new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: tz }).format(noon).replace(',', '');
}

/** "today · Sun Dec 13", "Mon Dec 14". */
export function dayHeading(date: string, tz: string, now: number): string {
  const label = dayLabel(date, tz);
  const t = today(tz, now);
  if (date === dateKey(t)) return `today · ${label}`;
  if (date === dateKey(addDays(t, 1))) return `tomorrow · ${label}`;
  return label;
}

/** Cut to `max` characters without leaving half an emoji at the end. */
function clip(text: string, max: number): string {
  const cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  // Only a cut can leave the first half of a pair at the end; anything odd earlier in the text is left as written.
  return cut.length < text.length && last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/**
 * A field's lines in at most `max` characters. Whatever doesn't fit is counted, so the lines shown plus the
 * count in "…and N more on muster" always equal the number of lines given. It is the only place a field is
 * cut: callers keep every line until they know the final size.
 */
function fitLines(lines: string[], max: number, separator = '\n'): string {
  if (!lines.length) return '—';
  const all = lines.join(separator);
  if (all.length <= max) return all;
  const more = (shown: number) => `…and ${lines.length - shown} more on muster`;
  let best = 0;
  let used = 0;
  for (let k = 0; k < lines.length; k++) {
    // k lines shown, so far `used` characters (with their newlines).
    // The count line sits under them on a line of its own, which costs a newline.
    if (used + (k ? 1 : 0) + more(k).length <= max) best = k;
    used += (k ? separator.length : 0) + lines[k].length;
    if (used > max) break;
  }
  return best ? `${lines.slice(0, best).join(separator)}\n${more(best)}` : more(0);
}

// Custom ids. The board's menu carries the channel; each option's value names one night. Buttons on the
// private panel use 'b:' so a press answers by updating the panel, while 'm:' presses on old cards keep
// updating their cards during the switch-over.

export function boardSelectId(channel: string, page: number): string {
  return `bs:${channel}:${page}`;
}

export function parseBoardSelectId(id: string): { channel: string; page: number } | null {
  const m = id.match(/^bs:(\d{5,25}):(\d)$/);
  return m ? { channel: m[1], page: Number(m[2]) } : null;
}

/**
 * A channel with exactly one night to open gets a button instead of a menu (a menu keeps its one option
 * checked in Discord's client, so it can't be chosen twice). The button's id carries the night itself, in
 * the same 'poll:owner:night' form as a menu option's value, so `parseEntryValue` reads it.
 */
export function boardOpenId(channel: string, e: Pick<BoardEntry, 'poll' | 'owner' | 'night'>): string {
  return `bs:${channel}:${entryValue(e)}`;
}

export function parseBoardOpenId(id: string): { channel: string; poll: string; owner: string; night: string } | null {
  const m = id.match(/^bs:(\d{5,25}):(.+)$/);
  const night = m && parseEntryValue(m[2]);
  return m && night ? { channel: m[1], ...night } : null;
}

/** An announcement's night button. Its own prefix: it opens the night's panel from the linked server, in any channel. */
export function announceOpenId(e: Pick<BoardEntry, 'poll' | 'owner' | 'night'>): string {
  return `an:${entryValue(e)}`;
}

export function parseAnnounceOpenId(id: string): { poll: string; owner: string; night: string } | null {
  return id.startsWith('an:') ? parseEntryValue(id.slice(3)) : null;
}

export function entryValue(e: Pick<BoardEntry, 'poll' | 'owner' | 'night'>): string {
  return `${e.poll}:${e.owner}:${e.night}`;
}

export function parseEntryValue(value: string): { poll: string; owner: string; night: string } | null {
  const m = value.match(/^([a-z0-9]{8}):([a-z0-9]{4,8}):(\d{4}-\d{2}-\d{2})$/);
  return m && parseDate(m[3]) ? { poll: m[1], owner: m[2], night: m[3] } : null;
}

export function panelId(poll: string, owner: string, night: string, press: Press | 'refresh' | 'ask' | 'request'): string {
  return `b:${poll}:${owner}:${night}:${press}`;
}

export function parsePanelId(id: string): { poll: string; owner: string; night: string; press: Press | 'refresh' | 'ask' | 'request' } | null {
  const m = id.match(/^b:([a-z0-9]{8}):([a-z0-9]{4,8}):(\d{4}-\d{2}-\d{2}):(in|late|tentative|out|late\d{1,2}|spec|spec\d|usual|alt|alt[a-z0-9]{4}|main|note|refresh|ask|request)$/);
  if (!m || !parseDate(m[3])) return null;
  const press = m[4] as Press | 'refresh' | 'ask' | 'request';
  // Only the real "how late" steps, as parseCustomId in card.ts does.
  if (press.startsWith('late') && press !== 'late' && !LATE_STEPS.includes(Number(press.slice(4)))) return null;
  return { poll: m[1], owner: m[2], night: m[3], press };
}

export interface BoardInput {
  shortcuts?: boolean;
  directory?: { team?: string; text: string };
  channel: string;
  /** The guild's zone: days are grouped by its calendar. */
  tz: string;
  /** The game server's zone, for "server" times; empty shows none. */
  realm: string;
  title?: string;
  url: string;
  entries: BoardEntry[];
  now: number;
}

/**
 * The channel's one board message. Mentions nobody, whatever it contains. Days are fields; the menus list
 * every night that's on, in order, 25 to a menu, up to four menus, with the shared controls on the last row.
 */
export function board(input: BoardInput): DiscordMessage {
  const { tz, realm, now } = input;
  const days = boardDays(input.entries, tz, now);
  // Discord caps a whole embed at 6000 characters: days fill in order, and whatever doesn't fit is counted.
  const title = clip(plain(input.title ?? 'Raids and events'), 256);
  const welcome = input.shortcuts ? '' : RAIDER_WELCOME;
  const directory = input.directory;
  const color = directory?.team ? teamColor(directory.team) : LAMP;
  const rosterTitle = 'Regular roster';
  let budget = LIMITS.embed - title.length - welcome.length - 40
    - (directory ? rosterTitle.length + directory.text.length : 0);
  let hidden = 0;
  const fields: { name: string; value: string }[] = [];
  for (const d of days) {
    const name = dayHeading(d.date, tz, now);
    const room = Math.min(LIMITS.field - 40, budget - name.length);
    const lines: string[] = [];
    let used = 0;
    for (const e of d.entries) {
      const line = entryLine(e, realm, input.shortcuts);
      if (fields.length >= LIMITS.fields || used + line.length + 1 > room) break;
      lines.push(line);
      used += line.length + 1;
    }
    hidden += d.entries.length - lines.length;
    if (!lines.length) continue;
    fields.push({ name, value: lines.join('\n') });
    budget -= name.length + used;
  }
  const shown = days.flatMap((d) => d.entries).filter((e) => e.state !== 'off');
  const pages: BoardEntry[][] = [];
  for (let i = 0; i < shown.length && pages.length < LIMITS.rows - 1; i += LIMITS.options) pages.push(shown.slice(i, i + LIMITS.options));
  const unlisted = Math.max(hidden, shown.length - pages.reduce((n, p) => n + p.length, 0));
  // "today", "tomorrow" or "Wed Dec 16", for a menu option.
  const shortDay = (at: number) => dayHeading(dateKey(localTime(Math.max(at, now), tz)), tz, now).split(' · ')[0];
  const optionTime = (e: BoardEntry) => formatRange(e.start, e.end, realm || tz, true) + (realm ? ' server' : '');
  const components: object[] = pages.map((page, i) => {
    if (shown.length === 1) {
      return { type: ROW, components: [{ type: BUTTON, style: STYLE.primary, label: 'sign up or see who’s coming', custom_id: boardOpenId(input.channel, page[0]) }] };
    }
    // A night under way past midnight counts as today, as the option's own label does.
    const dates = [page[0], page[page.length - 1]].map((e) => dayHeading(dateKey(localTime(Math.max(e.start, now), tz)), tz, now).split(' · ').pop());
    return {
      type: ROW,
      components: [
        {
          type: SELECT,
          custom_id: boardSelectId(input.channel, i),
          placeholder: (pages.length > 1 ? `sign up or see who’s coming · ${dates[0]}–${dates[1]}` : 'sign up or see who’s coming').slice(0, 150),
          options: page.map((e) => ({
            label: clip(`${shortDay(e.start)} · ${plain(e.name)}`, LIMITS.label),
            value: entryValue(e),
            description: clip(`${optionTime(e)} · ${needsText(e)}`, LIMITS.label),
          })),
        },
      ],
    };
  });
  components.push({
    type: ROW,
    components: [
      ...(input.shortcuts ? [
        { type: BUTTON, style: STYLE.primary, label: 'My raids', custom_id: 'raider-mine' },
        { type: BUTTON, style: STYLE.secondary, label: 'My signups', custom_id: 'raider-signups' },
      ] : []),
      { type: BUTTON, style: STYLE.secondary, label: 'Raider menu', custom_id: 'raider' },
      { type: BUTTON, style: STYLE.secondary, label: 'Getting started', custom_id: 'raider-help' },
      { type: BUTTON, style: STYLE.link, label: 'Open website (optional)', url: input.url },
    ],
  });
  const summary = days.length
    ? unlisted > 0
      ? `${unlisted} more on muster.`
      : undefined
    : 'Nothing planned in the next seven days.';
  return {
    embeds: [
      {
        title,
        color,
        description: [welcome, summary].filter(Boolean).join('\n\n') || undefined,
        fields,
        ...(input.shortcuts ? {} : { timestamp: new Date(now).toISOString() }),
      },
      ...(directory ? [{ title: rosterTitle, description: directory.text, color }] : []),
    ],
    components,
    allowed_mentions: { parse: [] },
  };
}

/**
 * The board's title. On a team's own channel (one team's override, and not the poll's connected channel) it is
 * "<team name> · schedule"; anywhere else, the poll's main channel or one several teams share, it is
 * "<poll title> · schedule". `board` cleans the words and cuts the title to Discord's length.
 */
export function boardTitle(input: {
  channel: string;
  /** The poll's connected channel. */
  main: string;
  /** Team overrides, by team id. */
  overrides: Record<string, string> | undefined;
  teams: { id: string; name: string }[];
  pollTitle: string;
}): string {
  const own =
    input.channel === input.main
      ? []
      : input.teams.filter((t) => input.overrides?.[t.id] === input.channel);
  return `${own.length === 1 ? own[0].name : input.pollTitle} · schedule`;
}

/** The address of a message in Discord, for a link to the board from an old card. */
export function jumpUrl(guild: string, channel: string, message: string): string {
  return `https://discord.com/channels/${guild}/${channel}/${message}`;
}

const DIM = 0x5b6170;

/**
 * An old card once its channel has a board: one line saying signing up has moved to the schedule, linking to
 * the board's message, and only the Raider menu. No sign-up buttons, no mention. Edited over the card, whose
 * own words and ping text are cleared with it.
 */
export function movedCard(input: { title: string; board: string; url: string }): DiscordMessage {
  return {
    content: '',
    embeds: [{ description: `**${plain(input.title)}** · signing up has moved to the [schedule](${input.board}).`, color: DIM }],
    components: [{ type: ROW, components: [{ type: BUTTON, style: STYLE.secondary, label: 'Raider menu', custom_id: 'raider' }] }],
    allowed_mentions: { parse: [] },
  };
}

/** A stable fingerprint of a board message, so an unchanged board isn't edited again. */
export function fingerprint(message: DiscordMessage): string {
  const copy = JSON.parse(JSON.stringify(message)) as DiscordMessage;
  for (const e of (copy.embeds ?? []) as { timestamp?: string }[]) delete e.timestamp;
  const text = JSON.stringify(copy);
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
  return h.toString(36);
}

export interface BoardRecord {
  channel: string;
  message: string;
  fingerprint: string;
  /** Lost: the message was deleted in Discord. */
  lost?: boolean;
}

/** What to do with a channel's board: post the first, edit a changed one, repost one that was deleted, or leave it. */
export function boardSync(record: BoardRecord | undefined, next: DiscordMessage): 'post' | 'edit' | 'skip' {
  if (!record || record.lost) return 'post';
  return record.fingerprint === fingerprint(next) ? 'skip' : 'edit';
}

/**
 * When a board next needs editing even if nobody answers: a night ending (it drops off), a night starting
 * (featured cards switch to in progress), a night coming within a week (it appears), or the guild’s midnight
 * (today / tomorrow headings move).
 */
export function nextRefresh(entries: BoardEntry[], tz: string, now: number, featured = false): number {
  const midnight = zonedInstant(addDays(today(tz, now), 1), 0, tz);
  const transitions = entries
    .flatMap(e => [e.start - DISCORD_AHEAD_MS, ...(featured && e.state !== 'off' ? [e.start, e.end] : [e.end])])
    .filter((t) => t > now);
  return Math.min(midnight, ...transitions);
}

// The private panel.

export interface PanelInput {
  entry: BoardEntry;
  poll: Pick<PollSettings, 'title' | 'tz' | 'realm' | 'roles' | 'size' | 'makeup' | 'slot' | 'mode'>;
  people: Person[];
  team: Seats | null;
  raid: Pick<Raid, 'start' | 'minutes'>;
  event: EventSignups | undefined;
  /** Lines such as who it's for and its note. */
  detail?: string[];
  /** The muster person behind whoever opened it, or null for a Discord account muster doesn't know yet. */
  viewer: string | null;
  /** Only on the requesting player's private panel. */
  guestStatus?: 'pending' | 'declined';
  /** Officers also see everyone's notes and, for a curated night, who is available but not picked. */
  officer: boolean;
  /** Show the officer's "ask for people" button: the caller says so only for an officer, on a night that is short and still to come, whose raid pings a role. */
  ask?: boolean;
  url: string;
  emojis?: EmojiMap;
}

const ROLE_LABEL: Record<string, string> = { tank: 'Tanks', healer: 'Healers', dps: 'DPS' };

/** Where the viewer stands on a night. */
export function standing(input: Pick<PanelInput, 'entry' | 'people' | 'team' | 'raid' | 'event' | 'poll' | 'viewer'>): Standing {
  const { viewer, event } = input;
  if (!viewer) return 'none';
  const s = event?.people[viewer];
  if (!s) return 'none';
  if (s.status === 'out') return 'out';
  if (s.status === 'tentative') return 'maybe';
  if (input.entry.selection === 'curated') {
    const move = event?.moves[viewer];
    if (move === 'seat') return input.entry.published ? 'picked' : 'pending';
    if (move === 'bench') return input.entry.published ? 'standby' : 'pending';
    return input.entry.published ? 'not picked' : 'pending';
  }
  const r = roster(input.people, event, input.raid, input.team, input.poll, null);
  return r.seating.seated.some((x) => x.id === viewer) ? 'seated' : 'standby';
}

const STANDING_TEXT: Record<Standing, string> = {
  seated: 'You’re in, with a seat.',
  standby: 'You’re coming, on standby.',
  picked: 'You’re on the roster.',
  'not picked': 'You said you’re available; you’re not on this roster.',
  pending: 'You said you’re available. Officers pick the roster; you’ll see it here once it’s posted.',
  maybe: 'You said maybe.',
  out: 'You said you’re out.',
  none: 'You haven’t answered yet.',
};

/** The night's details and buttons, only for whoever opened it. */
export function eventPanel(input: PanelInput, now = Date.now(), linked: NightTeam[] = [], teams: NightTeam[] = []): DiscordMessage {
  return renderNight(input, { now, teamName: '', linked, teams, featured: false });
}

// Stable across restarts and independent of which teams happen to have a raid this week.
function teamColor(team: string): number {
  const colors = [0x74dbc7, 0x99afff, 0xe59ad0, 0xffbf6a];
  let hash = 0;
  for (const ch of team.toLowerCase()) hash = (hash * 33 + ch.charCodeAt(0)) >>> 0;
  return colors[hash % colors.length];
}

type NightTeam = Pick<Team, 'id' | 'name' | 'parent'>;

/** A public night has no viewer, officer privileges, notes or private panel controls. */
export function featuredNight(input: Omit<PanelInput, 'viewer' | 'officer' | 'detail' | 'ask'>, team: string, now: number, linked: NightTeam[] = [], teams: NightTeam[] = []): DiscordMessage {
  return renderNight({ ...input, viewer: null, officer: false, ask: false, detail: undefined }, { now, teamName: team, linked, teams, featured: true });
}

function renderNight(input: PanelInput, { now, teamName, linked, teams, featured }: {
  now: number; teamName: string; linked: NightTeam[]; teams: NightTeam[]; featured: boolean;
}): DiscordMessage {
  // The board may feature a joint night for just one team. Name the whole raid in both views.
  let heading = linked.length ? linked.map(t => t.name).join(' & ') : teamName;
  // A parent and its own subgroup can both be linked for signup eligibility.
  // Only shorten cards where the event already identifies that subgroup.
  if (linked.length === 1 || linked.length === 2) {
    const child = linked.length === 1 ? linked[0] : linked.find(t => linked.some(p => p.id === t.parent));
    const parent = (linked.length === 1 ? teams : linked).find(t => t.id === child?.parent);
    if (child && parent && (input.entry.name + ' ').toLowerCase().startsWith(child.name.toLowerCase() + ' ')) {
      const name = child.name.toLowerCase().startsWith(parent.name.toLowerCase() + ' ')
        ? child.name.slice(parent.name.length).trim() : child.name;
      input = { ...input, entry: { ...input.entry, name } };
      heading = teamName = name;
    }
  }
  const { entry, poll, people, event, viewer, officer } = input;
  const s = Math.floor(entry.start / 1000);
  const e = Math.floor(entry.end / 1000);
  const server = poll.realm ? ` · ${formatRange(entry.start, entry.end, poll.realm, true)} server time` : '';
  const lines = [`<t:${s}:F> – <t:${e}:t> (<t:${s}:R>)${server}`, ...(input.detail ?? []).map(plain).filter((d) => d !== '?')];
  let footer = '';
  if (featured) {
    const live = entry.start <= now && now < entry.end;
    const restricted = entry.only ? plain(entry.only) + ' only' : '';
    const needs = needsText(entry);
    const seats = entry.size ? `${entry.seated}/${entry.size}` : '';
    const status = entry.selection === 'curated' ? (entry.published ? 'Roster posted' : needs)
      : needs === 'full' ? 'Full' : seats ? seats + ' signed up' : needs;
    lines[0] = [`<t:${s}:f> – <t:${e}:t>${server}`, live ? '🟢 **In progress**' : '', live && seats && entry.selection === 'open' ? seats : `**${status}**`, restricted].filter(Boolean).join(' · ');
    if (needs.startsWith('needs ')) lines.push('**Needed**  ' + needs.slice(6).replaceAll(', ', ' · ').replaceAll('dps', 'DPS'));
  }
  const byId = new Map(people.map((p) => [p.id, p]));
  const signups = event?.people ?? {};
  const name = (id: string) => {
    const p = byId.get(id);
    if (!p) return '?';
    const now = playing(p, signups[id], poll.roles, leadSpec(input.team, p));
    const label = now.alt ? `${plain(now.name)} (${plain(p.name)})` : plain(p.name);
    const cls = now.changed ? classLabel(now.cls, now.specs) : now.cls;
    const late = signups[id]?.status === 'late' ? ` (${signups[id].late}m late)` : '';
    // Notes are private to the person and the officers: the panel is ephemeral, but members see each other's.
    const note = signups[id]?.note && (officer || id === viewer) ? ` — *${plain(signups[id].note!)}*` : '';
    if (featured) return classIcon(input.emojis, now.cls) + label + late;
    return `${classIcon(input.emojis, now.cls)}${label}${cls ? ` · ${cls}` : ''}${late}${note}`;
  };
  // Each field keeps its raw lines until the embed's final size is known, then is cut once (see fitLines).
  // `text` is a fixed value that is never cut.
  const fields: { name: string; inline?: boolean; text?: string; lines?: string[] }[] = [];
  const mine = standing(input);
  const blocked = viewer && !maySignUp(input.team, event, viewer);
  if (!featured && entry.state !== 'off') {
    lines.splice(1, 0,
      `**Private copy · Roster as of <t:${Math.floor(now / 1000)}:R>**`,
      'Both messages show the same raid.' + (blocked || !viewer ? '' : ' Your signup counts once.'),
      'The public post updates automatically and keeps its original date.',
      `This copy doesn’t update on its own. Tap **${blocked ? 'Refresh' : 'Refresh roster'}** for current signups and roles.`,
    );
  }
  const own = viewer && !blocked ? signups[viewer] : undefined;
  const guestText = input.guestStatus === 'pending' ? 'Waiting for an organizer to approve your request.'
    : input.guestStatus === 'declined' ? 'An organizer declined your request for this night.'
    : 'Ask an organizer to let you sign up for this night.';
  // Late is an answer of its own: the sentence says so, as the pressed button does.
  const late = own?.status === 'late' && (mine === 'seated' || mine === 'standby') ? `You’re coming${own.late ? ` ${own.late}m late` : ' late'}, ${mine === 'seated' ? 'with a seat' : 'on standby'}.` : null;
  if (!featured) fields.push({ name: 'Your answer', text: blocked ? guestText : (late ?? STANDING_TEXT[mine]) + (own?.note ? `\nNote: *${plain(own.note)}*` : '') });

  if (entry.selection === 'open') {
    const r = roster(people, event, input.raid, input.team, poll, null);
    const roles = Object.keys(r.seating.want).length ? Object.keys(r.seating.want) : [...new Set(r.seating.seated.map((x) => x.role))];
    for (const role of roles) {
      const seated = r.seating.seated.filter((x) => x.role === role);
      const want = r.seating.want[role];
      fields.push({
        name: `${roleIcon(input.emojis, role)}${ROLE_LABEL[role] ?? (role || 'Coming')} ${want !== undefined ? `${seated.length}/${want}` : seated.length}`,
        lines: seated.map((x) => name(x.id)),
        inline: !featured,
      });
    }
    if (featured) {
      const counts = [r.standby.length && `Standby ${r.standby.length}`, r.tentative.length && `Maybe ${r.tentative.length}`];
      footer = counts.filter(Boolean).join(' · ');
    } else {
      if (r.standby.length) fields.push({ name: `🪑 Standby ${r.standby.length}`, lines: r.standby.map(name) });
      if (r.tentative.length) fields.push({ name: `❓ Maybe ${r.tentative.length}`, lines: r.tentative.map(name) });
    }
  } else {
    const c = curatedPicks(input);
    if (entry.published || officer) {
      const heading = entry.published ? 'Roster' : 'Picked so far (only officers see this)';
      fields.push({ name: `${heading} ${c.picked.length}${entry.size ? `/${entry.size}` : ''}`, lines: c.picked.map((p) => name(p.id)) });
      if (c.standby.length) {
        if (featured) footer = `Standby ${c.standby.length}`;
        else fields.push({ name: `Standby ${c.standby.length}`, lines: c.standby.map(name) });
      }
    }
    if (officer) {
      if (c.pending.length) fields.push({ name: `Available, not picked ${c.pending.length}`, lines: c.pending.map(name) });
    } else if (!entry.published) {
      const counts: Record<string, number> = {};
      for (const id of [...c.picked.map((p) => p.id), ...c.standby, ...c.pending]) counts[c.roleOf(id) || 'any'] = (counts[c.roleOf(id) || 'any'] ?? 0) + 1;
      const summary = Object.entries(counts).map(([role, n]) => `${n} ${(ROLE_WORD[role] ?? [role, role])[n === 1 ? 0 : 1]}`).join(' · ');
      fields.push({ name: `Available ${entry.waiting}`, text: summary || '—' });
    }
  }
  // Who can't come is named for everyone, on open and curated nights and the public card alike; `name` keeps their
  // notes to officers, and never puts one on the public card.
  const out = roster(people, event, input.raid, input.team, poll, null).out;
  if (out.length) fields.push({ name: `❌ Out ${out.length}`, lines: out.map(name) });

  const id = (press: Press | 'refresh' | 'ask' | 'request') => {
    const key = panelId(entry.poll, entry.owner, entry.night, press);
    return !featured ? key : 'f:' + key.slice(2);
  };
  const on = (status: SignupStatus) => (own?.status === status ? STYLE.success : status === 'out' ? STYLE.secondary : STYLE.primary);
  const curated = entry.selection === 'curated';
  const answer = (press: SignupStatus, label: string, emoji: string) => ({
    type: BUTTON, custom_id: id(press),
    ...(featured
      ? { style: press === 'in' ? STYLE.success : STYLE.secondary, label: label[0].toUpperCase() + label.slice(1) }
      : { style: on(press), label, emoji: { name: emoji } }),
  });
  const components: object[] =
    entry.state === 'off'
      ? [{ type: ROW, components: [{ type: BUTTON, style: STYLE.secondary, label: 'Raider menu', custom_id: 'raider' }] }]
      : [
          {
            type: ROW,
            components: [
              answer('in', curated ? 'available' : 'in', '✅'),
              answer('late', 'late', '⏰'),
              answer('tentative', 'maybe', '❓'),
              answer('out', curated ? 'can’t' : 'out', '❌'),
              { type: BUTTON, style: STYLE.secondary, label: featured ? 'Details' : 'Refresh roster', custom_id: id('refresh') },
            ],
          },
          {
            type: ROW,
            components: [
              { type: BUTTON, style: STYLE.secondary, label: 'role / spec', emoji: { name: '🔄' }, custom_id: id('spec') },
              { type: BUTTON, style: STYLE.secondary, label: 'on my alt', emoji: { name: '👤' }, custom_id: id('alt') },
              { type: BUTTON, style: STYLE.secondary, label: own?.note ? 'change note' : 'add note', emoji: { name: '💬' }, custom_id: id('note') },
              { type: BUTTON, style: STYLE.secondary, label: 'Raider menu', custom_id: 'raider' },
              viewOnMuster(input.url),
            ],
          },
          // Only an officer's panel carries this row. Asking is offered only when the caller found the night short, still to come and its raid pinging a role.
          ...(officer
            ? [{ type: ROW, components: [
                { type: BUTTON, style: STYLE.secondary, label: 'Manage signups', custom_id: manageId(entry, 'open') },
                ...(input.ask ? [{ type: BUTTON, style: STYLE.secondary, label: 'ask for people', custom_id: id('ask') }] : []),
              ] }]
            : []),
        ];
  if (blocked && entry.state !== 'off') {
    components.splice(0, 2, { type: ROW, components: [
      ...(!input.guestStatus ? [{ type: BUTTON, style: STYLE.primary, label: 'Request a spot', custom_id: id('request') }] : []),
      { type: BUTTON, style: STYLE.secondary, label: 'Refresh', custom_id: id('refresh') },
      viewOnMuster(input.url),
    ] });
  }
  // Discord's caps: 256 for a title, 6000 for the whole embed, 1024 for a field value.
  const team = heading && plain(heading);
  const nameText = plain(entry.name);
  const prefix = team && !nameText.toLowerCase().startsWith(team.toLowerCase() + ' ') && nameText.toLowerCase() !== team.toLowerCase() ? team + ' · ' : '';
  const title = clip((entry.state === 'off' ? 'Called off: ' : prefix) + nameText, 256);
  const separator = featured ? '　' : '\n';
  let description = clip(entry.state === 'off' ? `~~${lines[0]}~~` : lines.join('\n'), 2000);
  // Short public rosters fit on one flowing line per role. Long ones keep the
  // per-field budget and whole-name overflow counts used by the private panel.
  if (featured && entry.selection === 'open' && entry.state !== 'off') {
    const rows = fields.map(f => `**${f.name}**　${f.lines?.join(separator) || '—'}`);
    const compact = [description, ...rows].join('\n');
    if (compact.length <= 4096) {
      description = compact;
      fields.length = 0;
    }
  }
  // What is left for the cut fields once the title, description, field names and fixed values are counted,
  // shared out smallest first so a short field keeps all of its lines and the long ones split the rest.
  let left =
    LIMITS.embed - title.length - description.length - footer.length - fields.reduce((n, f) => n + f.name.length + (f.text?.length ?? 0), 0);
  const cut = fields.flatMap((f, i) => (f.lines ? [{ i, lines: f.lines, natural: Math.min(LIMITS.field, f.lines.join(separator).length || 1) }] : []));
  cut.sort((a, b) => a.natural - b.natural);
  const values = new Map<number, string>();
  cut.forEach((f, n) => {
    const value = fitLines(f.lines, Math.max(60, Math.min(LIMITS.field, Math.floor(left / (cut.length - n)))), separator);
    values.set(f.i, value);
    left -= value.length;
  });
  return {
    ...(!featured ? { flags: EPHEMERAL } : {}),
    embeds: [
      {
        title,
        description,
        ...(featured ? { url: input.url } : {}),
        color: featured ? teamColor(teamName) : LAMP,
        ...(footer ? { footer: { text: footer } } : {}),
        fields: fields.map((f, i) => ({ name: f.name, value: f.text ?? values.get(i)!, ...(f.inline ? { inline: true } : {}) })),
      },
    ],
    components: !featured ? components : components.slice(0, 1),
    allowed_mentions: { parse: [] },
  };
}

export function regulars(assigned: Team[], teams: Team[], people: Person[], emojis?: EmojiMap): string {
  const byId = new Map(people.map(p => [p.id, p]));
  // Each chunk ends at a member boundary, even when one role exceeds Discord's entire limit.
  const chunks: { text: string; member: boolean }[] = [];
  for (const t of assigned) {
    const members = teamMembers(t, teams).flatMap(id => byId.get(id) ?? []);
    const r = t.recruit;
    const contact = r?.contact && byId.get(r.contact);
    const groups = new Map<string, string[]>();
    for (const p of members) {
      const role = primaryRole(onTeam(p, t.specByMember?.[p.id]));
      const names = groups.get(role) ?? [];
      names.push(classIcon(emojis, p.cls) + plain(p.name));
      groups.set(role, names);
    }
    const header = [
      `**${plain(t.name)} · ${members.length} members**`,
      ...(r ? [[r.status, ...r.roles, ...(contact ? ['Ask ' + plain(contact.name)] : [])].join(' · ')] : []),
    ].join('\n');
    chunks.push({ text: (chunks.length ? '\n' : '') + header, member: false });
    for (const role of new Set([...Object.keys(ROLE_LABEL), ...groups.keys()])) {
      const names = groups.get(role);
      if (!names) continue;
      const label = `\n**${roleIcon(emojis, role)}${ROLE_LABEL[role] ?? plain(role)} (${names.length})**  `;
      names.forEach((name, i) => chunks.push({ text: (i ? '　' : label) + name, member: true }));
    }
  }
  let length = chunks.reduce((n, c) => n + c.text.length, 0);
  let omitted = 0;
  let tail = '';
  while (length + tail.length > LIMITS.content && chunks.length) {
    const removed = chunks.pop()!;
    length -= removed.text.length;
    if (removed.member) omitted++;
    tail = omitted ? `\n…and ${omitted} more on muster` : '\n…more teams on muster';
  }
  return chunks.map(c => c.text).join('') + tail;
}

export function goneNightPanel(_url: string): DiscordMessage {
  return {
    flags: EPHEMERAL,
    embeds: [{ title: 'This night isn’t coming up any more', description: 'It moved or was taken off the schedule. Check the Raider menu for upcoming dates.', color: LAMP }],
    components: [{ type: ROW, components: [{ type: BUTTON, style: STYLE.secondary, label: 'Raider menu', custom_id: 'raider' }] }],
    allowed_mentions: { parse: [] },
  };
}

// Pings. The board itself pings no one. A guild that wants a heads-up gets one short message a week with
// its roles; people named individually hear by direct message, never in the channel.

export interface DigestInput {
  channel: string;
  /** Role ids to mention, from the guild's per-raid ping settings ('members' and 'none' add none). */
  roles: string[];
  entries: BoardEntry[];
  tz: string;
  now: number;
  /**
   * The week (`weekOf` key) already announced in this channel. The caller stores the `week` that
   * `weeklyDigest` returns, and, when a board is switched on, stores `weekOf(tz, now)` so the week it was
   * switched on in counts as done.
   */
  lastWeek?: string;
  /** The board message, to link to. */
  boardUrl: string;
}

/** The Monday (guild zone) of the week `now` falls in. */
export function weekOf(tz: string, now: number): string {
  const t = today(tz, now);
  const wd = localTime(now, tz).weekday;
  return dateKey(addDays(t, -((wd + 6) % 7)));
}

/** The heads-up goes out on Monday from this many minutes after the guild's midnight (09:00). */
export const DIGEST_MINUTES = 9 * 60;

/** The first moment of the next week (Monday 00:00, the guild's zone): the heads-up counts the nights before it. */
export function weekEnd(tz: string, now: number): number {
  return zonedInstant(addDays(parseDate(weekOf(tz, now))!, 7), 0, tz);
}

/**
 * When the heads-up is next due: this week's Monday 09:00 if it is still ahead, else next week's. The Monday is
 * found by calendar date in the guild's zone, so a change to or from summer time in between moves the instant,
 * not the hour.
 */
export function nextDigest(tz: string, now: number): number {
  const monday = parseDate(weekOf(tz, now))!;
  const here = zonedInstant(monday, DIGEST_MINUTES, tz);
  return here > now ? here : zonedInstant(addDays(monday, 7), DIGEST_MINUTES, tz);
}

/**
 * Role mentions as many as fit in `room` characters (at most Discord's 100), skipping repeats and anything that
 * isn't a role id. Returns the ids written, the text, and nothing else: whatever is allowed to be mentioned is
 * exactly what is written.
 */
export function roleMentions(ids: string[], room: number): { roles: string[]; text: string } {
  const roles: string[] = [];
  let text = '';
  for (const id of ids) {
    const mention = `<@&${id}>`;
    if (roles.length >= 100 || roles.includes(id) || !SNOWFLAKE.test(id)) continue;
    if (text.length + mention.length + (text ? 1 : 0) > room) break;
    roles.push(id);
    text += (text ? ' ' : '') + mention;
  }
  return { roles, text };
}

/**
 * The week's one heads-up, or null. Contract, for the caller that runs on every alarm:
 *
 * - Only on a Monday, at or after 09:00 in the guild's zone (`tz`); every other moment returns null. A
 *   Monday the bot was down is skipped, not made up on Tuesday.
 * - Once a week: null when `lastWeek` equals this week's key. The caller stores the returned `week` as
 *   `lastWeek` after it sends. To keep a board switched on mid-week from announcing at once, it stores
 *   `weekOf(tz, now)` when it switches the board on (a switch-on on a Monday after 09:00 does announce
 *   unless it does the same).
 * - Null with no roles to mention, or no night this week still to come that isn't called off.
 * - It counts the nights from now to the end of the Monday-to-Sunday week. The board's lead time plays no part.
 * - It mentions roles only, as many as fit around the text. The text and board link are never cut, and
 *   `allowed_mentions.roles` lists exactly the roles written in the content.
 */
export function weeklyDigest(input: DigestInput): { message: DiscordMessage; week: string } | null {
  const week = weekOf(input.tz, input.now);
  const t = localTime(input.now, input.tz);
  if (t.weekday !== 1 || t.minutes < DIGEST_MINUTES || input.lastWeek === week) return null;
  const end = weekEnd(input.tz, input.now);
  const nights = input.entries.filter((e) => e.state !== 'off' && e.end > input.now && e.start < end);
  if (!nights.length) return null;
  const open = nights.filter((e) => needsText(e).startsWith('needs') || (e.selection === 'curated' && !e.published)).length;
  const short = nights.length === 1 ? ', still looking for people' : `, ${open} still looking for people`;
  const text = `${nights.length === 1 ? '1 night' : `${nights.length} nights`} this week${open ? short : ''}: ${input.boardUrl}`;
  // The mentions get whatever room the text leaves, up to Discord's 100 roles: only ids written are allowed.
  const { roles, text: mentions } = roleMentions(input.roles, LIMITS.content - text.length - 1);
  if (!roles.length) return null;
  return { message: { content: `${mentions}\n${text}`, allowed_mentions: { roles } }, week };
}

// The officer's "ask for people": one post in the night's channel, naming the raid's ping roles.

/** An officer can ask the channel for people at most once in this long, for each night. */
export const ASK_GAP_MS = 6 * 3_600_000;

/** What a night still needs, in words ("1 healer, 2 dps"), or null when it is not short: curated nights, nights of any size and full ones are not. */
export function stillNeeds(entry: BoardEntry): string | null {
  if (entry.selection !== 'open' || !entry.size || entry.state === 'off') return null;
  const text = needsText(entry);
  return text.startsWith('needs ') ? text.slice('needs '.length) : null;
}

/** The ask itself: the raid's roles, what the night needs and the board. Null when no role fits. Mentions only those roles. */
export function askMessage(input: { roles: string[]; title: string; needs: string; boardUrl: string }): DiscordMessage | null {
  const text = `**${plain(input.title)}** still needs ${input.needs}: ${input.boardUrl}`;
  const { roles, text: mentions } = roleMentions(input.roles, LIMITS.content - text.length - 1);
  if (!roles.length) return null;
  return { content: `${mentions}\n${text}`, allowed_mentions: { roles } };
}

// An officer's announcement: some raid nights, words and one role.

/** The nights an organizer may announce now, soonest first: each raid's coming nights that are on, still ahead and no more than a week off. The page and the Worker both ask this. */
export function announceable(
  state: Parameters<typeof raidsOf>[0],
  now: number,
): { r: RaidOf; n: ReturnType<typeof nightsOf>[number] }[] {
  const out: { r: RaidOf; n: ReturnType<typeof nightsOf>[number] }[] = [];
  for (const r of raidsOf(state, [])) {
    for (const n of nightsOf(state.poll, r, now, 4)) {
      if (!n.off && n.start > now && inDiscordWindow(n, now)) out.push({ r, n });
    }
  }
  return out.sort((a, b) => a.n.start - b.n.start || a.r.name.localeCompare(b.r.name));
}

/** Discord's own limit for a button's label (a menu option's is `LIMITS.label`). */
export const BUTTON_LABEL = 80;
/** Night buttons to a row, leaving room for the link. */
const NIGHTS_PER_ROW = 4;

export interface AnnouncedNight {
  poll: string;
  owner: string;
  night: string;
  name: string;
  start: number;
  end: number;
  /** Called off since it was picked. */
  off?: boolean;
}

/**
 * An officer's announcement: the role mentioned (if any) on the first line, then the words as typed, a line per night
 * in an embed (name, its time for each viewer, the server's time) and a button per night that opens its private
 * panel. A night that is called off or over by `now` is left out. Nothing in it changes afterwards, so it carries no counts or names. It mentions that one role and nothing
 * else, so an `@everyone`, `@here` or mention in the words pings no one. With no night it is only the words. Null with
 * neither words nor a night.
 */
export function announceMessage(input: { roster?: { title: string; description: string; color: number }; users?: string[]; words: string; ping: string; nights: AnnouncedNight[]; tz: string; realm: string; url: string; now: number }): DiscordMessage | null {
  const role = input.ping !== 'none' && SNOWFLAKE.test(input.ping) ? input.ping : null;
  const nights = input.nights.filter((e) => !e.off && e.end > input.now).sort((a, b) => a.start - b.start || a.name.localeCompare(b.name));
  if (!input.words && !nights.length && !input.roster) return null;
  const users = input.ping === 'roster' ? input.users ?? [] : [];
  const head = role ? `<@&${role}>` : users.map(id => `<@${id}>`).join(' ');
  const content = [head, input.words].filter(Boolean).join('\n').slice(0, LIMITS.content);
  const message: DiscordMessage = { allowed_mentions: role ? { roles: [role] } : users.length ? { parse: [], users } : { parse: [] } };
  if (content) message.content = content;
  if (input.roster) message.embeds = [input.roster];
  if (!nights.length) return message;
  const lines = nights.map((e) => {
    const server = input.realm ? ` · ${formatRange(e.start, e.end, input.realm, true)} server` : '';
    return `**${plain(e.name)}** · <t:${Math.floor(e.start / 1000)}:F>${server}`;
  });
  message.embeds = [...(message.embeds ?? []), { description: lines.join('\n'), color: LAMP }];
  const buttons = nights.map((e) => ({
    type: BUTTON,
    style: STYLE.secondary,
    label: clip(`${dayLabel(dateKey(localTime(e.start, input.tz)), input.tz)} · ${plain(e.name)}`, BUTTON_LABEL),
    custom_id: announceOpenId(e),
  }));
  const rows: object[][] = [];
  for (let i = 0; i < buttons.length; i += NIGHTS_PER_ROW) rows.push(buttons.slice(i, i + NIGHTS_PER_ROW));
  rows[rows.length - 1].push({ type: BUTTON, style: STYLE.link, label: 'open muster', url: input.url });
  message.components = rows.map((components) => ({ type: ROW, components }));
  return message;
}
