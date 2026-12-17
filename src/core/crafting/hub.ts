import { nameKey } from '../validate';
import { PROFESSIONS, type ProfessionId } from './types';

// Which crafting characters belong to which people of a hub, worked out on read and stored nowhere.
// The Worker runs it (worker/crafting/routes.ts): its inputs carry Discord ids, so its output must not.

/** One person of the hub, as the Worker reads them: their linked Discord account's id, if any, and their alts. */
export interface HubPerson {
  id: string;
  name: string;
  discord?: string;
  alts: { id: string; name: string }[];
}

/** A crafting character, with only what matching needs. */
export interface HubCharacter {
  owner: string;
  name: string;
  skills: Partial<Record<ProfessionId, number>>;
}

/** One character's primary professions on a hub person's row. With neither `alt` nor `name` it is the person's own. */
export interface Crafter {
  /** The id of the alt it is on, as the hub's state names it. */
  alt?: string;
  /** Its own name, when it is neither the main's nor an alt's. */
  name?: string;
  profs: [ProfessionId, number][];
}

/** What the hub's page is sent: the crafting page's path (when it has one), and the crafters by hub person id. */
export interface HubCrafting {
  path?: string;
  people: Record<string, Crafter[]>;
}

const firstWord = (name: string) => nameKey(name).split(/\s+/)[0];

/** Forever names carry an optional surname, so "Bramble" in the hub is "Bramble Oakhart" in crafting. */
const fullName = (a: string, b: string) => nameKey(a) === nameKey(b);
const firstName = (a: string, b: string) => firstWord(a) === firstWord(b);

const PRIMARY = PROFESSIONS.filter((p) => p.primary);

/** A character's primary professions, in the list's order. */
function primaries(skills: HubCharacter['skills']): [ProfessionId, number][] {
  return PRIMARY.flatMap((p): [ProfessionId, number][] => (skills[p.id] === undefined ? [] : [[p.id, skills[p.id]!]]));
}

/**
 * Who each crafting character is, by these rules in this order:
 *  1. Discord first. A person linked to the character's owner has it: on their main or the alt whose whole name is
 *     its own; else on their main, then an alt, whose first word is its first word; else under its own name. This
 *     beats any name match.
 *  2. Only when no account matched: the hub character (main or alt) whose full name is the character's, if it is
 *     the only one in the whole hub with that name and its person has no linked account.
 *  3. A name that matches someone linked to another account matches no one (that is rule 2's last condition).
 *  4. Two hub characters sharing a name: nobody has it by name (rule 2's "the only one").
 *  5. A character with no hub person is left out.
 * Each person gets their main first, then their alts in the hub's order, then the others by name. A main or an alt
 * holds one character; a second one that would sit there goes under its own name.
 */
export function matchCrafters(people: HubPerson[], characters: HubCharacter[]): Record<string, Crafter[]> {
  const byAccount = new Map<string, HubPerson>();
  for (const p of people) if (p.discord) byAccount.set(p.discord, p);

  // Every character in the hub, main or alt, by the name key.
  const holders = new Map<string, { person: HubPerson; alt?: string }[]>();
  for (const p of people) {
    for (const h of [{ person: p, alt: undefined as string | undefined, name: p.name }, ...p.alts.map((a) => ({ person: p, alt: a.id as string | undefined, name: a.name }))]) {
      const list = holders.get(nameKey(h.name)) ?? [];
      list.push({ person: h.person, alt: h.alt });
      holders.set(nameKey(h.name), list);
    }
  }

  type Slot = { person: HubPerson; alt?: string; name?: string };
  const placed: { slot: Slot; character: HubCharacter }[] = [];
  const taken = new Set<string>();
  const place = (person: HubPerson, alt: string | undefined, character: HubCharacter, ownName: boolean) => {
    const slotKey = `${person.id}/${alt ?? ''}`;
    if (!ownName && taken.has(slotKey)) ownName = true;
    if (!ownName) taken.add(slotKey);
    placed.push({ slot: ownName ? { person, name: character.name } : { person, alt }, character });
  };

  for (const c of [...characters].sort((a, b) => nameKey(a.name).localeCompare(nameKey(b.name)))) {
    const owner = byAccount.get(c.owner);
    if (owner) {
      // A whole name, on the main or on any alt, before a first word: "Ash Two" is the alt "Ash Two", not the
      // main "Ash" or the alt "Ash One".
      const whole = fullName(owner.name, c.name) ? { alt: undefined } : owner.alts.find((a) => fullName(a.name, c.name));
      const first = firstName(owner.name, c.name) ? { alt: undefined } : owner.alts.find((a) => firstName(a.name, c.name));
      const slot = whole ?? first;
      if (slot) place(owner, 'id' in slot ? slot.id : undefined, c, false);
      else place(owner, undefined, c, true);
      continue;
    }
    const named = holders.get(nameKey(c.name));
    if (named?.length === 1 && !named[0].person.discord) place(named[0].person, named[0].alt, c, false);
  }

  const out: Record<string, Crafter[]> = {};
  for (const p of people) {
    const rank = (s: Slot) => (s.name !== undefined ? p.alts.length + 1 : s.alt === undefined ? 0 : 1 + p.alts.findIndex((a) => a.id === s.alt));
    const mine = placed
      .filter((m) => m.slot.person === p)
      .sort((a, b) => rank(a.slot) - rank(b.slot) || nameKey(a.character.name).localeCompare(nameKey(b.character.name)));
    const crafters = mine.flatMap(({ slot, character }): Crafter[] => {
      const profs = primaries(character.skills);
      if (profs.length === 0) return [];
      return [{ ...(slot.alt !== undefined ? { alt: slot.alt } : {}), ...(slot.name !== undefined ? { name: slot.name } : {}), profs }];
    });
    if (crafters.length > 0) out[p.id] = crafters;
  }
  return out;
}
