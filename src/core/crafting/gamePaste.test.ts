import { describe, expect, it } from 'vitest';
import text from '../../../addon/tests/professions.txt?raw';
import { applyGamePaste, readGamePaste, ticksAfterPaste, type GamePaste } from './gamePaste';

// addon/tests/professions.txt is what the addon's own test (addon/tests/run.lua) makes from a stand-in
// character; reading it here keeps the two sides' format from drifting apart.
const read = (t: string): GamePaste => {
  const r = readGamePaste(t);
  if (!r.ok) throw new Error(r.error);
  return r.paste;
};

describe('the addon’s paste', () => {
  it('reads what the addon wrote, and refuses it cut short at any length', () => {
    expect(read(text)).toEqual({
      name: 'Faye',
      professions: [
        { prof: 'alchemy', skill: 300, ids: [17571, 17635] },
        { prof: 'fishing', skill: 225, ids: [] },
        { prof: 'tailoring', skill: 275, ids: [2389, 22902] },
      ],
    });
    const whole = text.trim();
    for (let n = 0; n < whole.length; n++) expect(readGamePaste(whole.slice(0, n)).ok, `cut at ${n}`).toBe(false);
    expect(readGamePaste('hello').ok).toBe(false);
  });

  it('sets the game’s ticks, and only adds when its ids aren’t the site’s', () => {
    const character = { name: 'Faye Brightwood', skills: { alchemy: 250, tailoring: 250 } };
    const handLogged = 3758; // Green Woolen Bag: tailoring, from a drop, which the game's list lacks
    const applied = applyGamePaste(character, read(text));
    expect(applied.nameDiffers).toBe(false);
    expect(applied.professions.map((p) => [p.prof, p.skill, p.before, p.isNew, p.known, p.unknown, p.addOnly])).toEqual([
      ['alchemy', 300, 250, false, [17571, 17635], 0, false],
      ['fishing', 225, undefined, true, [], 0, true],
      ['tailoring', 275, 250, false, [2389, 22902], 0, false],
    ]);
    expect([...ticksAfterPaste([17571, handLogged], applied)].sort()).toEqual([17571, 17635, 2389, 22902].sort());

    // The same paste with one id that is no recipe of ours among ones that are: nothing may be taken off.
    const foreign = read(text.replace('2389,22902', '991,2389,22902'));
    const mismatched = applyGamePaste(character, foreign);
    expect(mismatched.professions[2]).toMatchObject({ addOnly: true, unknown: 1, known: [2389, 22902] });
    expect(ticksAfterPaste([handLogged], mismatched).has(handLogged)).toBe(true);
    expect(applyGamePaste({ name: 'Ysolde', skills: {} }, foreign).nameDiffers).toBe(true);
  });
});
