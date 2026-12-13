import type { Person, PollSettings } from './types';
import type { Raid, RaidNight } from './raid';
import { type EventSignups, type Seats, type Signup, type SignupStatus, playing, roster } from './signup';
import { type DiscordMessage, type EmojiMap, EPHEMERAL, type Press, plain } from './card';
import { classLabel } from './classes';
import { formatRange } from './format';
import { addDays, compareDates, dateKey, localTime, parseDate, today, zonedInstant } from './time';

// PROTOTYPE, not wired into the Worker. See docs/ux/discord-board.md.
//
// The board: one living message per Discord channel in place of a card per night. It lists the next two
// weeks of that channel's raids and events by day, with counts and needs but no names and no mentions, and
// a menu to open any one of them. Opening one replies privately (ephemeral) with that night's details,
// the opener's own answer, the roster and the sign-up buttons, so in, late, maybe, out, role / spec, alt
// and note still work, without eight buttons per night in the channel.
//
// A night can be open (today's rule: whoever is coming is seated, team first, first come) or curated:
// signing up says "I'm available", and officers pick the roster, which is shown once they publish it.

export const BOARD_DAYS = 14;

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
  const allowed = new Set(input.team?.closed ? input.team.members : input.people.map((p) => p.id));
  const byId = new Map(input.people.map((p) => [p.id, p]));
  const available = Object.entries(signups)
    .filter(([id, s]) => allowed.has(id) && byId.has(id) && coming(s))
    .sort((a, b) => a[1].at - b[1].at)
    .map(([id]) => id);
  const roleOf = (id: string) => playing(byId.get(id)!, signups[id], input.poll.roles).roles[0] ?? '';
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
  const r = roster(input.people, input.event, input.raid, team, poll);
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
export function entryLine(entry: BoardEntry, realm: string): string {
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
  parts.push(needsText(entry));
  if (entry.maybe) parts.push(`${entry.maybe} maybe`);
  return parts.join(' · ');
}

export interface BoardDay {
  /** 'YYYY-MM-DD' in the guild's zone. */
  date: string;
  entries: BoardEntry[];
}

/** The next `days` days in the guild's zone, today first, with each night that hasn't ended yet. Empty days are left out. */
export function boardDays(entries: BoardEntry[], tz: string, now: number, days = BOARD_DAYS): BoardDay[] {
  const first = today(tz, now);
  const last = addDays(first, days - 1);
  const byDate = new Map<string, BoardEntry[]>();
  for (const e of entries) {
    if (e.end <= now) continue;
    const t = localTime(e.start, tz);
    const date = { y: t.y, m: t.m, d: t.d };
    // A night still under way from yesterday shows under today.
    const shown = compareDates(date, first) < 0 ? first : date;
    if (compareDates(shown, last) > 0) continue;
    const key = dateKey(shown);
    byDate.set(key, [...(byDate.get(key) ?? []), e]);
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([date, list]) => ({ date, entries: list.sort((a, b) => a.start - b.start || a.name.localeCompare(b.name)) }));
}

/** "today · Sun Dec 13", "Mon Dec 14". */
export function dayHeading(date: string, tz: string, now: number): string {
  const ymd = parseDate(date)!;
  // Noon on the day, so the label is that day in every zone's formatter.
  const noon = zonedInstant(ymd, 12 * 60, tz);
  const label = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: tz }).format(noon).replace(',', '');
  const t = today(tz, now);
  if (date === dateKey(t)) return `today · ${label}`;
  if (date === dateKey(addDays(t, 1))) return `tomorrow · ${label}`;
  return label;
}

/** A field's lines, kept under Discord's 1024 characters. */
function fieldValue(lines: string[], max: number = LIMITS.field - 40): string {
  let out = '';
  for (let i = 0; i < lines.length; i++) {
    const next = out ? `${out}\n${lines[i]}` : lines[i];
    if (next.length > max) return `${out}\n…and ${lines.length - i} more on muster`;
    out = next;
  }
  return out;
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

export function entryValue(e: Pick<BoardEntry, 'poll' | 'owner' | 'night'>): string {
  return `${e.poll}:${e.owner}:${e.night}`;
}

export function parseEntryValue(value: string): { poll: string; owner: string; night: string } | null {
  const m = value.match(/^([a-z0-9]{8}):([a-z0-9]{4,8}):(\d{4}-\d{2}-\d{2})$/);
  return m ? { poll: m[1], owner: m[2], night: m[3] } : null;
}

export function panelId(poll: string, owner: string, night: string, press: Press | 'refresh'): string {
  return `b:${poll}:${owner}:${night}:${press}`;
}

export function parsePanelId(id: string): { poll: string; owner: string; night: string; press: Press | 'refresh' } | null {
  const m = id.match(/^b:([a-z0-9]{8}):([a-z0-9]{4,8}):(\d{4}-\d{2}-\d{2}):(in|late|tentative|out|late\d{1,2}|spec|spec\d|usual|alt|alt[a-z0-9]{4}|main|note|refresh)$/);
  return m ? { poll: m[1], owner: m[2], night: m[3], press: m[4] as Press | 'refresh' } : null;
}

export interface BoardInput {
  channel: string;
  /** The guild's zone: days are grouped by its calendar. */
  tz: string;
  /** The game server's zone, for "server" times; empty shows none. */
  realm: string;
  title?: string;
  url: string;
  entries: BoardEntry[];
  now: number;
  days?: number;
}

/**
 * The channel's one board message. Mentions nobody, whatever it contains. Days are fields; the menus list
 * every night that's on, in order, 25 to a menu, up to four menus, with the link to muster last.
 */
export function board(input: BoardInput): DiscordMessage {
  const { tz, realm, url, now } = input;
  const days = boardDays(input.entries, tz, now, input.days ?? BOARD_DAYS);
  // Discord caps a whole embed at 6000 characters: days fill in order, and whatever doesn't fit is counted.
  const title = plain(input.title ?? 'Raids and events');
  let budget = LIMITS.embed - title.length - 40;
  let hidden = 0;
  const fields: { name: string; value: string }[] = [];
  for (const d of days) {
    const name = dayHeading(d.date, tz, now);
    const room = Math.min(LIMITS.field - 40, budget - name.length);
    const lines: string[] = [];
    let used = 0;
    for (const e of d.entries) {
      const line = entryLine(e, realm);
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
    const dates = [page[0], page[page.length - 1]].map((e) => dayHeading(dateKey(localTime(e.start, tz)), tz, now).split(' · ').pop());
    return {
      type: ROW,
      components: [
        {
          type: SELECT,
          custom_id: boardSelectId(input.channel, i),
          placeholder: (pages.length > 1 ? `sign up or see who’s coming · ${dates[0]}–${dates[1]}` : 'sign up or see who’s coming').slice(0, 150),
          options: page.map((e) => ({
            label: `${shortDay(e.start)} · ${plain(e.name)}`.slice(0, LIMITS.label),
            value: entryValue(e),
            description: `${optionTime(e)} · ${needsText(e)}`.slice(0, LIMITS.label),
          })),
        },
      ],
    };
  });
  components.push({ type: ROW, components: [{ type: BUTTON, style: STYLE.link, label: 'open muster', url }] });
  const description = days.length
    ? unlisted > 0
      ? `${unlisted} more on muster.`
      : undefined
    : 'Nothing planned in the next two weeks.';
  return {
    embeds: [
      {
        title,
        url,
        color: LAMP,
        ...(description ? { description } : {}),
        fields,
        timestamp: new Date(now).toISOString(),
      },
    ],
    components,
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
 * ("starts in" text ages, but Discord renders that itself, so starts don't count), or the guild's midnight
 * (today / tomorrow headings move, and day 14 comes into view).
 */
export function nextRefresh(entries: BoardEntry[], tz: string, now: number): number {
  const midnight = zonedInstant(addDays(today(tz, now), 1), 0, tz);
  const ends = entries.map((e) => e.end).filter((t) => t > now);
  return Math.min(midnight, ...ends);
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
  /** Officers also see out notes and, for a curated night, who is available but not picked. */
  officer: boolean;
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
  const r = roster(input.people, event, input.raid, input.team, input.poll);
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
export function eventPanel(input: PanelInput): DiscordMessage {
  const { entry, poll, people, event, viewer, officer, url } = input;
  const s = Math.floor(entry.start / 1000);
  const e = Math.floor(entry.end / 1000);
  const server = poll.realm ? ` · ${formatRange(entry.start, entry.end, poll.realm, true)} server time` : '';
  const lines = [`<t:${s}:F> – <t:${e}:t> (<t:${s}:R>)${server}`, ...(input.detail ?? []).map(plain).filter((d) => d !== '?')];
  const byId = new Map(people.map((p) => [p.id, p]));
  const signups = event?.people ?? {};
  const name = (id: string) => {
    const p = byId.get(id);
    if (!p) return '?';
    const now = playing(p, signups[id], poll.roles);
    const label = now.alt ? `${plain(now.name)} (${plain(p.name)})` : plain(p.name);
    const cls = now.changed ? classLabel(now.cls, now.specs) : now.cls;
    const late = signups[id]?.status === 'late' ? ` (${signups[id].late}m late)` : '';
    // Notes are private to the person and the officers: the panel is ephemeral, but members see each other's.
    const note = signups[id]?.note && (officer || id === viewer) ? ` — *${plain(signups[id].note!)}*` : '';
    return `${label}${cls ? ` · ${cls}` : ''}${late}${note}`;
  };
  const fields: { name: string; value: string; inline?: boolean }[] = [];
  const mine = standing(input);
  const own = viewer ? signups[viewer] : undefined;
  fields.push({ name: 'Your answer', value: STANDING_TEXT[mine] + (own?.note ? `\nNote: *${plain(own.note)}*` : '') });

  if (entry.selection === 'open') {
    const r = roster(people, event, input.raid, input.team, poll);
    const roles = Object.keys(r.seating.want).length ? Object.keys(r.seating.want) : [...new Set(r.seating.seated.map((x) => x.role))];
    for (const role of roles) {
      const seated = r.seating.seated.filter((x) => x.role === role);
      const want = r.seating.want[role];
      fields.push({
        name: `${ROLE_LABEL[role] ?? (role || 'Coming')} ${want !== undefined ? `${seated.length}/${want}` : seated.length}`,
        value: fieldValue(seated.map((x) => name(x.id))) || '—',
        inline: true,
      });
    }
    if (r.standby.length) fields.push({ name: `Standby ${r.standby.length}`, value: fieldValue(r.standby.map(name)) });
    if (r.tentative.length) fields.push({ name: `Maybe ${r.tentative.length}`, value: fieldValue(r.tentative.map(name)) });
    if (r.out.length) fields.push({ name: `Out ${r.out.length}`, value: officer ? fieldValue(r.out.map(name)) : `${r.out.length} can’t make it` });
  } else {
    const c = curatedPicks(input);
    if (entry.published || officer) {
      const heading = entry.published ? 'Roster' : 'Picked so far (only officers see this)';
      fields.push({ name: `${heading} ${c.picked.length}${entry.size ? `/${entry.size}` : ''}`, value: fieldValue(c.picked.map((p) => name(p.id))) || '—' });
      if (c.standby.length) fields.push({ name: `Standby ${c.standby.length}`, value: fieldValue(c.standby.map(name)) });
    }
    if (officer) {
      if (c.pending.length) fields.push({ name: `Available, not picked ${c.pending.length}`, value: fieldValue(c.pending.map(name)) });
    } else if (!entry.published) {
      const counts: Record<string, number> = {};
      for (const id of [...c.picked.map((p) => p.id), ...c.standby, ...c.pending]) counts[c.roleOf(id) || 'any'] = (counts[c.roleOf(id) || 'any'] ?? 0) + 1;
      const summary = Object.entries(counts).map(([role, n]) => `${n} ${(ROLE_WORD[role] ?? [role, role])[n === 1 ? 0 : 1]}`).join(' · ');
      fields.push({ name: `Available ${entry.waiting}`, value: summary || '—' });
    }
  }

  const id = (press: Press | 'refresh') => panelId(entry.poll, entry.owner, entry.night, press);
  const on = (status: SignupStatus) => (own?.status === status ? STYLE.success : status === 'out' ? STYLE.secondary : STYLE.primary);
  const curated = entry.selection === 'curated';
  const components: object[] =
    entry.state === 'off'
      ? [{ type: ROW, components: [{ type: BUTTON, style: STYLE.link, label: 'open muster', url }] }]
      : [
          {
            type: ROW,
            components: [
              { type: BUTTON, style: on('in'), label: curated ? 'available' : 'in', custom_id: id('in') },
              { type: BUTTON, style: on('late'), label: 'late', custom_id: id('late') },
              { type: BUTTON, style: on('tentative'), label: 'maybe', custom_id: id('tentative') },
              { type: BUTTON, style: on('out'), label: curated ? 'can’t' : 'out', custom_id: id('out') },
            ],
          },
          {
            type: ROW,
            components: [
              { type: BUTTON, style: STYLE.secondary, label: 'role / spec', custom_id: id('spec') },
              { type: BUTTON, style: STYLE.secondary, label: 'on my alt', custom_id: id('alt') },
              { type: BUTTON, style: STYLE.secondary, label: own?.note ? 'change note' : 'add note', custom_id: id('note') },
              { type: BUTTON, style: STYLE.link, label: 'muster', url },
            ],
          },
        ];
  const title = entry.state === 'off' ? `Called off: ${plain(entry.name)}` : plain(entry.name);
  // A full 40 with notes can pass Discord's 6000 characters for a whole embed: share what's left evenly.
  const description = entry.state === 'off' ? `~~${lines[0]}~~` : lines.join('\n');
  const size = () => title.length + description.length + fields.reduce((n, f) => n + f.name.length + f.value.length, 0);
  if (size() > LIMITS.embed) {
    const share = Math.floor((LIMITS.embed - title.length - description.length - 100) / fields.length) - 30;
    for (const f of fields) if (f.value.length > share) f.value = fieldValue(f.value.split('\n').filter((l) => !l.startsWith('…and')), share);
  }
  return {
    flags: EPHEMERAL,
    embeds: [{ title, url, description, color: LAMP, fields }],
    components,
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
  /** 'YYYY-MM-DD' of the Monday the last digest covered, if any. */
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

/**
 * The week's one heads-up, or null: no roles to ping, already sent this week, or nothing new this week.
 * It mentions roles only and links to the board, so it is two lines, not a roster.
 */
export function weeklyDigest(input: DigestInput): DiscordMessage | null {
  const week = weekOf(input.tz, input.now);
  if (!input.roles.length || input.lastWeek === week) return null;
  const end = zonedInstant(addDays(parseDate(week)!, 7), 0, input.tz);
  const nights = input.entries.filter((e) => e.state !== 'off' && e.end > input.now && e.start < end);
  if (!nights.length) return null;
  const roles = [...new Set(input.roles)].slice(0, 100);
  const open = nights.filter((e) => needsText(e).startsWith('needs') || (e.selection === 'curated' && !e.published)).length;
  const text = `${nights.length === 1 ? 'One night' : `${nights.length} nights`} this week${open ? `, ${open} still looking for people` : ''}: ${input.boardUrl}`;
  return { content: `${roles.map((r) => `<@&${r}>`).join(' ')}\n${text}`.slice(0, LIMITS.content), allowed_mentions: { roles } };
}
