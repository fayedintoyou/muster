import * as Effect from 'effect/Effect';
import { type ManageInput, type ManagePress, confirmRemove, confirmSwap, manageList, managePlayer, manageStop, managedPlayers, seatEffect } from '../src/core/manage';
import { hubLogs } from './logs/access';
import { nextRaidAlarm, raidAlarm } from './raid-alarm';
import * as Result from 'effect/Result';
import { alertMenu, type Alerts, privateView, raider, whoTeams, guestConfirm, guestDecision, guestDenied, guestView, type GuestItem } from './raider';
import { DurableObject } from 'cloudflare:workers';
import type { Alt, Person, Poll, PollSettings, PollState } from '../src/core/types';
import { slotKeys } from '../src/core/slots';
import { type Raid, type RaidNight, validateRaid } from '../src/core/raid';
import { type EventSignups, type GuestAction, type GuestRequests, maySignUp, POLL_RAID, type Signup, type SignupChange, checkPlaying, eventKey, leadSpec, nextSignup, playing, roster, validateSignup } from '../src/core/signup';
import { type Groups, arrange, groupCount, moveInGroups, validateGroupMove } from '../src/core/groups';
import { elsewhere, overlappingNights, rosterFor, signedUpOverlaps } from '../src/core/clash';
import { EVENT_LIMITS, type OneOff, type RaidOf, currentEvents, eventRaid, eventTeamIds, nightsOf, parseDay, parseWhen, raidsOf, teamNamesOf, validateEvent } from '../src/core/event';
import { usualMakeup } from '../src/core/seating';
import { specsFor, classLabel } from '../src/core/classes';
import { addDays, compareDates, dateKey, today, zonedInstant } from '../src/core/time';
import { absenceRange } from '../src/core/format';
import { type Absence, currentAbsences, validateAbsences } from '../src/core/absence';
import { TEAM_LIMITS, type Team, teamMembers, validateRecruit, validateTeam } from '../src/core/team';
import { applyRosterChange, validateRosterChange } from '../src/core/roster';
import { REALM_TIME, ROLES, WOW_CLASSES, rolesFor } from '../src/core/classes';
import {
  LIMITS,
  cleanLine,
  cleanMarks,
  cleanPersonRoles,
  cleanNote,
  cleanSpec,
  nameKey,
  validateName,
  validatePassword,
  validateAlts,
  validateClass,
  validateSettings,
} from '../src/core/validate';
import { hashPassword, randomId, randomToken, sameHash, sha256 } from './crypto';
import { postRoster, rosterEmbed } from '../src/core/postRoster';
import { SNOWFLAKE, type BotLayout, type BotLink, type NightRef, WORDS_QUEUE, channelOf, firstSettings, movedSettings, pingOf, postsTo, validateAnnouncement, validateBotSettings, validateLayout, validateWords, withKnownBoards } from '../src/core/bot';
import {
  ASK_GAP_MS,
  DISCORD_AHEAD_MS,
  type BoardEntry,
  type BoardRecord,
  type AnnouncedNight,
  announceMessage,
  announceable,
  askMessage,
  board,
  boardSync,
  boardTitle,
  entryFrom,
  eventPanel,
  featuredNight,
  regulars,
  fingerprint,
  goneNightPanel,
  inDiscordWindow,
  jumpUrl,
  movedCard,
  nextDigest,
  nextRefresh,
  stillNeeds,
  weekEnd,
  weekOf,
  weeklyDigest,
} from '../src/core/discordBoard';
import {
  DAY,
  type DiscordMessage,
  EPHEMERAL,
  type EmojiMap,
  type IdPrefix,
  type OnboardAction,
  type OnboardIntent,
  type Press,
  altAsk,
  cardTitle,
  joinSpecAsk,
  lateAsk,
  noteModal,
  notice,
  onboardAsk,
  clashNotice,
  pingFor,
  plain,
  raidCard,
  specAsk,
} from '../src/core/card';
import { Abandoned, type Calls, DiscordError, type DmChannels, Unlinked, Wire, discord, botReady } from './discord-api';
import {
  AUTH_HOLD_MS,
  BOARD_EDIT_GAP_MS,
  BOARD_EDIT_WORST,
  BOARD_NONCE_WORST,
  BOARD_PIN_WORST,
  BOARD_POST_WORST,
  BOARD_REMOVE_WORST,
  MAX_TRIES as MAX_SEND_TRIES,
  type Notice,
  PIN_TRIES,
  aboutOldNight,
  backoff,
  boardBackoff,
  boardFits,
  boardOutcome,
  cardFits,
  classify,
  dmRoom,
  dmWorstCost,
  fromOutbox,
  holdFor,
  inOrder,
  nextBoardEdit,
  nonceFresh,
  noteFresh,
  START_GRACE,
  noticeKey,
  pinRefused,
  queueWake,
  stale,
} from '../src/core/outbox';

// One object per poll. Its storage holds the poll ('poll'), the admin token's hash ('admin'), a version
// that every change bumps ('version'), and one record per person ('p:<id>'). Each raid night keeps its
// sign-ups ('s:<event>') and groups ('g:<event>'); each raid's group template sits in 'layouts'.
//
// With the bot connected ('bot'), each raid night's post is a card record ('c:<event key>'), and the one
// alarm posts, edits, reminds and sends notices: see `alarm`.
//
// Every read-modify-write below runs without an await between the read and the write (the synchronous
// KV API), so two people saving at once can't lose each other's answers. Hashing happens before.

/**
 * Past nights, for each raid there is now, that a read goes through before it lists each raid from yesterday
 * instead. Every list costs a few records' worth of reading, so a hub with little history keeps its one list.
 */
const PAST_NIGHTS_PER_RAID = 4;

interface StoredPerson {
  id: string;
  name: string;
  key: string;
  roles: string[];
  /** Missing on people who answered before there were classes. */
  cls?: string;
  /** Missing on people who answered before they picked specs. */
  specs?: string[];
  /** Missing on people who answered before there was a spec. */
  spec?: string;
  /** Missing on people who answered before there were notes. */
  note?: string;
  /** Missing on people who answered before it was asked. */
  level60?: boolean;
  marks: Person['marks'];
  salt?: string;
  pass?: string;
  /** Wrong passwords in a row, and when the first of them was: past a few, claiming waits a while. */
  tries?: { n: number; since: number };
  /** The Discord account linked to this person. With it they sign in with Discord on any device. */
  discord?: { id: string; name: string };
  /** Missing on people who haven't added any. */
  alts?: Alt[];
  /** Hashes of this person's sign-in tokens, newest last: one per device. */
  tokens: string[];
  /** Dated absences, for every raid in their span. Never in the poll's state: see `absences()`. */
  absences?: Absence[];
  created: number;
  updated: number;
}

/** One raid night's post in Discord. */
/** Discord answered 401: the bot's token is wrong or revoked, so this run stops and every call waits. */
class BadToken extends Error {}

interface CardRecord {
  channel: string;
  /**
   * The card's message. Missing for a night whose channel has a board instead of a card, and for a card
   * taken down when its channel's board went away and not yet posted again.
   */
  message?: string;
  /** The night's start when it was last shown, to notice a raid that moved. */
  start: number;
  /** When to remove the answer controls from a standalone post, leaving the roster intact. */
  end?: number;
  /** Its title when posted, for notices once the raid or event is gone. */
  title?: string;
  /** No longer on: called off, or moved or unlocked. */
  gone?: 'off' | 'moved';
  /** Its post was deleted in Discord, so it's left alone. */
  lost?: boolean;
  reminded?: boolean;
  hourSent?: number;
  startSent?: number;
  details?: string;
  nudged?: boolean;
  /** Its post was taken down for being more than a week ahead. */
  held?: boolean;
  /** The card was edited into a line saying signing up has moved to its channel's schedule board. */
  onBoard?: boolean;
  /** The night moved after it was first recorded; the board shows "new time" until it passes. */
  shifted?: boolean;
  /** The CARD_VERSION its post was last drawn with. */
  v?: number;
}

/** Raised when a standalone card gains something old posts should get too: each is edited once, quietly. 1: Details. */
const CARD_VERSION = 1;

/**
 * How far ahead a night in a board channel is recorded, so that a call-off or a new time is told to whoever signed
 * up (on the website, say) before the night shows in Discord.
 */
const TRACK_DAYS = 14;

/** A channel's one schedule message ('b:<channel>'): the core's record, and what the Worker keeps beside it. */
interface StoredBoard extends BoardRecord {
  /** When the message was last posted or edited, so edits are gathered. */
  at: number;
  /** 'pinned', or 'refused': Discord said no (no permission, or the pin limit) and the bot never asks again for this board. */
  pin?: 'pinned' | 'refused';
  /** Pin tries that failed for a reason that isn't a refusal. */
  pinTries?: number;
}

/**
 * What stands between a channel's board and Discord ('bh:<channel>'): the nonce of a post that may have
 * reached Discord without its answer reaching here, and, after a failure, when to try again and what the
 * organizer is told.
 */
interface BoardHold {
  nonce?: string;
  /** When the nonce was made: Discord remembers it for a few minutes only (see `nonceFresh`). */
  nonceAt?: number;
  until?: number;
  tries?: number;
  problem?: string;
}

/**
 * A message that must be taken down ('bot-retire'): a weekly heads-up, a board that went away or a post from a cut-off run.
 * Or a post that may have reached Discord without its answer reaching here (`nonce`): posting again with the nonce,
 * for the few minutes Discord remembers it, gives back that message's id, and then it is deleted.
 */
interface Retiring {
  channel: string;
  message?: string;
  nonce?: string;
  /** When the nonce was made. */
  at?: number;
  tries?: number;
  /** Earliest removal time, including any backoff after a failed try. */
  notBefore?: number;
}

/** An officer's ask for people on one night ('ask:<event key>'): when it was made, and, once it is posted, that it was. Kept for six hours, the time before another. */
interface AskRecord {
  at: number;
  posted?: boolean;
  /** Failed posts so far. */
  tries?: number;
}

/**
 * An officer's announcement or message ('words:<channel>:<at>:<n>'): a queue per channel, oldest first, each deleted once Discord
 * has it. A record from before the queue is stored as 'words:<channel>'.
 */
function stillAllowed(link: BotLink, record: WordsRecord, channel: string) {
  if (record.nights && link.settings.announcementChannels && !link.settings.announcementChannels.includes(channel)) return false;
  return record.chatGuild ? record.chatGuild === link.guild : postsTo(link, channel);
}

interface WordsRecord {
  roster?: ReturnType<typeof rosterEmbed>;
  recipients?: { person: string; user: string }[];
  /** The night `roster` is of, when it is one night's and not a team's regulars. */
  rosterNight?: NightRef;
  words: string;
  /** Raid nights it names, which come up as buttons if they still can at send time. */
  nights?: NightRef[];
  /** Explicit chat destinations are verified by the API against this guild, independent of signup routing. */
  chatGuild?: string;
  channel: string;
  /** A role's id, or 'none'. */
  ping: string;
  /** When it was asked for, and its count among those asked for at that moment: its nonce, so a run cut off after Discord took it can't post it twice. */
  at: number;
  n?: number;
  /** Failed posts so far. */
  tries?: number;
  /** After a failed post: not tried again before this, so runs that follow each other closely can't use up its tries in seconds. */
  retryAt?: number;
}

/** What the alarm hands the board steps. */
interface BoardRun {
  calls: Calls;
  link: BotLink;
  poll: Poll;
  live: () => boolean;
  here: () => boolean;
  boards: Set<string>;
  /** "Post now" was asked for: a board that is out of date is edited at once, not after the gap between edits. */
  force?: boolean;
}

/** What to answer a button press with: the card itself, a private reply, a change to the presser's own reply, or a modal. */
export type PressReply = { card: DiscordMessage } | { reply: DiscordMessage; snapshot?: true } | { replace: DiscordMessage } | { modal: object };

/**
 * Where a press came from. A 'card' is a night's public post (`m:` ids): in, maybe and out edit the card
 * itself. A 'panel' is the private message a board opens (`b:` ids): every answer updates that message, and
 * marks the night so its public post is drawn again by the alarm.
 */
export type PressMode = 'card' | 'panel';

/** A panel's buttons, which add a way to rebuild it from the night as it is now. */
export type PanelPress = Press | 'refresh' | 'ask' | 'request';

const NOT_HERE = 'This schedule isn’t connected to this server.';

const CODE_MS = 30 * 60_000;

export type Failure = {
  ok: false;
  status: number;
  error: string;
  exists?: boolean;
  hasPassword?: boolean;
  discord?: boolean;
  discordOnly?: boolean;
  closed?: boolean;
  /** On a roster change that conflicts: the hub as it is now. */
  state?: PollState;
};
export type Outcome<T> = ({ ok: true } & T) | Failure;

export interface Auth {
  /** A person's sign-in token. */
  token?: string;
  /** The poll's admin token. */
  admin?: string;
}

export interface JoinInput {
  name?: unknown;
  password?: unknown;
  roles?: unknown;
  cls?: unknown;
  specs?: unknown;
  spec?: unknown;
  note?: unknown;
  level60?: unknown;
  /** Times marked before joining, so a new person's answers arrive in one step. */
  marks?: unknown;
  /** Sign in as an existing person of that name. */
  claim?: unknown;
}

export interface SaveInput {
  marks?: unknown;
  roles?: unknown;
  cls?: unknown;
  specs?: unknown;
  spec?: unknown;
  note?: unknown;
  level60?: unknown;
  name?: unknown;
  password?: unknown;
  /** null unlinks their Discord account. */
  discord?: null;
  alts?: unknown;
}

const MAX_TOKENS = 8;
/** Wrong passwords allowed for one person before claiming them waits out the window. */
const MAX_TRIES = 10;
const TRY_WINDOW = 15 * 60_000;

function fail(status: number, error: string, extra: Partial<Failure> = {}): Failure {
  return { ok: false, status, error, ...extra };
}

/**
 * A spec a team chose for someone who has since dropped it says nothing, so it isn't sent: a roster change
 * built from what the page holds, and its undo, then only name specs people have.
 */
function withCurrentSpecs(teams: Team[], people: Person[]): Team[] {
  const specs = new Map(people.map((p) => [p.id, p.specs]));
  return teams.map((t) => {
    if (!t.specByMember) return t;
    const kept = Object.entries(t.specByMember).filter(([id, spec]) => specs.get(id)?.includes(spec));
    return { ...t, specByMember: Object.fromEntries(kept) };
  });
}

function publicPerson(p: StoredPerson): Person {
  return {
    id: p.id,
    name: p.name,
    roles: p.roles,
    cls: p.cls ?? '',
    specs: p.specs ?? [],
    spec: p.spec ?? '',
    note: p.note ?? '',
    level60: p.level60 ?? null,
    marks: p.marks,
    hasPassword: Boolean(p.pass),
    discord: Boolean(p.discord),
    alts: p.alts ?? [],
    updated: p.updated,
  };
}

export class PollObject extends DurableObject<Env> {
  // The local E2E subclass can advance a single poll while workerd keeps real time.
  protected get clockOffset(): number {
    return 0;
  }

  private now(): number {
    return Date.now() + this.clockOffset;
  }

  private schedule(at: number) {
    return this.ctx.storage.setAlarm(at - this.clockOffset);
  }

  private get kv() {
    return this.ctx.storage.kv;
  }

  private poll(): Poll | undefined {
    const poll = this.kv.get<Poll>('poll');
    if (!poll) return undefined;
    // Polls made before there were classes ask for them now (every poll so far is a WoW guild's), with
    // tank, healer and dps counted from the specs if they weren't counting roles already.
    let upgraded = poll;
    if (poll.classes === undefined) {
      upgraded = { ...upgraded, classes: [...WOW_CLASSES], roles: poll.roles.length ? poll.roles : [...ROLES] };
    }
    // And server time, which WoW Forever's US realms keep on Central.
    if (poll.realm === undefined) upgraded = { ...upgraded, realm: REALM_TIME };
    if (poll.size === undefined) upgraded = { ...upgraded, size: 0, makeup: {} };
    if (poll.discordOnly === undefined) upgraded = { ...upgraded, discordOnly: false };
    if (poll.closed === undefined) upgraded = { ...upgraded, closed: false };
    return upgraded;
  }

  private people(): StoredPerson[] {
    const out: StoredPerson[] = [];
    for (const [, p] of this.kv.list<StoredPerson>({ prefix: 'p:' })) out.push(p);
    return out.sort((a, b) => a.created - b.created);
  }

  private teams(): Team[] {
    // Teams made before "team only" are open to the guild.
    return (this.kv.get<Team[]>('teams') ?? []).map((t) => (t.closed === undefined ? { ...t, closed: false } : t));
  }

  private events(): OneOff[] {
    return this.kv.get<OneOff[]>('events') ?? [];
  }

  /** Sign-ups for nights from yesterday on, by event key; older nights stay stored but aren't sent. */
  private signups(owners: string[], tz: string): Record<string, EventSignups> {
    return this.fromYesterday<EventSignups>('s:', owners, tz);
  }

  /** Groups for nights from yesterday on, by event key, as the organizer last left them. */
  private groups(owners: string[], tz: string): Record<string, Groups> {
    return this.fromYesterday<Groups>('g:', owners, tz);
  }

  /**
   * The records under `kind` of the raids in `owners`, for nights from yesterday on, by event key. Keys are
   * '<kind><owner>/<night>' and nothing prunes them. A hub with little history reads them all in one list; once
   * the past nights outgrow the raids, each raid is listed from yesterday instead, so the rest are never read.
   */
  private fromYesterday<T>(kind: 's:' | 'g:' | 'j:', owners: string[], tz: string): Record<string, T> {
    const from = dateKey(addDays(today(tz), -1));
    const mine = new Set(owners);
    const out: Record<string, T> = {};
    let past = 0;
    for (const [key, value] of this.kv.list<T>({ prefix: kind })) {
      const event = key.slice(kind.length);
      const slash = event.indexOf('/');
      if (event.slice(slash + 1) < from) {
        if (++past > mine.size * PAST_NIGHTS_PER_RAID) break;
      } else if (mine.has(event.slice(0, slash))) out[event] = value;
    }
    if (past <= mine.size * PAST_NIGHTS_PER_RAID) return out;
    const ranged: Record<string, T> = {};
    // In key order, as the one list gives them.
    for (const prefix of [...mine].map((owner) => `${kind}${owner}/`).sort()) {
      for (const [key, value] of this.kv.list<T>({ prefix, start: prefix + from })) ranged[key.slice(kind.length)] = value;
    }
    return ranged;
  }

  /** Who's seated tonight and how many groups they make, with the night's groups laid over them. */
  private nightGroups(poll: Poll, owner: string, night: string, r: RaidOf) {
    const seated = roster(
      this.people().map(publicPerson),
      this.kv.get<EventSignups>(`s:${eventKey(owner, night)}`),
      r.raid,
      r.seats,
      poll,
      null,
    ).seating.seated.map((s) => s.id);
    const count = groupCount(r.seats ? r.seats.size : poll.size, seated.length);
    return { seated, count, ...arrange(this.kv.get<Groups>(`g:${eventKey(owner, night)}`), seated, count) };
  }

  /** The raid an event key belongs to, and that the night is one of its coming nights that's on. */
  private eventRaid(poll: Poll, owner: string, night: string): RaidOf | Failure {
    const r = this.raids().find((x) => x.owner === owner);
    if (!r) return fail(404, 'That raid isn’t locked in any more.');
    const n = nightsOf(poll, r, this.now(), 8).find((x) => x.night === night);
    if (!n) return fail(404, 'That night isn’t coming up.');
    if (n.off) return fail(409, 'That night has been called off.');
    return r;
  }

  /** Requests are private, separate from the shared roster, even after a decline. */
  async guestRequests(auth: Auth): Promise<Outcome<{ requests: GuestRequests }>> {
    const hash = auth.token ? await sha256(auth.token) : undefined;
    const admin = await this.adminOk(auth.admin);
    const poll = this.poll();
    if (!poll) return fail(404, 'This hub doesn’t exist.');
    const people = this.people();
    const visible = new Set(people.filter(p => admin || (hash && p.tokens.some(t => sameHash(t, hash)))).map(p => p.id));
    if (!visible.size) return { ok: true, requests: {} };
    const requests: GuestRequests = {};
    for (const { key, rows } of this.openRequests(poll, people)) {
      const own = rows.filter(([id]) => visible.has(id));
      if (own.length) requests[key] = Object.fromEntries(own);
    }
    return { ok: true, requests };
  }

  /** Requests, declined ones too, for team-only nights still on, from people in the hub who aren't on the team. */
  private openRequests(poll: Poll, people: { id: string }[]) {
    const raids = this.raids().filter(r => r.seats?.closed);
    const stored = this.fromYesterday<GuestRequests[string]>('j:', raids.map(r => r.owner), poll.tz);
    const here = new Set(people.map(p => p.id));
    return Object.entries(stored).flatMap(([key, all]) => {
      const [owner, night] = key.split('/');
      const raid = raids.find(r => r.owner === owner)!;
      const n = nightsOf(poll, raid, this.now(), 8).find(n => !n.off && n.night === night);
      const rows = Object.entries(all).filter(([id]) => here.has(id) && !raid.seats!.members.includes(id));
      return n && rows.length ? [{ key, owner, night, raid, n, rows }] : [];
    });
  }

  /** What an organizer has left to answer on Discord, soonest night first. */
  private pendingGuests(poll: Poll, people: Pick<Person, 'id' | 'name'>[] = this.people()): GuestItem[] {
    const names = new Map(people.map(p => [p.id, p.name]));
    return this.openRequests(poll, people)
      .flatMap(({ owner, night, raid, n, rows }) =>
        rows
          .filter(([, request]) => !request.declined)
          .map(([person, request]) => ({
            owner,
            night,
            person,
            requestId: request.id,
            version: raid.raid.version,
            name: names.get(person)!,
            event: raid.name,
            team: teamNamesOf(raid, '&'),
            start: n.start,
          })),
      )
      .sort((a, b) => a.start - b.start || a.owner.localeCompare(b.owner) || a.name.localeCompare(b.name));
  }

  /**
   * The organizer's guest requests in the private Raider menu. Standing is looked up on every press, and
   * nothing is awaited between that and the change.
   */
  private guestMenu(poll: Poll, person: StoredPerson | undefined, action: string): PressReply {
    if (!person || !this.organizes(person.id)) return guestDenied();
    const [op, page] = action.split(':');
    const items = this.pendingGuests(poll);
    if (op === 'guests') return guestView(poll.id, items, Number(page));
    const at = items.findIndex(g => guestDecision(op, poll.id, g) === action);
    const item = items[at];
    if (!item) return guestView(poll.id, items, 0, 'That request is no longer pending or the raid has changed. Check the current list.');
    if (op === 'gdecline') return guestConfirm(poll.id, item, at);
    const approve = op === 'gapprove';
    const error = this.updateGuest(poll, item.owner, item.night, item.person, approve ? 'approve' : 'decline', item.requestId);
    const who = `**${plain(item.name)}** for ${plain(item.event)} · <t:${Math.floor(item.start / 1000)}:F>`;
    const notice = error
      ? error.error
      : approve
        ? `Approved ${who}. To sign up, they still need to press **Refresh**, then **In**.`
        : `Declined ${who}.`;
    return guestView(poll.id, this.pendingGuests(poll), at, notice);
  }

  async changeGuest(auth: Auth, owner: string, night: string, id: string, action: unknown, requestId: unknown): Promise<Outcome<{ state: PollState }>> {
    if (action === 'approve' || action === 'decline') {
      if (!(await this.adminOk(auth.admin))) return fail(403, 'Only organizers can decide requests.');
    } else if (action === 'request' || action === 'withdraw') {
      const hash = auth.token && await sha256(auth.token);
      if (!hash || !this.kv.get<StoredPerson>(`p:${id}`)?.tokens.some(t => sameHash(t, hash))) return fail(403, 'Sign in as this player first.');
    } else return fail(400, 'Unknown request action.');
    const poll = this.poll();
    if (!poll) return fail(404, 'This hub doesn’t exist.');
    const error = this.updateGuest(poll, owner, night, id, action, requestId);
    return error ?? { ok: true, state: this.state()! };
  }

  /** Web and Discord both resolve the actor first. No awaits while checking and changing the night. */
  private updateGuest(poll: Poll, owner: string, night: string, id: string, action: GuestAction, requestId?: unknown): Failure | null {
    const raid = this.eventRaid(poll, owner, night);
    if ('ok' in raid) return raid;
    if (!this.kv.get(`p:${id}`)) return fail(404, 'This player has left the guild.');
    const key = eventKey(owner, night);
    const event: EventSignups = this.kv.get<EventSignups>(`s:${key}`) ?? { people: {}, moves: {} };
    if (maySignUp(raid.seats, event, id)) return fail(409, 'This player can already sign up.');
    const rows = this.kv.get<GuestRequests[string]>(`j:${key}`) ?? {};
    const current = rows[id];
    if (action === 'request') {
      if (current) return null;
      rows[id] = { id: randomId() };
    } else {
      if (!current || current.declined || current.id !== requestId) return fail(409, 'That request is no longer pending.');
      if (action === 'decline') current.declined = true;
      else delete rows[id];
      if (action === 'approve') {
        // A previously open run may still have an old answer. Approval never signs someone up.
        delete event.people[id];
        delete event.moves[id];
        this.unanswered(owner, night, id);
        (event.guests ??= []).push(id);
        this.kv.put(`s:${key}`, event);
        this.touch([key]);
      }
    }
    if (Object.keys(rows).length) this.kv.put(`j:${key}`, rows);
    else this.kv.delete(`j:${key}`);
    this.bump();
    return null;
  }

  /** Reassigning a raid to different teams must not grant access to the new team's nights. */
  private clearGuests(owner: string): void {
    for (const [key] of this.kv.list({ prefix: `j:${owner}/` })) this.kv.delete(key);
    for (const [key, event] of this.kv.list<EventSignups>({ prefix: `s:${owner}/` })) {
      if (!event.guests) continue;
      delete event.guests;
      this.kv.put(key, event);
    }
  }

  private shutOut(r: RaidOf, night: string, personId: string, name: string): Failure | null {
    if (!r.seats?.closed || maySignUp(r.seats, this.kv.get<EventSignups>(`s:${eventKey(r.owner, night)}`), personId)) return null;
    return fail(403, `${r.kind === 'event' ? r.name : `${r.name}’s raid`} is team only, and ${name} isn’t on ${teamNamesOf(r, 'or') || 'the team'}.`);
  }

  /**
   * What to tell someone privately once their answer is saved, if it has just made them in or late over another
   * night they're already coming to; otherwise ''. Reads only the sign-ups of the nights over this one.
   */
  private clashWarning(owner: string, night: string, personId: string, before: Signup | undefined, next: Signup): string {
    const coming = (s: Signup | undefined) => s?.status === 'in' || s?.status === 'late';
    if (coming(before) || !coming(next)) return '';
    const nights = signedUpOverlaps(this.overlapsOf(eventKey(owner, night)), personId, key => this.kv.get<EventSignups>(`s:${key}`));
    return nights.length ? clashNotice(nights) : '';
  }

  private bump(): number {
    const v = (this.kv.get<number>('version') ?? 0) + 1;
    this.kv.put('version', v);
    return v;
  }

  private state(): PollState | null {
    const poll = this.poll();
    if (!poll) return null;
    const people = this.people().map(publicPerson);
    const teams = this.teams();
    const events = this.events();
    // Every raid there is now, as event keys name them: nobody is shown a deleted team's or event's nights.
    const owners = [POLL_RAID, ...teams.map((t) => t.id), ...events.map((o) => o.id)];
    return {
      poll,
      logsPath: hubLogs(this.env, poll.id),
      people,
      raid: this.kv.get<Raid>('raid') ?? null,
      teams: withCurrentSpecs(teams, people),
      events,
      signups: this.signups(owners, poll.tz),
      groups: this.groups(owners, poll.tz),
      layouts: this.kv.get<Record<string, Groups>>('layouts') ?? {},
      officers: this.officers(),
      owners: this.owners(),
      version: this.kv.get<number>('version') ?? 0,
    };
  }

  private officers(): string[] {
    return this.kv.get<string[]>('officers') ?? [];
  }

  /**
   * People who opened the maker's private link while signed in with Discord: the hub is theirs on any device.
   * Kept as person id -> the Discord account that opened it, and an owner only while that same account is the
   * one linked: a row that changes hands, or links another account, doesn't carry the hub with it.
   */
  private owners(): string[] {
    const kept = this.kv.get<Record<string, string>>('owners') ?? {};
    return Object.keys(kept).filter((id) => this.kv.get<StoredPerson>(`p:${id}`)?.discord?.id === kept[id]);
  }

  /** Whoever organizes signed in as themselves: an owner or an officer. */
  private organizes(personId: string): boolean {
    return this.owners().includes(personId) || this.officers().includes(personId);
  }

  /** The person a sign-in organizer token was given to, while it still holds: they have the standing and Discord linked. */
  private tokenHolder(hash: string, standing: (personId: string) => boolean): boolean {
    const personId = this.kv.get<Record<string, string>>('officer-tokens')?.[hash];
    if (!personId || !standing(personId)) return false;
    return Boolean(this.kv.get<StoredPerson>(`p:${personId}`)?.discord);
  }

  /**
   * The maker: the private link, or an owner's token from their own sign-in. Only a maker can delete the
   * poll or pick officers. An owner's token stops working the moment they unlink Discord or leave the hub.
   */
  private async makerOk(admin: string | undefined): Promise<boolean> {
    if (!admin) return false;
    const hash = await sha256(admin);
    const stored = this.kv.get<string>('admin');
    if (stored && sameHash(hash, stored)) return true;
    return this.tokenHolder(hash, (id) => this.owners().includes(id));
  }

  /** Only the private link itself makes owners: an owner's sign-in can't hand the hub on. */
  private async linkOk(admin: string | undefined): Promise<boolean> {
    const stored = this.kv.get<string>('admin');
    return Boolean(admin && stored && sameHash(await sha256(admin), stored));
  }

  /**
   * Whoever holds the private link and is signed in with Discord becomes an owner, so the hub is theirs on a
   * device that never saw the link. Asked for by the page; a second ask changes nothing.
   */
  async own(admin: string | undefined, token: string | undefined): Promise<Outcome<{ state: PollState }>> {
    if (!(await this.linkOk(admin))) return fail(403, 'Only the private link can make someone an owner.');
    if (!token) return fail(401, 'Sign in first.');
    const tokenHash = await sha256(token);
    // No await from here on.
    const person = this.people().find((p) => p.tokens.some((t) => sameHash(t, tokenHash)));
    if (!person) return fail(403, 'Sign in first.');
    if (!person.discord) return fail(403, 'Owners sign in with Discord. Link it first.');
    if (!this.owners().includes(person.id)) {
      this.kv.put('owners', { ...(this.kv.get<Record<string, string>>('owners') ?? {}), [person.id]: person.discord.id });
      this.bump();
    }
    return { ok: true, state: this.state()! };
  }

  /** Someone stops being an owner: their Discord link went, or they left. Their sign-in tokens go unless they're an officer still. */
  private dropOwner(personId: string): void {
    const { [personId]: gone, ...kept } = this.kv.get<Record<string, string>>('owners') ?? {};
    if (gone === undefined) return;
    this.kv.put('owners', kept);
    if (!this.officers().includes(personId)) this.dropOfficerTokens(personId);
  }

  /**
   * The maker's private link, or an officer's organizer token. An officer's token stops working the moment
   * they stop being an officer or unlink Discord.
   */
  private async adminOk(admin: string | undefined): Promise<boolean> {
    if (!admin) return false;
    const hash = await sha256(admin);
    const stored = this.kv.get<string>('admin');
    if (stored && sameHash(hash, stored)) return true;
    return this.tokenHolder(hash, (id) => this.organizes(id));
  }

  /** An owner or officer, signed in as themselves with Discord linked, gets a token to organize with; `maker` says it's an owner's. */
  async organize(token: string | undefined): Promise<Outcome<{ admin: string; maker: boolean }>> {
    if (!token) return fail(401, 'Sign in first.');
    const tokenHash = await sha256(token);
    const admin = randomToken();
    const adminHash = await sha256(admin);
    // No await from here on.
    const person = this.people().find((p) => p.tokens.some((t) => sameHash(t, tokenHash)));
    if (!person) return fail(403, 'Sign in first.');
    if (!this.organizes(person.id)) return fail(403, 'You’re not an officer of this hub.');
    if (!person.discord) return fail(403, 'Officers sign in with Discord. Link it first.');
    const tokens = this.kv.get<Record<string, string>>('officer-tokens') ?? {};
    // A few devices each; the oldest goes first.
    const theirs = Object.keys(tokens).filter((h) => tokens[h] === person.id);
    for (const old of theirs.slice(0, Math.max(0, theirs.length - (MAX_TOKENS - 1)))) delete tokens[old];
    tokens[adminHash] = person.id;
    this.kv.put('officer-tokens', tokens);
    return { ok: true, admin, maker: this.owners().includes(person.id) };
  }

  /** The maker picks officers from people linked to Discord, or stands one down. */
  async setOfficer(admin: string | undefined, personId: string, officer: boolean): Promise<Outcome<{ state: PollState }>> {
    if (!(await this.makerOk(admin))) return fail(403, 'Only whoever made this hub can pick officers.');
    const person = this.kv.get<StoredPerson>(`p:${personId}`);
    const officers = this.officers().filter((id) => id !== personId);
    if (officer) {
      if (!person) return fail(404, 'That person isn’t in this hub any more.');
      if (!person.discord) return fail(400, `${person.name} needs to link Discord before they can be an officer.`);
      officers.push(personId);
    } else if (!this.owners().includes(personId)) {
      this.dropOfficerTokens(personId);
    }
    this.kv.put('officers', officers);
    this.bump();
    return { ok: true, state: this.state()! };
  }

  private dropOfficerTokens(personId: string): void {
    const tokens = this.kv.get<Record<string, string>>('officer-tokens');
    if (!tokens) return;
    this.kv.put('officer-tokens', Object.fromEntries(Object.entries(tokens).filter(([, id]) => id !== personId)));
  }

  async create(id: string, settings: PollSettings, adminHash: string): Promise<boolean> {
    if (this.poll()) return false;
    const now = this.now();
    this.kv.put('poll', { ...settings, id, created: now, updated: now } satisfies Poll);
    this.kv.put('admin', adminHash);
    this.kv.put('version', 1);
    return true;
  }

  async read(since?: number): Promise<PollState | null | 'unchanged'> {
    const version = this.kv.get<number>('version');
    if (since !== undefined && version !== undefined && since === version) return 'unchanged';
    return this.state();
  }

  /**
   * Answering, or signing in as someone who has. With `discord` (checked by the Worker), the person is
   * linked to that Discord account, and someone already linked to it signs in without a password.
   */
  async join(
    input: JoinInput,
    discord?: { id: string; name: string },
    fromGuild?: string,
  ): Promise<Outcome<{ person: Person; token: string; state: PollState }>> {
    const name = validateName(input.name);
    if (Result.isFailure(name)) return fail(400, name.failure);
    const password = validatePassword(input.password);
    if (Result.isFailure(password)) return fail(400, password.failure);
    const key = nameKey(name.success);

    const token = randomToken();
    const tokenHash = await sha256(token);
    const existingBefore = this.people().find((p) => p.key === key);

    if (fromGuild && !this.linkedTo(fromGuild)) return fail(403, NOT_HERE);
    if (fromGuild && input.claim && !existingBefore) return fail(409, 'That character is no longer on the roster.');
    if (existingBefore) {
      const lock = { hasPassword: Boolean(existingBefore.pass), discord: Boolean(existingBefore.discord) };
      if (input.claim !== true) {
        return fail(409, `${existingBefore.name} has already answered.`, { exists: true, ...lock });
      }
      if (this.poll()?.discordOnly && !discord) {
        return fail(401, `This hub asks everyone to sign in with Discord.`, { ...lock, discordOnly: true });
      }
      const sameDiscord = Boolean(discord && existingBefore.discord?.id === discord.id);
      if (existingBefore.discord && discord && !sameDiscord) {
        return fail(403, `${existingBefore.name} is linked to a different Discord account.`, lock);
      }
      if (sameDiscord) {
        // Their own Discord account: signed in already.
      } else if (existingBefore.pass) {
        if (!password.success) return fail(401, `${existingBefore.name} is locked with a password.`, lock);
        const tries = existingBefore.tries;
        if (tries && tries.n >= MAX_TRIES && this.now() - tries.since < TRY_WINDOW) {
          return fail(429, 'Too many wrong passwords. Try again in 15 minutes.', lock);
        }
        const { hash } = await hashPassword(password.success, existingBefore.salt);
        if (!sameHash(hash, existingBefore.pass)) {
          // No await from here: count the miss on the current record.
          const current = this.kv.get<StoredPerson>(`p:${existingBefore.id}`);
          if (current) {
            const fresh = !current.tries || this.now() - current.tries.since >= TRY_WINDOW;
            current.tries = fresh ? { n: 1, since: this.now() } : { n: current.tries!.n + 1, since: current.tries!.since };
            this.kv.put(`p:${current.id}`, current);
          }
          return fail(403, 'That password doesn’t match.', lock);
        }
      } else if (existingBefore.discord && existingBefore.discord.id !== discord?.id) {
        return fail(401, `${existingBefore.name} is linked to Discord. Sign in with Discord to carry on.`, lock);
      }
      // No await from here: re-read and write in one step.
      const current = this.kv.get<StoredPerson>(`p:${existingBefore.id}`);
      if (!current) return fail(409, 'That person was just removed. Try again.');
      current.tokens = [...current.tokens, tokenHash].slice(-MAX_TOKENS);
      delete current.tries;
      if (discord && !current.discord) {
        const other = this.people().find((p) => p.discord?.id === discord.id && p.id !== current.id);
        if (other) return fail(409, `That Discord account is already linked to ${other.name}.`);
        current.discord = discord;
        current.updated = this.now();
        // Locking it signs out every other browser that was them, in case one wasn't.
        current.tokens = [tokenHash];
      }
      // Times marked on this device only count if they hadn't marked any yet: signing in on a second
      // device mustn't wipe what they marked on the first.
      const claimPoll = this.poll();
      let changed = false;
      if (claimPoll && input.marks !== undefined && Object.keys(current.marks).length === 0) {
        const marks = cleanMarks(input.marks, new Set(slotKeys(claimPoll)));
        if (Result.isFailure(marks)) return fail(400, marks.failure);
        if (Object.keys(marks.success).length > 0) {
          current.marks = marks.success;
          current.updated = this.now();
          changed = true;
        }
      }
      this.kv.put(`p:${current.id}`, current);
      if (changed || discord) {
        this.bump();
        this.touch();
      }
      return { ok: true, person: publicPerson(current), token, state: this.state()! };
    }

    const secret = password.success ? await hashPassword(password.success) : undefined;
    const poll = this.poll();
    if (!poll) return fail(404, 'This hub doesn’t exist.');
    const people = this.people();
    if (people.some((p) => p.key === key)) return fail(409, `${name.success} has already answered.`, { exists: true });
    if (people.length >= LIMITS.people) return fail(400, `This hub is full (${LIMITS.people} people).`);
    if (poll.closed) {
      return fail(403, 'This hub is closed to new answers. Answered already? Use the same character name.', { closed: true });
    }
    if (poll.discordOnly && !discord) return fail(403, 'This hub asks everyone to sign in with Discord.', { discordOnly: true });
    const linkedTo = discord && people.find((p) => p.discord?.id === discord.id);
    if (linkedTo) return fail(409, `That Discord account is already linked to ${linkedTo.name}.`);
    const marks = input.marks === undefined ? undefined : cleanMarks(input.marks, new Set(slotKeys(poll)));
    if (marks && Result.isFailure(marks)) return fail(400, marks.failure);
    // A poll that asks for classes needs a class and a spec or two; the roles come from the specs.
    let who = { cls: '', specs: [] as string[], roles: cleanPersonRoles(input.roles, poll.roles) };
    if (poll.classes.length) {
      const picked = validateClass(input.cls, input.specs, poll.classes);
      if (Result.isFailure(picked)) return fail(400, picked.failure);
      who = { ...picked.success, roles: rolesFor(picked.success.cls, picked.success.specs).filter((r) => poll.roles.includes(r)) };
    }
    let id = randomId();
    while (this.kv.get(`p:${id}`)) id = randomId();
    const now = this.now();
    const person: StoredPerson = {
      id,
      name: name.success,
      key,
      roles: who.roles,
      cls: who.cls,
      specs: who.specs,
      spec: cleanSpec(input.spec),
      note: cleanNote(input.note),
      level60: typeof input.level60 === 'boolean' ? input.level60 : undefined,
      marks: marks?.success ?? {},
      salt: secret?.salt,
      pass: secret?.hash,
      tokens: [tokenHash],
      discord,
      created: now,
      updated: now,
    };
    this.kv.put(`p:${id}`, person);
    this.bump();
    this.touch();
    return { ok: true, person: publicPerson(person), token, state: this.state()! };
  }

  /**
   * An organizer adds someone who hasn't answered: a recruit, or a raider who never opens the page. No
   * one is signed in as them, so whoever they are claims the name later, on the page or from a raid
   * post in Discord. Open to organizers on a closed hub and on one that asks for Discord.
   */
  async addPerson(admin: string | undefined, input: JoinInput): Promise<Outcome<{ person: Person; state: PollState }>> {
    if (!(await this.adminOk(admin))) return fail(403, 'Only organizers can add someone.');
    // No await from here on.
    const name = validateName(input.name);
    if (Result.isFailure(name)) return fail(400, name.failure);
    const key = nameKey(name.success);
    const poll = this.poll();
    if (!poll) return fail(404, 'This hub doesn’t exist.');
    const people = this.people();
    if (people.some((p) => p.key === key)) return fail(409, `${name.success} is here already.`);
    if (people.length >= LIMITS.people) return fail(400, `This hub is full (${LIMITS.people} people).`);
    let who = { cls: '', specs: [] as string[], roles: cleanPersonRoles(input.roles, poll.roles) };
    if (poll.classes.length) {
      const picked = validateClass(input.cls, input.specs, poll.classes);
      if (Result.isFailure(picked)) return fail(400, picked.failure);
      who = { ...picked.success, roles: rolesFor(picked.success.cls, picked.success.specs).filter((r) => poll.roles.includes(r)) };
    }
    let id = randomId();
    while (this.kv.get(`p:${id}`)) id = randomId();
    const now = this.now();
    const person: StoredPerson = {
      id,
      name: name.success,
      key,
      roles: who.roles,
      cls: who.cls,
      specs: who.specs,
      spec: '',
      note: cleanNote(input.note),
      level60: typeof input.level60 === 'boolean' ? input.level60 : undefined,
      marks: {},
      tokens: [],
      created: now,
      updated: now,
    };
    this.kv.put(`p:${id}`, person);
    this.bump();
    this.touch();
    return { ok: true, person: publicPerson(person), state: this.state()! };
  }

  async save(personId: string, auth: Auth, input: SaveInput): Promise<Outcome<{ person: Person; version: number }>> {
    const tokenHash = auth.token ? await sha256(auth.token) : undefined;
    const isAdmin = await this.adminOk(auth.admin);
    const password = validatePassword(input.password);
    if (Result.isFailure(password)) return fail(400, password.failure);
    const secret = typeof input.password === 'string' && password.success ? await hashPassword(password.success) : undefined;

    // No await from here on.
    const poll = this.poll();
    if (!poll) return fail(404, 'This hub doesn’t exist.');
    const person = this.kv.get<StoredPerson>(`p:${personId}`);
    if (!person) return fail(404, 'That person isn’t in this hub any more.');
    const mine = tokenHash !== undefined && person.tokens.some((t) => sameHash(t, tokenHash));
    if (!mine && !isAdmin) return fail(403, 'Sign in as this person to change their answers.');

    return this.saveDetails(poll, person, input, mine, tokenHash, secret);
  }

  private saveDetails(poll: Poll, person: StoredPerson, input: SaveInput, mine = false, tokenHash?: string, secret?: {salt:string;hash:string}): Outcome<{ person: Person; version: number }> {
    if (input.marks !== undefined) {
      const marks = cleanMarks(input.marks, new Set(slotKeys(poll)));
      if (Result.isFailure(marks)) return fail(400, marks.failure);
      person.marks = marks.success;
    }
    if (poll.classes.length) {
      if (input.cls !== undefined || input.specs !== undefined) {
        const picked = validateClass(input.cls ?? person.cls, input.specs ?? person.specs ?? [], poll.classes, person.specs);
        if (Result.isFailure(picked)) return fail(400, picked.failure);
        person.cls = picked.success.cls;
        person.specs = picked.success.specs;
        person.roles = rolesFor(person.cls, person.specs).filter((r) => poll.roles.includes(r));
      }
    } else if (input.roles !== undefined) {
      person.roles = cleanPersonRoles(input.roles, poll.roles);
    }
    if (input.spec !== undefined) person.spec = cleanSpec(input.spec);
    if (input.note !== undefined) person.note = cleanNote(input.note);
    if (typeof input.level60 === 'boolean') person.level60 = input.level60;
    if (input.alts !== undefined) {
      const alts = validateAlts(input.alts, poll, person.alts ?? []);
      if (Result.isFailure(alts)) return fail(400, alts.failure);
      const taken = new Set(alts.success.map((a) => a.id));
      for (const a of alts.success) {
        if (a.id) continue;
        let id = randomId(4);
        while (taken.has(id)) id = randomId(4);
        a.id = id;
        taken.add(id);
      }
      person.alts = alts.success;
    }
    if (input.name !== undefined) {
      const name = validateName(input.name);
      if (Result.isFailure(name)) return fail(400, name.failure);
      const key = nameKey(name.success);
      if (this.people().some((p) => p.key === key && p.id !== person.id)) {
        return fail(409, `Someone called ${name.success} has already answered.`);
      }
      person.name = name.success;
      person.key = key;
    }
    if (input.password !== undefined) {
      if (!mine) return fail(403, 'Only they can change their own password.');
      person.salt = secret?.salt;
      person.pass = secret?.hash;
      delete person.tries;
      // A new password signs out every other browser that was them.
      if (secret && tokenHash) person.tokens = [tokenHash];
    }
    if (input.discord === null) {
      if (!mine) return fail(403, 'Only they can unlink their Discord account.');
      this.forgetDiscordUser(person.discord?.id);
      delete person.discord;
      this.dropOwner(person.id);
    }
    person.updated = this.now();
    this.kv.put(`p:${person.id}`, person);
    // Times alone show on no Discord post, so they need no redraw; undo this if a post ever shows marks.
    if (Object.entries(input).some(([k, v]) => k !== 'marks' && v !== undefined)) this.touch();
    return { ok: true, person: publicPerson(person), version: this.bump() };
  }

  /** Whether this token signs in as this person: the check before sending them off to link Discord. */
  async owns(personId: string, token: string | undefined): Promise<boolean> {
    if (!token) return false;
    const tokenHash = await sha256(token);
    return Boolean(this.kv.get<StoredPerson>(`p:${personId}`)?.tokens.some((t) => sameHash(t, tokenHash)));
  }

  /** Ties a Discord account to a person, once Discord has said whose it is. One person per account. */
  async linkDiscord(
    personId: string,
    discord: { id: string; name: string },
    /** The hash of the token of the browser that linked it: the only one left signed in. */
    keep?: string,
  ): Promise<Outcome<{ name: string }>> {
    const person = this.kv.get<StoredPerson>(`p:${personId}`);
    if (!person) return fail(404, 'That person isn’t in this hub any more.');
    const other = this.people().find((p) => p.discord?.id === discord.id && p.id !== personId);
    if (other) return fail(409, `That Discord account is already linked to ${other.name}.`);
    person.discord = discord;
    person.updated = this.now();
    if (keep && person.tokens.includes(keep)) person.tokens = [keep];
    this.kv.put(`p:${personId}`, person);
    this.bump();
    return { ok: true, name: person.name };
  }

  /** Signs in on this device as whoever this Discord account is linked to. */
  async discordSignIn(discordId: string): Promise<Outcome<{ personId: string; token: string }>> {
    const token = randomToken();
    const tokenHash = await sha256(token);
    // No await from here.
    const person = this.people().find((p) => p.discord?.id === discordId);
    if (!person) return fail(404, 'No one in this hub is linked to that Discord account yet.');
    person.tokens = [...person.tokens, tokenHash].slice(-MAX_TOKENS);
    this.kv.put(`p:${person.id}`, person);
    return { ok: true, personId: person.id, token };
  }

  async removePerson(personId: string, auth: Auth): Promise<Outcome<{ version: number }>> {
    const tokenHash = auth.token ? await sha256(auth.token) : undefined;
    const isAdmin = await this.adminOk(auth.admin);
    const person = this.kv.get<StoredPerson>(`p:${personId}`);
    if (!person) return fail(404, 'That person isn’t in this hub any more.');
    const mine = tokenHash !== undefined && person.tokens.some((t) => sameHash(t, tokenHash));
    if (!mine && !isAdmin) return fail(403, 'Only they, or an organizer, can remove them.');
    this.forgetDiscordUser(person.discord?.id);
    this.kv.delete(`p:${personId}`);
    this.dropOwner(personId);
    if (this.officers().includes(personId)) {
      this.kv.put('officers', this.officers().filter((id) => id !== personId));
      this.dropOfficerTokens(personId);
    }
    // And off any team they were on.
    const teams = this.teams();
    if (teams.some((t) => t.members.includes(personId) || t.recruit?.contact === personId)) {
      this.kv.put(
        'teams',
        teams.map((t) => ({
          ...t,
          members: t.members.filter((m) => m !== personId),
          ...(t.specByMember && { specByMember: Object.fromEntries(Object.entries(t.specByMember).filter(([id]) => id !== personId)) }),
          // Nobody to ask any more: the declaration stays, without a contact.
          ...(t.recruit?.contact === personId ? { recruit: { ...t.recruit, contact: null } } : {}),
        })),
      );
    }
    this.touch();
    return { ok: true, version: this.bump() };
  }

  /** For someone locked out: takes off their password and Discord link and signs them out everywhere. */
  async resetLock(admin: string | undefined, personId: string): Promise<Outcome<{ state: PollState }>> {
    if (!(await this.adminOk(admin))) return fail(403, 'Only organizers can unlock someone.');
    const person = this.kv.get<StoredPerson>(`p:${personId}`);
    if (!person) return fail(404, 'That person isn’t in this hub any more.');
    delete person.salt;
    delete person.pass;
    delete person.tries;
    this.forgetDiscordUser(person.discord?.id);
    delete person.discord;
    // Whoever takes the name over next doesn't take the hub with it.
    this.dropOwner(person.id);
    person.tokens = [];
    person.updated = this.now();
    this.kv.put(`p:${person.id}`, person);
    this.bump();
    return { ok: true, state: this.state()! };
  }

  async update(admin: string | undefined, patch: Partial<PollSettings>): Promise<Outcome<{ state: PollState }>> {
    if (!(await this.adminOk(admin))) return fail(403, 'Only whoever made the poll can change it.');
    const poll = this.poll();
    if (!poll) return fail(404, 'This hub doesn’t exist.');
    const merged = { ...poll, ...patch };
    const checked = validateSettings(merged);
    if (Result.isFailure(checked)) return fail(400, checked.failure);
    const next = checked.success;
    if (next.mode !== poll.mode) return fail(400, 'A poll can’t switch between weekly and dates; make a new one.');
    if (next.slot !== poll.slot && this.people().some((p) => Object.keys(p.marks).length > 0)) {
      return fail(400, 'Slot size can’t change once people have answered.');
    }
    this.kv.put('poll', { ...next, id: poll.id, created: poll.created, updated: this.now() } satisfies Poll);
    // A locked-in raid whose time is no longer in the poll comes unlocked.
    const raid = this.kv.get<Raid>('raid');
    if (raid && Result.isFailure(validateRaid(raid, next))) this.kv.delete('raid');
    const teams = this.teams();
    if (teams.some((t) => t.raid && Result.isFailure(validateRaid(t.raid, next)))) {
      this.kv.put('teams', teams.map((t) => (t.raid && Result.isFailure(validateRaid(t.raid, next)) ? { ...t, raid: null } : t)));
    }
    // Roles and classes taken away come off people too.
    if (next.roles.join() !== poll.roles.join() || next.classes.join() !== poll.classes.join()) {
      for (const p of this.people()) {
        const roles = p.roles.filter((r) => next.roles.includes(r));
        const cls = p.cls && next.classes.includes(p.cls) ? p.cls : '';
        if (roles.length !== p.roles.length || cls !== (p.cls ?? '')) this.kv.put(`p:${p.id}`, { ...p, roles, cls, specs: cls ? p.specs : [] });
      }
    }
    this.bump();
    this.touch();
    return { ok: true, state: this.state()! };
  }

  /** Locks in the raid's time, or changes it (another time, or nights called off). */
  async lockRaid(admin: string | undefined, input: unknown): Promise<Outcome<{ state: PollState }>> {
    if (!(await this.adminOk(admin))) return fail(403, 'Only whoever made the poll can lock in the raid.');
    const poll = this.poll();
    if (!poll) return fail(404, 'This hub doesn’t exist.');
    const checked = validateRaid(input, poll);
    if (Result.isFailure(checked)) return fail(400, checked.failure);
    const version = (this.kv.get<Raid>('raid')?.version ?? 0) + 1;
    this.kv.put('raid', { ...checked.success, version } satisfies Raid);
    this.bump();
    this.touch();
    return { ok: true, state: this.state()! };
  }

  async unlockRaid(admin: string | undefined): Promise<Outcome<{ state: PollState }>> {
    if (!(await this.adminOk(admin))) return fail(403, 'Only organizers can unlock the raid.');
    if (!this.poll()) return fail(404, 'This hub doesn’t exist.');
    this.kv.delete('raid');
    this.bump();
    this.touch();
    return { ok: true, state: this.state()! };
  }

  /** A move between sub-groups can also take a player off an ancestor's roster. */
  private cleanTeamSpecs(teams: Team[]): void {
    for (const t of teams) {
      if (!t.specByMember) continue;
      const members = new Set(teamMembers(t, teams));
      for (const id of Object.keys(t.specByMember)) if (!members.has(id)) delete t.specByMember[id];
      if (!Object.keys(t.specByMember).length) delete t.specByMember;
    }
  }

  /**
   * An organizer moves people around a team and its sub-groups, saved only if everyone it names is still where
   * the change says they were (see `applyRosterChange`).
   */
  async changeRoster(admin: string | undefined, input: unknown): Promise<Outcome<{ state: PollState }>> {
    if (!(await this.adminOk(admin))) return fail(403, 'Only organizers can change teams.');
    const poll = this.poll();
    if (!poll) return fail(404, 'This hub doesn’t exist.');
    const checked = validateRosterChange(input, poll);
    if (Result.isFailure(checked)) return fail(400, checked.failure);
    // No await from this read to the write, so nothing moves between the comparison and the change.
    const changed = applyRosterChange(this.teams(), this.people(), checked.success);
    if (!changed.ok) return changed.conflict ? fail(409, changed.error, { state: this.state()! }) : fail(400, changed.error);
    this.kv.put('teams', changed.teams);
    this.bump();
    this.touch();
    return { ok: true, state: this.state()! };
  }

  /** Weekly events for this team alone that still had its old size, tanks and healers take the new ones. */
  private followTeam(team: Team, was: Pick<Team, 'size' | 'makeup'>): void {
    const same = (a: Pick<Team, 'size' | 'makeup'>, b: Pick<Team, 'size' | 'makeup'>) =>
      a.size === b.size && ['tank', 'healer'].every((role) => (a.makeup[role] ?? 0) === (b.makeup[role] ?? 0));
    if (same(team, was)) return;
    const events = this.events();
    const follows = (o: OneOff) => o.repeat === 'weekly' && eventTeamIds(o).join() === team.id && same(o, was);
    if (!events.some(follows)) return;
    this.kv.put(
      'events',
      events.map((o) => (follows(o) ? { ...o, size: team.size, makeup: { ...team.makeup }, version: o.version + 1 } : o)),
    );
  }

  /**
   * Makes a team (no `teamId`) or changes one: its name, optional parent, members, size and make-up. A change
   * that leaves out `members` or `spots` keeps the stored ones, so a rename can't put back an old roster.
   */
  async saveTeam(admin: string | undefined, teamId: string | undefined, input: unknown): Promise<Outcome<{ state: PollState }>> {
    if (!(await this.adminOk(admin))) return fail(403, 'Only organizers can change teams.');
    const poll = this.poll();
    if (!poll) return fail(404, 'This hub doesn’t exist.');
    const teams = this.teams();
    const people = new Map(this.people().map((p) => [p.id, p]));
    const raw = input && typeof input === 'object' ? input as Record<string, unknown> : {};
    let team = teams.find((t) => t.id === teamId);
    if (teamId && !team) return fail(404, 'That team doesn’t exist any more.');
    const was = team && { size: team.size, makeup: team.makeup };
    // A quick flex switch must not overwrite a roster another officer has edited.
    if (raw.specOnly !== true) {
      // A change says only what it changes: everything left out stays as stored, so an old copy of the page
      // can't put back a size or a name another officer has changed since.
      const kept = team && { name: team.name, size: team.size, makeup: team.makeup, closed: team.closed, parent: team.parent ?? null, members: team.members };
      const given = kept && raw === input ? { ...kept, ...Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== undefined)) } : input;
      const checked = validateTeam(given, new Set(people.keys()), teams, teamId, poll, () => randomId());
      if (Result.isFailure(checked)) return fail(400, checked.failure);
      if (!team) {
        if (teams.length >= TEAM_LIMITS.teams) return fail(400, `A hub can have at most ${TEAM_LIMITS.teams} teams.`);
        let id = randomId(6);
        while (teams.some((t) => t.id === id)) id = randomId(6);
        team = { id, ...checked.success, raid: null };
        teams.push(team);
      } else {
        Object.assign(team, checked.success);
        if (!checked.success.parent) delete team.parent;
        if (!checked.success.spots && raw.spots !== undefined) delete team.spots;
      }
    }
    if (!team) return fail(400, 'Choose a team first.');
    if (raw.specChanges !== undefined) {
      if (!raw.specChanges || typeof raw.specChanges !== 'object' || Array.isArray(raw.specChanges)) return fail(400, 'Invalid team specs.');
      const members = new Set(teamMembers(team, teams));
      const chosen = { ...team.specByMember };
      for (const [id, spec] of Object.entries(raw.specChanges)) {
        const p = people.get(id);
        if (!members.has(id) || !p || typeof spec !== 'string' || !p.specs?.includes(spec)) {
          return fail(400, 'Choose a listed spec for a current member of this team.');
        }
        if (spec === p.specs[0]) delete chosen[id];
        else chosen[id] = spec;
      }
      team.specByMember = chosen;
    }
    this.cleanTeamSpecs(teams);
    this.kv.put('teams', teams);
    if (was) this.followTeam(team, was);
    this.bump();
    this.touch();
    return { ok: true, state: this.state()! };
  }

  /**
   * An officer says whether a team is recruiting, welcomes substitutes or is closed, with the roles wanted,
   * a short note and someone to ask; null takes it back. The roster and sign-ups are untouched.
   */
  async saveRecruit(admin: string | undefined, teamId: string, input: unknown): Promise<Outcome<{ state: PollState }>> {
    if (!(await this.adminOk(admin))) return fail(403, 'Only organizers can say whether a team is recruiting.');
    if (!this.poll()) return fail(404, 'This hub doesn’t exist.');
    const teams = this.teams();
    const i = teams.findIndex((t) => t.id === teamId);
    if (i < 0) return fail(404, 'That team doesn’t exist any more.');
    const checked = validateRecruit(input, new Set(this.people().map((p) => p.id)));
    if (Result.isFailure(checked)) return fail(400, checked.failure);
    const next: Team = { ...teams[i] };
    if (checked.success) next.recruit = checked.success;
    else delete next.recruit;
    teams[i] = next;
    this.kv.put('teams', teams);
    this.bump();
    this.touch();
    return { ok: true, state: this.state()! };
  }

  async deleteTeam(admin: string | undefined, teamId: string): Promise<Outcome<{ state: PollState }>> {
    if (!(await this.adminOk(admin))) return fail(403, 'Only organizers can change teams.');
    const teams = this.teams();
    const doomed = teams.find((t) => t.id === teamId);
    if (!doomed) return fail(404, 'That team doesn’t exist any more.');
    // Re-parent any direct sub-groups upward so deleting a parent team never orphans or deletes its sub-groups.
    const remaining = teams
      .filter((t) => t.id !== teamId)
      .map((t) => {
        if (t.parent !== teamId) return t;
        const next = { ...t };
        if (doomed.parent) next.parent = doomed.parent;
        else delete next.parent;
        return next;
      });
    this.cleanTeamSpecs(remaining);
    this.kv.put('teams', remaining);
    const { [teamId]: _gone, ...layouts } = this.kv.get<Record<string, Groups>>('layouts') ?? {};
    this.kv.put('layouts', layouts);
    // Its events stay on, for any remaining teams or the guild.
    const events = this.events();
    if (events.some((o) => eventTeamIds(o).includes(teamId))) {
      this.kv.put(
        'events',
        events.map((o) => {
          const ids = eventTeamIds(o).filter((x) => x !== teamId);
          if (ids.length === eventTeamIds(o).length) return o;
          this.clearGuests(o.id);
          const next: OneOff = { ...o, team: ids[0] ?? null };
          if (ids.length > 1) next.teams = ids;
          else delete next.teams;
          // With no team left it's the guild's, and who can sign up goes with the teams.
          if (ids.length === 0) delete next.closed;
          return next;
        }),
      );
    }
    // Its own channel goes with it, and so does a board in that channel unless something else is still posted there.
    const link = this.bot();
    if (link?.settings.channels?.[teamId]) {
      const { [teamId]: _channel, ...channels } = link.settings.channels;
      this.saveBot({ ...link, settings: withKnownBoards({ ...link.settings, channels }, link.channel) } satisfies BotLink);
      this.bumpGen();
    }
    this.bump();
    this.touch();
    return { ok: true, state: this.state()! };
  }

  /** Locks in a team's raid, changes it (nights called off), or with null unlocks it. */
  async lockTeamRaid(admin: string | undefined, teamId: string, input: unknown): Promise<Outcome<{ state: PollState }>> {
    if (!(await this.adminOk(admin))) return fail(403, 'Only whoever made the poll can lock in a team’s raid.');
    const poll = this.poll();
    if (!poll) return fail(404, 'This hub doesn’t exist.');
    const teams = this.teams();
    const i = teams.findIndex((t) => t.id === teamId);
    if (i < 0) return fail(404, 'That team doesn’t exist any more.');
    const checked = input === null ? null : validateRaid(input, poll);
    if (checked && Result.isFailure(checked)) return fail(400, checked.failure);
    // The hub revision survives an unlock. Reusing version 1 on relock could revive
    // an old Discord decision button for a different start time on the same date.
    const version = this.bump();
    teams[i] = { ...teams[i], raid: checked ? { ...checked.success, version } : null };
    this.kv.put('teams', teams);
    this.touch();
    return { ok: true, state: this.state()! };
  }

  /** Someone says whether they're coming on one night: in, late, tentative, out, or null to take it back. */
  async signUp(
    auth: Auth,
    owner: string,
    night: string,
    personId: string,
    input: unknown,
  ): Promise<Outcome<{ state: PollState }>> {
    const tokenHash = auth.token ? await sha256(auth.token) : undefined;
    const isAdmin = await this.adminOk(auth.admin);
    // No await from here.
    const poll = this.poll();
    if (!poll) return fail(404, 'This hub doesn’t exist.');
    const person = this.kv.get<StoredPerson>(`p:${personId}`);
    if (!person) return fail(404, 'That person isn’t in this hub any more.');
    const mine = tokenHash !== undefined && person.tokens.some((t) => sameHash(t, tokenHash));
    if (!mine && !isAdmin) return fail(403, 'Sign in as this person to sign them up.');
    const raid = this.eventRaid(poll, owner, night);
    if ('ok' in raid) return raid;
    const change = validateSignup(input);
    if (Result.isFailure(change)) return fail(400, change.failure);
    const key = `s:${eventKey(owner, night)}`;
    const event = this.kv.get<EventSignups>(key) ?? { people: {}, moves: {} };
    if (change.success) {
      const shut = this.shutOut(raid, night, personId, person.name);
      if (shut) return shut;
      const checked = checkPlaying(publicPerson(person), change.success, event.people[personId]);
      if (Result.isFailure(checked)) return fail(400, checked.failure);
      event.people[personId] = nextSignup(event.people[personId], checked.success, this.now());
      this.answered(owner, night, personId, event.people[personId].status);
    } else {
      delete event.people[personId];
      this.unanswered(owner, night, personId);
    }
    this.kv.put(key, event);
    this.bump();
    this.touch([eventKey(owner, night)]);
    return { ok: true, state: this.state()! };
  }

  /** An organizer seats or benches someone for one night, or with null leaves it to the usual order. */
  async moveSignup(
    admin: string | undefined,
    owner: string,
    night: string,
    personId: string,
    move: unknown,
  ): Promise<Outcome<{ state: PollState }>> {
    if (!(await this.adminOk(admin))) return fail(403, 'Only organizers can move people.');
    const poll = this.poll();
    if (!poll) return fail(404, 'This hub doesn’t exist.');
    const raid = this.eventRaid(poll, owner, night);
    if ('ok' in raid) return raid;
    if (move !== null && move !== 'seat' && move !== 'bench') return fail(400, 'Seat or bench them.');
    const key = `s:${eventKey(owner, night)}`;
    const event = this.kv.get<EventSignups>(key) ?? { people: {}, moves: {} };
    if (!event.people[personId]) return fail(409, 'They haven’t signed up for that night.');
    if (move) event.moves[personId] = move;
    else delete event.moves[personId];
    this.kv.put(key, event);
    this.bump();
    this.touch([eventKey(owner, night)]);
    this.tellMoved(personId, owner, night, move);
    return { ok: true, state: this.state()! };
  }

  /**
   * An organizer picks the spec someone plays for one night, or with null goes back to their usual. `version` is
   * the hub's as the organizer saw it, so a choice never lands on an answer, alt or seating that has changed since.
   */
  async setSignupSpec(
    admin: string | undefined,
    owner: string,
    night: string,
    personId: string,
    version: unknown,
    spec: unknown,
  ): Promise<Outcome<{ state: PollState }>> {
    if (!(await this.adminOk(admin))) return fail(403, 'Only organizers can change someone’s spec.');
    // No await from here.
    const poll = this.poll();
    if (!poll) return fail(404, 'This hub doesn’t exist.');
    if (version !== (this.kv.get<number>('version') ?? 0)) {
      return fail(409, 'The roster or schedule has changed. Refresh, then open them again.');
    }
    const raid = this.eventRaid(poll, owner, night);
    if ('ok' in raid) return raid;
    const person = this.kv.get<StoredPerson>(`p:${personId}`);
    if (!person) return fail(404, 'That person isn’t in this hub any more.');
    const shut = this.shutOut(raid, night, personId, person.name);
    if (shut) return shut;
    const key = `s:${eventKey(owner, night)}`;
    const event = this.kv.get<EventSignups>(key);
    const signup = event?.people[personId];
    if (!event || (signup?.status !== 'in' && signup?.status !== 'late')) return fail(409, 'They aren’t coming that night.');
    const { cls } = playing(publicPerson(person), signup, poll.roles);
    if (spec !== null && (typeof spec !== 'string' || !specsFor(cls).includes(spec))) return fail(400, 'Pick one of their class’s specs.');
    if (spec && !rolesFor(cls, [spec]).some(role => poll.roles.includes(role))) return fail(400, 'This guild doesn’t use that role.');
    if (spec === null) delete signup.specs;
    else signup.specs = [spec];
    this.kv.put(key, event);
    this.bump();
    this.touch([eventKey(owner, night)]);
    return { ok: true, state: this.state()! };
  }

  /**
   * An organizer's Manage signups press on Discord. The server, their standing, the night and the player are all
   * looked up again on every press, a press from a view older than the hub changes nothing, and nothing is
   * awaited from those checks to the write.
   */
  async manageSignups(actor: { id: string }, guild: string | undefined, press: ManagePress, picked?: string): Promise<PressReply> {
    const stop = (content: string): PressReply => ({ replace: manageStop(content) });
    const poll = this.poll();
    if (!poll || !this.linkedTo(guild)) return stop(NOT_HERE);
    const me = this.people().find((p) => p.discord?.id === actor.id);
    if (!me || !this.organizes(me.id)) return stop('Only organizers can manage signups.');
    const { owner, night, op, page } = press;
    const found = this.nightOf(poll, owner, night);
    if (!found || found.n.off) return stop('That night has ended, moved or been called off.');
    const raid = found.r;
    const key = eventKey(owner, night);
    const input: ManageInput = {
      poll: poll.id,
      owner,
      night,
      settings: poll,
      name: raid.name,
      start: found.n.start,
      people: this.people().map(publicPerson),
      team: raid.seats,
      raid: raid.raid,
      event: this.kv.get<EventSignups>(`s:${key}`) ?? { people: {}, moves: {} },
    };
    let version = this.kv.get<number>('version') ?? 0;
    const list = (notice = ''): PressReply => ({ replace: manageList(input, page, version, notice) });
    if (op === 'open' || op === 'list') return list();
    // Looking again is safe from an old view; choosing and changing are not.
    if (op !== 'view' && press.version !== version) return list('The roster or schedule may have changed, so nothing was done. Pick the player again.');
    const id = op === 'pick' ? (picked ?? '') : press.person;
    const players = managedPlayers(input);
    const player = players.find((p) => p.id === id);
    if (!player) return list('That player isn’t signed up for this night any more.');
    const show = (notice = '', who = player): PressReply => ({ replace: managePlayer(input, who, page, version, notice) });
    if (op === 'pick' || op === 'view') return show();
    if (op === 'remove') return { replace: confirmRemove(input, player, page, version) };
    const move = op === 'drop' ? null : op === 'bench' ? 'bench' : 'seat';
    if ((move === 'bench' && player.status !== 'seated') || (move === 'seat' && player.status !== 'standby')) return show();
    const effect = seatEffect(input, id, move);
    const names = (ids: string[]) => ids.map((x) => players.find((p) => p.id === x)!.name).join(' and ');
    if (move === 'seat') {
      if (!effect.seated) {
        return show(`There’s no seat ${player.name} can take, so nothing changed. Check the raid’s roles and the seats already assigned by hand.`);
      }
      if (op === 'seat' && effect.displaced.length) return { replace: confirmSwap(input, player, names(effect.displaced), page, version) };
    }
    const moved = names(effect.displaced);
    const filled = names(effect.promoted);
    const event = input.event;
    if (move) event.moves[id] = move;
    else {
      delete event.people[id];
      delete event.moves[id];
      // Off the list: nothing already queued about their place on this night should still reach them.
      this.unanswered(owner, night, id);
      const user = this.discordIdOf(id);
      if (user) for (const kind of ['seat', 'time'] as const) this.kv.delete(noticeKey(kind, key, user));
    }
    this.kv.put(`s:${key}`, event);
    version = this.bump();
    this.touch([key]);
    for (const other of effect.promoted) this.tellMoved(other, owner, night, 'seat');
    const also = filled ? ` ${filled} now has a seat.` : '';
    if (!move) return list(`Removed ${player.name} from this night’s signups.${also}`);
    this.tellMoved(id, owner, night, move);
    for (const other of effect.displaced) this.tellMoved(other, owner, night, 'bench');
    const after = managedPlayers(input).find((p) => p.id === id)!;
    const done = move === 'bench' ? `Benched ${after.name}.${also}` : `Seated ${after.name}.${moved ? ` ${moved} moved to standby.` : ''}`;
    return show(done, after);
  }

  /**
   * Dated absences, kept out of the state everyone with the link reads: an organizer gets everyone's, and
   * anyone signed in gets their own.
   */
  async absences(auth: Auth): Promise<Outcome<{ absences: Record<string, Absence[]> }>> {
    const tokenHash = auth.token ? await sha256(auth.token) : undefined;
    const isAdmin = await this.adminOk(auth.admin);
    const poll = this.poll();
    if (!poll) return fail(404, 'This hub doesn’t exist.');
    const from = addDays(today(poll.tz), -1);
    const absences: Record<string, Absence[]> = {};
    for (const p of this.people()) {
      const mine = tokenHash !== undefined && p.tokens.some((t) => sameHash(t, tokenHash));
      const list = currentAbsences(p.absences, from);
      if ((isAdmin || mine) && list.length) absences[p.id] = list;
    }
    return { ok: true, absences };
  }

  /** Someone's whole list of absences, replaced: adding, changing and taking one off are all this. */
  async setAbsences(personId: string, auth: Auth, input: unknown): Promise<Outcome<{ absences: Absence[]; version: number }>> {
    const tokenHash = auth.token ? await sha256(auth.token) : undefined;
    const isAdmin = await this.adminOk(auth.admin);
    // No await from here.
    const poll = this.poll();
    if (!poll) return fail(404, 'This hub doesn’t exist.');
    const person = this.kv.get<StoredPerson>(`p:${personId}`);
    if (!person) return fail(404, 'That person isn’t in this hub any more.');
    const mine = tokenHash !== undefined && person.tokens.some((t) => sameHash(t, tokenHash));
    if (!mine && !isAdmin) return fail(403, 'Sign in as this person to change their absences.');
    // Yesterday, in the poll's zone, so a night that started there yesterday can still be marked.
    const checked = validateAbsences(input, addDays(today(poll.tz), -1));
    if (Result.isFailure(checked)) return fail(400, checked.failure);
    if (checked.success.length) person.absences = checked.success;
    else delete person.absences;
    this.kv.put(`p:${person.id}`, person);
    return { ok: true, absences: checked.success, version: this.bump() };
  }

  async raiderMenu(
    actor: { id: string; name: string },
    guild: string,
    action: string,
    value?: string,
    fields?: Record<string, string>,
  ): Promise<PressReply> {
    const poll = this.poll();
    const error = (message: string) =>
      privateView(message, [{ type: 1, components: [{ type: 2, style: 2, label: 'Raider menu', custom_id: 'raider' }] }], true);
    if (!poll || !this.linkedTo(guild)) return error(NOT_HERE);
    const person = this.people().find((p) => p.discord?.id === actor.id);
    if (person && (action === 'alerts' || action.startsWith('alerts:'))) {
      const prefs = this.alerts(guild, actor.id);
      const [, key, mode] = action.split(':');
      if ((key === 'updates' || key === 'hour' || key === 'start') && (mode === 'on' || mode === 'off')) {
        prefs[key] = mode === 'on';
        this.kv.put(`alerts:${guild}:${actor.id}`, prefs);
        if (!prefs[key]) {
          for (const [k, row] of this.kv.list<Notice>({ prefix: 'q:' + key + ':' })) {
            if (row.user === actor.id) this.kv.delete(k);
          }
        }
        this.touch([]);
      }
      return alertMenu(prefs);
    }
    if (/^(guests|gapprove|gdecline|gconfirm)(:|$)/.test(action)) return this.guestMenu(poll, person, action);
    if (action === 'away' && person) return this.awayFromDiscord(actor, guild, { list: true });
    const show = (key: string, notice = '') => {
      const state = this.state()!;
      const me = state.people.find((p) => p.id === person?.id);
      const raids = raidsOf(
        state,
        state.people.map((p) => p.id),
      ).filter((r) => !r.seats?.closed || me);
      const guests = person && this.organizes(person.id) ? this.pendingGuests(poll, state.people).length : undefined;
      return raider(state, me, raids, key, value, fields, notice, person?.absences, this.url(), guests);
    };
    const result = show(action);
    if ('night' in result) return { snapshot: true, reply: this.panel(poll, result.owner, result.night, actor.id) };
    if ('join' in result) {
      if (result.join.claim) {
        const target = this.people().find((p) => p.key === nameKey(String(result.join.name)));
        if (!target) return error('No character with that name. Check the spelling or choose Join.');
        if (target.discord || target.pass)
          return error(
            'This character is protected. Ask an officer to verify you and reset the link. Never send a password in Discord.',
          );
      }
      const saved = await this.join(result.join, actor, guild);
      if (!saved.ok) return error(saved.error);
      return privateView(
        `Welcome, **${plain(saved.person.name)}**. Open the menu to set your availability or choose a raid.`,
        [{ type: 1, components: [{ type: 2, style: 1, label: 'Raider menu', custom_id: 'raider' }] }],
        true,
      );
    }
    if ('save' in result) {
      if (!person) return error('Join first.');
      const saved = this.saveDetails(poll, person, result.save);
      if (!saved.ok) return error(saved.error);
      const next = show(result.next, 'Saved.');
      if ('replace' in next) return next;
      return error('Saved.');
    }
    return result;
  }

  /** `/who`: show team membership privately without changing the roster. */
  async whoFromDiscord(actor: { id: string }, guild: string, asked: { name?: string; member?: string }): Promise<PressReply> {
    const say = (content: string): PressReply => ({ reply: { flags: EPHEMERAL, content, allowed_mentions: { parse: [] } } });
    // No await: the link, the people and the teams are read as one.
    if (!this.poll()) return say('This guild schedule is gone.');
    if (!this.linkedTo(guild)) return say(NOT_HERE);
    const query = asked.name !== undefined ? { name: asked.name } : { member: asked.member ?? actor.id, self: (asked.member ?? actor.id) === actor.id };
    return say(whoTeams(this.people(), this.teams(), query));
  }

  /**
   * `/away` and its remove buttons, for whoever's Discord account is linked to a person here: add dates, or
   * take one range off. The person is found from `actor.id`, never from a button's id, and the reply is
   * theirs alone: their current absences, each with a button to remove it.
   */
  async awayFromDiscord(
    actor: { id: string },
    guild: string | undefined,
    input: { list: true } | { add: { first: string; last?: string; note?: string } } | { remove: { from: string; to: string } },
  ): Promise<PressReply> {
    const say = (content: string, components: object[] = []): PressReply => ({
      reply: { flags: EPHEMERAL, content, components, allowed_mentions: { parse: [] } },
    });
    // No await from here: the read and the write of the person's list are one step.
    const poll = this.poll();
    if (!poll) return say('This guild schedule is gone.');
    if (!this.linkedTo(guild)) return say(NOT_HERE);
    const person = this.people().find((p) => p.discord?.id === actor.id);
    if (!person) return say(`You’re not on this hub yet. Use /raider to join or claim your character.`);
    const since = addDays(today(poll.tz), -1);
    let list = currentAbsences(person.absences, since);
    const before = list.length;
    let done = '';
    if ('add' in input) {
      const first = parseDay(input.add.first, poll.tz, this.now(), 1);
      if (Result.isFailure(first)) return say(first.failure);
      // The last night is read from the first: "last:mon" after "first:fri" is the Monday after.
      const last = input.add.last?.trim() ? parseDay(input.add.last, poll.tz, zonedInstant(first.success.date, 0, poll.tz)) : first;
      if (Result.isFailure(last)) return say(last.failure);
      if (compareDates(last.success.date, since) < 0) return say('That’s already over.');
      const checked = validateAbsences(
        [...list, { from: dateKey(first.success.date), to: dateKey(last.success.date), note: input.add.note ?? '' }],
        since,
      );
      if (Result.isFailure(checked)) return say(checked.failure);
      list = checked.success;
      done = 'Saved.';
    } else if ('remove' in input) {
      const { from, to } = input.remove;
      list = list.filter((a) => !(a.from === from && a.to === to));
    }
    // A remove that matched nothing (pressed twice, or already gone) changes nothing, so no page refetches.
    if (list.length !== before) {
      if (list.length) person.absences = list;
      else delete person.absences;
      this.kv.put(`p:${person.id}`, person);
      this.bump();
    }
    const lines = list.map((a) => `${absenceRange(a)}${a.note ? ` · ${plain(a.note)}` : ''}`);
    const content = list.length
      ? `${done ? `${done} ` : ''}You’re away:\n${lines.join('\n')}`
      : `${done ? `${done} ` : ''}You have no dates away. Use /away to add dates.`;
    const buttons = list.map((a) => ({
      type: 2,
      style: 2,
      label: `remove ${absenceRange(a)}`.slice(0, 80),
      custom_id: `aw:${poll.id}:${a.from}:${a.to}`,
    }));
    const rows: object[] = [];
    for (let i = 0; i < buttons.length; i += 5) rows.push({ type: 1, components: buttons.slice(i, i + 5) });
    rows.push({
      type: 1,
      components: [
        { type: 2, style: 1, label: 'Add absence', custom_id: 'r:addaway' },
        { type: 2, style: 2, label: 'Raider menu', custom_id: 'raider' },
      ],
    });
    const message = say(content, rows);
    return !('remove' in input) ? message : { replace: (message as { reply: DiscordMessage }).reply };
  }

  /** An organizer puts someone seated into a group, takes them out of one, or swaps two people. */
  async moveToGroup(
    admin: string | undefined,
    owner: string,
    night: string,
    personId: string,
    input: unknown,
  ): Promise<Outcome<{ state: PollState }>> {
    if (!(await this.adminOk(admin))) return fail(403, 'Only organizers can arrange groups.');
    const poll = this.poll();
    if (!poll) return fail(404, 'This hub doesn’t exist.');
    const raid = this.eventRaid(poll, owner, night);
    if ('ok' in raid) return raid;
    const now = this.nightGroups(poll, owner, night, raid);
    const move = validateGroupMove(input, now.count);
    if (Result.isFailure(move)) return fail(400, move.failure);
    if (!now.seated.includes(personId) || ('swap' in move.success && !now.seated.includes(move.success.swap))) {
      return fail(409, 'Only people seated that night go in groups.');
    }
    const next = moveInGroups(now.groups, personId, move.success);
    if (Result.isFailure(next)) return fail(409, next.failure);
    this.kv.put(`g:${eventKey(owner, night)}`, next.success);
    this.bump();
    return { ok: true, state: this.state()! };
  }

  /** Lays the raid's saved template over one night (`template: true`), or with null clears its groups. */
  async setGroups(admin: string | undefined, owner: string, night: string, input: unknown): Promise<Outcome<{ state: PollState }>> {
    if (!(await this.adminOk(admin))) return fail(403, 'Only organizers can arrange groups.');
    const poll = this.poll();
    if (!poll) return fail(404, 'This hub doesn’t exist.');
    const raid = this.eventRaid(poll, owner, night);
    if ('ok' in raid) return raid;
    const key = `g:${eventKey(owner, night)}`;
    if (input === null) {
      this.kv.delete(key);
    } else {
      if ((input as { template?: unknown } | undefined)?.template !== true) return fail(400, 'Use the template, or clear the groups.');
      const layout = this.kv.get<Record<string, Groups>>('layouts')?.[owner];
      if (!layout) return fail(404, 'There’s no saved template for this raid yet.');
      const now = this.nightGroups(poll, owner, night, raid);
      this.kv.put(key, arrange(layout, now.seated, now.count).groups);
    }
    this.bump();
    return { ok: true, state: this.state()! };
  }

  /** Saves one night's groups as the raid's template, for laying over its other nights. */
  async saveLayout(admin: string | undefined, owner: string, night: unknown): Promise<Outcome<{ state: PollState }>> {
    if (!(await this.adminOk(admin))) return fail(403, 'Only organizers can arrange groups.');
    const poll = this.poll();
    if (!poll) return fail(404, 'This hub doesn’t exist.');
    if (typeof night !== 'string') return fail(400, 'Pick a night.');
    const raid = this.eventRaid(poll, owner, night);
    if ('ok' in raid) return raid;
    const { groups } = this.nightGroups(poll, owner, night, raid);
    if (groups.every((g) => g.length === 0)) return fail(409, 'Put someone in a group first.');
    this.kv.put('layouts', { ...this.kv.get<Record<string, Groups>>('layouts'), [owner]: groups });
    this.bump();
    return { ok: true, state: this.state()! };
  }

  /** Makes a one-off event (no `eventId`) or changes one: its name, time, size, team and note, or calls it off. */
  async saveEvent(admin: string | undefined, eventId: string | undefined, input: unknown): Promise<Outcome<{ state: PollState; id: string }>> {
    if (!(await this.adminOk(admin))) return fail(403, 'Only organizers can make events.');
    const result = this.putEvent(eventId, input);
    return result.ok ? { ...result, state: this.state()! } : result;
  }

  private putEvent(eventId: string | undefined, input: unknown): Outcome<{ id: string; event: OneOff }> {
    const poll = this.poll();
    if (!poll) return fail(404, 'This hub doesn’t exist.');
    const teams = this.teams();
    const events = currentEvents(this.events());
    const existing = eventId !== undefined ? events.find((o) => o.id === eventId) : undefined;
    const checked = validateEvent(input, new Set(teams.map((t) => t.id)), this.now(), existing?.at);
    if (Result.isFailure(checked)) return fail(400, checked.failure);
    let id = eventId;
    if (id === undefined) {
      if (events.length >= EVENT_LIMITS.events) return fail(400, `A hub can have at most ${EVENT_LIMITS.events} events coming up.`);
      const used = new Set([...teams.map((t) => t.id), ...events.map((o) => o.id), POLL_RAID]);
      id = randomId(6);
      while (used.has(id)) id = randomId(6);
      events.push({ id, ...checked.success, version: 1 });
      if (checked.success.repeat === 'weekly' && this.bot()) {
        const postOwners = new Set(this.kv.get<string[]>('bot-post-owners') ?? []);
        postOwners.add(id);
        this.kv.put('bot-post-owners', [...postOwners]);
      }
    } else {
      const i = events.findIndex((o) => o.id === eventId);
      if (i < 0) return fail(404, 'That event doesn’t exist any more.');
      const prev = events[i];
      const next: OneOff = { id: prev.id, ...checked.success, version: prev.version + 1 };
      const beforeTeams = eventTeamIds(prev);
      const afterTeams = eventTeamIds(next);
      if (prev.repeat !== next.repeat || beforeTeams.length !== afterTeams.length || beforeTeams.some(t => !afterTeams.includes(t))) {
        this.clearGuests(id);
      }
      // Moving a one-off event to a new date carries its sign-ups and groups over to the new night.
      if (!prev.repeat && !next.repeat) {
        const oldNight = eventRaid(prev, poll.tz).start.slice(0, 10);
        const newNight = eventRaid(next, poll.tz).start.slice(0, 10);
        if (oldNight !== newNight) {
          const requests = this.kv.get<GuestRequests[string]>(`j:${id}/${oldNight}`);
          if (requests && !this.kv.get(`j:${id}/${newNight}`) && !this.kv.get(`s:${id}/${newNight}`)) {
            this.kv.put(`j:${id}/${newNight}`, requests);
            this.kv.delete(`j:${id}/${oldNight}`);
          }
          const oldSignups = this.kv.get<EventSignups>(`s:${id}/${oldNight}`);
          if (oldSignups && !this.kv.get(`s:${id}/${newNight}`)) {
            this.kv.put(`s:${id}/${newNight}`, oldSignups);
            this.kv.delete(`s:${id}/${oldNight}`);
            if (!next.off) {
              const stamp = Math.floor(next.at / 1000);
              this.notifySubscribers('updates', id, newNight, `**${plain(next.name)}** now starts <t:${stamp}:F> (<t:${stamp}:R>).`, next.at + next.minutes * 60_000);
            }
          }
          const oldGroups = this.kv.get<Groups>(`g:${id}/${oldNight}`);
          if (oldGroups && !this.kv.get(`g:${id}/${newNight}`)) {
            this.kv.put(`g:${id}/${newNight}`, oldGroups);
            this.kv.delete(`g:${id}/${oldNight}`);
          }
        }
      }
      events[i] = next;
    }
    this.kv.put('events', events);
    this.bump();
    this.touch();
    return { ok: true, id, event: events.find((o) => o.id === id)! };
  }

  /**
   * `/muster event` in the server's connected channel. Discord's own command permissions said who may; the
   * event is the guild's unless one or more teams are named. Its post goes up straight away.
   */
  async botEvent(
    guild: string,
    input: { name: string; date: string; time: string; minutes?: number; size?: number; team?: string; repeat?: 'weekly'; note?: string },
  ): Promise<Outcome<{ event: OneOff; title: string }>> {
    const poll = this.poll();
    const link = this.bot();
    if (!poll || !link || link.guild !== guild) return fail(404, 'This server isn’t connected to a guild availability chart. Connect one with `/muster connect` first.');
    const zone = poll.realm || poll.tz;
    const at = parseWhen(input.date, input.time, zone);
    if (Result.isFailure(at)) return fail(400, at.failure);
    const linkedTeams: string[] = [];
    if (input.team) {
      const allTeams = this.teams();
      for (const rawName of input.team.split(',').map((s) => s.trim()).filter(Boolean)) {
        const named = allTeams.find((t) => t.name.toLowerCase() === rawName.toLowerCase());
        if (!named) return fail(400, `There’s no team called “${rawName}”. Teams: ${allTeams.map((t) => t.name).join(', ') || 'none yet'}.`);
        if (!linkedTeams.includes(named.id)) linkedTeams.push(named.id);
      }
    }
    const size = input.size ?? poll.size;
    const result = this.putEvent(undefined, {
      name: input.name,
      at: at.success,
      minutes: input.minutes ?? poll.length,
      size,
      makeup: size === poll.size ? poll.makeup : usualMakeup(size),
      team: linkedTeams[0] ?? null,
      teams: linkedTeams,
      repeat: input.repeat,
      note: input.note ?? '',
    });
    if (!result.ok) return result;
    return { ok: true, event: result.event, title: result.event.name };
  }

  async deleteEvent(admin: string | undefined, eventId: string): Promise<Outcome<{ state: PollState }>> {
    if (!(await this.adminOk(admin))) return fail(403, 'Only organizers can change events.');
    const events = this.events();
    if (!events.some((o) => o.id === eventId)) return fail(404, 'That event doesn’t exist any more.');
    this.kv.put('events', events.filter((o) => o.id !== eventId));
    // Its groups go with it. Its sign-ups stay a while, so the post can tell those who'd signed up.
    for (const [k] of this.kv.list({ prefix: `g:${eventId}/` })) this.kv.delete(k);
    const { [eventId]: _gone, ...layouts } = this.kv.get<Record<string, Groups>>('layouts') ?? {};
    this.kv.put('layouts', layouts);
    this.bump();
    this.touch();
    return { ok: true, state: this.state()! };
  }

  // ---- The Discord bot ----

  private bot(): BotLink | undefined {
    return this.kv.get<BotLink>('bot');
  }

  /** Every raid with nights to sign up for, and so with posts: the poll's own, each team's and each event. */
  private raids(): RaidOf[] {
    const poll = this.poll();
    if (!poll) return [];
    const state = { poll, raid: this.kv.get<Raid>('raid') ?? null, teams: this.teams(), events: this.events() };
    return raidsOf(state, this.people().map((p) => p.id));
  }

  /** The lines a card shows under its time: who an event is for, and its note. */
  private detail(r: RaidOf, poll: Poll): string[] | undefined {
    if (r.kind !== 'event' || !r.event) return r.kind === 'team' && poll.title !== r.name ? [poll.title] : undefined;
    const teams = r.teams && r.teams.length > 0 ? r.teams : r.team ? [r.team] : [];
    const who =
      teams.length > 0
        ? `For ${teams.length === 1 ? teams[0].name : `${teams.slice(0, -1).map((t) => t.name).join(', ')} & ${teams[teams.length - 1].name}`}${r.seats?.closed ? ' only' : ', then the guild'}`
        : 'Open to the guild';
    const lines = [r.mode === 'weekly' ? `Every week · ${who}` : who];
    if (r.event.note) lines.push(r.event.note);
    return lines;
  }

  /**
   * After a change: the cards it touches (all of them without `keys`) are shown again soon. Several changes
   * close together make one round of edits.
   */
  private touch(keys?: string[]): void {
    if (!this.bot()) return;
    // A change to a raid, an event, a team or a person may have called a night off, moved it or deleted it.
    if (!keys) this.withdrawStale();
    const dirty = new Set(this.kv.get<string[]>('bot-dirty') ?? []);
    for (const k of keys ?? ['*']) dirty.add(k);
    // An answer on one night changes who is yet to answer on any night over the same time: those cards are drawn again too.
    for (const k of keys ?? []) for (const o of this.overlapsOf(k)) dirty.add(eventKey(o.owner, o.night));
    this.kv.put('bot-dirty', [...dirty]);
    this.wake(this.now() + this.brief(1500));
  }

  /**
   * Sets the alarm for `at`. Every caller wants it within seconds, sooner than anything already set, so it
   * simply replaces it. Not awaited: like the synchronous writes, it's stored with this change.
   */
  private wake(at: number): void {
    void this.schedule(at);
  }

  /**
   * Counts every change to how the bot is connected: connecting, saving settings, disconnecting. An alarm
   * remembers the number it started under and stops writing once it changes. Never reset, so an old number
   * can't come round again.
   */
  private gen(): number {
    return this.kv.get<number>('bot-gen') ?? 0;
  }

  private bumpGen(): void {
    this.kv.put('bot-gen', this.gen() + 1);
  }

  /**
   * Counts only connecting and disconnecting, not saving settings. An alarm that began under one number
   * writes nothing about a connection that has since been ended or made anew, even to the same channel:
   * what a disconnect deleted stays deleted. A settings save doesn't count, so an alarm in the middle of a
   * post still records it, and doesn't post it again.
   */
  private conn(): number {
    return this.kv.get<number>('bot-conn') ?? 0;
  }

  private bumpConn(): void {
    this.kv.put('bot-conn', this.conn() + 1);
  }

  /** How much faster than real time the bot's own waits run: 1, except in the end-to-end run. */
  private speed(): number {
    const n = Number(this.env.BOT_WAIT_SPEED);
    return Number.isFinite(n) && n >= 1 ? Math.min(100, n) : 1;
  }

  /**
   * One of the bot's short waits, in milliseconds: the second and a half it gathers changes for before editing, the
   * five seconds between edits of one board, the half second before it looks again. Apart from `speed()`, which
   * shortens the long ones (retries, holds) a hundredfold: these have to stay long enough for several changes
   * to land inside one, which a test can do at five times but not at a hundred. Only the end-to-end run sets
   * BOT_QUICK_SPEED, a variable wrangler.jsonc doesn't define and no request can reach. Unset, or 1, this returns
   * `ms` itself: `ms / 1` is exact, so the waits in production are the same numbers as before.
   */
  private brief(ms: number): number {
    const n = Number(this.env.BOT_QUICK_SPEED);
    return ms / (Number.isFinite(n) && n >= 1 ? Math.min(100, n) : 1);
  }

  /** A person's Discord account goes (unlinked, unlocked, removed): the DM channel kept for it and what's queued for it go too. */
  private forgetDiscordUser(user: string | undefined): void {
    if (!user) return;
    this.kv.delete(`dm:${user}`);
    for (const [k, row] of this.kv.list<Notice>({ prefix: 'q:' })) if (row.user === user) this.kv.delete(k);
    if (this.kv.get<{ user: string }>('bot-dm-error')?.user === user) this.kv.delete('bot-dm-error');
  }

  /** The other raids' nights over the same time as an event key's night (see `overlappingNights`). */
  private overlapsOf(key: string) {
    const poll = this.poll();
    const slash = key.indexOf('/');
    if (!poll || slash < 0) return [];
    const owner = key.slice(0, slash);
    const raids = this.raids();
    const r = raids.find((x) => x.owner === owner);
    // Include yesterday for overnight runs as well as all eight dates offered in the Raider menu.
    const n = r && nightsOf(poll, r, this.now() - DAY, 9).find((x) => x.night === key.slice(slash + 1));
    return n ? overlappingNights(raids, poll, owner, n) : [];
  }

  /** Someone who has answered for a night needs no nudge for it; if the answer is out, no reminder either. */
  private answered(owner: string, night: string, personId: string, status?: Signup['status']): void {
    const user = this.discordIdOf(personId);
    if (!user) return;
    this.kv.delete(noticeKey('nudge', eventKey(owner, night), user));
    // Coming on this night, they're elsewhere on any night over it: a nudge already waiting for one is taken back.
    if (status === 'in' || status === 'late') for (const o of this.overlapsOf(eventKey(owner, night))) this.kv.delete(noticeKey('nudge', eventKey(o.owner, o.night), user));
    if (status === 'out') this.unanswered(owner, night, personId);
  }

  /** Someone took their answer back: they aren't coming, so an unsent reminder to them is taken back too. */
  private unanswered(owner: string, night: string, personId: string): void {
    const user = this.discordIdOf(personId);
    if (!user) return;
    for (const kind of ['remind', 'hour', 'start', 'updates'] as const) {
      this.kv.delete(noticeKey(kind, eventKey(owner, night), user));
    }
  }

  private alerts(guild: string, user: string): Alerts {
    return this.kv.get<Alerts>(`alerts:${guild}:${user}`) ?? { updates: false, hour: false, start: false };
  }

  private notifySubscribers(kind: keyof Alerts, owner: string, night: string, text: string, until: number): void {
    const link = this.bot();
    if (!link) return;
    for (const user of this.comingUsers(owner, night)) {
      if (this.alerts(link.guild, user)[kind]) this.enqueue(kind, eventKey(owner, night), user, text, until);
    }
  }

  /**
   * Queues `text` as a direct message to each linked person signed up for the night (in, late or maybe). Written
   * in the same step as the caller's own record of having done so (no await in between), and one row for each
   * person and night: queueing it again is no new row, and for a new time a newer text replaces an unsent older.
   */
  private tellComing(kind: 'remind' | 'off' | 'time', owner: string, night: string, text: string, until: number): void {
    for (const user of this.comingUsers(owner, night)) this.enqueue(kind, eventKey(owner, night), user, text, until);
  }

  /**
   * Takes back queued nudges and move notices about a night that has since been called off, moved or deleted.
   * Called in the same step as the change.
   */
  private withdrawStale(): void {
    const poll = this.poll();
    const rows = [...this.kv.list<Notice>({ prefix: 'q:' })].filter(([, row]) => row.night !== undefined);
    if (!poll || rows.length === 0) return;
    const raids = this.raids();
    const now = this.now();
    const found = new Map<string, RaidNight | undefined>();
    const nightOf = (key: string) => {
      if (!found.has(key)) {
        const slash = key.indexOf('/');
        const r = raids.find((x) => x.owner === key.slice(0, slash));
        found.set(key, r ? nightsOf(poll, r, now, 8).find((x) => x.night === key.slice(slash + 1)) : undefined);
      }
      return found.get(key);
    };
    for (const [k, row] of rows) if (aboutOldNight(row, nightOf(row.night!))) this.kv.delete(k);
  }

  /** The DM channels the bot has opened, by Discord user id. */
  private dmChannels(): DmChannels {
    return {
      get: (user) => this.kv.get<string>(`dm:${user}`),
      set: (user, channel) => this.kv.put(`dm:${user}`, channel),
      delete: (user) => this.kv.delete(`dm:${user}`),
    };
  }

  /**
   * Queues a private message, in the same step (no await) as the change that causes it. The same notice
   * twice is one row; for a seat or bench notice a newer text replaces an older unsent one.
   */
  private enqueue(kind: Notice['kind'], night: string, user: string, text: string, until: number): void {
    const link = this.bot();
    if (!link) return;
    const key = noticeKey(kind, night, user);
    const old = this.kv.get<Notice>(key);
    if (old && old.kind === kind && old.text === text) return;
    const now = this.now();
    this.kv.put(key, { user, text, kind, night, channel: link.channel, until, at: now, tries: 0, notBefore: 0 } satisfies Notice);
  }

  private discordIdOf(personId: string): string | undefined {
    return this.kv.get<StoredPerson>(`p:${personId}`)?.discord?.id;
  }

  /** Drop unsent posts in the same step that removes their destination, even during a retry wait. */
  private saveBot(link: BotLink): void {
    this.kv.put('bot', link);
    for (const [key, record] of this.kv.list<WordsRecord>({ prefix: 'words:' })) {
      if (!stillAllowed(link, record, key.split(':')[1])) this.kv.delete(key);
    }
  }

  /** A code an organizer types into `/muster connect` in the channel the posts should go to. */
  async botCode(admin: string | undefined, input?: unknown): Promise<Outcome<{ code: string }>> {
    if (!(await this.adminOk(admin))) return fail(403, 'Only organizers can connect Discord.');
    const poll = this.poll();
    if (!poll) return fail(404, 'This hub doesn’t exist.');
    const layout = validateLayout(input);
    if (Result.isFailure(layout)) return fail(400, layout.failure);
    const secret = randomToken().slice(0, 12);
    const hash = await sha256(secret);
    this.kv.put('bot-code', { hash, exp: this.now() + CODE_MS, layout: layout.success });
    return { ok: true, code: `${poll.id}-${secret}` };
  }

  /** `/muster connect`: the code proves an organizer sent them; Discord's permissions say they may post here. */
  async botConnect(
    secret: string,
    where: Pick<BotLink, 'guild' | 'guildName' | 'channel' | 'channelName' | 'by'>,
    origin: string,
  ): Promise<Outcome<{ title: string; layout: BotLayout }>> {
    const hash = await sha256(secret);
    // No await from here.
    const poll = this.poll();
    if (!poll) return fail(404, 'That poll doesn’t exist any more.');
    const code = this.kv.get<{ hash: string; exp: number; layout?: BotLayout }>('bot-code');
    if (!code || code.exp < this.now() || !sameHash(code.hash, hash)) {
      return fail(403, 'That code has expired or was already used. Get a new one from the guild tab.');
    }
    this.kv.delete('bot-code');
    const before = this.bot();
    // Moving to another channel starts its posts afresh there; the old channel's cards are left as they are,
    // and what was queued for people about them is dropped, not sent late.
    if (before && before.channel !== where.channel) {
      // Its boards, and the cards turned into pointers to them, are taken down; every other card is left as it is.
      this.retireAllBoards();
      for (const [k] of this.kv.list({ prefix: 'c:' })) this.kv.delete(k);
      for (const [k] of this.kv.list({ prefix: 'q:' })) this.kv.delete(k);
      this.kv.delete('bot-dm-hold');
    }
    this.bumpGen();
    this.bumpConn();
    for (const k of ['bot-auth-hold', 'bot-dm-error']) this.kv.delete(k);
    // A first connection is one schedule in its channel (or a card per night when the code asked for that); one with a link
    // before keeps its settings, and a main channel that had a schedule has one in the new channel too.
    const settings = before ? movedSettings(before.settings, before.channel, where.channel) : firstSettings(code.layout ?? 'board', where.channel);
    if (before && before.guild !== where.guild) delete settings.announcementChannels;
    this.saveBot({ ...where, at: this.now(), settings } satisfies BotLink);
    this.kv.put('bot-origin', origin);
    this.kv.delete('bot-error');
    this.bump();
    this.wake(this.now());
    return { ok: true, title: poll.title, layout: settings.boards?.includes(where.channel) ? 'board' : 'cards' };
  }

  /** For the guild tab: where posts go and the guild's choices, and the last thing that went wrong. */
  async botInfo(admin: string | undefined): Promise<Outcome<{ link: BotLink | null; problem: string | null }>> {
    if (!(await this.adminOk(admin))) return fail(403, 'Only organizers can see the Discord settings.');
    // What the last run found wrong, else a message that wasn't delivered (kept until something clears it, or a day).
    const undelivered = this.kv.get<{ message: string; at: number }>('bot-dm-error');
    // A schedule board that can't be updated stays noted until a later run gets through.
    const board = [...this.kv.list<BoardHold>({ prefix: 'bh:' })].map(([, h]) => h.problem).find((p): p is string => Boolean(p));
    const orphan = this.kv.get<{ message: string; at: number }>('bot-orphan');
    const unposted = this.kv.get<{ message: string; at: number }>('bot-words-error');
    const problem =
      this.kv.get<{ message: string }>('bot-error')?.message ??
      board ??
      (undelivered && noteFresh(undelivered.at, this.now()) ? undelivered.message : null) ??
      (unposted && noteFresh(unposted.at, this.now()) ? unposted.message : null) ??
      (orphan && noteFresh(orphan.at, this.now()) ? orphan.message : null);
    return { ok: true, link: this.bot() ?? null, problem };
  }

  async botSettings(admin: string | undefined, input: unknown): Promise<Outcome<{ link: BotLink }>> {
    if (!(await this.adminOk(admin))) return fail(403, 'Only organizers can change the Discord settings.');
    const link = this.bot();
    if (!link) return fail(409, 'Connect Discord first.');
    const owners = new Set([POLL_RAID, ...this.teams().map((t) => t.id)]);
    const checked = validateBotSettings(input, owners, link.settings, link.channel);
    if (Result.isFailure(checked)) return fail(400, checked.failure);
    const next = { ...link, settings: checked.success };
    this.saveBot(next);
    // Only the end-to-end run, which can't move the date, sets the heads-up's clock.
    if (this.env.BOT_TEST_CLOCK === '1' && typeof (input as { digestClock?: unknown }).digestClock === 'number') {
      this.kv.put('digest-shift', (input as { digestClock: number }).digestClock);
    }
    // A board that is switched on now counts the week it is switched on in as announced: nothing is said until next week.
    const poll = this.poll();
    if (poll) this.startWeeks(this.boardChannels(next), poll);
    this.bumpGen();
    this.bump();
    // A shorter lead may mean posts are due now.
    this.wake(this.now());
    return { ok: true, link: next };
  }

  async botDisconnect(admin: string | undefined): Promise<Outcome<{ guild: string | null }>> {
    if (!(await this.adminOk(admin))) return fail(403, 'Only organizers can disconnect Discord.');
    const guild = this.bot()?.guild ?? null;
    // Boards come down (and the cards turned into pointers to them), best effort and after the disconnect: what is on the
    // list outlives the connection, and the alarm takes it down with the bot's own token.
    this.retireAllBoards();
    for (const k of ['bot', 'bot-code', 'bot-dirty', 'bot-outbox', 'bot-error', 'bot-origin', 'bot-post-now', 'bot-post-owners', 'bot-words-error', 'bot-dm-hold', 'bot-auth-hold', 'bot-dm-error', 'bot-emojis']) this.kv.delete(k);
    for (const prefix of ['c:', 'q:', 'dm:', 'words:']) for (const [k] of this.kv.list({ prefix })) this.kv.delete(k);
    this.bumpGen();
    this.bumpConn();
    this.bump();
    if (this.kv.get<Retiring[]>('bot-retire')?.length) this.wake(this.now());
    return { ok: true, guild };
  }

  /**
   * Ask the alarm to post the next upcoming night of every active raid right away, even before the lead time. With
   * `input`, an officer's message goes up in one channel after them: queued with the channel's others in the same step as the
   * request, and posted by the alarm once that channel's nights are up to date.
   */
  async botPostNow(admin: string | undefined, input?: unknown): Promise<Outcome<{ note?: string }>> {
    if (!(await this.adminOk(admin))) return fail(403, 'Only organizers can post raid nights.');
    // No await from here.
    const link = this.bot();
    const poll = this.poll();
    if (!link || !poll) return fail(409, 'Connect Discord first.');
    const words = validateWords(input, link);
    if (Result.isFailure(words)) return fail(400, words.failure);
    if (words.success) {
      const full = this.queueWords({ ...words.success, at: this.now() });
      if (full) return fail(429, full);
    }
    this.kv.put('bot-post-now', this.now() + 60_000);
    this.wake(this.now());
    // A raid whose next night is more than a week off isn't shown yet, and the organizer is told.
    const now = this.now();
    const far = this.raids()
      .filter((r) => {
        const next = nightsOf(poll, r, now, 4).find((n) => !n.off);
        return next && next.start - DISCORD_AHEAD_MS > now;
      })
      .map((r) => plain(r.name));
    return far.length ? { ok: true, note: `${far.map((name) => `**${name}**`).join(', ')} ${far.length === 1 ? 'isn’t' : 'aren’t'} on Discord yet. Nights appear seven days before they start.` } : { ok: true };
  }

  /**
   * Puts a message in its channel's queue, in the step that read the queue (no await). Returns why not when five are waiting.
   * Two asked for in one millisecond are told apart by a counter, which is part of the key and the nonce.
   */
  private queueWords(record: Omit<WordsRecord, 'n'>): string | null {
    const waiting = [...this.kv.list<WordsRecord>({ prefix: 'words:' })].filter(([k]) => k.split(':')[1] === record.channel).length;
    if (waiting >= WORDS_QUEUE) return 'Five posts are still waiting to go up in that channel. Try again in a minute.';
    const n = (this.kv.get<number>('words-n') ?? 0) + 1;
    this.kv.put('words-n', n);
    this.kv.put(`words:${record.channel}:${record.at}:${n}`, { ...record, n } satisfies WordsRecord);
    return null;
  }

  /**
   * An officer's announcement from the guild tab: raid nights, words and a role, for one channel. The nights are checked
   * against `announceable` (the list the page offers) and the message is queued in one step; the alarm posts it, with a
   * button for each night that still can be opened then. It puts up no raid's next night: that is post-now's.
   */
  async botAnnounce(admin: string | undefined, input: unknown, destination: { guild: string; chat?: string }): Promise<Outcome<{ queued: true }>> {
    if (!(await this.adminOk(admin))) return fail(403, 'Only organizers can post to Discord.');
    // No await from here.
    const link = this.bot();
    const poll = this.poll();
    if (!link || !poll) return fail(409, 'Connect Discord first.');
    if (destination.guild !== link.guild) return fail(409, 'Discord server changed. Reload before posting.');
    const checked = validateAnnouncement(input, link, destination.chat);
    if (Result.isFailure(checked)) return fail(400, checked.failure);
    const a = checked.success;
    const now = this.now();
    const raids = this.raids();
    const open = announceable({ poll, raid: this.kv.get<Raid>('raid') ?? null, teams: this.teams(), events: this.events() }, now);
    for (const ref of a.nights) {
      if (open.some(({ r, n }) => r.owner === ref.owner && n.night === ref.night)) continue;
      const raid = raids.find((r) => r.owner === ref.owner);
      const night = raid && this.nightOf(poll, ref.owner, ref.night)?.n;
      if (raid && night && !night.off && night.start - DISCORD_AHEAD_MS > now) return fail(400, `${raid.name}’s night can be posted from seven days before it starts.`);
      return fail(400, raid ? `${raid.name}’s night isn’t coming up any more.` : 'A raid you picked isn’t coming up any more.');
    }
    const raw = input as Record<string, unknown>;
    const extras: Pick<WordsRecord, 'roster' | 'recipients' | 'rosterNight'> = {};
    if (raw.rosterKey !== undefined) {
      const snapshot = typeof raw.rosterKey === 'string' && postRoster(this.state()!, raw.rosterKey, open);
      if (!snapshot || !snapshot.members.length || JSON.stringify(snapshot) !== raw.rosterPreview) {
        return fail(409, 'The roster changed. Select it again to review the new lineup.');
      }
      const of = open.find(({ r, n }) => `${r.owner}/${n.night}` === raw.rosterKey);
      if (of) extras.rosterNight = { owner: of.r.owner, night: of.n.night };
      extras.roster = rosterEmbed(snapshot, discord.cachedEmojis(this.env) ?? this.kv.get<EmojiMap>('bot-emojis'));
      if (extras.roster.description.length > 4096 || extras.roster.title.length > 256) return fail(400, 'This roster is too large for one Discord post.');
      if (a.ping === 'roster') {
        const recipients = new Map<string, string>();
        for (const member of snapshot.members) {
          const user = this.discordIdOf(member.id);
          if (user && SNOWFLAKE.test(user)) recipients.set(user, member.id);
        }
        if (!recipients.size) return fail(400, 'No one on this roster is linked to Discord.');
        const length = [...recipients.keys()].reduce((n, id) => n + id.length + 4, a.words.length);
        if (recipients.size > 100 || length > 2000) return fail(400, 'The pings won’t fit. Shorten the message or choose no ping.');
        extras.recipients = [...recipients].map(([user, person]) => ({ user, person }));
      }
    }
    const full = this.queueWords({ ...extras, chatGuild: destination.chat ? link.guild : undefined, words: a.words, nights: a.nights, channel: a.channel, ping: a.ping, at: now });
    if (full) return fail(429, full);
    this.wake(now);
    return { ok: true, queued: true };
  }

  private url(): string {
    const poll = this.poll();
    return `${this.kv.get<string>('bot-origin') ?? 'https://muster.fayelore.com'}/e/${poll?.id ?? ''}`;
  }

  private raidUrl(owner: string, night: string): string {
    return `${this.url()}?raid=${owner}&night=${night}`;
  }

  /** Whether the bot is linked to this Discord server: panels answer only there. */
  private linkedTo(guild: string | undefined): boolean {
    const link = this.bot();
    return Boolean(guild && link && link.guild === guild);
  }

  /** A raid's night as it stands, called off or not, or null once the raid or the night is gone. */
  private nightOf(poll: Poll, owner: string, night: string): { r: RaidOf; n: RaidNight } | null {
    const r = this.raids().find((x) => x.owner === owner);
    const n = r && nightsOf(poll, r, this.now(), 8).find((x) => x.night === night);
    return r && n ? { r, n } : null;
  }

  /**
   * One night's private panel for whoever has this Discord account, from the poll as it is now. Who they are,
   * and whether they're an officer, is looked up here from the poll's own lists, never from a custom id: stand
   * an officer down and their next press shows the member's panel. An account muster doesn't know sees the
   * night with no answer of its own.
   */
  private panel(poll: Poll, owner: string, night: string, discordId: string): DiscordMessage {
    const url = this.raidUrl(owner, night);
    const found = this.nightOf(poll, owner, night);
    if (!found) return goneNightPanel(url);
    const { r, n } = found;
    const person = this.people().find((p) => p.discord?.id === discordId);
    const people = this.people().map(publicPerson);
    const event = this.kv.get<EventSignups>(`s:${eventKey(owner, night)}`);
    const entry = entryFrom({ poll, owner, name: r.name, people, team: r.seats, raid: r.raid, night: n, event });
    const officer = Boolean(person && this.organizes(person.id));
    const request = person && r.seats?.closed && this.kv.get<GuestRequests[string]>(`j:${eventKey(owner, night)}`)?.[person.id];
    const link = this.bot();
    return eventPanel({
      guestStatus: request ? (request.declined ? 'declined' : 'pending') : undefined,
      entry,
      poll,
      people,
      team: r.seats,
      raid: r.raid,
      event,
      detail: this.detail(r, poll),
      viewer: person?.id ?? null,
      officer,
      // The officer's button: only on their panel, and only for a night that can be asked for.
      ask: officer && Boolean(link && this.askRoles(link, r, n, entry, this.now())),
      // The guild's own class and role emoji, without waiting on Discord for them: this isolate's copy, else the
      // one the alarm last stored. With neither, plain ones are drawn.
      emojis: discord.cachedEmojis(this.env) ?? this.kv.get<EmojiMap>('bot-emojis') ?? undefined,
      url,
    }, this.now(), r.teams, r.teams?.length === 1 && r.teams[0].parent ? this.teams() : []);
  }

  /** The panel as an update to the message that held an ask or an older panel: the ask's words and the old roster don't linger. */
  private onPanel(poll: Poll, owner: string, night: string, discordId: string, content = ''): DiscordMessage {
    return { ...this.panel(poll, owner, night, discordId), content };
  }

  /**
   * Someone chose a night on a board's menu or its one-night button. Whoever it is gets that night's private
   * panel as it stands, and nothing is recorded: looking doesn't sign anyone up or link an account. Only
   * from the server the bot is linked to, and from the channel this raid's nights are posted in, or the poll's
   * connected channel when it has a board (which lists every night).
   */
  async openNight(actor: { id: string }, where: { guild: string | undefined; channel: string }, owner: string, night: string): Promise<PressReply> {
    // No await.
    const poll = this.poll();
    const link = this.bot();
    // The channel a night is posted in is its raid's (an event goes to its first team's channel); a night whose raid
    // has gone has none, and is answered as the main channel's (with the "isn't coming up any more" panel).
    const r = this.raids().find((x) => x.owner === owner);
    if (!poll || !link || !this.linkedTo(where.guild) || !this.opensFrom(link, owner, r, where.channel)) {
      return { reply: { flags: EPHEMERAL, content: NOT_HERE, allowed_mentions: { parse: [] } } };
    }
    return { snapshot: true, reply: this.panel(poll, owner, night, actor.id) };
  }

  /**
   * Someone pressed a night's button on an officer's announcement. It opens that night's private panel, from the linked server
   * and from any channel in it: the announcement is not a board, whose own rule (its channel) is `opensFrom`'s. A night that
   * is over answers with the "isn't coming up any more" panel, as anywhere.
   */
  async openAnnounced(actor: { id: string }, guild: string | undefined, owner: string, night: string): Promise<PressReply> {
    // No await.
    const poll = this.poll();
    if (!poll || !this.linkedTo(guild)) return { reply: { flags: EPHEMERAL, content: NOT_HERE, allowed_mentions: { parse: [] } } };
    const found = this.nightOf(poll, owner, night);
    if (found && found.n.start - DISCORD_AHEAD_MS > this.now()) {
      return { reply: { flags: EPHEMERAL, content: 'This night will appear on Discord seven days before it starts.', allowed_mentions: { parse: [] } } };
    }
    return { snapshot: true, reply: this.panel(poll, owner, night, actor.id) };
  }

  /**
   * Whether a night's panel may be opened from a board in `channel`: its raid's own channel, or the poll's connected channel
   * when that has a board (it lists every night). Without its raid (gone), a night is answered as its owner's channel's.
   */
  private opensFrom(link: BotLink, owner: string, r: RaidOf | undefined, channel: string): boolean {
    return channel === (r ? this.channelFor(link, r) : channelOf(link, owner)) || (r ? this.boardsOf(link, r, this.boardChannels(link)).includes(channel) : channel === link.channel && this.boardChannels(link).has(channel));
  }

  /** One night's card as it stands, or null when that night isn't one of a raid's. */
  private card(owner: string, night: string, gone?: 'off' | 'moved', emojis?: EmojiMap): DiscordMessage | null {
    const state = this.state();
    if (!state) return null;
    const r = this.raids().find((x) => x.owner === owner);
    if (!r) return null;
    const n = nightsOf(state.poll, r, this.now() - DAY, 8).find((x) => x.night === night);
    if (!n) return null;
    return raidCard({
      poll: state.poll,
      people: state.people,
      team: r.seats,
      detail: this.detail(r, state.poll),
      raid: r.raid,
      night: n,
      event: state.signups[eventKey(owner, night)],
      url: this.raidUrl(owner, night),
      gone: gone ?? (n.off ? 'off' : undefined),
      emojis,
      elsewhere: elsewhere(state, owner, n),
    });
  }

  /** Someone pressed a card's button. Unlinked Discord accounts get a quick claim-or-join picker right in Discord. */
  async press(
    actor: { id: string; name: string },
    owner: string,
    night: string,
    press: PanelPress,
    mode: PressMode = 'card',
    guild?: string,
  ): Promise<PressReply> {
    // A panel's answer never waits on the custom emojis (a cold fetch would eat into Discord's three
    // seconds); asks that show them use the ones already cached, or none.
    const emojis = mode === 'card' ? await discord.emojis(this.env) : (discord.cachedEmojis(this.env) ?? {});
    // No await from here.
    const poll = this.poll();
    const prefix: IdPrefix = mode === 'panel' ? 'b' : 'm';
    // An ask is a new private message under a card, and the panel's own message turned into the question.
    const ask = (message: DiscordMessage): PressReply => (mode === 'panel' ? { replace: { ...message, embeds: [] } } : { reply: message });
    const say = (content: string, components?: object[]): PressReply => ({
      reply: { flags: EPHEMERAL, content, components, allowed_mentions: { parse: [] } },
    });
    const raidLink = this.raidUrl(owner, night);
    const open = [{ type: 1, components: [{ type: 2, style: 2, label: 'Raider menu', custom_id: 'raider' }] }];
    if (!poll) return say('This guild schedule is gone.');
    if (mode === 'panel' && !this.linkedTo(guild)) return say(NOT_HERE);
    let raid: RaidOf;
    if (mode === 'panel') {
      const found = this.nightOf(poll, owner, night);
      // A night that's off or gone records nothing: the panel shows it as it is now. So does a refresh.
      if (!found || found.n.off || press === 'refresh') return { replace: this.onPanel(poll, owner, night, actor.id) };
      // An officer's ask for people: authorized by the officers list now, and never for someone muster doesn't know.
      if (press === 'ask') return { replace: this.ask(poll, found, owner, night, actor) };
      raid = found.r;
    } else {
      if (press === 'ask') return say('That button didn’t work. Try again.');
      const found = this.eventRaid(poll, owner, night);
      if ('ok' in found) return say(found.error);
      raid = found;
    }
    const stored = this.people().find((p) => p.discord?.id === actor.id);
    if (press === 'request') {
      if (mode !== 'panel' || !stored) return say('Join or claim your character first.', open);
      const error = this.updateGuest(poll, owner, night, stored.id, 'request');
      return { replace: this.onPanel(poll, owner, night, actor.id, error?.error) };
    }
    if (!stored) {
      // Opening profile controls must never count as an RSVP.
      const answers = press === 'in' || press === 'late' || press === 'tentative' || press === 'out';
      if (!answers && mode === 'card') return say('Join or claim your character first, then return to this post.', open);
      const intent: OnboardIntent = press === 'late' || press === 'tentative' || press === 'out' ? press : mode === 'panel' && !answers ? 'none' : 'in';
      const needle = nameKey(actor.name);
      const allowedMembers = raid.seats?.closed ? new Set(raid.seats.members) : null;
      const claimable = this.people()
        .filter((p) => !p.discord && !p.pass && (!allowedMembers || allowedMembers.has(p.id)))
        .sort((a, b) => {
          const score = (p: StoredPerson) => {
            if (p.key === needle) return 0;
            if (p.key.includes(needle) || needle.includes(p.key)) return 1;
            return 2;
          };
          return score(a) - score(b) || a.name.localeCompare(b.name);
        })
        .map((p) => ({ id: p.id, name: p.name, cls: p.cls ?? '', specs: p.specs ?? [] }));
      const classes = poll.closed || raid.seats?.closed ? [] : poll.classes;
      if (!claimable.length && !classes.length) {
        if (raid.seats?.closed) return say(`This raid is team-only for **${plain(raid.seats.name)}**. Claim your character in the Raider menu or ask an officer.`, open);
        return say('muster doesn’t know your Discord account yet. Use the Raider menu to join or claim your character.', open);
      }
      return ask(
        onboardAsk({
          poll: poll.id,
          owner,
          night,
          intent,
          url: raidLink,
          claimable,
          classes,
          emojis,
          prefix,
        }),
      );
    }
    const person = publicPerson(stored);
    const shut = this.shutOut(raid, night, person.id, person.name);
    if (shut) return { snapshot: true, reply: { ...this.panel(poll, owner, night, actor.id), content: shut.error, flags: EPHEMERAL } };
    const key = eventKey(owner, night);
    const before = this.kv.get<EventSignups>(`s:${key}`)?.people[person.id];
    const now = playing(person, before, poll.roles, leadSpec(raid.seats, person));

    // Questions first: how late, which spec, which character, or a short note.
    if (press === 'late') return ask(lateAsk(poll.id, owner, night, prefix));
    if (press === 'note') {
      if (!before) return say('Tap **in**, **late**, **maybe**, or **out** first, then add a note.');
      return { modal: noteModal(poll.id, owner, night, before.note, prefix) };
    }
    if (press === 'spec') {
      if (!specsFor(now.cls).length) return say('Pick your class under Characters first, then you can pick a role or spec here.', open);
      return ask(specAsk(poll.id, owner, night, now.cls, before?.specs, emojis, prefix));
    }
    if (press === 'alt') {
      if (!person.alts.length) return say('You haven’t added an alt yet. Add one under Characters, then pick it here.', open);
      return ask(altAsk(poll.id, owner, night, person.name, person.alts, before?.as, prefix));
    }

    // Playing as someone else, or another spec, keeps whether they're coming; it signs them in if they hadn't said.
    const status = before && before.status !== 'out' ? { status: before.status, late: before.late } : { status: 'in' as const };
    let change: SignupChange;
    if (press.startsWith('late')) change = { status: 'late', late: Number(press.slice(4)) };
    else if (press === 'usual') change = { ...status, specs: null };
    else if (press === 'main') change = { ...status, as: null };
    else if (press.startsWith('spec')) {
      const spec = specsFor(now.cls)[Number(press.slice(4))];
      if (!spec) return say('That spec isn’t one of your class’s. Try again.');
      change = { ...status, specs: [spec] };
    } else if (press.startsWith('alt')) change = { ...status, as: press.slice(3) };
    else change = { status: press as Signup['status'] };
    const valid = validateSignup(change);
    if (Result.isFailure(valid) || !valid.success) return say('That button didn’t work. Try again.');
    const checked = checkPlaying(person, valid.success, before);
    if (Result.isFailure(checked)) return say(checked.failure);
    // No await since the read above.
    const event = this.kv.get<EventSignups>(`s:${key}`) ?? { people: {}, moves: {} };
    const next = nextSignup(event.people[person.id], checked.success, this.now());
    event.people[person.id] = next;
    this.kv.put(`s:${key}`, event);
    this.answered(owner, night, person.id, next.status);
    this.bump();
    const warning = this.clashWarning(owner, night, person.id, before, next);
    // On a panel every change marks the night, so its public post is drawn again, and the panel itself is
    // rebuilt from what is stored now.
    if (mode === 'panel') {
      this.touch([key]);
      return { replace: this.onPanel(poll, owner, night, actor.id, warning) };
    }
    // A public card's answer is the card for everyone, so the warning is its own private reply and the alarm redraws the card.
    if (warning && press === 'in') {
      this.touch([key]);
      return say(warning);
    }
    if (['in', 'tentative', 'out'].includes(press)) {
      // An old card in a channel that now has a board: the board's count follows the answer too. A card already
      // turned into a pointer to the board stays one: pressing a stale button must not bring the buttons back.
      const link = this.bot();
      const boards = link && this.boardChannels(link);
      // A night routed elsewhere is on the main board too, so its count is redrawn there whatever the card's channel shows.
      if (link && boards && this.boardsOf(link, raid, boards).length) this.touch([key]);
      if (link && boards?.has(this.channelFor(link, raid))) {
        const record = this.kv.get<CardRecord>(`c:${key}`);
        const up = record?.onBoard ? this.kv.get<StoredBoard>(`b:${record.channel}`) : undefined;
        if (record && up && !up.lost) return { card: movedCard({ title: record.title ?? cardTitle({ poll, team: raid.seats, night: nightsOf(poll, raid, this.now(), 8).find((x) => x.night === night)! }), board: jumpUrl(link.guild, record.channel, up.message), url: raidLink }) };
      }
      const card = this.card(owner, night, undefined, emojis);
      return card ? { card } : say('That night isn’t coming up.');
    }
    // Pressed on their own row: the card itself is edited by the alarm.
    this.touch([key]);
    const as = playing(person, next, poll.roles, leadSpec(raid.seats, person));
    const who = `${as.alt ? as.name : 'your main'}, ${as.specs.join(' / ') || 'usual spec'}${as.cls ? ` ${as.cls}` : ''}`;
    const text = press.startsWith('late')
      ? `Got it: ${next.late} minutes late. See you there.`
      : `Got it: you’re ${next.status === 'tentative' ? 'a maybe' : next.status === 'late' ? `in, ${next.late} minutes late,` : 'in'} on ${who}.`;
    return { replace: { content: warning ? `${text}\n${warning}` : text, components: [], allowed_mentions: { parse: [] } } };
  }

  /** Saves or clears a short optional note submitted from the Discord modal for one night's sign-up. */
  async saveSignupNote(
    actor: { id: string; name: string },
    owner: string,
    night: string,
    noteText: string,
    mode: PressMode = 'card',
    guild?: string,
  ): Promise<PressReply> {
    const say = (content: string): PressReply => ({
      reply: { flags: EPHEMERAL, content, allowed_mentions: { parse: [] } },
    });
    const poll = this.poll();
    if (!poll) return say('This guild schedule is gone.');
    if (mode === 'panel' && !this.linkedTo(guild)) return say(NOT_HERE);
    const stored = this.people().find((p) => p.discord?.id === actor.id);
    if (!stored) return say('Tap a sign-up button first to link your Discord account.');
    const person = publicPerson(stored);
    let raid: RaidOf;
    if (mode === 'panel') {
      const found = this.nightOf(poll, owner, night);
      // A night that's off or gone keeps no note: the panel shows it as it is now.
      if (!found || found.n.off) return { replace: this.onPanel(poll, owner, night, actor.id) };
      raid = found.r;
    } else {
      const found = this.eventRaid(poll, owner, night);
      if ('ok' in found) return say(found.error);
      raid = found;
    }
    const shut = this.shutOut(raid, night, person.id, person.name);
    if (shut) return say(shut.error);
    const key = eventKey(owner, night);
    const before = this.kv.get<EventSignups>(`s:${key}`)?.people[person.id];
    if (!before) return say('Tap **in**, **late**, **maybe**, or **out** first, then add a note.');
    const status = { status: before.status, late: before.late };
    const valid = validateSignup({ ...status, note: noteText });
    if (Result.isFailure(valid) || !valid.success) return say('That note didn’t save. Try again.');
    const checked = checkPlaying(person, valid.success, before);
    if (Result.isFailure(checked)) return say(checked.failure);
    const event = this.kv.get<EventSignups>(`s:${key}`) ?? { people: {}, moves: {} };
    const next = nextSignup(event.people[person.id], checked.success, this.now());
    event.people[person.id] = next;
    this.kv.put(`s:${key}`, event);
    this.bump();
    this.touch([key]);
    if (mode === 'panel') return { replace: this.onPanel(poll, owner, night, actor.id) };
    const stateWord = next.status === 'tentative' ? 'maybe' : next.status === 'late' ? `${next.late}m late` : next.status;
    return say(next.note ? `Saved your note (${stateWord}): “${plain(next.note)}”.` : `Cleared your note (${stateWord}).`);
  }

  /** Completes a walk-up claim or class+spec sign-up directly inside Discord, then applies the original tap. */
  async onboard(actor: { id: string; name: string }, action: OnboardAction, value?: string, guild?: string): Promise<PressReply> {
    // Begun on a panel, it ends on that panel: its words come as a line above it.
    const panel = action.panel === true;
    const done = (content: string): PressReply => ({
      replace: { content, components: [], ...(panel ? { embeds: [] } : {}), allowed_mentions: { parse: [] } },
    });
    const poll = this.poll();
    if (!poll) return done('This raid’s poll is gone.');
    if (panel && !this.linkedTo(guild)) return done(NOT_HERE);
    const landed = (intro: string): PressReply => ({ replace: this.onPanel(poll, action.owner, action.night, actor.id, intro) });
    // On a panel a refusal is said above the panel, so the buttons are still there to try again.
    const fail = (why: string): PressReply => (panel ? landed(why) : done(why));

    const finish = (person: StoredPerson, intro: string): PressReply => {
      let raid: RaidOf;
      if (panel) {
        const found = this.nightOf(poll, action.owner, action.night);
        if (!found || found.n.off) {
          this.bump();
          this.touch();
          return landed(intro);
        }
        raid = found.r;
      } else {
        const found = this.eventRaid(poll, action.owner, action.night);
        if ('ok' in found) {
          this.bump();
          this.touch();
          return done(`${intro} (${found.error})`);
        }
        raid = found;
      }
      const shut = this.shutOut(raid, action.night, person.id, person.name);
      if (shut) {
        this.bump();
        this.touch();
        return panel ? landed(`${intro} ${shut.error}`) : done(`${intro} ${shut.error}`);
      }
      if (action.intent === 'late') {
        this.bump();
        this.touch();
        return { replace: panel ? { ...lateAsk(poll.id, action.owner, action.night, 'b'), embeds: [] } : lateAsk(poll.id, action.owner, action.night) };
      }
      if (action.intent === 'none') {
        // Linked, with nothing to record: the panel is as it was, now theirs.
        this.bump();
        this.touch();
        return landed(`${intro}. Tap **in**, **late**, **maybe** or **out** to answer.`);
      }
      const key = eventKey(action.owner, action.night);
      const event = this.kv.get<EventSignups>(`s:${key}`) ?? { people: {}, moves: {} };
      const before = event.people[person.id];
      const next = nextSignup(before, { status: action.intent }, this.now());
      event.people[person.id] = next;
      this.kv.put(`s:${key}`, event);
      this.answered(action.owner, action.night, person.id, next.status);
      this.bump();
      this.touch([key]);
      const word = action.intent === 'tentative' ? 'as a maybe' : action.intent === 'out' ? 'as out' : 'in';
      const warning = this.clashWarning(action.owner, action.night, person.id, before, next);
      const said = `${intro} and signed you ${word}. Next time these buttons are one tap.${warning ? `\n${warning}` : ''}`;
      return panel ? landed(said) : done(said);
    };

    const existing = this.people().find((p) => p.discord?.id === actor.id);
    if (existing) {
      return finish(existing, `You’re already linked as **${plain(existing.name)}**`);
    }

    if (action.kind === 'claim') {
      if (!value) return fail('Pick your name from the list to link.');
      const target = this.kv.get<StoredPerson>(`p:${value}`);
      if (!target) return fail('That person is no longer on the roster.');
      if (target.discord || target.pass) return fail(`${plain(target.name)} is already locked. Ask an officer to verify your character.`);
      target.discord = { id: actor.id, name: actor.name };
      target.tokens = [];
      target.updated = this.now();
      this.kv.put(`p:${target.id}`, target);
      return finish(target, `Linked as **${plain(target.name)}**`);
    }

    const createNew = (cls: string, specs: string[]): PressReply => {
      if (poll.closed) return fail('This hub is closed to new people. Claim your existing name instead, or ask an organizer.');
      const people = this.people();
      if (people.length >= LIMITS.people) return fail(`This hub is full (${LIMITS.people} people).`);
      const base = cleanLine(actor.name, LIMITS.name) || 'Raider';
      let chosen = base;
      let suffix = 2;
      const used = new Set(people.map((p) => p.key));
      while (used.has(nameKey(chosen))) {
        const tail = ` ${suffix++}`;
        chosen = `${base.slice(0, LIMITS.name - tail.length).trim()}${tail}`;
      }
      let id = randomId();
      while (this.kv.get(`p:${id}`)) id = randomId();
      const roles = rolesFor(cls, specs).filter((r) => poll.roles.includes(r));
      const now = this.now();
      const person: StoredPerson = {
        id,
        name: chosen,
        key: nameKey(chosen),
        roles,
        cls,
        specs,
        spec: '',
        note: '',
        alts: [],
        marks: {},
        tokens: [],
        discord: { id: actor.id, name: actor.name },
        created: now,
        updated: now,
      };
      this.kv.put(`p:${id}`, person);
      return finish(person, `Added **${plain(chosen)}** (${classLabel(cls, specs)})`);
    };

    if (action.kind === 'joinClass') {
      const cls = value ?? '';
      if (!poll.classes.includes(cls)) return fail('Pick a class from the list.');
      if (poll.closed) return fail('This hub is closed to new people. Claim your existing name instead, or ask an organizer.');
      const specs = specsFor(cls);
      if (specs.length > 0) {
        return { replace: joinSpecAsk({ poll: poll.id, owner: action.owner, night: action.night, intent: action.intent, cls, prefix: panel ? 'b' : 'm' }) };
      }
      return createNew(cls, []);
    }

    const specs = specsFor(action.cls);
    const spec = specs[action.specIndex];
    if (!poll.classes.includes(action.cls) || !spec) return fail('That spec isn’t valid. Try again.');
    return createNew(action.cls, [spec]);
  }

  /** Who's coming on a night, linked to Discord: seated, standby and late, for reminders and changes. */
  private comingUsers(owner: string, night: string): string[] {
    const event = this.kv.get<EventSignups>(`s:${eventKey(owner, night)}`);
    if (!event) return [];
    // Keep saved answers for a run that opens again, but only remind eligible players.
    const seats = this.raids().find(r => r.owner === owner)?.seats ?? null;
    return Object.entries(event.people)
      .filter(([id, s]) => maySignUp(seats, event, id) && (s.status === 'in' || s.status === 'late' || s.status === 'tentative'))
      .map(([id]) => this.discordIdOf(id))
      .filter((u): u is string => Boolean(u));
  }

  private note(problem: unknown): void {
    const message = problem instanceof Error ? problem.message : String(problem);
    console.error('bot:', message);
    this.kv.put('bot-error', { message, at: this.now() });
  }

  /**
   * The bot's one alarm. Posts each raid night's card once the guild's lead time arrives, pinging the raid's
   * role or people; edits cards that changed; marks nights called off or moved and tells those signed up;
   * reminds those coming and nudges those who haven't answered, if the guild turned those on; and sends
   * the notices waiting in the outbox. Then it sets itself for the next thing due.
   *
   * Alarms can fire more than once, so each send is recorded on its card before the next is tried, and a
   * card that exists is never posted again.
   */
  alarm(): Promise<void> {
    // Share the invocation's fetch budget across icons, cards and messages.
    const wire = new Wire(this.env, { n: 0, run: crypto.randomUUID().slice(0, 8) });
    return Effect.runPromise(raidAlarm({
      connected: () => !!(this.bot() && this.poll()),
      retire: () => this.retireOnly(),
      ready: () => botReady(this.env),
      heldUntil: () => (this.kv.get<number>('bot-auth-hold') ?? 0) - this.clockOffset,
      schedule: at => this.ctx.storage.setAlarm(at),
      holdToken: error => this.holdToken(error) - this.clockOffset,
      emojis: () => wire.emojis(true),
      publish: icons => this.publishRaid(wire, icons),
    }));
  }

  private async publishRaid(wire: Wire, emojis: EmojiMap): Promise<void> {
    // Kept for the private panels, which draw the icons without waiting on Discord for them.
    if (this.bot() && JSON.stringify(this.kv.get<EmojiMap>('bot-emojis') ?? null) !== JSON.stringify(emojis)) this.kv.put('bot-emojis', emojis);
    // The link, the generation and what the run takes off its lists are read together, with no await between.
    const link = this.bot();
    const poll = this.poll();
    if (!link || !poll) return;
    const gen = this.gen();
    const conn = this.conn();
    this.moveOldOutbox(link.channel);
    const boards = this.boardChannels(link);
    // A board that was switched off leaves pointer cards of nights that ended, which nothing would edit back: they come down.
    this.retireEndedPointers(boards, poll, this.now());
    // A board whose week isn't known (it was on before there were heads-ups) counts this week as announced.
    this.startWeeks(boards, poll);
    const now = this.now();
    const dirty = new Set(this.kv.get<string[]>('bot-dirty') ?? []);
    this.kv.delete('bot-dirty');
    const postNowAt = this.kv.get<number>('bot-post-now') ?? 0;
    const postNow = postNowAt > now;
    this.kv.delete('bot-post-now');
    // The messages waiting as the run begins, by when each was asked for. One sent while this run waits on Discord came
    // with a post-now this run never read, so it is the next run's: here it would go up without its nights.
    const wordsDue = new Map([...this.kv.list<WordsRecord>({ prefix: 'words:' })].map(([k, r]) => [k, r.at]));
    const postOwners = new Set(this.kv.get<string[]>('bot-post-owners') ?? []);
    this.kv.delete('bot-post-owners');
    const all = dirty.has('*');
    let next = Infinity;
    const due = (at: number) => {
      if (at > now) next = Math.min(next, at);
      return at <= now;
    };
    const seen = new Set<string>();
    const activeOwners = new Set<string>();
    const title = (r: RaidOf, night: RaidNight) => cardTitle({ poll, team: r.seats, night });
    // Each wait on Discord lets other changes in. `live` is whether the connection is still the one this
    // run began under: same channel and no connect, settings save or disconnect since. Anything this run
    // decides from its copy of the settings is checked with it first, and a run that finds it false stops.
    // `here` is weaker: a record of something already sent (a card posted, a reminder made, a message
    // delivered) is still written after a settings save, or the next run would send it again, but not
    // after a disconnect, a reconnect (even to the same channel: what the disconnect deleted stays deleted)
    // or a move to another channel. Every write and every further Discord call that follows an await asks one
    // of the two first.
    const here = () => this.bot()?.channel === link.channel && this.conn() === conn;
    const live = () => here() && this.gen() === gen;
    // Every write to Discord this run makes goes through `calls`, which counts it on the run's meter and asks
    // the guard named at the call once Discord has answered (see `Calls` in discord-api.ts).
    const calls = wire.under({ live, here });
    const put = (key: string, record: CardRecord) => {
      if (!here()) throw new Unlinked();
      this.kv.put(`c:${key}`, record);
    };
    // Stopped by a change to the connection: what this run took off the lists and didn't do goes back,
    // so the next alarm does it.
    const giveBack = async (at = this.now() + this.brief(500)) => {
      if (!this.bot()) {
        // Disconnected: nothing to give back, but what is on the list to take down (a board posted just as it
        // happened) still has to be done.
        if (this.kv.get<Retiring[]>('bot-retire')?.length) await this.schedule(at);
        return;
      }
      const dirtyNow = new Set(this.kv.get<string[]>('bot-dirty') ?? []);
      for (const k of [...dirty, ...failed, ...deferred]) dirtyNow.add(k);
      if (dirtyNow.size) this.kv.put('bot-dirty', [...dirtyNow]);
      if (postNow && !this.kv.get('bot-post-now')) this.kv.put('bot-post-now', postNowAt);
      if (postOwners.size) this.kv.put('bot-post-owners', [...new Set([...(this.kv.get<string[]>('bot-post-owners') ?? []), ...postOwners])]);
      await this.schedule(at);
    };
    // One card's trouble doesn't hold up the others: it's noted, and its edit is tried again later.
    const failed = new Set<string>();
    // New weekly events whose first night is still more than a week off: it goes up when it comes within one.
    const notYet = new Set<string>();
    // Cards whose edit didn't fit in this run's calls: they stay dirty, and the next run is soon.
    const deferred = new Set<string>();
    let short = false;
    /** Board work left for lack of calls, or a time the boards need the alarm. */
    let boardShort = false;
    let boardWake = Infinity;
    /** When the weekly heads-up is next due, so the alarm comes back for it. */
    let headsUpWake = Infinity;
    /**
     * Whether a piece of card work that can take `worst` calls fits what this run has left (CARD_CAP in all,
     * counting everything it has already called). The first that doesn't fit ends the cards for this run, so
     * the work keeps its order and a small piece can't keep passing a big one. What is left undone is neither
     * marked done nor forgotten: a night with nothing recorded is looked at again whole, and a card that was
     * due an edit goes back on the dirty list (`key`).
     */
    const afford = (worst: number, key?: string) => {
      if (!short && cardFits(calls.spent, worst)) return true;
      short = true;
      if (key) deferred.add(key);
      return false;
    };
    let problem: unknown = null;
    const attempt = async (key: string, record: CardRecord | undefined, work: () => Promise<void>) => {
      if (!live()) throw new Unlinked();
      try {
        await work();
      } catch (e) {
        if (e instanceof Unlinked) throw e;
        if (e instanceof DiscordError && e.status === 401) {
          failed.add(key);
          throw new BadToken(e.message);
        }
        problem = e;
        // Its post was deleted in Discord: leave that night be rather than trying it forever.
        if (record && e instanceof DiscordError && e.status === 404) put(key, { ...record, lost: true });
        else failed.add(key);
      }
    };

    try {
      // The boards go first, with their own share of the run's calls (BOARD_CALLS): a board is up before the
      // cards in its channel are turned into pointers to it, and neither side can use up the other's room.
      const stepped = await this.boardStep({ calls, link, poll, live, here, boards, force: postNow });
      boardShort = stepped.short;
      boardWake = stepped.wake;
      for (const r of this.raids()) {
        const { owner } = r;
        activeOwners.add(owner);
        const target = this.channelFor(link, r);
        const boarded = boards.has(target);
        let postedFirst = false;
        for (const n of nightsOf(poll, r, now, 4)) {
          const key = eventKey(owner, n.night);
          // Only organizer edits count. Sign-ups and roster churn never change this snapshot.
          const details = JSON.stringify([r.name, r.raid.minutes, r.event?.note, r.event?.size, r.event?.teams, r.event?.closed, r.event?.makeup]);
          seen.add(key);
          let record = this.kv.get<CardRecord>(`c:${key}`);
          if (record?.lost && !boarded) continue;
          if (record?.lost) {
            // Its card was deleted in Discord, and the channel's board covers the night now.
            const { lost: _lost, message: _message, onBoard: _onBoard, ...rest } = record;
            record = rest;
            put(key, record);
          }
          const isFirstActive = !n.off && !postedFirst;
          if (!n.off) postedFirst = true;
          await attempt(key, record, async () => {
            if (boarded && !record) {
              // A night in a channel with a board has no card, but it keeps its record: that is how a call-off,
              // a move, a reminder and a nudge are noticed and sent once. It starts when the board's window reaches it.
              if (n.off || !due(n.start - TRACK_DAYS * DAY)) return;
              record = { channel: target, start: n.start, title: title(r, n), details };
              put(key, record);
            }
            // A card taken down when its board went away, or a night never given one: it goes up when its lead
            // time comes, the way a first card does, but quietly. Everyone was told by the board already.
            const restoring = Boolean(record && !record.message && !boarded);
            // Weekly nights go up the guild's lead time ahead; one-off events (and newly created/post-now nights) as
            // soon as they show in Discord, a week ahead. None goes up sooner than that.
            const dated = r.kind === 'event' && r.mode === 'dates';
            const early = restoring ? dated && Boolean(record!.held) : dated || ((postNow || postOwners.has(owner)) && isFirstActive);
            const opens = n.start - (early ? DISCORD_AHEAD_MS : link.settings.lead * DAY);
            let justRestored = false;
            if (!record || (restoring && !n.off && due(opens))) {
              if (n.off || !due(opens)) {
                if (!n.off && isFirstActive && postOwners.has(owner)) notYet.add(owner);
                return;
              }
              const card = this.card(owner, n.night, undefined, emojis);
              if (!card || !afford(2)) return;
              // An event goes to its first team's channel and pings each of its teams the way that team is
              // set to be pinged; with no team it's the guild's, and so is the guild's ping.
              const targets: { owner: string; members: string[] }[] =
                r.kind !== 'event'
                  ? [{ owner, members: r.seats ? r.seats.members : this.people().map((p) => p.id) }]
                  : r.teams && r.teams.length > 0
                    ? r.teams.map((t) => ({ owner: t.id, members: teamMembers(t, this.teams()) }))
                    : [{ owner: POLL_RAID, members: this.people().map((p) => p.id) }];
              const channel = this.channelFor(link, r);
              const roles: string[] = [];
              const users: string[] = [];
              for (const t of targets) {
                const ping = pingOf(link.settings, t.owner);
                if (ping === 'none') continue;
                if (ping !== 'members') roles.push(ping);
                else users.push(...t.members.map((id) => this.discordIdOf(id)).filter((u): u is string => Boolean(u)));
              }
              const sent = await calls.post('here', channel, restoring ? { ...card, allowed_mentions: { parse: [] } } : { ...card, ...pingFor(roles, users) });
              // What the night kept (reminded, nudged) stays: a card brought back sends no second reminder or nudge.
              const { gone: _gone, shifted: _shifted, onBoard: _onBoard, held: _held, ...kept } = record ?? { channel };
              // A move back into range still owes a time-change notice. Keep the last announced
              // start until the normal change handler below has delivered it, even across a retry.
              const moved = restoring && record!.start !== n.start;
              record = { ...kept, channel, message: sent.id, start: moved ? record!.start : n.start, end: n.end, title: title(r, n), details, v: CARD_VERSION };
              put(key, record);
              due(n.end + 1);
              if (n.start > now) {
                due(n.start);
                if (due(n.start - 3_600_000) && now < n.start - 3_600_000 + START_GRACE) next = Math.min(next, now + this.brief(1500));
              }
              if (!moved) return;
              justRestored = true;
            }
            if (record.message && n.start - DISCORD_AHEAD_MS > now) {
              // Posted, and now more than a week off (moved, or posted before the week's limit): it comes down, and
              // goes up again, without a ping, when it is within a week. Changes to it are still told below.
              if (!afford(2, key)) return;
              try {
                await calls.remove('here', record.channel, record.message);
              } catch (e) {
                if (!(e instanceof DiscordError && e.status === 404)) throw e;
              }
              if (!here()) throw new Unlinked();
              delete record.message;
              delete record.onBoard;
              record.held = true;
              put(key, record);
              due(n.start - DISCORD_AHEAD_MS);
            }
            if (!record.message && record.channel !== target) {
              // No card to leave behind: the night's notices follow its channel as the settings route it.
              record.channel = target;
              put(key, record);
            }
            if (record.message && record.onBoard && !(boarded && record.channel === target)) {
              // The channel has no board any more (switched off, or the night is routed elsewhere): the card is
              // edited back to what it was, with no ping. Its answers were never touched.
              const card = this.card(owner, n.night, undefined, emojis);
              if (!card) return;
              if (!afford(2, key)) return;
              await calls.edit('here', record.channel, record.message, { ...card, content: '', allowed_mentions: { parse: [] } });
              delete record.onBoard;
              record.v = CARD_VERSION;
              put(key, record);
            }
            if (boarded && record.message && !record.onBoard && record.channel === target && n.end > now) {
              // Switch-over: this night's card becomes one line pointing at the board, once the board is up.
              const up = this.kv.get<StoredBoard>(`b:${target}`);
              if (up && !up.lost) {
                if (!afford(2, key)) return;
                const moved = movedCard({ title: record.title ?? title(r, n), board: jumpUrl(link.guild, target, up.message), url: this.raidUrl(owner, n.night) });
                // Marked before the edit: a disconnect while Discord is making it finds a card that may be a pointer
                // and takes it down, instead of leaving one that links to a board that is gone.
                record.onBoard = true;
                put(key, record);
                try {
                  await calls.edit('here', record.channel, record.message, moved);
                } catch (e) {
                  // The edit didn't happen (or we can't tell): it is a card until a try works.
                  if (here() && this.kv.get<CardRecord>(`c:${key}`)?.onBoard) {
                    delete record.onBoard;
                    put(key, record);
                  }
                  throw e;
                }
              }
            }
            // A card is edited when the night changes or someone answered; a night without one (its channel has a board) has
            // nothing to edit, but is still noticed when it is called off or moves.
            const hasCard = Boolean(record.message) && !record.onBoard;
            if (hasCard) due(n.end + 1);
            const changed = n.off !== (record.gone === 'off') || (record.gone && !n.off) || record.start !== n.start;
            if (changed || (hasCard && (record.v !== CARD_VERSION || record.end !== n.end || all || dirty.has(key)))) {
              const card = hasCard && !justRestored ? this.card(owner, n.night, undefined, emojis) : null;
              const tells = (n.off && record.gone !== 'off') || (!n.off && record.start !== n.start);
              // In a channel with a board the notice is a queued direct message, which takes no calls here.
              const cost = (card ? 2 : 0) + (tells && !boarded ? 2 : 0);
              if (!(boarded && cost === 0) && !afford(cost, key)) return;
              // The edit lets other changes in. What follows is about this night, not the settings, so a
              // settings save doesn't stop it; a disconnect does.
              if (card && record.message) {
                await calls.edit('here', record.channel, record.message, card);
                record.end = n.end;
                record.v = CARD_VERSION;
              }
              if (!here()) throw new Unlinked();
              const t = title(r, n);
              if (n.off && record.gone !== 'off') {
                const text = `**${t}** is called off.`;
                if (boarded) {
                  // The rows and the night's record of it below are written with no await between them.
                  this.tellComing('off', owner, n.night, text, n.end);
                } else {
                  this.notifySubscribers('updates', owner, n.night, text, n.end);
                  const msg = notice(text, this.comingUsers(owner, n.night));
                  if (msg) await calls.post('here', record.channel, msg);
                }
              } else if (!n.off && record.start !== n.start) {
                const s = Math.floor(n.start / 1000);
                const text = boarded ? `**${t}** now starts <t:${s}:F> (<t:${s}:R>).` : `**${t}** has moved: it now starts <t:${s}:F> (<t:${s}:R>).`;
                if (boarded) {
                  this.tellComing('time', owner, n.night, text, n.end);
                } else {
                  this.notifySubscribers('updates', owner, n.night, text, n.end);
                  const msg = notice(text, this.comingUsers(owner, n.night));
                  if (msg) await calls.post('here', record.channel, msg);
                }
              }
              if (!n.off && record.start !== n.start) record.shifted = true;
              // A board night's reminder is a message of its own, withdrawn with the old time: it is made again
              // for the new one, unless that is already so close the new-time notice says it.
              if (boarded && !n.off && record.start !== n.start && n.start - link.settings.remind * 60_000 > now) delete record.reminded;
              record.gone = n.off ? 'off' : undefined;
              record.start = n.start;
              if (!record.gone) delete record.gone;
              put(key, record);
            }
            if (!live()) throw new Unlinked();
            if (record.details !== details) {
              if (record.details && !n.off && !changed) {
                this.notifySubscribers('updates', owner, n.night,
                  `**${title(r, n)}** was updated. <t:${Math.floor(n.start / 1000)}:F> – <t:${Math.floor(n.end / 1000)}:t>. Check /raider for details.`, n.end);
              }
              record.details = details;
              put(key, record);
            }
            if (n.off) return;
            // Use the same alarm and durable queue as the board. A guild's one-hour DM already covers subscribers.
            if (n.start > now && record.hourSent !== n.start && due(n.start - 3_600_000)) {
              if (!(boarded && link.settings.remind === 60) && now < n.start - 3_600_000 + START_GRACE) {
                this.notifySubscribers('hour', owner, n.night, `**${title(r, n)}** starts <t:${Math.floor(n.start / 1000)}:R>.`, n.start);
              }
              record.hourSent = n.start;
              put(key, record);
            }
            if (record.startSent !== n.start && due(n.start)) {
              if (now < n.start + START_GRACE) this.notifySubscribers('start', owner, n.night, `**${title(r, n)}** is starting now.`, n.start + START_GRACE);
              record.startSent = n.start;
              put(key, record);
            }
            if (n.start <= now) return;
            if (link.settings.remind && !record.reminded && due(n.start - link.settings.remind * 60_000)) {
              const s = Math.floor(n.start / 1000);
              const text = `**${title(r, n)}** starts <t:${s}:R>.`;
              if (boarded) {
                // A direct message to each person coming (in or late, seated or standby, and maybe: the channel's
                // reminder named them too, and a maybe is the one who forgets). Their rows and the night's `reminded`
                // flag are written in one step with no await in it, so a crash can't lose them or send them twice;
                // each row ends when the night starts, so none can arrive after it has.
                if (!live()) throw new Unlinked();
                this.tellComing('remind', owner, n.night, text, n.start);
                record.reminded = true;
                put(key, record);
              } else {
                if (!afford(2)) return;
                const msg = notice(text, this.comingUsers(owner, n.night));
                if (msg) await calls.post('here', record.channel, msg);
                record.reminded = true;
                put(key, record);
              }
            }
            if (link.settings.nudge && !record.nudged && due(n.start - link.settings.nudge * 3_600_000)) {
              // The people to ask, their messages and the night's `nudged` flag are written in one step, with
              // no await in it: a crash can't lose them or send them twice.
              if (!live()) throw new Unlinked();
              // An edit above lets other changes in: a raid deleted meanwhile asks nobody whether they're coming.
              if (!this.nightOf(poll, owner, n.night)) return;
              const state = this.state()!;
              // Someone away on dated absence isn't asked.
              const absences = Object.fromEntries(this.people().flatMap((p) => (p.absences ? [[p.id, p.absences]] : [])));
              const list = rosterFor(state, r, n, absences);
              const s = Math.floor(n.start / 1000);
              for (const { id } of list.unanswered) {
                const user = this.discordIdOf(id);
                if (!user) continue;
                // A board night has no raid post: it points at the schedule message (or the channel before there is one).
                const up = boarded ? this.kv.get<StoredBoard>(`b:${target}`) : undefined;
                const where = up && !up.lost ? jumpUrl(link.guild, target, up.message) : `https://discord.com/channels/${link.guild}/${target}`;
                const text = boarded
                  ? `**${title(r, n)}** is <t:${s}:R>. Coming? Answer on the [schedule](${where}) or use /raider.`
                  : `**${title(r, n)}** is <t:${s}:R>. Coming? Tap a button on the raid post or use /raider.`;
                this.enqueue('nudge', key, user, text, n.start);
              }
              record.nudged = true;
              put(key, record);
            }
          });
        }
      }

      // Cards for nights no longer any raid's: unlocked, deleted, or moved to another night. Delete the old
      // Discord post cleanly so the channel doesn't collect stale tombstones; only notify if the raid was taken
      // down (a moved raid already posted its updated card above).
      const from = dateKey(addDays(today(poll.tz), -1));
      for (const [k, record] of this.kv.list<CardRecord>({ prefix: 'c:' })) {
        const key = k.slice(2);
        const night = key.slice(key.indexOf('/') + 1);
        if (seen.has(key) || record.lost) continue;
        // Leave historical posts alone. For a card tracked through its end, keep the final
        // roster but retire the buttons without a cancellation message or another ping.
        if (record.message && !record.onBoard && record.end !== undefined && record.end <= now) {
          const message = record.message;
          await attempt(key, record, async () => {
            if (!afford(2, key)) return;
            await calls.edit('here', record.channel, message, { components: [], allowed_mentions: { parse: [] } });
            if (!here()) throw new Unlinked();
            // Keep the message and notification history. If the organizer extends the
            // night, the missing end triggers a quiet edit of this same post.
            delete record.end;
            put(key, record);
          });
          continue;
        }
        if (record.gone || night < from || record.start <= now) continue;
        const owner = key.slice(0, key.indexOf('/'));
        await attempt(key, record, async () => {
          // In a channel with a board the people are told by direct message, which takes no calls here.
          const direct = boards.has(record.channel);
          if (!afford(direct ? (record.message ? 2 : 0) : 4)) return;
          try {
            // A night in a channel with a board has no card to take down.
            if (record.message) await calls.remove('here', record.channel, record.message);
          } catch (e) {
            if (!(e instanceof DiscordError && e.status === 404)) throw e;
          }
          if (!here()) throw new Unlinked();
          if (!activeOwners.has(owner)) {
            const t =
              record.title ??
              cardTitle({ poll, team: this.teams().find((x) => x.id === owner) ?? null, night: { night, start: record.start, end: record.start, off: true } });
            const text = direct ? `**${t}** was removed from the schedule.` : `**${t}** is no longer on: the raid was taken down. Use /raider for upcoming nights.`;
            if (direct) {
              // Its length is no longer known: the notice is good for a few hours after the night would have started.
              this.tellComing('off', owner, night, text, record.start + 6 * 3_600_000);
            } else {
              this.notifySubscribers('updates', owner, night, text, record.start + 6 * 3_600_000);
              const msg = notice(text, this.comingUsers(owner, night));
              if (msg) await calls.post('here', record.channel, msg);
            }
          }
          if (!here()) throw new Unlinked();
          this.kv.delete(k);
        });
      }

      // The weekly heads-up and the officers' asks: one post each, a card's share of the run's calls.
      const rest: BoardRun = { calls, link, poll, live, here, boards };
      try {
        headsUpWake = await this.headsUp(rest, afford);
        await this.asks(rest, afford);
        // After the nights: a message that says "sign up above" goes out only once this run has brought the cards and
        // boards up to date, and not at all when there was no room left to.
        if (!boardShort) await this.words(rest, afford, wordsDue);
      } catch (e) {
        if (e instanceof DiscordError && e.status === 401) throw new BadToken(e.message);
        if (e instanceof Unlinked || e instanceof BadToken) throw e;
        problem = e;
      }

      await this.sendNotices(link, calls, live, here);
    } catch (e) {
      if (e instanceof Unlinked) {
        await giveBack();
        return;
      }
      if (e instanceof BadToken) {
        // Stop at once: what this run took and didn't do goes back, and nothing more is called until the hold ends.
        await giveBack(here() ? this.holdToken(e) : undefined);
        return;
      }
      problem = e;
    }
    if (!live()) {
      await giveBack();
      return;
    }
    if (problem) this.note(problem);
    else this.kv.delete('bot-error');
    const undelivered = this.kv.get<{ at: number }>('bot-dm-error');
    if (undelivered && !noteFresh(undelivered.at, this.now())) this.kv.delete('bot-dm-error');
    next = nextRaidAlarm(now, problem, next, boardWake, headsUpWake);
    if (this.kv.get('bot-dirty') || short || boardShort) next = Math.min(next, this.now() + this.brief(1500));
    // A post-now pressed while this run waited on Discord, and any message that came with it, set a wake this run's own
    // is about to replace: come back for them.
    const pressed = Boolean(this.kv.get('bot-post-now')) || [...this.kv.list<WordsRecord>({ prefix: 'words:' })].some(([k, r]) => wordsDue.get(k) !== r.at);
    if (pressed) next = Math.min(next, this.now() + this.brief(1500));
    // An officer's message waiting out a failed try is come back for when its wait ends.
    for (const [, r] of this.kv.list<WordsRecord>({ prefix: 'words:' })) if (r.retryAt) next = Math.min(next, Math.max(r.retryAt, this.now() + this.brief(1500)));
    // Messages still waiting: soon if they can go now, else when the first is due or the rate limit ends.
    const waiting = [...this.kv.list<Notice>({ prefix: 'q:' })].map(([, row]) => row);
    next = Math.min(next, queueWake(waiting, this.now(), this.kv.get<number>('bot-dm-hold') ?? 0, this.brief(1_500)));
    // A post asked for ahead of its lead time that this run had no room for is asked for again.
    if (short && postNow) this.kv.put('bot-post-now', Math.max(postNowAt, this.kv.get<number>('bot-post-now') ?? 0));
    const owed = short ? postOwners : notYet;
    if (owed.size) this.kv.put('bot-post-owners', [...new Set([...(this.kv.get<string[]>('bot-post-owners') ?? []), ...owed])]);
    if (failed.size || deferred.size) this.kv.put('bot-dirty', [...new Set([...(this.kv.get<string[]>('bot-dirty') ?? []), ...failed, ...deferred])]);
    await this.schedule(next);
  }

  // ---- The schedule boards ----
  //
  // A channel in `settings.boards` has one living message instead of a card per night (see
  // docs/ux/discord-board.md). Its state is a record ('b:<channel>') of the message and the fingerprint of what
  // it shows; every alarm run builds each board afresh from the poll and compares, so a board needs no dirty
  // list: whatever woke the alarm, a board that is out of date gets one edit, and one that isn't gets none.

  /**
   * The channel a raid's nights are posted in: its team's override, or the poll's connected channel. An event
   * goes to its first team's channel; an event with no team is the guild's. Cards and boards both ask this.
   */
  private channelFor(link: Pick<BotLink, 'channel' | 'settings'>, r: RaidOf): string {
    const first = r.kind !== 'event' ? r.owner : r.teams && r.teams.length > 0 ? r.teams[0].id : POLL_RAID;
    return channelOf(link, first, r.teams?.[0]?.parent ? this.teams() : []);
  }

  /** The channels that show a board: those the setting lists that this poll still posts to. */
  private boardChannels(link: BotLink): Set<string> {
    return new Set((link.settings.boards ?? []).filter((ch) => postsTo(link, ch)));
  }

  /**
   * The boards a raid's nights are listed on: the board of the channel it is routed to, and the poll's connected channel's
   * (the full register of every night), each once. Only where a night is listed: its card, pings, heads-up, ask, reminders
   * and nudges stay with `channelFor`.
   */
  private boardsOf(link: Pick<BotLink, 'channel' | 'settings'>, r: RaidOf, boards: ReadonlySet<string>): string[] {
    const extra = link.settings.featured ? (r.teams ?? []).map(t => channelOf(link, t.id, t.parent ? this.teams() : [])) : [];
    return [...new Set([this.channelFor(link, r), link.channel, ...extra])].filter((ch) => boards.has(ch));
  }


  // ---- The weekly heads-up, the officers' asks and the far-off nights ----

  /** How far the heads-up's clock is moved: only in the end-to-end run, where the date can't be (BOT_TEST_CLOCK). */
  private digestShift(): number {
    return this.env.BOT_TEST_CLOCK === '1' ? (this.kv.get<number>('digest-shift') ?? 0) : 0;
  }

  /** The clock the weekly heads-up goes by: the real one. */
  private digestNow(): number {
    return this.now() + this.digestShift();
  }

  /**
   * A board with no week stored (it was switched on just now, or before there were heads-ups) has the week it is
   * in counted as announced, so a board switched on mid-week, or on a Monday after 09:00, says nothing until next week.
   */
  private startWeeks(boards: ReadonlySet<string>, poll: Poll): void {
    for (const channel of boards) if (this.kv.get(`bw:${channel}`) === undefined) this.kv.put(`bw:${channel}`, weekOf(poll.tz, this.digestNow()));
  }

  /**
   * Cards turned into pointers to a board that is gone, for nights that are over: nothing edits them back (an
   * upcoming night's card is), and each links to a board that no longer exists, so they are taken down. In the
   * same step as the board's own record goes, with no await.
   */
  private retireEndedPointers(boards: ReadonlySet<string>, poll: Poll, now: number): void {
    const upcoming = new Set(this.raids().flatMap((r) => nightsOf(poll, r, now, 4).map((n) => eventKey(r.owner, n.night))));
    for (const [k, c] of this.kv.list<CardRecord>({ prefix: 'c:' })) {
      if (!c.onBoard || !c.message || boards.has(c.channel) || upcoming.has(k.slice(2))) continue;
      this.retire(c.channel, c.message);
      const { message: _message, onBoard: _onBoard, ...rest } = c;
      this.kv.put(k, rest);
    }
  }

  /** The roles a raid's new posts ping (its teams' own settings; an event for no team is the guild's): none when each is `members` or `none`. */
  private pingRoles(link: BotLink, r: RaidOf): string[] {
    const owners = r.kind !== 'event' ? [r.owner] : r.teams && r.teams.length > 0 ? r.teams.map((t) => t.id) : [POLL_RAID];
    const roles: string[] = [];
    for (const o of owners) {
      const ping = pingOf(link.settings, o);
      if (ping !== 'members' && ping !== 'none' && !roles.includes(ping)) roles.push(ping);
    }
    return roles;
  }

  /** The link to a channel's board: its message, or the channel before there is one. */
  private boardLink(link: BotLink, channel: string): string {
    const up = this.kv.get<StoredBoard>(`b:${channel}`);
    return up && !up.lost ? jumpUrl(link.guild, channel, up.message) : `https://discord.com/channels/${link.guild}/${channel}`;
  }

  /**
   * The weekly heads-up: for each board channel, on or after Monday 09:00 in the guild's zone and once a week, one
   * post with the roles of the raids that have a night this week and a count of the nights, linking the board. `members`
   * and `none` name no role, so they post nothing. The week is stored once the post is made; the post's nonce is the
   * week's, so a run cut off after Discord took it and sent again gets the same message back. The post is taken down
   * 24 hours after Discord took it. Returns when the alarm should come back for either (a take-down, or the next
   * Monday 09:00 of any board).
   */
  private async headsUp(run: BoardRun, afford: (worst: number) => boolean): Promise<number> {
    const { calls, link, poll, boards } = run;
    const now = this.digestNow();
    let wake = Infinity;
    if (boards.size === 0) return wake;
    // Only the nights routed to the channel: the main board's register doesn't make a second ping or a bigger count.
    const entriesOf = this.boardEntries(link, poll, boards, this.now(), false);
    const raids = this.raids();
    for (const channel of boards) {
      wake = Math.min(wake, nextDigest(poll.tz, now) - this.digestShift());
      const entries = entriesOf.get(channel) ?? [];
      // The roles of the raids with a night this week, which is the nights the post counts.
      const end = weekEnd(poll.tz, now);
      const owners = new Set(entries.filter((e) => e.state !== 'off' && e.end > now && e.start < end).map((e) => e.owner));
      const roles = [...new Set(raids.filter((r) => owners.has(r.owner)).flatMap((r) => this.pingRoles(link, r)))];
      const digest = weeklyDigest({ channel, roles, entries, tz: poll.tz, now, lastWeek: this.kv.get<string>(`bw:${channel}`), boardUrl: this.boardLink(link, channel) });
      if (!digest) continue;
      if (!afford(2)) return wake;
      // One bot posts for every poll and channel, and Discord answers a repeated nonce from the same bot with the
      // first message: the channel is in it, or a second board's heads-up would never be posted.
      // Listed for tomorrow even if the connection changed while Discord took it: the post is up either way.
      const expire = ({ id }: { id: string }) => {
        const at = this.now() + DAY;
        this.retire(channel, id, at);
        wake = Math.min(wake, at);
      };
      const nonce = `wk${channel.slice(-12)}${digest.week.replaceAll('-', '')}`;
      const posted = await calls.post('here', channel, digest.message, { nonce, stale: expire });
      expire(posted);
      // Discord has it: the week is stored with no await before it.
      this.kv.put(`bw:${channel}`, digest.week);
    }
    return wake;
  }

  /**
   * The officers' asks for people, which a press on a panel left ('ask:<night>'): one post in the night's channel, from
   * the night as it is now. An ask for a night that is over, called off, full, or no longer in a board channel is dropped
   * (it is not posted, and the six hours stand). A post that keeps failing is given up on, and the officer may ask again.
   */
  private async asks(run: BoardRun, afford: (worst: number) => boolean): Promise<void> {
    const { calls, link, poll, here, boards } = run;
    const now = this.now();
    // The list is read whole: what follows lists the people, and only one listing can be open at a time.
    for (const [k, ask] of [...this.kv.list<AskRecord>({ prefix: 'ask:' })]) {
      if (ask.posted) {
        if (now - ask.at >= ASK_GAP_MS) this.kv.delete(k);
        continue;
      }
      const key = k.slice(4);
      const owner = key.slice(0, key.indexOf('/'));
      const night = key.slice(key.indexOf('/') + 1);
      const found = this.nightOf(poll, owner, night);
      const entry = found && this.entryOfNight(poll, found.r, found.n);
      const roles = found && entry ? this.askRoles(link, found.r, found.n, entry, now) : null;
      const needs = entry && stillNeeds(entry);
      const channel = found && this.channelFor(link, found.r);
      const message = found && roles && needs && channel && boards.has(channel) ? askMessage({ roles, title: cardTitle({ poll, team: found.r.seats, night: found.n }), needs, boardUrl: this.boardLink(link, channel) }) : null;
      if (!message || !channel) {
        // Nothing to ask for any more: the officer isn't held to six hours for an ask that was never posted.
        this.kv.delete(k);
        continue;
      }
      if (!afford(2)) return;
      try {
        await calls.post('here', channel, message, { nonce: `ask${channel.slice(-8)}${ask.at}` });
      } catch (e) {
        // A lost connection is not a failed try.
        if (e instanceof Unlinked) throw e;
        if (e instanceof DiscordError && e.status === 401) throw e;
        if (!here()) throw new Unlinked();
        const tries = (ask.tries ?? 0) + 1;
        if (tries >= MAX_SEND_TRIES) this.kv.delete(k);
        else this.kv.put(k, { ...ask, tries });
        throw e;
      }
      this.kv.put(k, { ...ask, posted: true });
    }
  }

  /**
   * The officers' announcements and messages ('words:<channel>:<at>:<n>'): one post each, in its channel, oldest first, by the
   * run's own meter, after the cards and boards. Only those waiting when the run began (`due`, by when each was asked
   * for) go: a later one, even for the same channel, is the next run's, which its own wake brings. A message whose channel
   * the poll no longer posts to is dropped unsent. It is built when it is sent, from the poll as it is then: a night
   * called off, moved or over is left out, and with nothing left to say it is dropped. A post that keeps failing is given up
   * on after five tries, and the organizer is told in a note that stays a day ('bot-words-error'); until then it holds back
   * the ones after it in its channel, and no other channel's: the run goes on to those and fails at its end, so the
   * alarm comes back for the one that didn't go.
   */
  private async words(run: BoardRun, afford: (worst: number) => boolean, due: ReadonlyMap<string, number>): Promise<void> {
    const { calls, link, live, here } = run;
    const waiting = [...this.kv.list<WordsRecord>({ prefix: 'words:' })].sort(([, a], [, b]) => a.at - b.at || (a.n ?? 0) - (b.n ?? 0));
    // Channels whose post failed this run, and the first failure, thrown once the other channels have had their turn.
    const blocked = new Set<string>();
    let failed: unknown;
    for (const [k, record] of waiting) {
      if (due.get(k) !== record.at) continue;
      // The channels are this run's copy of the settings: after a save, the next run decides.
      if (!live()) throw new Unlinked();
      const channel = k.split(':')[1];
      if (!stillAllowed(link, record, channel)) {
        this.kv.delete(k);
        continue;
      }
      if (blocked.has(channel)) continue;
      // Waiting out a failed try: it holds its channel's later ones back, and the alarm comes for it then.
      if ((record.retryAt ?? 0) > this.now()) {
        blocked.add(channel);
        continue;
      }
      // Built and handed over with no await between: the nights are as they are when it is sent.
      const message = this.announcement(record);
      if (!message) {
        this.kv.delete(k);
        continue;
      }
      if (!afford(2)) break;
      // A record from before the queue has no counter, and keeps the nonce it had.
      const nonce = record.n === undefined ? `wd${channel.slice(-8)}${record.at}` : `wd${channel.slice(-8)}${record.at.toString(36)}${record.n.toString(36)}`;
      try {
        await calls.post('here', channel, message, { nonce });
      } catch (e) {
        // A lost connection is not a failed try.
        if (e instanceof Unlinked) throw e;
        if (e instanceof DiscordError && e.status === 401) throw e;
        if (!here()) throw new Unlinked();
        // Gone since (the destination was removed): nothing to count the try against.
        const current = this.kv.get<WordsRecord>(k);
        if (!current) {
          blocked.add(channel);
          continue;
        }
        // Replace even an expired retry deadline. A rate limit costs no delivery attempt.
        if (e instanceof DiscordError && e.status === 429) {
          this.kv.put(k, { ...current, retryAt: this.now() + Math.max(1_500, e.retryAfter ?? 30_000) });
          throw e;
        }
        const tries = (current.tries ?? 0) + 1;
        if (tries < MAX_SEND_TRIES) {
          // As the alarm's own retry: soon while Discord still remembers the nonce of a post it may have taken, else later.
          const wait = e instanceof DiscordError && e.status >= 500 ? 30_000 : 5 * 60_000;
          this.kv.put(k, { ...current, tries, retryAt: this.now() + wait });
        } else {
          this.kv.delete(k);
          const where = channel === link.channel ? `#${link.channelName}` : `the channel with id ${channel}`;
          this.kv.put('bot-words-error', { message: `The message for ${where} wasn’t posted: ${e instanceof Error ? e.message : String(e)}`, at: this.now() });
        }
        blocked.add(channel);
        // The alarm's retry follows the failure it is given: one that may have reached Discord comes first.
        if (failed === undefined || (e instanceof DiscordError && e.status >= 500)) failed = e;
        continue;
      }
      // Discord has it: it is done. No await since the post.
      this.kv.delete(k);
    }
    if (failed !== undefined) throw failed;
  }

  /** What a queued announcement says now: its nights as they stand, or null when neither they nor words are left. */
  private announcement(record: WordsRecord): DiscordMessage | null {
    const poll = this.poll();
    if (!poll) return null;
    const now = this.now();
    const nights: AnnouncedNight[] = [];
    for (const ref of record.nights ?? []) {
      const found = this.nightOf(poll, ref.owner, ref.night);
      if (!found || !inDiscordWindow(found.n, now)) continue;
      nights.push({ poll: poll.id, owner: ref.owner, night: ref.night, name: found.r.name, start: found.n.start, end: found.n.end, off: found.n.off });
    }
    // A night's lineup goes, with its pings, once the night is off, gone or no longer within a week.
    const of = record.rosterNight && this.nightOf(poll, record.rosterNight.owner, record.rosterNight.night)?.n;
    const stale = Boolean(record.rosterNight) && !(of && !of.off && inDiscordWindow(of, now));
    const users = stale ? [] : record.recipients?.filter(r => this.discordIdOf(r.person) === r.user).map(r => r.user);
    return announceMessage({ roster: stale ? undefined : record.roster, users, words: record.words, ping: record.ping, nights, tz: poll.tz, realm: poll.realm, url: this.url(), now });
  }

  /** One night's counts, as the board shows it (the same roster the card and the page use). */
  private entryOfNight(poll: Poll, r: RaidOf, n: RaidNight): BoardEntry {
    return entryFrom({
      poll,
      owner: r.owner,
      name: r.name,
      people: this.people().map(publicPerson),
      team: r.seats,
      raid: r.raid,
      night: n,
      event: this.kv.get<EventSignups>(`s:${eventKey(r.owner, n.night)}`),
    });
  }

  /**
   * The roles an officer's ask would mention, or null when it can't be made: the night is in a channel with a board, still
   * to come and not called off, short of seated people, and its raid pings a role (`members` and `none` have none to ask).
   */
  private askRoles(link: BotLink, r: RaidOf, n: RaidNight, entry: BoardEntry, now: number): string[] | null {
    if (!this.boardChannels(link).has(this.channelFor(link, r)) || n.off || n.start <= now || !inDiscordWindow(n, now) || !stillNeeds(entry)) return null;
    const roles = this.pingRoles(link, r);
    return roles.length ? roles : null;
  }

  /**
   * An officer pressed "ask for people" on a night's panel. Whether they are an officer is read from the poll now. The
   * ask is one record, written in the same step as the check of the last one, so two presses can't both go out; the
   * alarm posts it. The answer is the panel, with a line above it.
   */
  private ask(poll: Poll, found: { r: RaidOf; n: RaidNight }, owner: string, night: string, actor: { id: string }): DiscordMessage {
    const say = (words: string) => this.onPanel(poll, owner, night, actor.id, words);
    const link = this.bot();
    const person = this.people().find((p) => p.discord?.id === actor.id);
    if (!link || !person || !this.organizes(person.id)) return say('Only officers can ask the channel.');
    const now = this.now();
    const entry = this.entryOfNight(poll, found.r, found.n);
    if (!stillNeeds(entry)) return say('This night has everyone it needs.');
    if (!inDiscordWindow(found.n, now)) return say('You can ask the channel from seven days before this night starts.');
    if (!this.askRoles(link, found.r, found.n, entry, now)) return say('No Discord role is set to ping for this raid.');
    const key = eventKey(owner, night);
    const last = this.kv.get<AskRecord>(`ask:${key}`);
    if (last && now - last.at < ASK_GAP_MS) return say(`You can ask again <t:${Math.floor((last.at + ASK_GAP_MS) / 1000)}:R>.`);
    this.kv.put(`ask:${key}`, { at: now } satisfies AskRecord);
    this.wake(now + this.brief(500));
    return say('Asking the channel.');
  }

  /** Puts a message on the list to take down. Kept apart from the connection, so a disconnect can't lose it. */
  private retire(channel: string, message: string | undefined, notBefore?: number): void {
    if (!message) return;
    const rows = this.kv.get<Retiring[]>('bot-retire') ?? [];
    if (rows.some((r) => r.channel === channel && r.message === message)) return;
    this.kv.put('bot-retire', [...rows, { channel, message, notBefore }]);
  }

  /** Puts a post that may have reached Discord on the list to take down, by its nonce. */
  private retireNonce(channel: string, hold: BoardHold | undefined): void {
    if (!hold?.nonce) return;
    const rows = this.kv.get<Retiring[]>('bot-retire') ?? [];
    if (rows.some((r) => r.channel === channel && r.nonce === hold.nonce)) return;
    this.kv.put('bot-retire', [...rows, { channel, nonce: hold.nonce, at: hold.nonceAt ?? 0 }]);
  }

  /**
   * Board records, and what holds them, for channels that no longer have a board (switched off, an override
   * removed or changed, a team deleted): the message goes on the list to take down in the same step as its
   * record goes. The alarm looks at what is stored, not only at what is configured, so none is left behind.
   */
  private reconcileBoards(boards: ReadonlySet<string>): void {
    for (const [k, b] of this.kv.list<StoredBoard>({ prefix: 'b:' })) {
      if (boards.has(k.slice(2))) continue;
      this.retire(b.channel, b.message);
      this.kv.delete(k);
    }
    // A post that may have reached Discord without its answer is still found by its nonce, so it goes on the list too.
    for (const [k, h] of this.kv.list<BoardHold>({ prefix: 'bh:' })) {
      if (boards.has(k.slice(3))) continue;
      this.retireNonce(k.slice(3).split(':')[0], h);
      this.kv.delete(k);
    }
    for (const [k] of this.kv.list({ prefix: 'bw:' })) if (!boards.has(k.slice(3))) this.kv.delete(k);
  }

  /** Disconnecting, or moving to another channel: every board and every card turned into a pointer to one comes down. */
  private retireAllBoards(): void {
    for (const [k, b] of this.kv.list<StoredBoard>({ prefix: 'b:' })) {
      this.retire(b.channel, b.message);
      this.kv.delete(k);
    }
    for (const [k, h] of this.kv.list<BoardHold>({ prefix: 'bh:' })) {
      this.retireNonce(k.slice(3).split(':')[0], h);
      this.kv.delete(k);
    }
    for (const [k] of this.kv.list({ prefix: 'bw:' })) this.kv.delete(k);
    for (const [, c] of this.kv.list<CardRecord>({ prefix: 'c:' })) if (c.onBoard) this.retire(c.channel, c.message);
    this.kv.delete('bot-board-hold');
  }

  /**
   * The nights each board channel lists, as the board shows them (counts only): every raid routed to it and, on the poll's
   * connected channel, every raid of the poll (`register`). The weekly heads-up counts only the nights routed to the channel.
   */
  private boardEntries(link: BotLink, poll: Poll, channels: ReadonlySet<string>, now: number, register = true): Map<string, BoardEntry[]> {
    const out = new Map<string, BoardEntry[]>([...channels].map((ch) => [ch, []]));
    const state = this.state();
    if (!state) return out;
    for (const r of this.raids()) {
      const lists = (register ? this.boardsOf(link, r, channels) : [this.channelFor(link, r)]).map((ch) => out.get(ch)).filter((list): list is BoardEntry[] => Boolean(list));
      if (!lists.length) continue;
      for (const n of nightsOf(poll, r, now, 4)) {
        const key = eventKey(r.owner, n.night);
        const record = this.kv.get<CardRecord>(`c:${key}`);
        const entry = entryFrom({
          poll: state.poll,
          owner: r.owner,
          name: r.name,
          people: state.people,
          team: r.seats,
          // Whose night it is: an event's seats carry the event's own name, so its teams are named instead.
          only: r.seats?.closed ? ((r.teams?.length ? r.teams : r.team ? [r.team] : []).map((t) => t.name).join(' & ') || r.seats.name) : undefined,
          raid: r.raid,
          night: n,
          event: state.signups[key],
          moved: Boolean(record && !n.off && (record.shifted || record.start !== n.start)),
        });
        for (const list of lists) list.push(entry);
      }
    }
    return out;
  }

  /**
   * The main channel rotates one post per team and keeps one per guild-wide event night. A team channel keeps a
   * post per dated night.
   */
  private featuredPosts(link: BotLink, poll: Poll, boards: ReadonlySet<string>, entries: Map<string, BoardEntry[]>, now: number) {
    const posts = new Map<string, { channel: string; message: DiscordMessage }>();
    if (!link.settings.featured || !boards.has(link.channel)) return posts;
    const state = this.state();
    if (!state) return posts;
    const raids = new Map(this.raids().map(r => [r.owner, r]));
    const all = [...(entries.get(link.channel) ?? [])];
    const seen = new Set<string>();
    const emojis = discord.cachedEmojis(this.env) ?? this.kv.get<EmojiMap>('bot-emojis') ?? undefined;
    const byChannel = new Map<string, DiscordMessage[]>();
    const add = (channel: string, message: DiscordMessage) => {
      const list = byChannel.get(channel) ?? [];
      list.push(message);
      byChannel.set(channel, list);
    };
    for (const entry of all.sort((a, b) => a.start - b.start)) {
      const r = raids.get(entry.owner);
      // The poll's own raid has no card here; an event for no team is the guild's.
      if (!r || (!r.teams?.length && r.kind !== 'event')) continue;
      // A joint raid belongs on every participating team's schedule, once per destination.
      const teams = r.teams ?? [];
      const destinations = new Set(teams.map(t => channelOf(link, t.id, state.teams)));
      destinations.delete(link.channel);
      if (entry.state === 'off' || !inDiscordWindow(entry, now)) continue;
      const next = teams.filter(t => !seen.has(t.id));
      const input = {
        entry, poll, people: state.people, team: r.seats, raid: r.raid,
        event: state.signups[eventKey(entry.owner, entry.night)], emojis, url: this.raidUrl(entry.owner, entry.night),
      };
      // With no team, the card is titled by the event's name alone.
      if (next.length || !teams.length) {
        for (const t of next) seen.add(t.id);
        add(link.channel, featuredNight(input, next.map(t => t.name).join(' & '), now, teams, state.teams));
      }
      for (const channel of destinations) {
        if (boards.has(channel)) add(channel, featuredNight(input, teamNamesOf(r, ' & '), now, teams, state.teams));
      }
    }
    // Discord opens at the bottom. Keep the oldest physical slots (including legacy
    // next/night keys) and edit each whole card, including its night-specific buttons.
    // Holds and idempotency nonces stay with their original slot across retries.
    const records = [...this.kv.list<StoredBoard>({ prefix: 'b:' })];
    const holds = [...this.kv.list<BoardHold>({ prefix: 'bh:' })];
    for (const [channel, messages] of byChannel) {
      const existing = records.filter(([k, r]) => k.startsWith(`b:${channel}:`) && !r.lost)
        .sort(([, a], [, b]) => a.message.length - b.message.length || a.message.localeCompare(b.message));
      const slots = new Set(existing.map(([k]) => k.slice(2)));
      for (const [k] of holds) if (k.startsWith(`bh:${channel}:`)) slots.add(k.slice(3));
      for (let n = 0; slots.size < messages.length; n++) slots.add(`${channel}:position:${n}`);
      const keys = [...slots];
      messages.reverse().forEach((message, i) => posts.set(keys[i], { channel, message }));
    }
    return posts;
  }

  private boardMessage(link: BotLink, poll: Poll, channel: string, entries: BoardEntry[], now: number): DiscordMessage {
    const teams = this.teams();
    const assigned = link.settings.featured && channel !== link.channel
      ? teams.filter(t => link.settings.channels?.[t.id] === channel) : [];
    return board({
      directory: assigned.length ? {
        team: assigned.length === 1 ? assigned[0].name : undefined,
        text: regulars(assigned, teams, this.people().map(publicPerson), discord.cachedEmojis(this.env) ?? this.kv.get<EmojiMap>('bot-emojis')),
      } : undefined,
      shortcuts: link.settings.featured,
      channel,
      tz: poll.tz,
      realm: poll.realm,
      title: boardTitle({ channel, main: link.channel, overrides: link.settings.channels, teams, pollTitle: poll.title }),
      url: this.url(),
      entries,
      now,
    });
  }

  private failureOf(e: unknown): { status?: number; code?: number } {
    return e instanceof DiscordError ? { status: e.status, code: e.code } : {};
  }

  /**
   * A board call failed in a way that waits (not a 401, a 429 or "the message is gone", which the caller deals
   * with): the channel is left alone until a backoff passes, and what's wrong is kept for the organizer.
   * A refused permission or a missing channel keeps the record, so when access returns the old message is
   * edited and no second board is posted. Returns when to try again.
   */
  private boardFailed(run: BoardRun, slot: string, e: unknown, hold: BoardHold | undefined): number {
    if (!run.here()) throw new Unlinked();
    const outcome = boardOutcome(this.failureOf(e));
    const tries = (hold?.tries ?? 0) + 1;
    const until = this.now() + boardBackoff(tries, this.speed());
    const channel = slot.split(':')[0];
    const name = channel === run.link.channel ? `#${run.link.channelName}` : `the channel with id ${channel}`;
    const why = e instanceof Error ? e.message : String(e);
    const problem =
      outcome === 'later'
        ? undefined
        : outcome === 'access'
          ? `Discord won’t let the bot update the schedule in ${name} (${why}). It needs View Channel, Send Messages, Embed Links and Read Message History there. The schedule stays as it is until then.`
          : `The schedule in ${name} couldn’t be updated (${why}). muster tries again soon.`;
    // A post that Discord may have taken without the answer getting back keeps its nonce, so a second try can't double it.
    const ambiguous = !(e instanceof DiscordError) || e.status >= 500;
    this.kv.put(`bh:${slot}`, { ...(ambiguous && hold?.nonce ? { nonce: hold.nonce, nonceAt: hold.nonceAt } : {}), tries, until, ...(problem ? { problem } : {}) } satisfies BoardHold);
    return until;
  }

  /** Discord answered 429: the boards stop, here and in the next runs, until it says to go on. */
  private holdBoards(e: unknown): number {
    const until = this.now() + holdFor(e instanceof DiscordError ? e.retryAfter : undefined);
    this.kv.put('bot-board-hold', until);
    return until;
  }

  /**
   * Takes down what's on the list: boards that went away and any message a cut-off run left. Best effort: a
   * message that's already gone, or that the bot may not touch, is forgotten; trouble on Discord's side is
   * tried again a few times, each time after a wait that grows (a row isn't looked at again before its
   * `notBefore`, whatever wakes the alarm). A post that may have reached Discord without its answer is found by
   * posting again with its nonce, and deleted; once Discord has stopped remembering the nonce that can't be
   * done, and the organizer is told it may be left there.
   */
  private async takeDown(calls: Calls, start: number): Promise<{ short: boolean; wake: number }> {
    let wake = Infinity;
    const same = (a: Retiring, b: Retiring) => a.channel === b.channel && a.message === b.message && a.nonce === b.nonce;
    for (const row of this.kv.get<Retiring[]>('bot-retire') ?? []) {
      const now = this.now();
      if ((row.notBefore ?? 0) > now) {
        wake = Math.min(wake, row.notBefore!);
        continue;
      }
      const settle = (done: boolean) => {
        const left = (this.kv.get<Retiring[]>('bot-retire') ?? []).flatMap((r) =>
          same(r, row) ? (done ? [] : [{ ...r, tries: (r.tries ?? 0) + 1, notBefore: this.now() + boardBackoff((row.tries ?? 0) + 1, this.speed()) }]) : [r],
        );
        if (left.length) this.kv.put('bot-retire', left);
        else this.kv.delete('bot-retire');
        if (!done) wake = Math.min(wake, this.now() + boardBackoff((row.tries ?? 0) + 1, this.speed()));
      };
      if (row.nonce && !nonceFresh(row.at ?? 0, now, this.speed())) {
        // Too late to ask Discord for it: it may be there, and only the organizer can find it.
        settle(true);
        this.noteOrphan(row.channel);
        continue;
      }
      if (!boardFits(calls.spent, start, row.nonce ? BOARD_NONCE_WORST : BOARD_REMOVE_WORST)) return { short: true, wake };
      let done = true;
      try {
        let message = row.message;
        // Posting again with the nonce gives the first post's message if Discord made it, and makes (and so lets us delete) one if not.
        // Done whatever happens to the connection: this is the list of what the bot left behind.
        if (row.nonce) message = (await calls.post('regardless', row.channel, { content: '·', allowed_mentions: { parse: [] } }, { nonce: row.nonce })).id;
        await calls.remove('regardless', row.channel, message!);
      } catch (e) {
        const outcome = boardOutcome(this.failureOf(e));
        if (outcome === 'halt') throw new BadToken(e instanceof Error ? e.message : String(e));
        if (outcome === 'wait') return { short: false, wake: this.holdBoards(e) };
        if (outcome === 'retry' && (row.tries ?? 0) + 1 < MAX_SEND_TRIES) done = false;
        // A post that can't be reached again (no access) may still be there.
        else if (row.nonce && outcome !== 'gone') this.noteOrphan(row.channel);
      }
      settle(done);
    }
    return { short: false, wake };
  }

  /** A board that may have been left in a channel, which only the organizer can look for. */
  private noteOrphan(channel: string): void {
    const link = this.bot();
    const name = link && channel === link.channel ? `#${link.channelName}` : 'the channel with id ' + channel;
    this.kv.put('bot-orphan', { message: `A schedule message may be left in ${name}. If you see one, delete it by hand.`, at: this.now() });
  }

  /** What is left to take down when no bot is connected any more (after a disconnect). */
  private async retireOnly(): Promise<void> {
    if (!botReady(this.env) || !this.kv.get<Retiring[]>('bot-retire')?.length) return;
    // No connection is left to check, and taking down is done regardless: a guard that is asked says no.
    const calls = new Wire(this.env, { n: 0, run: crypto.randomUUID().slice(0, 8) }).under({ live: () => false, here: () => false });
    let wake = Infinity;
    try {
      const done = await this.takeDown(calls, 0);
      wake = done.short ? this.now() + this.brief(1_500) : done.wake;
    } catch (e) {
      if (!(e instanceof BadToken)) throw e;
      wake = this.now() + AUTH_HOLD_MS / this.speed();
    }
    if (this.kv.get<Retiring[]>('bot-retire')?.length) await this.schedule(Math.min(wake, this.now() + 5 * 60_000));
  }

  /** Pins a board once, if Discord allows. A refusal is remembered, and the bot doesn't ask again for this board. */
  private async pinBoard(run: BoardRun, channel: string, start: number): Promise<void> {
    const rec = this.kv.get<StoredBoard>(`b:${channel}`);
    if (!rec || rec.lost || rec.pin || !boardFits(run.calls.spent, start, BOARD_PIN_WORST)) return;
    let result: 'pinned' | 'refused' | 'failed' = 'pinned';
    try {
      await run.calls.pin('here', channel, rec.message);
    } catch (e) {
      if (e instanceof Unlinked) throw e;
      const failure = this.failureOf(e);
      if (failure.status === 401) throw new BadToken(e instanceof Error ? e.message : String(e));
      result = pinRefused(failure) ? 'refused' : 'failed';
    }
    if (!run.here()) throw new Unlinked();
    const cur = this.kv.get<StoredBoard>(`b:${channel}`);
    if (!cur || cur.message !== rec.message) return;
    if (result !== 'failed') this.kv.put(`b:${channel}`, { ...cur, pin: result });
    else {
      const pinTries = (cur.pinTries ?? 0) + 1;
      this.kv.put(`b:${channel}`, { ...cur, pinTries, ...(pinTries >= PIN_TRIES ? { pin: 'refused' as const } : {}) });
    }
  }

  /**
   * Brings every board channel's message up to date, within the board share of this run's calls: takes down
   * what is on the list, posts a board where there is none, edits one whose fingerprint changed (once the gap
   * since its last edit has passed, so presses in between become one edit), and pins a new board once. Says
   * whether work was left for lack of calls, and when the alarm should come back for the boards.
   */
  private async boardStep(run: BoardRun): Promise<{ short: boolean; wake: number }> {
    const { calls, link, poll, live, here, boards } = run;
    const start = calls.spent;
    let short = false;
    let wake = Infinity;
    const at = (t: number) => {
      wake = Math.min(wake, t);
    };
    const held = this.kv.get<number>('bot-board-hold') ?? 0;
    if (held > this.now()) return { short, wake: held };
    const snapshot = this.now();
    const entriesOf = this.boardEntries(link, poll, boards, snapshot);
    const featured = this.featuredPosts(link, poll, boards, entriesOf, snapshot);
    const slots = new Set([...boards, ...featured.keys()]);
    this.reconcileBoards(slots);
    const down = await this.takeDown(calls, start);
    short = down.short;
    at(down.wake);
    const heldNow = this.kv.get<number>('bot-board-hold') ?? 0;
    if (heldNow > this.now()) return { short, wake: Math.min(wake, heldNow) };
    for (const slot of slots) {
      const post = featured.get(slot);
      const channel = post?.channel ?? slot;
      if (!live()) throw new Unlinked();
      const now = this.now();
      const entries = entriesOf.get(channel) ?? [];
      // The next time it changes by itself: a night ends and drops off, or the guild's day turns over.
      if (!post) at(nextRefresh(entries, poll.tz, snapshot, link.settings.featured) + 1_000);
      const hold = this.kv.get<BoardHold>(`bh:${slot}`);
      if (hold?.until && hold.until > now) {
        at(hold.until);
        continue;
      }
      let record = this.kv.get<StoredBoard>(`b:${slot}`);
      const message = post?.message ?? this.boardMessage(link, poll, channel, entries, now);
      let action = boardSync(record, message);
      if (action === 'skip') {
        if (hold && !hold.nonce) this.kv.delete(`bh:${slot}`);
        if (!post) await this.pinBoard(run, channel, start);
        continue;
      }
      if (action === 'edit' && record) {
        const when = run.force ? now : nextBoardEdit(record.at, now, this.brief(BOARD_EDIT_GAP_MS));
        if (when > now) {
          at(when);
          continue;
        }
        if (!boardFits(calls.spent, start, BOARD_EDIT_WORST)) {
          short = true;
          break;
        }
        try {
          // Clear the previous roster text when an organizer turns off public names.
          await calls.edit('here', channel, record.message, { content: '', ...message });
        } catch (e) {
          if (e instanceof Unlinked) throw e;
          const outcome = boardOutcome(this.failureOf(e));
          if (outcome === 'halt') throw new BadToken(e instanceof Error ? e.message : String(e));
          if (outcome === 'wait') return { short, wake: this.holdBoards(e) };
          if (outcome !== 'gone') {
            at(this.boardFailed(run, slot, e, hold));
            continue;
          }
          // Only "unknown message" means the board was deleted: it is posted again, once.
          if (!here()) throw new Unlinked();
          record = { ...record, lost: true };
          this.kv.put(`b:${slot}`, record);
          action = 'post';
        }
        if (action === 'edit') {
          this.kv.put(`b:${slot}`, { ...record, fingerprint: fingerprint(message), at: this.now() } satisfies StoredBoard);
          this.kv.delete(`bh:${slot}`);
        }
      }
      if (action === 'post') {
        // The edit's wait let other changes in: the settings are looked at again before a board is posted.
        if (!live()) throw new Unlinked();
        if (!boardFits(calls.spent, start, BOARD_POST_WORST)) {
          short = true;
          break;
        }
        // The nonce is stored before the call, so a run cut off between Discord taking the post and this
        // record can send the same post again and get the first message back, not a second board.
        const reused = Boolean(hold?.nonce);
        const nonce = hold?.nonce ?? crypto.randomUUID().replaceAll('-', '').slice(0, 20);
        const nonceAt = hold?.nonceAt ?? this.now();
        if (!reused) this.kv.put(`bh:${slot}`, { ...(hold ?? {}), nonce, nonceAt } satisfies BoardHold);
        let sent: { id: string };
        try {
          // Discord has it. After a disconnect the message is taken down, not recorded; after a settings save
          // it is recorded below, with no await before it.
          sent = await calls.post('here', channel, message, { nonce, stale: (posted) => this.retire(channel, posted.id) });
        } catch (e) {
          if (e instanceof Unlinked) throw e;
          const outcome = boardOutcome(this.failureOf(e));
          if (outcome === 'halt') throw new BadToken(e instanceof Error ? e.message : String(e));
          if (outcome === 'wait') {
            if (here()) this.kv.put(`bh:${slot}`, { ...(hold ?? {}) } satisfies BoardHold);
            return { short, wake: this.holdBoards(e) };
          }
          at(this.boardFailed(run, slot, e, { ...(hold ?? {}), nonce, nonceAt }));
          continue;
        }
        // A reused nonce may have returned a first, older message: its fingerprint is not trusted, so the next run edits it.
        this.kv.put(
          `b:${slot}`,
          { channel, message: sent.id, fingerprint: reused ? '' : fingerprint(message), at: this.now(), ...(record?.pin === 'refused' ? { pin: 'refused' as const } : {}) } satisfies StoredBoard,
        );
        this.kv.delete(`bh:${slot}`);
        // A recovered or delayed post can land after a nearer night. Recheck actual order.
        if (post) at(this.now() + this.brief(BOARD_EDIT_GAP_MS));
      }
      if (!post) await this.pinBoard(run, channel, start);
    }
    return { short, wake };
  }

  /**
   * Discord refused the bot's token (401). Every call would fail the same way, and each counts toward
   * Discord's limit on invalid requests (10,000 in ten minutes, then a temporary ban), so all calls wait for
   * AUTH_HOLD_MS. The organizer sees the problem at once, and it stays until a run gets through. Returns when
   * the alarm should come back.
   */
  private holdToken(e: unknown): number {
    const until = this.now() + AUTH_HOLD_MS / this.speed();
    this.kv.put('bot-auth-hold', until);
    this.note(
      new Error(
        `Discord turned the bot away (${e instanceof DiscordError ? e.status : 401}): its token looks wrong or revoked. Nothing is sent until it is put right; muster tries again in a few minutes.`,
      ),
    );
    return until;
  }

  /** Notices the old code left in 'bot-outbox' become queue rows, in the same step that clears it. */
  private moveOldOutbox(channel: string): void {
    const old = this.kv.get('bot-outbox');
    if (old === undefined) return;
    for (const [key, row] of fromOutbox(old, channel, this.now())) this.kv.put(key, row);
    this.kv.delete('bot-outbox');
  }

  /**
   * Sends queued private messages, oldest first, within what the run's calls have left (see src/core/outbox.ts).
   * Each row is deleted as its send succeeds, with no await between Discord's answer and the delete; a row
   * is only ever judged from a fresh read, never from the list taken before the sends. What a failure means
   * for a row is `classify`'s call: a person who doesn't take messages is skipped for good, a 429 holds the
   * whole queue until Discord says, a 401 stops the run (BadToken) with every row kept, trouble on Discord's
   * side is tried again with backoff and then given up, and any other refusal drops the row. A drop or a
   * give-up is noted for the organizer at that moment.
   */
  private async sendNotices(link: BotLink, calls: Calls, live: () => boolean, here: () => boolean): Promise<void> {
    const channels = this.dmChannels();
    const start = calls.spent;
    let failures = 0;
    // One eligibility read per night, refreshed if the hub changes during a send.
    const coming = new Map<string, Set<string>>();
    let version = this.kv.get<number>('version');
    const rows = inOrder([...this.kv.list<Notice>({ prefix: 'q:' })].map(([key, row]) => ({ key, row })));
    for (const { key, row } of rows) {
      // The list was read before earlier sends waited on Discord: nothing is judged or deleted from it
      // without first checking the connection and that this is still the row it was.
      if (!live()) throw new Unlinked();
      // A player can answer out or regain their seat while a move notice waits, even while
      // Discord opens their DM channel. Check the actual lineup again if the hub changed.
      let checkedVersion: number | undefined;
      const same = () => {
        const cur = this.kv.get<Notice>(key);
        if (!cur || cur.at !== row.at || cur.text !== row.text) return false;
        if (row.night && (row.kind === 'seat' || row.kind === 'bench')) {
          const current = this.kv.get<number>('version') ?? 0;
          if (current !== checkedVersion && !this.moveHolds(row.night, row.user, row.kind)) {
            this.kv.delete(key);
            return false;
          }
          checkedVersion = current;
        }
        return true;
      };
      if (!same()) continue;
      const now = this.now();
      if (row.night && (row.kind === 'remind' || row.kind === 'hour' || row.kind === 'start')) {
        const current = this.kv.get<number>('version');
        if (current !== version) {
          version = current;
          coming.clear();
        }
        if (!coming.has(row.night)) {
          const [owner, night] = row.night.split('/');
          coming.set(row.night, new Set(this.comingUsers(owner, night)));
        }
        if (!coming.get(row.night)!.has(row.user)) {
          this.kv.delete(key);
          continue;
        }
      }
      if (stale(row, link.channel, now)) {
        this.kv.delete(key);
        continue;
      }
      if (row.notBefore > now) continue;
      if ((this.kv.get<number>('bot-dm-hold') ?? 0) > now || failures >= 3) break;
      if (dmRoom(calls.spent, calls.spent - start) < dmWorstCost(Boolean(channels.get(row.user)))) break;
      try {
        // Checked again between opening the channel and posting: the person may have unlinked, or the row been taken back.
        await calls.dm('here', row.user, { content: row.text, allowed_mentions: { parse: [] } }, channels, same);
        // Discord has it: the very next statements, no await before them.
        if (same()) this.kv.delete(key);
        if (this.kv.get<{ user: string }>('bot-dm-error')?.user === row.user) this.kv.delete('bot-dm-error');
        failures = 0;
      } catch (e) {
        if (e instanceof Unlinked) throw e;
        if (e instanceof Abandoned) {
          if (!here()) throw new Unlinked();
          continue;
        }
        const outcome = classify({ status: e instanceof DiscordError ? e.status : undefined, code: e instanceof DiscordError ? e.code : undefined });
        if (outcome === 'halt') throw new BadToken(e instanceof Error ? e.message : String(e));
        if (outcome === 'wait') {
          if (here()) this.kv.put('bot-dm-hold', this.now() + holdFor(e instanceof DiscordError ? e.retryAfter : undefined));
          break;
        }
        if (!here()) throw new Unlinked();
        if (!same()) continue;
        const why = e instanceof Error ? e.message : String(e);
        if (outcome === 'drop') {
          this.kv.delete(key);
        } else if (outcome === 'drop-and-note') {
          this.kv.delete(key);
          this.noteUndelivered(row.user, `couldn’t be sent: ${why}`);
        } else {
          failures++;
          const tries = row.tries + 1;
          if (tries >= MAX_SEND_TRIES) {
            this.kv.delete(key);
            this.noteUndelivered(row.user, `was given up on after ${tries} tries: ${why}`);
          } else {
            this.kv.put(key, { ...row, tries, notBefore: this.now() + backoff(tries, this.speed()) } satisfies Notice);
          }
        }
      }
    }
  }

  /**
   * A message to someone wasn't delivered and won't be. The organizer sees it from now, written in the same
   * step as the drop, and it stays until a later message to that person goes through, Discord is connected
   * again or disconnected, or a day has passed. It isn't tied to the alarm's own problem note, which the
   * next run that happens not to fail clears.
   */
  private noteUndelivered(user: string, what: string): void {
    const name = this.people().find((p) => p.discord?.id === user)?.name ?? 'someone';
    const message = `A private message to ${name} ${what}`;
    console.error('bot:', message);
    this.kv.put('bot-dm-error', { message, at: this.now(), user });
  }

  /** Whether what a queued seat or bench notice says is still so. A maybe or out has no seat to check. */
  private moveHolds(key: string, user: string, kind: 'seat' | 'bench'): boolean {
    const poll = this.poll();
    const [owner] = key.split('/');
    const r = this.raids().find((x) => x.owner === owner);
    const stored = this.people();
    const people = stored.map(publicPerson);
    const person = stored.find((p) => p.discord?.id === user);
    const event = this.kv.get<EventSignups>(`s:${key}`);
    if (!poll || !r || !person || !event?.people[person.id]) return false;
    const lineup = roster(people, event, r.raid, r.seats, poll, null);
    return kind === 'seat' ? lineup.seating.seated.some((x) => x.id === person.id) : lineup.standby.includes(person.id);
  }

  /** An organizer's seat or bench, told privately to whoever it moved. */
  private tellMoved(personId: string, owner: string, night: string, move: 'seat' | 'bench' | null): void {
    const user = this.discordIdOf(personId);
    const poll = this.poll();
    if (!user || !poll || !this.bot()) return;
    // Undone before it went out: nothing is told, and what was queued is taken back.
    if (!move) {
      this.kv.delete(noticeKey('seat', eventKey(owner, night), user));
      return;
    }
    const r = this.raids().find((x) => x.owner === owner);
    const n = r && nightsOf(poll, r, this.now(), 8).find((x) => x.night === night);
    if (!r || !n) return;
    const t = cardTitle({ poll, team: r.seats, night: n });
    const text = move === 'seat' ? `You’re seated for **${t}**.` : `You’re on standby for **${t}**. You’ll hear if a seat opens up.`;
    const key = eventKey(owner, night);
    this.enqueue(move, key, user, text, n.end);
    this.wake(this.now() + this.brief(1500));
  }

  async destroy(admin: string | undefined): Promise<Outcome<object>> {
    if (!(await this.makerOk(admin))) return fail(403, 'Only whoever made this hub can delete it.');
    await this.ctx.storage.deleteAll();
    return { ok: true };
  }

  /**
   * For crafting's raid prep: the hub's name and how many people it has, and, for one night of one raid, how many
   * of those are in or late. Read-only; `coming` is null when no night was asked about.
   */
  async headcount(owner: string | null, night: string | null): Promise<{ title: string; people: number; coming: number | null } | null> {
    const poll = this.poll();
    if (!poll) return null;
    const people = this.people();
    let coming: number | null = null;
    if (owner && night) {
      const ids = new Set(people.map((p) => p.id));
      const answers = this.kv.get<EventSignups>(`s:${eventKey(owner, night)}`)?.people ?? {};
      coming = Object.entries(answers).filter(([id, s]) => ids.has(id) && (s.status === 'in' || s.status === 'late')).length;
    }
    return { title: poll.title, people: people.length, coming };
  }

  /** Whether the hub exists, and a short summary of it: sign-in asks before it starts. */
  async summary(): Promise<{ poll: Poll; count: number; people: number; raid: Raid | null; teams: Team[]; events: OneOff[] } | null> {
    const poll = this.poll();
    if (!poll) return null;
    const people = this.people();
    return {
      poll,
      count: people.filter((p) => Object.keys(p.marks).length > 0).length,
      people: people.length,
      raid: this.kv.get<Raid>('raid') ?? null,
      teams: this.teams(),
      events: currentEvents(this.events()),
    };
  }
}
