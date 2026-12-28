import { EPHEMERAL, plain, type DiscordMessage } from './card';
import { classLabel } from './classes';
import type { Raid } from './raid';
import { type EventSignups, type Seats, type Signup, leadSpec, maySignUp, playing, roster } from './signup';
import type { Person, PollSettings } from './types';

// "Manage signups": an organizer's private views for one night, reached from the night's private panel.
// Ids are 'ms:<poll>:<owner>:<night>:<op>[:<page>[:<version>[:<person>]]]'. The version is the hub's when the
// view was drawn: the Worker changes nothing for a press whose version is no longer current.

export type ManageOp = 'open' | 'list' | 'pick' | 'view' | 'bench' | 'seat' | 'swap' | 'remove' | 'drop';

export interface ManageAt {
  poll: string;
  owner: string;
  night: string;
}

export interface ManagePress extends ManageAt {
  op: ManageOp;
  page: number;
  /** -1 when the id carries none. */
  version: number;
  person: string;
}

export function manageId(at: ManageAt, op: ManageOp, page?: number, version?: number, person?: string): string {
  return ['ms', at.poll, at.owner, at.night, op, page, version, person].filter((x) => x !== undefined).join(':');
}

export function parseManageId(id: string): ManagePress | null {
  const m = id.match(
    /^ms:([a-z0-9]{8}):([a-z0-9]{4,8}):(\d{4}-\d{2}-\d{2}):(open|list|pick|view|bench|seat|swap|remove|drop)(?::(\d{1,3}))?(?::(\d{1,12}))?(?::([a-z0-9]{1,12}))?$/,
  );
  if (!m) return null;
  return { poll: m[1], owner: m[2], night: m[3], op: m[4] as ManageOp, page: Number(m[5] ?? 0), version: Number(m[6] ?? -1), person: m[7] ?? '' };
}

export interface ManageInput extends ManageAt {
  settings: Pick<PollSettings, 'size' | 'makeup' | 'slot' | 'roles' | 'mode'>;
  /** The raid's or event's name, and when this night starts. */
  name: string;
  start: number;
  people: Person[];
  team: Seats | null;
  raid: Pick<Raid, 'start' | 'minutes'>;
  event: EventSignups;
}

export type ManagedStatus = 'seated' | 'standby' | 'maybe' | 'out' | 'blocked';

export interface Managed {
  id: string;
  /** "Faye", or "Alty (Faye)" on an alt. */
  name: string;
  status: ManagedStatus;
  /** Standing, role and class in words, for the picker and the player's view. */
  detail: string;
}

const seatingOf = (input: ManageInput, event: EventSignups) => roster(input.people, event, input.raid, input.team, input.settings, null);

const ORDER: ManagedStatus[] = ['seated', 'standby', 'maybe', 'out', 'blocked'];

/** Everyone with a sign-up for the night, seated first, then standby, maybe and out. */
export function managedPlayers(input: ManageInput): Managed[] {
  const r = seatingOf(input, input.event);
  const byId = new Map(input.people.map((p) => [p.id, p]));
  const statusOf = (id: string, s: Signup): ManagedStatus =>
    !maySignUp(input.team, input.event, id) ? 'blocked'
    : s.status === 'out' ? 'out'
    : s.status === 'tentative' ? 'maybe'
    : r.seating.seated.some((x) => x.id === id) ? 'seated' : 'standby';
  return Object.entries(input.event.people)
    .flatMap(([id, s]) => {
      const p = byId.get(id);
      if (!p) return [];
      const now = playing(p, s, input.settings.roles, leadSpec(input.team, p));
      const status = statusOf(id, s);
      const role = r.seating.seated.find((x) => x.id === id)?.role || now.roles[0];
      const word = {
        seated: 'Seated',
        standby: input.event.moves[id] === 'bench' ? 'Standby (benched)' : 'Standby',
        maybe: 'Maybe',
        out: 'Out',
        blocked: 'Not allowed on this team-only night',
      }[status];
      const detail = [word, s.status === 'late' ? `${s.late}m late` : '', status === 'out' ? '' : role, now.cls ? classLabel(now.cls, now.specs) : '']
        .filter(Boolean)
        .join(' · ');
      const name = now.alt ? `${plain(now.name)} (${plain(p.name)})` : plain(p.name);
      return [{ id, name, status, detail, at: s.at }];
    })
    .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.at - b.at)
    .map(({ at: _at, ...player }) => player);
}

/** What a move, or with null a removal, would do to the seats, worked out before anything is saved. */
export function seatEffect(input: ManageInput, id: string, move: 'seat' | 'bench' | null): { seated: boolean; displaced: string[]; promoted: string[] } {
  const event: EventSignups = { ...input.event, people: { ...input.event.people }, moves: { ...input.event.moves } };
  if (move) event.moves[id] = move;
  else {
    delete event.people[id];
    delete event.moves[id];
  }
  const before = seatingOf(input, input.event).seating.seated.map((x) => x.id);
  const after = seatingOf(input, event).seating.seated.map((x) => x.id);
  return {
    seated: after.includes(id),
    displaced: before.filter((x) => x !== id && !after.includes(x)),
    promoted: after.filter((x) => x !== id && !before.includes(x)),
  };
}

const PAGE = 25;
const button = (label: string, custom_id: string, style = 2) => ({ type: 2, style, label, custom_id });
const row = (...components: object[]) => ({ type: 1, components });
const view = (content: string, components: object[]): DiscordMessage => ({
  flags: EPHEMERAL,
  content,
  embeds: [],
  components,
  allowed_mentions: { parse: [] },
});
const toNight = (at: ManageAt) => button('Back to night', `b:${at.poll}:${at.owner}:${at.night}:refresh`);
const nightLine = (input: ManageInput) => `${plain(input.name)} · <t:${Math.floor(input.start / 1000)}:F>`;
const above = (notice: string) => (notice ? `${notice}\n\n` : '');

/** The end of the road: not an organizer (any more), another server, or a night that's gone. */
export function manageStop(content: string): DiscordMessage {
  return view(content, [row(button('Raider menu', 'raider'))]);
}

export function manageList(input: ManageInput, page: number, version: number, notice = ''): DiscordMessage {
  const players = managedPlayers(input);
  const pages = Math.max(1, Math.ceil(players.length / PAGE));
  const i = Math.max(0, Math.min(pages - 1, page));
  const shown = players.slice(i * PAGE, (i + 1) * PAGE);
  const count = players.length
    ? `${players.length} signed up${pages > 1 ? ` · page ${i + 1} of ${pages}` : ''}. Pick a player.`
    : 'No one has signed up for this night yet.';
  return view(`${above(notice)}**Manage signups**\n${nightLine(input)}\n${count}`, [
    ...(shown.length
      ? [
          row({
            type: 3,
            custom_id: manageId(input, 'pick', i, version),
            placeholder: 'Pick a player…',
            options: shown.map((p) => ({ label: p.name.slice(0, 100), value: p.id, description: p.detail.slice(0, 100) })),
          }),
        ]
      : []),
    row(
      ...(i ? [button('Previous', manageId(input, 'list', i - 1))] : []),
      ...(i + 1 < pages ? [button('Next', manageId(input, 'list', i + 1))] : []),
      toNight(input),
    ),
  ]);
}

export function managePlayer(input: ManageInput, player: Managed, page: number, version: number, notice = ''): DiscordMessage {
  const act = (label: string, op: ManageOp, style: number) => button(label, manageId(input, op, page, version, player.id), style);
  return view(`${above(notice)}**${player.name}**\n${player.detail}\n${nightLine(input)}`, [
    row(
      ...(player.status === 'seated' ? [act('Bench', 'bench', 1)] : []),
      ...(player.status === 'standby' ? [act('Seat', 'seat', 3)] : []),
      act('Remove signup', 'remove', 4),
    ),
    row(button('Back to list', manageId(input, 'list', page)), toNight(input)),
  ]);
}

export function confirmRemove(input: ManageInput, player: Managed, page: number, version: number): DiscordMessage {
  return view(
    `**Remove ${player.name}’s signup?**\n${nightLine(input)}\nThis takes them off this night’s list only. They stay in the guild and on their teams, and can sign up again.`,
    [
      row(
        button('Confirm removal', manageId(input, 'drop', page, version, player.id), 4),
        button('Cancel', manageId(input, 'view', page, version, player.id)),
      ),
    ],
  );
}

export function confirmSwap(input: ManageInput, player: Managed, displaced: string, page: number, version: number): DiscordMessage {
  return view(`**Seat ${player.name} and move ${displaced} to standby?**\n${nightLine(input)}\nThere isn’t a seat for both.`, [
    row(
      button('Confirm swap', manageId(input, 'swap', page, version, player.id), 1),
      button('Cancel', manageId(input, 'view', page, version, player.id)),
    ),
  ]);
}
