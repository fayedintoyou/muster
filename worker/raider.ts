import { formatMinute } from '../src/core/format';
import { bestWindows } from '../src/core/best';
import { buildGrid } from '../src/core/grid';
import { slotKey, slotMinutes } from '../src/core/slots';
import { EPHEMERAL, viewOnMuster, plain, type DiscordMessage } from '../src/core/card';
import { classLabel } from '../src/core/classes';
import { eventKey, leadSpec, maySignUp, playing, roster } from '../src/core/signup';
import { awayOn, type Absence } from '../src/core/absence';
import { matchesFilter, teamSummary } from '../src/core/teamview';
import { nightsOf, type RaidOf } from '../src/core/event';
import type { Person, PollState } from '../src/core/types';
import { ALT_LIMIT, LIMITS, nameKey } from '../src/core/validate';
import { orderedTeams, teamMembers, type Team } from '../src/core/team';
import type { PressReply, SaveInput, JoinInput } from './poll-object';

interface Listed {
  id: string;
  name: string;
  alts?: { name: string }[];
  discord?: { id: string };
}

/**
 * `/who`'s answer: the teams of one person, found by a character's name (main or alt) or by their Discord account.
 * A whole name wins over the start of one; a name that fits more than one person is never guessed at.
 */
export function whoTeams(people: Listed[], teams: Team[], query: { name: string } | { member: string; self: boolean }): string {
  let person: Listed | undefined;
  let alt: string | undefined;
  if ('member' in query) {
    person = people.find((p) => p.discord?.id === query.member);
    if (!person)
      return query.self
        ? 'You’re not on this hub yet. Use /raider to join or claim your character.'
        : 'That member isn’t linked to a character here. Try /who with a character’s name.';
  } else {
    const typed = query.name.trim().slice(0, LIMITS.name);
    const key = nameKey(typed);
    const characters = people.flatMap((p) => [
      { person: p, name: p.name, alt: false },
      ...(p.alts ?? []).map((a) => ({ person: p, name: a.name, alt: true })),
    ]);
    let found = characters.filter((c) => nameKey(c.name) === key);
    if (!found.length && key) found = characters.filter((c) => nameKey(c.name).startsWith(key));
    if (!found.length) return `No character here matches “${plain(typed)}”.`;
    if (new Set(found.map((c) => c.person.id)).size > 1) {
      const shown = found.slice(0, 10).map((c) => `- ${plain(c.name)}${c.alt ? ` (alt of ${plain(c.person.name)})` : ''}`);
      if (found.length > shown.length) shown.push(`…and ${found.length - shown.length} more.`);
      return `More than one character matches “${plain(typed)}”:\n${shown.join('\n')}\nType more of the name, or pick the person with **member**.`;
    }
    // Their main if it matched, since the characters list each main before its alts.
    person = found[0].person;
    if (found[0].alt) alt = found[0].name;
  }
  const who = alt ? `**${plain(alt)}** (alt of ${plain(person.name)})` : `**${plain(person.name)}**`;
  const mine = orderedTeams(teams).filter(({ team }) => teamMembers(team, teams).includes(person.id));
  if (!mine.length) return `${who} isn’t on any teams.`;
  return `${who} is on:\n${mine.map(({ team, depth }) => `${'  '.repeat(depth)}- ${plain(team.name)}`).join('\n')}`;
}

type Action = PressReply | { save: SaveInput; next: string } | { join: JoinInput } | { night: string; owner: string };
type Fields = Record<string, string>;
const button = (label: string, action: string, style = 2) => ({
  type: 2,
  label: label.slice(0, 80),
  style,
  custom_id: 'r:' + action,
});
const row = (...components: object[]) => ({ type: 1, components });
const menu = (id: string, placeholder: string, options: { label: string; value: string }[]) =>
  row({ type: 3, custom_id: 'r:' + id, placeholder, options });
const home = button('Raider menu', 'home');
const stamp = (ms: number) => `<t:${Math.floor(ms / 1000)}:f>`;
const dayName = (day: string) =>
  ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][Number(day.match(/^w(\d)$/)?.[1])] ?? day;
const clock = (minute: number) => (minute % 1440 === 0 ? 'midnight' : formatMinute(minute, true));
const timeLabel = (minute: number) => clock(minute) + (minute >= 1440 ? ' next day' : '');
const spanLabel = (from: number, to: number) =>
  from === 0 && to === 1440 ? 'All day' : `${timeLabel(from)} – ${timeLabel(to)}`;

function readTime(text = ''): number | undefined {
  const input = text.trim().toLowerCase();
  if (input === 'midnight') return 0;
  if (input === 'noon') return 720;
  const match = /^(\d{1,2})(?::([0-5]\d))?\s*(am|pm)?$/.exec(input);
  if (!match) return;
  const hour = Number(match[1]);
  const period = match[3];
  if (period ? hour < 1 || hour > 12 : hour > 23 || !match[2]) return;
  return (period ? (hour % 12) + (period === 'pm' ? 12 : 0) : hour) * 60 + Number(match[2] ?? 0);
}

const field = (custom_id: string, label: string, max_length: number, value = '', required = true, placeholder = '') =>
  row({ type: 4, style: 1, custom_id, label, max_length, value, required, ...(placeholder ? { placeholder } : {}) });
const form = (id: string, title: string, ...components: object[]): Action => ({
  modal: { custom_id: 'r:' + id, title, components },
});
const split = (text = '') =>
  text
    .toLowerCase()
    .split(/[,/]/)
    .map((s) => s.trim())
    .filter(Boolean);

export function privateView(content: string, components: object[], fresh = false): PressReply {
  const message: DiscordMessage = { flags: EPHEMERAL, content, components, embeds: [], allowed_mentions: { parse: [] } };
  return fresh ? { reply: message } : { replace: message };
}

// Page complete lines so a large guild never loses the tail of its roster.
function pages(title: string, lines: string[], key: string, index: number, controls: object[] = []) {
  const chunks = [''];
  for (const line of lines) {
    if (chunks[chunks.length - 1].length + line.length > 1550) chunks.push('');
    chunks[chunks.length - 1] += line + '\n';
  }
  const i = Math.max(0, Math.min(index || 0, chunks.length - 1));
  return privateView(
    `**${title}**${chunks.length > 1 ? ` · ${i + 1}/${chunks.length}` : ''}\n${chunks[i] || 'Nothing here yet.'}`,
    [
      ...controls,
      row(
        ...(i ? [button('Previous', key + ':' + (i - 1))] : []),
        ...(i + 1 < chunks.length ? [button('Next', key + ':' + (i + 1))] : []),
        home,
      ),
    ],
  );
}

/** One pending request to join a team-only night, as an organizer is shown it. */
export interface GuestItem {
  version: number;
  owner: string;
  night: string;
  person: string;
  requestId: string;
  name: string;
  event: string;
  team: string;
  start: number;
}

const describeGuest = (g: GuestItem) =>
  `**${plain(g.name)}**\n${plain(g.event)}${g.team && g.team !== g.event ? ' · ' + plain(g.team) : ''}\n<t:${Math.floor(g.start / 1000)}:F>`;
// A decision names its request in full, never a place in the list, which moves as others are answered.
// The version changes even if a raid moves back to its original date.
export const guestDecision = (op: string, poll: string, g: GuestItem) => [op, poll, g.owner, g.night, g.person, g.requestId, g.version].join(':');

/** One request to a view, so there's no doubt whose button is whose. */
export function guestView(poll: string, items: GuestItem[], index: number, notice = ''): PressReply {
  const i = Math.max(0, Math.min(index || 0, items.length - 1));
  const g = items[i];
  return privateView(
    (notice ? notice + '\n\n' : '') +
      (g
        ? `**Guest requests** · ${i + 1} of ${items.length}\n${describeGuest(g)}\nApproval is for this night only. It doesn’t sign them up or add them to the team.`
        : '**Guest requests**\nNo requests are waiting.'),
    [
      ...(g ? [row(button('Approve', guestDecision('gapprove', poll, g), 3), button('Decline', guestDecision('gdecline', poll, g), 4))] : []),
      row(
        ...(i ? [button('Previous', 'guests:' + (i - 1))] : []),
        ...(i + 1 < items.length ? [button('Next', 'guests:' + (i + 1))] : []),
        home,
      ),
    ],
  );
}

export function guestConfirm(poll: string, g: GuestItem, index: number): PressReply {
  return privateView(`**Decline this request?** This is final for this night.\n${describeGuest(g)}`, [
    row(button('Confirm decline', guestDecision('gconfirm', poll, g), 4), button('Back', 'guests:' + index), home),
  ]);
}

export const guestDenied = () => privateView('Only organizers can see guest requests.', [row(home)]);

export function raider(
  state: PollState,
  me: Person | undefined,
  raids: RaidOf[],
  action: string,
  value = '',
  fields?: Fields,
  notice = '',
  absences?: Absence[],
  url = 'https://muster.fayelore.com/e/' + state.poll.id,
  guestCount?: number,
): Action {
  const web = (query = '') => viewOnMuster(url + query);
  const availability = web('?view=availability');
  const guild = web('?view=availability&chart=group');
  const { poll, people, teams } = state;
  const [op, arg = '', page = '0'] = action.split(':');
  const name = (id: string) => plain(people.find((p) => p.id === id)?.name ?? '?');
  const intro = notice ? notice + '\n' : '';
  const start = () =>
    privateView(
      intro +
        `**${plain(poll.title)}** · ${me ? plain(me.name) : 'Welcome'}\nOnly you see this menu. Your signups and availability are shared with the guild.`,
      [
        me
          ? row(button('My raids', 'mine', 1), button('Browse raids', 'raids'), button('Teams', 'teams'), button('Notifications', 'alerts'))
          : row(
              ...(poll.closed ? [] : [button('Join', 'join', 1)]),
              button('Claim my character', 'claim'),
              button('Teams', 'teams'),
              button('Browse raids', 'raids'),
            ),
        ...(me ? [row(button('Characters', 'profile'), button('Availability', 'days'), button('Absences', 'away'))] : []),
        row(button('Guild availability', 'guild'), button('Best times', 'best'), button('Getting started', 'help'), web()),
        // Only an organizer is given a count.
        ...(guestCount === undefined ? [] : [row(button(`Guest requests (${guestCount})`, 'guests'))]),
      ],
    );
  if (op === 'addaway' && me)
    return form(
      'addaway',
      'Add absence',
      field('first', 'First night · fri or YYYY-MM-DD', 32),
      field('last', 'Last night · optional', 32, '', false),
      field('note', 'Private note for officers', 60, '', false),
    );
  if (op === 'help') {
    const setup = me
      ? `You’re linked as **${plain(me.name)}**. You can answer open raids now. Use **Characters** to edit your main or add alts.`
      : [
          'You can browse raids before joining. To answer, link one character to Discord.',
          'Already listed? **Claim my character** with the exact name. If it’s protected, ask an officer for help. Never send a password.',
          poll.closed
            ? 'This guild is closed to new characters. Ask an officer to add you.'
            : `New here? **Join** with your character name${poll.classes.length ? ', class and one or two specs' : ''}. ${poll.classes.length ? 'You can also join from your first RSVP using your Discord display name.' : ''}`,
        ].join('\n');
    return privateView(
      [
        '**Getting started · ' + plain(poll.title) + '**',
        setup,
        '**Answer a raid**\nChoose **Browse raids** or open a raid post. On a team-only night, choose **Request a spot** to ask an organizer for permission to sign up.',
        '**In** means coming. **Late** asks how many minutes. **Maybe** means unsure. **Out** means you can’t make it. Tap another answer to change it.',
        'Answer first, then choose a spec or alt and add a note. Choosing a spec or alt on an unanswered raid can sign you in. Raid notes can be visible to others.',
        'Check **My raids** for your seat. **Standby** means you’re waiting for a spot.',
        '**Optional**\nAvailability helps the guild plan. You can RSVP without it. Joining through this menu or setting hours leaves your RSVP blank.',
        '**Commands**\n`/raider` opens your private menu, including Teams, Guild availability and Best times.\n`/raider-help` brings you back here.\n`/away first:fri last:sun` marks a weekend away. For one night, omit **last**. Add an optional **note** for officers. Review or remove dates in **Absences**. Update any existing RSVPs separately.\n`/who` shows which teams you’re on. Add **name** (a main or alt) or **member** to look someone else up. Only you see the answer.',
      ].join('\n\n'),
      [
        me
          ? row(
              button('My raids', 'mine', 1),
              button('Characters', 'profile'),
              button('Availability', 'days'),
              button('Absences', 'away'),
            )
          : row(...(poll.closed ? [] : [button('Join', 'join', 1)]), button('Claim my character', 'claim')),
        row(button('Browse raids', 'raids'), button('Teams', 'teams'), home),
        row(
          { type: 2, style: 5, label: 'Privacy policy', url: 'https://muster.fayelore.com/privacy' },
          { type: 2, style: 5, label: 'Terms of service', url: 'https://muster.fayelore.com/terms' },
        ),
      ],
    );
  }
  if (op === 'home') return start();
  if (!me && op === 'claim') {
    if (!fields) return form('claim', 'Claim a roster character', field('name', 'Exact character name', LIMITS.name));
    return { join: { name: fields.name, claim: true } };
  }
  if ((op === 'join' && !me) || ((op === 'edit' || op === 'alt') && me)) {
    const alt = me?.alts.find((a) => a.id === arg);
    if (op === 'alt' && arg && !alt) return start();
    const current = op === 'alt' ? alt : me;
    if (!fields)
      return form(
        action,
        op === 'join' ? 'Join the guild' : op === 'alt' ? 'Alt character' : 'Main character',
        field('name', 'Character name', LIMITS.name, current?.name),
        ...(poll.classes.length
          ? [
              field('cls', 'Class', 16, current?.cls, true, poll.classes.join(', ').slice(0, 100)),
              field('specs', 'Specs · up to two, separated by commas', 85, current?.specs.join(', '), true, 'holy, shadow'),
            ]
          : [
              field(
                'roles',
                'Roles, separated by commas',
                110,
                me?.roles.join(', '),
                false,
                poll.roles.join(', ').slice(0, 100),
              ),
              field('spec', 'Class and spec', 40, me?.spec, false),
            ]),
      );
    const data = {
      name: fields.name,
      cls: (fields.cls ?? '').trim().toLowerCase(),
      specs: split(fields.specs),
      roles: split(fields.roles),
      spec: fields.spec,
    };
    if (!me) return { join: data };
    if (op === 'alt')
      return {
        save: { alts: alt ? me.alts.map((a) => (a.id === arg ? { ...data, id: arg } : a)) : [...me.alts, data] },
        next: 'profile',
      };
    return { save: data, next: 'profile' };
  }
  if (me && op === 'profile') {
    return privateView(
      intro +
        `**${plain(me.name)}** · ${classLabel(me.cls, me.specs) || me.spec || me.roles.join(', ')} · ${me.level60 ? 'level 60' : 'levelling or unset'}\n${me.note ? plain(me.note) : 'No standing note'}\n` +
        me.alts.map((a) => `${plain(a.name)} · ${classLabel(a.cls, a.specs)}`).join('\n'),
      [
        row(
          button('Edit main', 'edit', 1),
          button('Profile note', 'note'),
          button(me.level60 ? 'Still levelling' : 'I’m level 60', 'level:' + (me.level60 ? 'no' : 'yes')),
        ),
        ...(poll.classes.length
          ? [
              row(
                ...me.alts.map((a) => button(plain(a.name), 'manage:' + a.id)),
                ...(me.alts.length < ALT_LIMIT ? [button('Add alt', 'alt')] : []),
              ),
            ]
          : []),
        row(home, availability),
      ],
    );
  }
  if (me && op === 'level') return { save: { level60: arg === 'yes' }, next: 'profile' };
  if (me && op === 'note')
    return fields
      ? { save: { note: fields.note ?? '' }, next: 'profile' }
      : form('note', 'Standing note', field('note', 'Shared with anyone who has the guild link', LIMITS.note, me.note, false));
  if (me && (op === 'manage' || op === 'remove' || op === 'delete')) {
    const a = me.alts.find((a) => a.id === arg);
    if (!a) return start();
    if (op === 'delete') return { save: { alts: me.alts.filter((x) => x.id !== arg) }, next: 'profile' };
    return privateView(
      op === 'remove' ? `Remove **${plain(a.name)}**?` : `**${plain(a.name)}** · ${classLabel(a.cls, a.specs)}`,
      [
        row(
          ...(op === 'remove'
            ? [button('Confirm removal', 'delete:' + arg, 4)]
            : [button('Edit', 'alt:' + arg), button('Remove', 'remove:' + arg, 4)]),
          button('Characters', 'profile'),
        ),
      ],
    );
  }
  if (op === 'days' || op === 'guild') {
    const i = Number(arg) || 0;
    return privateView(
      `**${op === 'guild' ? 'Guild availability' : 'My availability'}** · ${poll.tz}\nChoose a night to see times.`,
      [
        menu(
          op === 'guild' ? 'group' : 'day',
          'Choose a night',
          poll.days.slice(i, i + 25).map((day) => ({ label: dayName(day), value: day })),
        ),
        row(...(poll.days.length > 25 ? [button(i ? 'Earlier dates' : 'Later dates', op + ':' + (i ? 0 : 25))] : []), home, op === 'guild' ? guild : availability),
      ],
    );
  }
  if (['day', 'group', 'pick', 'from', 'until', 'range', 'whole', 'apply'].includes(op)) {
    const day = arg || value;
    if (!poll.days.includes(day)) return start();
    const minutes = slotMinutes(poll);
    const end = minutes[minutes.length - 1] + poll.slot;
    const zone = poll.tz.replace(/^America\//, '').replaceAll('_', ' ');
    const title = `${dayName(day)} · ${zone} time${poll.start === 0 && end === 1440 ? '' : ' · ' + spanLabel(poll.start, end)}`;
    if (me && op !== 'day' && op !== 'group') {
      const status = page === '2' ? 'Available' : page === '1' ? 'If needed' : 'Unavailable';
      if (!['0', '1', '2'].includes(page)) return start();
      const key = `${day}:${page}`;
      const back = button('Back to ' + dayName(day), 'day:' + day);
      const choose = button('Choose hours', 'range:' + key, 1);
      const all = poll.start === 0 && end === 1440 ? 'All day' : 'Whole window';
      const options = row(choose, button(all, 'whole:' + key), back);
      const heading = `**${title}**\nWhich hours should be marked **${status}**?`;
      // Old dropdowns can still be open after a deploy. Return to the new choices without saving.
      if (op === 'pick' || op === 'from' || op === 'until') {
        return privateView(`${heading}\nUse **Choose hours** to change just part of the day (${poll.slot}-minute steps).`, [options]);
      }
      if (op === 'whole') {
        return privateView(
          `**${title}**\n${page === '0' ? 'Clear all saved times' : 'Replace all saved times with **' + status + '**'} for this window?`,
          [row(button('Confirm', `apply:${key}:${poll.start}:${end}`, page === '0' ? 4 : 3), back)],
        );
      }
      let first: number | undefined;
      let last: number | undefined;
      const parts = action.split(':');
      if (op === 'range') {
        if (!fields) {
          const example = poll.start === 0 && end === 1440 ? 19 * 60 : poll.start;
          const finish = Math.min(example + 4 * 60, end);
          return form(
            action,
            `${dayName(day)} · ${status} · ${zone}`.slice(0, 45),
            field('from', 'Start time', 16, '', true, `${clock(example)} or ${formatMinute(example, false)}`),
            field('to', 'End time', 16, '', true, `${clock(finish)} or ${formatMinute(finish, false)}`),
          );
        }
        const from = readTime(fields.from);
        const to = readTime(fields.to);
        if (from === undefined || to === undefined)
          return privateView(`${heading}\nUse a time like **7pm**, **7:30 pm**, **19:00**, **noon** or **midnight**.`, [options]);
        if (from === to)
          return privateView(`${heading}\nStart and end are the same. Choose different times or select **${all}**.`, [options]);
        first = minutes.find((m) => m % 1440 === from);
        last = minutes.map((m) => m + poll.slot).find((m) => m % 1440 === to);
      } else if (op === 'apply' && Number(parts[3]) === poll.start && Number(parts[4]) === end) {
        first = poll.start;
        last = end;
      }
      if (
        first === undefined ||
        last === undefined ||
        !minutes.includes(first) ||
        !minutes.includes(last - poll.slot) ||
        last <= first
      ) {
        const hint =
          first !== undefined && last !== undefined && last < first && end === 1440
            ? 'For an overnight range, end at midnight and enter the remaining hours on the next day.'
            : `Choose a start and a later end in ${poll.slot}-minute steps.`;
        return privateView(`${heading}\n${hint}`, [options]);
      }
      const marks = { ...me.marks };
      for (let minute = first; minute < last; minute += poll.slot) {
        const k = slotKey(day, minute);
        if (page === '0') delete marks[k];
        else marks[k] = page === '2' ? 2 : 1;
      }
      return { save: { marks }, next: 'day:' + day };
    }
    if (op === 'group') {
      const lines = minutes.flatMap((m) => {
        const key = slotKey(day, m);
        return [
          `**${timeLabel(m)}**`,
          ...[2, 1].flatMap((mark) => {
            const names = people.filter((p) => p.marks[key] === mark).map((p) => plain(p.name));
            return names.length
              ? Array.from(
                  { length: Math.ceil(names.length / 12) },
                  (_, i) => `${mark === 2 ? 'Free' : 'If needed'} · ${names.slice(i * 12, i * 12 + 12).join(', ')}`,
                )
              : [];
          }),
        ];
      });
      return pages(title, lines, 'group:' + day, +page, [row(button('Other nights', 'guild'), guild)]);
    }
    if (me) {
      const lines: string[] = [];
      let first = 0;
      minutes.forEach((m, i) => {
        const mark = me.marks[slotKey(day, m)];
        if (i + 1 === minutes.length || mark !== me.marks[slotKey(day, minutes[i + 1])]) {
          if (mark) lines.push(`${spanLabel(minutes[first], m + poll.slot)} · ${mark === 2 ? 'Available' : 'If needed'}`);
          first = i + 1;
        }
      });
      const answered = !!notice || Object.keys(me.marks).length > 0;
      if (lines.length && minutes.some((m) => !me.marks[slotKey(day, m)])) lines.push('Other hours · Unavailable');
      if (lines.length) lines.push('Choose a status below to add or change hours.');
      return pages(
        intro + title,
        lines.length
          ? lines
          : answered
            ? [`You’re marked **unavailable** for ${dayName(day)}. To change that, choose **Available** or **If needed**, then pick your hours.`]
            : ['When can you play? Choose **Available** or **If needed**. Unmarked hours count as **unavailable**.'],
        'day:' + day,
        +page,
        [
          row(
            button('Available', 'pick:' + day + ':2', 3),
            button('If needed', 'pick:' + day + ':1'),
            ...(lines.length ? [button('Unavailable', 'pick:' + day + ':0')] : []),
          ),
          row(button('Other nights', 'days'), availability),
        ],
      );
    }
  }

  if (op === 'duration') {
    return form('best', 'Compare raid lengths', field('length', 'Length in minutes', 3, String(poll.length)));
  }
  if (op === 'best') {
    const length = Number(fields?.length || arg || poll.length);
    if (!Number.isInteger(length) || length < LIMITS.minLength || length > LIMITS.maxLength)
      return privateView('Use 15 to 720 minutes.', [row(button('Try again', 'duration'), home)]);
    const grid = buildGrid(poll, poll.tz);
    const { candidates, span } = bestWindows(grid, {
      length,
      people,
      roles: poll.roles,
      raid: poll.size ? poll : undefined,
      limit: 12,
    });
    return pages(
      `Best times · ${span * poll.slot} minutes`,
      candidates.flatMap((c) => {
        const start = grid.columns[c.col].slots[c.first].instant;
        return [
          `**${stamp(start)}** · ${c.yes.length} free · ${c.attend.length - c.yes.length} if needed`,
          ...c.attend.map((id) => `${name(id)}${c.yes.includes(id) ? '' : ' · if needed'}`),
        ];
      }),
      'best:' + length,
      +page,
      [row(button('Change duration', 'duration'), web('?view=availability&chart=best'))],
    );
  }
  if (op === 'teams') {
    const filter = value || 'all';
    const shown =
      filter === 'all'
        ? teams
        : teams.filter((t) => {
            const summary = teamSummary(state, t, { meId: me?.id });
            if (filter === 'mine') return !!(summary.roles?.main.length || summary.roles?.alts.length);
            return matchesFilter(summary, {
              fits: filter === 'hours',
              recruiting: filter === 'recruiting',
              role: ['tank', 'healer', 'dps'].includes(filter) ? filter : null,
            });
          });
    const filters = [
      ['All teams', 'all'],
      ['Recruiting', 'recruiting'],
      ['Tank', 'tank'],
      ['Healer', 'healer'],
      ['DPS', 'dps'],
      ...(me
        ? [
            ['My hours', 'hours'],
            ['My characters', 'mine'],
          ]
        : []),
    ];
    return privateView(
      '**Teams** · ' +
        filters.find((f) => f[1] === filter)?.[0] +
        '\n' +
        (shown.length ? 'Choose a roster to check schedules and roles.' : 'No matching teams.'),
      [
        menu(
          'teams',
          'Filter teams',
          filters.map(([label, value]) => ({ label, value })),
        ),
        ...(shown.length
          ? [
              menu(
                'team:0',
                'Team schedule and recruiting',
                shown.map((t) => ({ label: plain(t.name) + (t.recruit ? ' · ' + t.recruit.status : ''), value: t.id })),
              ),
            ]
          : []),
        row(home, web('?view=teams')),
      ],
    );
  }
  if (op === 'team') {
    const t = teams.find((t) => t.id === (value || arg));
    if (!t) return start();
    const s = teamSummary(state, t, { meId: me?.id });
    const r = t.recruit;
    return pages(
      plain(t.name),
      [
        r
          ? `${r.status} ${r.roles.join(', ')} ${r.note ? plain(r.note) : ''} ${r.contact ? '· Ask ' + name(r.contact) : ''}`
          : 'No recruiting announcement',
        ...(s.member
          ? ['You’re a regular.']
          : s.roles
            ? [
                `Your matching roles · ${s.roles.main.join(', ') || 'none on main'}`,
                ...s.roles.alts.map((a) => plain(a.alt.name) + ' · ' + a.roles.join(', ')),
              ]
            : []),
        ...[...s.recurring, ...s.oneOffs].map(
          (run) =>
            `${run.recurring ? 'Weekly' : 'Dated'} · ${run.next ? stamp(run.next.start) + ' – <t:' + Math.floor(run.next.end / 1000) + ':t>' : 'No active date'} · ${run.fit.kind}`,
        ),
        `**Regulars · ${s.composition.members.length}**`,
        ...s.composition.members.map((p) => plain(p.name) + ' · ' + (classLabel(p.cls, p.specs) || p.roles.join(', '))),
      ],
      'team:' + t.id,
      +page,
      [row(button('Teams', 'teams'), button('Browse raids', 'raids'), web('?view=teams&team=' + encodeURIComponent(t.id)))],
    );
  }
  if (!me && (op === 'mine' || op === 'signups')) return start();
  if (op === 'raids' || op === 'mine' || op === 'signups' || op === 'night') {
    const now = Date.now();
    const list = raids
      .flatMap((r) =>
        nightsOf(poll, r, now, 8)
          .filter((n) => !n.off && n.end > now)
          .map((n) => ({ n, r, key: eventKey(r.owner, n.night) })),
      )
      .filter(({ r, key }) => {
        if (op !== 'mine' && op !== 'signups') return true;
        if (!me || !maySignUp(r.seats, state.signups[key], me.id)) return false;
        if (state.signups[key]?.people[me.id]) return true;
        return op === 'mine' && (!r.seats || r.seats.members.includes(me.id) || state.signups[key]?.guests?.includes(me.id));
      })
      .sort((a, b) => a.n.start - b.n.start);
    if (op === 'night') {
      const found = list.find((x) => x.key === value);
      return found
        ? { owner: found.r.owner, night: found.n.night }
        : privateView('That night is no longer available.', [row(home)]);
    }
    const i = Math.max(0, Math.min(+arg || 0, Math.max(0, Math.floor((list.length - 1) / 5) * 5)));
    const shown = list.slice(i, i + 5);
    const lines = shown.map(({ r, n, key }, j) => {
      const event = state.signups[key];
      if (me && !maySignUp(r.seats, event, me.id)) return `**${i + j + 1}. ${plain(r.name)}** · ${stamp(n.start)}\nTeam only · open to request a spot`;
      const signup = me && event?.people[me.id];
      const who = me && signup && playing(me, signup, poll.roles, leadSpec(r.seats, me));
      const seats = me && signup && roster(people, event, r.raid, r.seats, poll, null);
      const seat =
        me && seats?.seating.seated.some((x) => x.id === me.id)
          ? ' · seated'
          : me && seats?.standby.includes(me.id)
            ? ' · standby'
            : '';
      return `**${i + j + 1}. ${plain(r.name)}** · ${stamp(n.start)}\n${signup?.status === 'tentative' ? 'maybe' : (signup?.status ?? (awayOn(absences, n.night) ? 'away' : 'unanswered'))}${seat}${who ? ' · ' + plain(who.name) + ' · ' + classLabel(who.cls, who.specs) : ''}`;
    });
    return privateView(
      `**${op === 'mine' ? 'My raids' : op === 'signups' ? 'My signups' : 'Browse raids'}** · ${list.length} upcoming\n${lines.join('\n') || 'No upcoming nights.'}`,
      [
        ...(shown.length
          ? [
              menu(
                'night',
                'See roster or answer',
                shown.map(({ r, n, key }, j) => ({
                  label: `${i + j + 1}. ${n.night} · ${plain(r.name)}`.slice(0, 100),
                  value: key,
                })),
              ),
            ]
          : []),
        row(
          ...(i ? [button('Previous', op + ':' + (i - 5))] : []),
          ...(list.length > i + 5 ? [button('Next', op + ':' + (i + 5))] : []),
          home,
          web('?view=raids'),
        ),
      ],
    );
  }
  return start();
}

export interface Alerts {
  updates: boolean;
  hour: boolean;
  start: boolean;
}

export function alertMenu(prefs: Alerts): PressReply {
  const toggle = (key: keyof Alerts, label: string) =>
    button(label + (prefs[key] ? ' · On' : ' · Off'), 'alerts:' + key + (prefs[key] ? ':off' : ':on'), prefs[key] ? 3 : 2);
  return privateView(
    '**Notifications** · Personal DMs for this guild\nFor all raids you sign up for as in, late or maybe, including standby. Tap to change. Your choices save immediately.\nEvent updates include edits to the event details. Guild reminders and schedule notices still apply.',
    [row(toggle('updates', 'Event updates'), toggle('hour', '1 hour before'), toggle('start', 'Starting now')), row(home)],
  );
}
