import type { Alt, Person, PollSettings } from './types';
import type { Raid, RaidNight } from './raid';
import { type EventSignups, type Roster, type Seats, type Signup, LATE_STEPS, SIGNUP_NOTE_MAX, leadSpec, playing, roster } from './signup';
import { classLabel, rolesFor, specsFor } from './classes';
import { MINUTE } from './time';
import { formatRange } from './format';

// The raid card: one Discord message for one night of one raid, which the bot posts once and then edits as
// people sign up. Built here from the poll's own state, so the card and the page never disagree.
//
// Buttons carry the poll, the raid and the night in their custom_id ('m:<poll>:<owner>:<night>:<what>'),
// so a press finds its way back without the bot keeping any index of its own.

/** Who a message may ping: `{ parse: [] }` pings no one; otherwise exactly the roles and people listed. */
export type AllowedMentions = { parse?: string[]; roles?: string[]; users?: string[] };

export interface DiscordMessage {
  content?: string;
  embeds?: object[];
  components?: object[];
  /** Required, so no message can go out without saying whom it may mention (Discord's default is everyone named in it). */
  allowed_mentions: AllowedMentions;
  flags?: number;
}

/** Ephemeral: only the person who pressed sees the reply. */
export const EPHEMERAL = 64;

export const RAIDER_WELCOME = 'Everything you need works directly in Discord. No external website, downloads or separate account required.';

const BUTTON = 2;
const SELECT = 3;
const ROW = 1;
export const viewOnMuster = (url: string) => ({ type: BUTTON, style: STYLE.link, label: 'View on Muster', url });

const STYLE = { primary: 1, secondary: 2, success: 3, danger: 4, link: 5 } as const;

/** Custom Discord Application Emojis keyed by class or role name ('paladin', 'tank', …). */
export type EmojiMap = Record<string, { id: string; name: string }>;

const ROLE_FALLBACK: Record<string, string> = { tank: '🛡️', healer: '💚', dps: '⚔️' };
const CLASS_FALLBACK: Record<string, string> = {
  warrior: '⚔️',
  paladin: '🔨',
  hunter: '🏹',
  rogue: '🗡️',
  priest: '✨',
  shaman: '⚡',
  mage: '❄️',
  warlock: '🔥',
  druid: '🌿',
};

function emojiTag(emojis: EmojiMap | undefined, key: string, fallback = ''): string {
  const custom = emojis?.[key];
  if (custom) return `<:${custom.name}:${custom.id}>`;
  return fallback;
}

/** A class's icon and a role's, as the cards draw them: the guild's own emoji when there is one, else a plain one. Followed by a space, or empty. */
export function classIcon(emojis: EmojiMap | undefined, cls: string | undefined): string {
  const icon = cls ? emojiTag(emojis, cls, CLASS_FALLBACK[cls] ?? '') : '';
  return icon ? `${icon} ` : '';
}
export function roleIcon(emojis: EmojiMap | undefined, role: string): string {
  const icon = emojiTag(emojis, role, ROLE_FALLBACK[role] ?? '');
  return icon ? `${icon} ` : '';
}

function componentEmoji(emojis: EmojiMap | undefined, key: string, fallback = ''): { id: string; name: string } | { name: string } | undefined {
  const custom = emojis?.[key];
  if (custom) return { id: custom.id, name: custom.name };
  return fallback ? { name: fallback } : undefined;
}

/** The lamp colour from the page, for the card's edge; dim once a night is called off. */
const LAMP = 0xf2c46d;
const DIM = 0x5b6170;

/**
 * What the tap that began a claim or join was. 'none' is a press that isn't an answer (role / spec, on my
 * alt, add note, a late step) from a private panel: they link, and land on the panel with nothing recorded.
 */
export type OnboardIntent = 'in' | 'late' | 'tentative' | 'out' | 'none';

/**
 * What a button does: sign up (in, late, tentative, out); late by so many minutes; ask which spec, then
 * play the class's nth spec or the usual ones; ask which character, then play an alt (by id) or the main.
 */
export type Press =
  | 'in'
  | 'late'
  | 'tentative'
  | 'out'
  | `late${number}`
  | 'spec'
  | `spec${number}`
  | 'usual'
  | 'alt'
  | `alt${string}`
  | 'main'
  | 'note';

/** Which family of custom ids a button belongs to: 'm' presses update a night's card, 'b' presses update the board's private panel. */
export type IdPrefix = 'm' | 'b';

export function customId(poll: string, owner: string, night: string, press: Press, prefix: IdPrefix = 'm'): string {
  return `${prefix}:${poll}:${owner}:${night}:${press}`;
}

export function parseCustomId(id: string): { poll: string; owner: string; night: string; press: Press } | null {
  const m = id.match(/^m:([a-z0-9]{8}):([a-z0-9]{4,8}):(\d{4}-\d{2}-\d{2}):(in|late|tentative|out|late\d{1,2}|spec|spec\d|usual|alt|alt[a-z0-9]{4}|main|note)$/);
  if (!m) return null;
  const press = m[4] as Press;
  if (press.startsWith('late') && press !== 'late' && !LATE_STEPS.includes(Number(press.slice(4)))) return null;
  return { poll: m[1], owner: m[2], night: m[3], press };
}

// A claim or join started from a private panel ends back on that panel. Its ids are the card's with a
// closing ':b', so every id posted before this existed still reads as it did, and none is longer than 62
// characters (Discord allows 100).
const FROM_PANEL = ':b';

export function claimSelectId(poll: string, owner: string, night: string, intent: OnboardIntent, prefix: IdPrefix = 'm'): string {
  return `c:${poll}:${owner}:${night}:${intent}${prefix === 'b' ? FROM_PANEL : ''}`;
}

export function joinClassId(poll: string, owner: string, night: string, intent: OnboardIntent, prefix: IdPrefix = 'm'): string {
  return `j:${poll}:${owner}:${night}:${intent}${prefix === 'b' ? FROM_PANEL : ''}`;
}

export function joinSpecId(
  poll: string,
  owner: string,
  night: string,
  intent: OnboardIntent,
  cls: string,
  specIndex: number,
  prefix: IdPrefix = 'm',
): string {
  return `s:${poll}:${owner}:${night}:${intent}:${cls}:${specIndex}${prefix === 'b' ? FROM_PANEL : ''}`;
}

/** `panel` is set only for a claim or join that began on a private panel, so ids from cards parse exactly as they always did. */
export type OnboardAction =
  | { kind: 'claim'; poll: string; owner: string; night: string; intent: OnboardIntent; panel?: true }
  | { kind: 'joinClass'; poll: string; owner: string; night: string; intent: OnboardIntent; panel?: true }
  | { kind: 'joinSpec'; poll: string; owner: string; night: string; intent: OnboardIntent; cls: string; specIndex: number; panel?: true };

export function parseOnboardId(id: string): OnboardAction | null {
  const cj = id.match(/^([cj]):([a-z0-9]{8}):([a-z0-9]{4,8}):(\d{4}-\d{2}-\d{2}):(in|late|tentative|out|none)(:b)?$/);
  // A press that isn't an answer only comes from a panel: a card's ids never carry it.
  if (cj && cj[5] === 'none' && !cj[6]) return null;
  if (cj) {
    return {
      kind: cj[1] === 'c' ? 'claim' : 'joinClass',
      poll: cj[2],
      owner: cj[3],
      night: cj[4],
      intent: cj[5] as OnboardIntent,
      ...(cj[6] ? { panel: true as const } : {}),
    };
  }
  const s = id.match(/^s:([a-z0-9]{8}):([a-z0-9]{4,8}):(\d{4}-\d{2}-\d{2}):(in|late|tentative|out|none):([a-z0-9 -]{1,16}):(\d)(:b)?$/);
  if (s && s[4] === 'none' && !s[7]) return null;
  if (s) {
    return {
      kind: 'joinSpec',
      poll: s[1],
      owner: s[2],
      night: s[3],
      intent: s[4] as OnboardIntent,
      cls: s[5],
      specIndex: Number(s[6]),
      ...(s[7] ? { panel: true as const } : {}),
    };
  }
  return null;
}

/** The private word after signing up over another night (`clashesFor` in clash.ts): both stand. */
export function clashNotice(nights: readonly { name: string; start: number; end: number }[]): string {
  const shown = nights.slice(0, 8).map((n) => `• **${plain(n.name).slice(0, 80)}** <t:${Math.floor(n.start / 1000)}:F> – <t:${Math.floor(n.end / 1000)}:t>`);
  if (nights.length > shown.length) shown.push(`…and ${nights.length - shown.length} more`);
  return `⚠️ This overlaps ${nights.length > 1 ? 'other raids' : 'another raid'} you’re signed up for.\n${shown.join('\n')}\n${nights.length > 1 ? 'All' : 'Both'} sign-ups are saved.`;
}

/** Names that can't break out of Discord's markdown. */
export function plain(text: string): string {
  return text.replace(/[\\*_~`|>#@[\]()<:]/g, '').trim() || '?';
}

const ROLE_LABEL: Record<string, string> = { tank: 'Tanks', healer: 'Healers', dps: 'DPS' };
const label = (role: string) => ROLE_LABEL[role] ?? role.charAt(0).toUpperCase() + role.slice(1);

/** "🔨 Faye · paladin", "Alty (Faye) · holy paladin": class icon + name + class/spec. */
function who(p: Person | undefined, signup: Signup | undefined, roles: string[], team: Seats | null, emojis?: EmojiMap, extra = ''): string {
  if (!p) return '?';
  const now = playing(p, signup, roles, leadSpec(team, p));
  const name = now.alt ? `${plain(now.name)} (${plain(p.name)})` : plain(p.name);
  const cls = now.changed ? classLabel(now.cls, now.specs) : now.cls;
  const icon = now.cls ? emojiTag(emojis, now.cls, CLASS_FALLBACK[now.cls] ?? '') : '';
  return `${icon ? `${icon} ` : ''}${name}${cls ? ` · ${cls}` : ''}${extra}`;
}

/** A list for one field, kept under Discord's 1024 characters. */
function list(lines: string[]): string {
  if (!lines.length) return '—';
  let out = '';
  for (let i = 0; i < lines.length; i++) {
    const next = out ? `${out}\n${lines[i]}` : lines[i];
    if (next.length > 980) return `${out}\n…and ${lines.length - i} more`;
    out = next;
  }
  return out;
}

export interface CardInput {
  poll: Pick<PollSettings, 'title' | 'tz' | 'realm' | 'size' | 'makeup' | 'slot' | 'roles' | 'mode'> & { id: string };
  people: Person[];
  /** The team or event whose raid this is, or null for the poll's own. */
  team: (Seats & { id: string; name: string }) | null;
  /** Lines under the time, such as who an event is for and its note. */
  detail?: string[];
  /** The title it was posted with, for a card whose raid or event is gone. */
  title?: string;
  raid: Pick<Raid, 'start' | 'minutes'>;
  night: RaidNight;
  event: EventSignups | undefined;
  /** The poll's page. */
  url: string;
  /** A night no longer on: called off, or the raid moved or unlocked. */
  gone?: 'off' | 'moved';
  /** Optional custom Discord Application Emojis for roles and classes. */
  emojis?: EmojiMap;
  /** Who is coming on another raid night over this one (`elsewhere` in clash.ts): they are not yet to answer here. */
  elsewhere: ReadonlySet<string>;
}

export function cardTitle(input: Pick<CardInput, 'poll' | 'team' | 'night'>): string {
  const day = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: input.poll.tz }).format(
    input.night.start,
  );
  return `${plain(input.team?.name ?? input.poll.title)} · ${day}`;
}

export function raidCard(input: CardInput): DiscordMessage {
  const { poll, people, team, night, emojis } = input;
  const s = Math.floor(night.start / 1000);
  const e = Math.floor(night.end / 1000);
  const server = poll.realm ? ` · ${formatRange(night.start, night.end, poll.realm, true)} server time` : '';
  const lines = [`<t:${s}:F> – <t:${e}:t> (<t:${s}:R>)${server}`];
  if (input.detail) lines.push(...input.detail.map((d) => plain(d)).filter((d) => d !== '?'));
  else if (team && poll.title !== team.name) lines.push(plain(poll.title));

  if (input.gone) {
    return {
      embeds: [
        {
          title: `${input.gone === 'off' ? 'Called off' : 'Moved'}: ${input.title ?? cardTitle(input)}`,
          description: `~~${lines[0]}~~\n${input.gone === 'off' ? 'This night is off.' : 'This raid has a new time: check the Raider menu.'}`,
          color: DIM,
        },
      ],
      components: [{ type: ROW, components: [{ type: BUTTON, style: STYLE.secondary, label: 'Raider menu', custom_id: 'raider' }] }],
      allowed_mentions: { parse: [] },
    };
  }

  const byId = new Map(people.map((p) => [p.id, p]));
  const r: Roster = roster(people, input.event, input.raid, team, poll, { night: night.night, elsewhere: input.elsewhere });
  const signups = input.event?.people ?? {};
  const extraOf = (id: string, includeLate = true) => {
    const s = signups[id];
    const parts: string[] = [];
    if (includeLate && s?.status === 'late') parts.push(`(${s.late}m late)`);
    if (s?.note) parts.push(`— *${plain(s.note)}*`);
    return parts.length ? ` ${parts.join(' ')}` : '';
  };
  const fields: object[] = [];
  const roles = Object.keys(r.seating.want).length ? Object.keys(r.seating.want) : [...new Set(r.seating.seated.map((x) => x.role))];
  for (const role of roles) {
    const seated = r.seating.seated.filter((x) => x.role === role);
    const want = r.seating.want[role];
    const rIcon = emojiTag(emojis, role, ROLE_FALLBACK[role] ?? '');
    fields.push({
      name: `${rIcon ? `${rIcon} ` : ''}${label(role || 'seated')} ${want !== undefined ? `${seated.length}/${want}` : seated.length}`,
      value: list(seated.map((x) => who(byId.get(x.id), signups[x.id], poll.roles, team, emojis, extraOf(x.id)))),
      inline: true,
    });
  }
  if (r.standby.length) {
    fields.push({
      name: `🪑 Standby ${r.standby.length}`,
      value: list(r.standby.map((id) => who(byId.get(id), signups[id], poll.roles, team, emojis, extraOf(id)))),
    });
  }
  if (r.tentative.length) {
    fields.push({
      name: `❓ Maybe ${r.tentative.length}`,
      value: list(r.tentative.map((id) => who(byId.get(id), signups[id], poll.roles, team, emojis, extraOf(id, false)))),
    });
  }
  if (r.out.length) {
    fields.push({
      name: `❌ Out ${r.out.length}`,
      value: list(r.out.map((id) => `${plain(byId.get(id)?.name ?? '?')}${extraOf(id, false)}`)),
    });
  }

  const size = team ? team.size : poll.size;
  const seatedCount = r.seating.seated.length;
  const footer = size
    ? `${seatedCount} of ${size} seated${r.unanswered.length ? ` · ${r.unanswered.length} yet to answer` : ''}`
    : `${seatedCount} coming${r.unanswered.length ? ` · ${r.unanswered.length} yet to answer` : ''}`;

  const id = (press: Press) => customId(poll.id, team?.id ?? 'raid', night.night, press);
  return {
    embeds: [
      {
        title: cardTitle(input),
        description: lines.join('\n'),
        color: LAMP,
        fields,
        footer: { text: `${footer} · answer here in Discord` },
      },
    ],
    components: [
      {
        type: ROW,
        components: [
          { type: BUTTON, style: STYLE.success, label: 'in', emoji: { name: '✅' }, custom_id: id('in') },
          { type: BUTTON, style: STYLE.primary, label: 'late', emoji: { name: '⏰' }, custom_id: id('late') },
          { type: BUTTON, style: STYLE.secondary, label: 'maybe', emoji: { name: '❓' }, custom_id: id('tentative') },
          { type: BUTTON, style: STYLE.secondary, label: 'out', emoji: { name: '❌' }, custom_id: id('out') },
          { type: BUTTON, style: STYLE.secondary, label: 'Raider menu', custom_id: 'raider' },
        ],
      },
      {
        type: ROW,
        components: [
          { type: BUTTON, style: STYLE.secondary, label: 'role / spec', emoji: { name: '🔄' }, custom_id: id('spec') },
          { type: BUTTON, style: STYLE.secondary, label: 'on my alt', emoji: { name: '👤' }, custom_id: id('alt') },
          { type: BUTTON, style: STYLE.secondary, label: 'add note', emoji: { name: '💬' }, custom_id: id('note') },
          { type: BUTTON, style: STYLE.secondary, label: 'Getting started', custom_id: 'raider-help' },
          viewOnMuster(input.url),
        ],
      },
      // The night's private panel, as a board post's Details opens it: the other two rows are full.
      { type: ROW, components: [{ type: BUTTON, style: STYLE.secondary, label: 'Details', custom_id: `f:${poll.id}:${team?.id ?? 'raid'}:${night.night}:refresh` }] },
    ],
    allowed_mentions: { parse: [] },
  };
}

/** First tap from someone Discord hasn't linked yet: claim an unlinked name on the poll, or pick class to join here. */
export function onboardAsk(opts: {
  poll: string;
  owner: string;
  night: string;
  intent: OnboardIntent;
  url: string;
  claimable: Pick<Person, 'id' | 'name' | 'cls' | 'specs'>[];
  classes: string[];
  emojis?: EmojiMap;
  /** 'b' when it follows a press on a private panel, so the claim comes back to the panel. */
  prefix?: IdPrefix;
}): DiscordMessage {
  const { poll, owner, night, intent, claimable, classes, emojis, prefix } = opts;
  const components: object[] = [];
  if (claimable.length > 0) {
    components.push({
      type: ROW,
      components: [
        {
          type: SELECT,
          custom_id: claimSelectId(poll, owner, night, intent, prefix),
          placeholder: 'Already on the chart? Claim your name…',
          options: claimable.slice(0, 25).map((p) => {
            const desc = p.cls ? classLabel(p.cls, p.specs) : '';
            const emoji = p.cls ? componentEmoji(emojis, p.cls, CLASS_FALLBACK[p.cls] ?? '') : undefined;
            return {
              label: plain(p.name).slice(0, 100),
              value: p.id,
              ...(desc ? { description: desc.slice(0, 100) } : {}),
              ...(emoji ? { emoji } : {}),
            };
          }),
        },
      ],
    });
  }
  if (classes.length > 0) {
    components.push({
      type: ROW,
      components: [
        {
          type: SELECT,
          custom_id: joinClassId(poll, owner, night, intent, prefix),
          placeholder: claimable.length ? 'New here? Pick your class to sign up…' : 'Pick your class to sign up…',
          options: classes.slice(0, 25).map((cls) => {
            const emoji = componentEmoji(emojis, cls, CLASS_FALLBACK[cls] ?? '');
            return {
              label: cls.slice(0, 100),
              value: cls,
              ...(emoji ? { emoji } : {}),
            };
          }),
        },
      ],
    });
  }
  components.push({
    type: ROW,
    components: [
      { type: BUTTON, style: STYLE.secondary, label: 'Raider menu', custom_id: 'raider' },
      { type: BUTTON, style: STYLE.secondary, label: 'Getting started', custom_id: 'raider-help' },
    ],
  });
  const more = claimable.length > 25 ? ' Don’t see your name? Choose Raider menu → Claim my character.' : '';
  const intro = [
    'Muster doesn’t know your Discord account yet.',
    claimable.length ? 'Already listed? Claim your name below.' + more : '',
    classes.length ? 'New here? Pick a class to join with your Discord display name, or use Raider menu → Join to enter a character name.' : '',
    intent === 'none' ? 'Linking here leaves your RSVP blank.'
      : intent === 'late' ? 'After linking below, choose how late you’ll be.'
      : `Linking below also records **${intent === 'tentative' ? 'maybe' : intent}** for this night.`,
    'Getting started explains the steps without changing your answer.',
  ].filter(Boolean).join('\n');
  return {
    flags: EPHEMERAL,
    content: intro,
    components,
    allowed_mentions: { parse: [] },
  };
}

/** Second step when someone new joins from Discord: pick their spec. */
export function joinSpecAsk(opts: {
  poll: string;
  owner: string;
  night: string;
  intent: OnboardIntent;
  cls: string;
  prefix?: IdPrefix;
}): DiscordMessage {
  const { poll, owner, night, intent, cls, prefix } = opts;
  return {
    flags: EPHEMERAL,
    content: `Which spec on your ${cls}?`,
    components: [
      {
        type: ROW,
        components: specsFor(cls).map((spec, i) => ({
          type: BUTTON,
          style: STYLE.primary,
          label: spec,
          custom_id: joinSpecId(poll, owner, night, intent, cls, i, prefix),
        })),
      },
    ],
    allowed_mentions: { parse: [] },
  };
}

/** "Which role/spec?", for one night: the character's class's specs with their raid role, plus back to usual. */
export function specAsk(
  poll: string,
  owner: string,
  night: string,
  cls: string,
  current: string[] | undefined,
  emojis?: EmojiMap,
  prefix: IdPrefix = 'm',
): DiscordMessage {
  return {
    flags: EPHEMERAL,
    content: `Which role / spec this night, on your ${cls}?`,
    components: [
      {
        type: ROW,
        components: [
          ...specsFor(cls).map((spec, i) => {
            const roles = rolesFor(cls, [spec]);
            const primary = roles[0] ?? 'dps';
            const emoji = componentEmoji(emojis, primary, ROLE_FALLBACK[primary] ?? '');
            return {
              type: BUTTON,
              style: current?.length === 1 && current[0] === spec ? STYLE.success : STYLE.primary,
              label: roles.length ? `${spec} (${roles.join('/')})` : spec,
              ...(emoji ? { emoji } : {}),
              custom_id: customId(poll, owner, night, `spec${i}`, prefix),
            };
          }),
          { type: BUTTON, style: current?.length ? STYLE.secondary : STYLE.success, label: 'my usual', custom_id: customId(poll, owner, night, 'usual', prefix) },
        ],
      },
    ],
    allowed_mentions: { parse: [] },
  };
}

/** "Which character?": their alts and their main. */
export function altAsk(
  poll: string,
  owner: string,
  night: string,
  main: string,
  alts: Alt[],
  current: string | undefined,
  prefix: IdPrefix = 'm',
): DiscordMessage {
  return {
    flags: EPHEMERAL,
    content: 'Which character this night?',
    components: [
      {
        type: ROW,
        components: [
          ...alts.map((a) => ({
            type: BUTTON,
            style: current === a.id ? STYLE.success : STYLE.primary,
            label: `${a.name} · ${a.cls || 'alt'}`.slice(0, 80),
            custom_id: customId(poll, owner, night, `alt${a.id}`, prefix),
          })),
          { type: BUTTON, style: current ? STYLE.secondary : STYLE.success, label: `${main} (main)`.slice(0, 80), custom_id: customId(poll, owner, night, 'main', prefix) },
        ],
      },
    ],
    allowed_mentions: { parse: [] },
  };
}

/** Discord modal (type 9) for an optional short note on a night's sign-up. */
export function noteModal(poll: string, owner: string, night: string, current?: string, prefix: IdPrefix = 'm'): object {
  return {
    custom_id: customId(poll, owner, night, 'note', prefix),
    title: 'Sign-up note',
    components: [
      {
        type: ROW,
        components: [
          {
            type: 4,
            custom_id: 'note',
            label: 'Note for this raid (leave blank to clear)',
            style: 1,
            required: false,
            max_length: SIGNUP_NOTE_MAX,
            value: current ?? '',
            placeholder: 'e.g. can flex heal, hard stop at 11pm, out of town',
          },
        ],
      },
    ],
  };
}

/** "How late?", for whoever pressed late: their own, ephemeral, row of steps. */
export function lateAsk(poll: string, owner: string, night: string, prefix: IdPrefix = 'm'): DiscordMessage {
  return {
    flags: EPHEMERAL,
    content: 'How late will you be?',
    components: [
      {
        type: ROW,
        components: LATE_STEPS.map((m) => ({
          type: BUTTON,
          style: STYLE.primary,
          label: m < 60 ? `${m} min` : m === 60 ? '1 hour' : `${m / 60} hours`,
          custom_id: customId(poll, owner, night, `late${m}`, prefix),
        })),
      },
    ],
    allowed_mentions: { parse: [] },
  };
}

/** The ping that goes with a new card: its teams' roles, and each person to mention by name. */
export function pingFor(roles: string[], users: string[]): Pick<DiscordMessage, 'content' | 'allowed_mentions'> {
  // Discord takes 100 of each and 2000 characters: roles first, then as many people as fit.
  const r: string[] = [];
  const u: string[] = [];
  let content = '';
  const add = (into: string[], id: string, mention: string) => {
    if (into.length >= 100 || into.includes(id) || content.length + mention.length + 1 > 2000) return;
    into.push(id);
    content += content ? ` ${mention}` : mention;
  };
  for (const id of roles) add(r, id, `<@&${id}>`);
  for (const id of users) add(u, id, `<@${id}>`);
  if (!content) return { allowed_mentions: { parse: [] } };
  return { content, allowed_mentions: { ...(r.length ? { roles: r } : {}), ...(u.length ? { users: u } : {}) } };
}

/** A short line pinging people, for reminders and changes. Empty when there's no one to tell. */
export function notice(text: string, users: string[]): DiscordMessage | null {
  if (!users.length) return null;
  const capped = users.slice(0, 100);
  return { content: `${capped.map((u) => `<@${u}>`).join(' ')}\n${text}`, allowed_mentions: { users: capped } };
}

export const DAY = 24 * 60 * MINUTE;
