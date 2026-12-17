import { isNotable, recipe } from './recipes';
import { MAX_SKILL, type Character, type ProfessionId } from './types';
import { isProfessionId } from './professions';
import { nameKey } from './validate';

// What the Muster Roll addon (addon/MusterRoll/Professions.lua) writes for a player to paste into the private recipe
// checklist. The writer and this reader describe one format, and addon/tests/professions.txt is the single
// copy both sides' tests read:
//
//   musterp1:<Name>|<prof>:<skill>:<id>,<id>,...|<prof>:<skill>:...|end
//
// <Name> is the character's first name as the game gives it, <prof> a profession id of ours (alchemy,
// firstaid, ...), the ids the learned recipes' spell ids, which are ours too. A profession whose window was
// never opened, or that has no recipes (herbalism), has an empty list. The closing `end` is how a paste that
// was cut short is told from a whole one.

/** Professions whose window the addon has no recipes to read from: no need to open it once. */
export const GATHERING: readonly ProfessionId[] = ['herbalism', 'mining', 'skinning', 'fishing'];

export interface GamePaste {
  name: string;
  professions: { prof: ProfessionId; skill: number; ids: number[] }[];
}

export type ReadGamePaste = { ok: true; paste: GamePaste } | { ok: false; error: string };

const PREFIX = 'musterp1:';

export function readGamePaste(text: string): ReadGamePaste {
  // A paste may wrap or carry a stray newline; nothing in the format has a space.
  const flat = text.replace(/\s+/g, '');
  if (!flat.startsWith(PREFIX)) {
    return { ok: false, error: 'That isn’t text from the Muster Roll addon. In the game, type /muster recipes and copy what it shows.' };
  }
  const parts = flat.slice(PREFIX.length).split('|');
  if (parts.pop() !== 'end') {
    return { ok: false, error: 'That text was cut short. Copy it again from the game, all of it.' };
  }
  const [name = '', ...rest] = parts;
  const bad = { ok: false, error: 'That text from the addon is garbled. Copy it again from the game.' } as const;
  if (!/^\p{L}{1,24}$/u.test(name) || rest.length === 0) return bad;
  const professions: GamePaste['professions'] = [];
  for (const part of rest) {
    const match = /^([a-z]+):(\d{1,3}):(\d+(?:,\d+)*)?$/.exec(part);
    const prof = match?.[1];
    const skill = Number(match?.[2]);
    if (!match || !isProfessionId(prof) || skill < 1 || skill > MAX_SKILL || professions.some((p) => p.prof === prof)) return bad;
    const ids = (match[3] ?? '').split(',').filter(Boolean).map(Number);
    if (ids.some((id) => !Number.isSafeInteger(id))) return bad;
    professions.push({ prof, skill, ids });
  }
  return { ok: true, paste: { name, professions } };
}

export interface ProfessionPaste {
  prof: ProfessionId;
  /** The game's skill. */
  skill: number;
  /** What the site had, when it had the profession. */
  before: number | undefined;
  /** The profession is new to the character. */
  isNew: boolean;
  /** The recipes the game says are known that the checklist logs: ours, of this profession, not trainer-taught. */
  known: number[];
  /** How many pasted ids are no recipe of this profession that the site has. When there is even one, the
   *  game's ids can't be trusted to be ours, and the paste takes nothing off. */
  unknown: number;
  /** The game listed recipes for this profession. Without any, its window wasn't opened (or it has none to
   *  list), so the paste says nothing about the recipes either. */
  read: boolean;
  /** The paste may add recipes but must never take one off: it has no ids, or one of them isn't a recipe of
   *  ours, so the game's ids and ours can't be trusted to agree (trainer recipes might while drops don't).
   *  Taking off what the game "lacks" then would untick what someone logged by hand. */
  addOnly: boolean;
}

export interface AppliedPaste {
  /** The paste is from another character than the page's, comparing first names (the site's may carry a surname). */
  nameDiffers: boolean;
  professions: ProfessionPaste[];
}

export function applyGamePaste(character: Pick<Character, 'name' | 'skills'>, paste: GamePaste): AppliedPaste {
  const first = character.name.trim().split(/\s+/)[0] ?? '';
  return {
    nameDiffers: nameKey(first) !== nameKey(paste.name),
    professions: paste.professions.map(({ prof, skill, ids }) => {
      const matching = ids.filter((id) => recipe(id)?.prof === prof);
      const known = matching.filter((id) => isNotable(recipe(id)!));
      return {
        prof,
        skill,
        before: character.skills[prof],
        isNew: character.skills[prof] === undefined,
        known: [...new Set(known)].sort((a, b) => a - b),
        unknown: ids.length - matching.length,
        read: ids.length > 0,
        // Any id that isn't ours, or no ids at all: neither proves the game's ids and ours agree.
        addOnly: matching.length < ids.length || ids.length === 0,
      };
    }),
  };
}

/** The checklist's ticks once a paste is taken in: within a profession whose ids are ours, exactly what the game
 *  says; otherwise the game's recipes added to what is ticked and nothing taken off. */
export function ticksAfterPaste(ticked: Iterable<number>, applied: AppliedPaste): Set<number> {
  const next = new Set(ticked);
  for (const p of applied.professions) {
    if (!p.addOnly) for (const id of next) if (recipe(id)?.prof === p.prof) next.delete(id);
    for (const id of p.known) next.add(id);
  }
  return next;
}
