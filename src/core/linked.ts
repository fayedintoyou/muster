import type { Person, PollSettings } from './types';

/**
 * Whether this hub uses Discord at all: it asks for it, or someone has already linked. A hub that doesn't
 * has nothing to link, so no one is "not linked" there. (A bot connection is known only to the Discord
 * panel, which passes `true`.)
 */
export function usesDiscord(poll: Pick<PollSettings, 'discordOnly'>, people: Pick<Person, 'discord'>[]): boolean {
  return poll.discordOnly || people.some((p) => p.discord);
}

/** Someone in a hub that uses Discord who hasn't linked their name to a Discord account. */
export function notLinked(person: Pick<Person, 'discord'>, hubUsesDiscord: boolean): boolean {
  return hubUsesDiscord && !person.discord;
}
