import type { PollState } from './types';
import { classIcon, plain, roleIcon, type EmojiMap } from './card';
import { announceable, dayLabel } from './discordBoard';
import { eventKey, playing, roster } from './signup';
import { primaryRole, regularComposition } from './teamview';
import { dateKey, localTime } from './time';

export interface PostRoster {
  key: string;
  title: string;
  members: { id: string; name: string; cls: string; role: string; linked: boolean }[];
}

/** The page previews this snapshot. The Worker reconstructs it before queueing. */
export function postRoster(state: PollState, key: string, offered: ReturnType<typeof announceable>): PostRoster | undefined {
  const team = state.teams.find(t => t.id === key);
  if (team) return {
    key, title: plain(team.name) + ' · regular roster',
    members: regularComposition(team, state.teams, state.people).members.map(p => ({
      id: p.id, name: plain(p.name), cls: p.cls, role: primaryRole(p), linked: p.discord,
    })),
  };
  const night = offered.find(({ r, n }) => r.owner + '/' + n.night === key);
  if (!night) return;
  const { r, n } = night;
  const { poll, people } = state;
  const event = state.signups[eventKey(r.owner, n.night)];
  const seats = roster(people, event, r.raid, r.seats, poll, null).seating.seated;
  return {
    key, title: plain(r.name) + ' · ' + dayLabel(dateKey(localTime(n.start, poll.tz)), poll.tz) + ' · seated',
    members: seats.map(({ id, role }) => {
      const person = people.find(p => p.id === id)!;
      const character = playing(person, event?.people[id], poll.roles);
      return { id, role, name: plain(character.name), cls: character.cls, linked: person.discord };
    }),
  };
}

export function rosterSections(snapshot: PostRoster, emojis?: EmojiMap) {
  const groups = new Map<string, string[]>([['tank', []], ['healer', []], ['dps', []]]);
  for (const { role, name, cls } of snapshot.members) {
    const key = role || 'other';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(classIcon(emojis, cls) + name);
  }
  const labels = new Map([['tank', 'Tanks'], ['healer', 'Healers'], ['dps', 'DPS'], ['other', 'Other']]);
  return [...groups].filter(([, names]) => names.length).map(([role, names]) => ({
    heading: roleIcon(emojis, role) + (labels.get(role) ?? plain(role)) + ' · ' + names.length,
    names: names.join('　'),
  }));
}

export function rosterEmbed(snapshot: PostRoster, emojis?: EmojiMap): { title: string; description: string; color: number } {
  const description = rosterSections(snapshot, emojis).map(s => '**' + s.heading + '**\n' + s.names).join('\n\n');
  // Long custom emoji tags can take more space than the names themselves.
  if (emojis && description.length > 4096) return rosterEmbed(snapshot);
  return { title: snapshot.title, description, color: 0xf2c46d };
}
