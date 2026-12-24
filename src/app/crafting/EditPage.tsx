import './crafting.css';
import * as Effect from 'effect/Effect';
import { call, ApiError } from '../api';
import { read } from '../runtime';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Character, ProfessionId, Recipe } from '../../core/crafting/types';
import { PROFESSIONS } from '../../core/crafting/types';
import { GATHERING, applyGamePaste, readGamePaste, ticksAfterPaste, type AppliedPaste } from '../../core/crafting/gamePaste';
import { professionName } from '../../core/crafting/professions';
import { RECIPES, howLearned, isNotable, recipeLabel, searchRecipes } from '../../core/crafting/recipes';
import { isEssential } from '../../core/crafting/essentials';
import { Wordmark } from '../App';
import { LEARNED } from './shared';

// A private page from /craft recipe edit: one character's recipes as checkboxes, for logging many at once. The
// link's token stands in for whoever asked for it and for the character it names: a save sends only which recipes
// to add and take off (and the skills a pasted game text raised), and the Worker checks everything again.

interface View {
  guildName: string;
  character: Character;
  expires: number;
}

export function EditPage({ id, token }: { id: string; token: string }) {
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState('');
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const [query, setQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');
  // A text pasted from the game (addon/MusterRoll/Professions.lua): its skills wait here until Save, its recipes are
  // ticks like any other, and what it said goes in `notes`. `held` is a paste from another name, awaiting a word.
  const [pasteText, setPasteText] = useState('');
  const [pasteError, setPasteError] = useState('');
  const [held, setHeld] = useState<{ name: string; applied: AppliedPaste } | null>(null);
  const [pasted, setPasted] = useState<Partial<Record<ProfessionId, number>>>({});
  const [extra, setExtra] = useState<Set<number>>(new Set());
  const [notes, setNotes] = useState<string[]>([]);
  const api = `/api/craft/e/${id}/${token}`;
  // The ticks as they are now, for a save that lands after more were made.
  const latest = useRef(ticked);
  latest.current = ticked;

  useEffect(() => read(call<View>(api), (data) => {
    setView(data);
    setTicked(new Set(data.character.recipes));
  }, (err) => setError(err.status === 404 ? 'expired' : 'failed')), [api]);

  const character = view?.character;
  // The skills a paste would change; a paste that matches what is stored changes nothing.
  const skillChanges = character ? PROFESSIONS.filter((p) => pasted[p.id] !== undefined && pasted[p.id] !== character.skills[p.id]) : [];
  const unsaved =
    !error && Boolean(character) && (skillChanges.length > 0 || ticked.size !== character!.recipes.length || character!.recipes.some((r) => !ticked.has(r)));
  // Leaving with ticks that aren't saved asks first, in the browser's own words.
  useEffect(() => {
    if (!unsaved) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [unsaved]);
  // Every recipe this character could have logged: its professions' non-trainer recipes within its skill (the
  // pasted skill where there is one), and anything already logged or pasted.
  const groups = useMemo(() => {
    if (!character) return [];
    const skills = { ...character.skills, ...pasted };
    const matching = query.trim() ? new Set(searchRecipes(query, undefined, RECIPES.length).map((r) => r.id)) : null;
    return PROFESSIONS.filter((p) => skills[p.id] !== undefined).map((p) => {
      const all = RECIPES.filter(
        (r) => r.prof === p.id && ((isNotable(r) && r.skill <= skills[p.id]!) || character.recipes.includes(r.id) || extra.has(r.id)),
      ).sort((a, b) => a.skill - b.skill || a.name.localeCompare(b.name));
      const shown = matching ? all.filter((r) => matching.has(r.id)) : all;
      // The essentials come first and are always open; the rest sit behind "show the rest".
      return { prof: p, all, essential: shown.filter(isEssential), rest: shown.filter((r) => !isEssential(r)) };
    });
  }, [character, query, pasted, extra]);

  if (error) {
    return (
      <main className="page narrow">
        <Wordmark />
        <h1 className="title">{error === 'expired' ? 'This link has expired' : 'Couldn’t load your recipes'}</h1>
        <p className="lede">
          {error === 'expired'
            ? 'Edit links last two hours. In Discord, run /craft recipe edit for a new one.'
            : 'Something went wrong. Try again in a moment.'}
        </p>
      </main>
    );
  }
  if (!view || !character) {
    return (
      <main className="page">
        <Wordmark />
        <p className="loading">Loading your recipes…</p>
      </main>
    );
  }

  const logged = new Set(character.recipes);
  const add = [...ticked].filter((r) => !logged.has(r));
  const remove = [...logged].filter((r) => !ticked.has(r));
  const changes = add.length + remove.length + skillChanges.length;
  const essentials = groups.flatMap((g) => g.all.filter(isEssential));
  const essentialsTicked = essentials.filter((r) => ticked.has(r.id)).length;
  const filtering = query.trim() !== '';

  const toggle = (r: number) => {
    setTicked((now) => {
      const next = new Set(now);
      if (next.has(r)) next.delete(r);
      else next.add(r);
      return next;
    });
    setStatus('');
  };

  // Takes a paste in: ticks become what the game says, skills wait for Save. Nothing is sent from here.
  const take = (applied: AppliedPaste) => {
    const lines: string[] = [];
    for (const p of applied.professions) {
      const name = professionName(p.prof);
      if (p.before !== p.skill) lines.push(p.before === undefined ? `${name} ${p.skill}, new` : `${name} ${p.before} → ${p.skill}`);
      if (p.read && p.addOnly) {
        lines.push(`${name}: ${p.unknown} of the game’s recipes ${p.unknown === 1 ? 'isn’t one' : 'aren’t ones'} muster knows, so recipes are only added here, never unticked.`);
      } else if (!p.read && !GATHERING.includes(p.prof)) {
        lines.push(`${name} came with no recipes, so its ticks stay as they were. Open its window in the game once.`);
      }
      if (p.unknown > 0) lines.push(`${p.unknown} of ${name}’s recipes in the paste aren’t in muster’s list.`);
    }
    setTicked((now) => ticksAfterPaste(now, applied));
    setPasted((now) => ({ ...now, ...Object.fromEntries(applied.professions.map((p) => [p.prof, p.skill])) }));
    setExtra((now) => new Set([...now, ...applied.professions.flatMap((p) => p.known)]));
    setNotes(lines.length ? lines : ['Nothing differs from what is logged.']);
    setStatus('');
    setHeld(null);
    setPasteText('');
  };

  const paste = (text: string) => {
    setPasteText(text);
    setHeld(null);
    setPasteError('');
    if (!text.trim()) return;
    const read = readGamePaste(text);
    if (!read.ok) return setPasteError(read.error);
    const applied = applyGamePaste(character, read.paste);
    if (applied.nameDiffers) setHeld({ name: read.paste.name, applied });
    else take(applied);
  };

  const save = async () => {
    // The button stays focusable while there is nothing to save or a save is under way (aria-disabled, not
    // disabled, which would drop the keyboard's place to the top of the page), so the press is turned away here.
    if (!changes || saving) return;
    const sent = ticked;
    setSaving(true);
    setStatus('');
    try {
      const result = await Effect.runPromise(call<{ added: string[]; removed: string[]; tooLow: string[]; skills: string[]; view: View }>(api, {
        method: 'POST',
        body: JSON.stringify({ add, remove, skills: Object.fromEntries(skillChanges.map((p) => [p.id, pasted[p.id]])) }),
      }));
      setView(result.view);
      // The pasted levels that were sent are saved now: kept, they would offer to put an old level back after a
      // later change. One pasted while the save was on its way stays.
      const sentSkills = pasted;
      setPasted((now) => Object.fromEntries(Object.entries(now).filter(([prof, level]) => sentSkills[prof as ProfessionId] !== level)));
      // What the Worker kept, with anything ticked or unticked while the save was on its way put back on top.
      const now = latest.current;
      const kept = new Set(result.view.character.recipes);
      const next = new Set(kept);
      for (const r of now) if (!sent.has(r)) next.add(r);
      for (const r of sent) if (!now.has(r)) next.delete(r);
      setTicked(next);
      // With more waiting, the bar goes on counting what's left to save rather than saying it's all saved.
      if (next.size !== kept.size || [...next].some((r) => !kept.has(r))) return;
      const parts = [
        result.skills.length && `updated ${result.skills.join(', ')}`,
        result.added.length && `logged ${result.added.length}`,
        result.removed.length && `took off ${result.removed.length}`,
        result.tooLow.length && `skipped ${result.tooLow.length} that need more skill`,
      ].filter(Boolean);
      setStatus(`Saved: ${parts.join(', ') || 'nothing changed'}.`);
      setNotes([]);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setError('expired');
      else if (e instanceof ApiError && e.status === 403) setStatus(e.message);
      else setStatus('Couldn’t save. Try again in a moment.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <header className="topbar">
        <Wordmark />
      </header>
      <main className="page craft craft-edit">
        <h1 className="title">{character.name}’s recipes</h1>
        <p className="lede-small">
          {view.guildName ? `${view.guildName} · ` : ''}Tick what {character.name} knows. Trainer recipes aren’t here:
          they count from the skill.
        </p>
        {essentials.length > 0 && (
          <p className="hint" data-essentials>
            Essentials: {essentialsTicked} of {essentials.length} ticked. Start there; the rest is one click away.
          </p>
        )}
        <input
          className="craft-paste"
          type="text"
          placeholder="paste from the game"
          value={pasteText}
          onChange={(e) => paste(e.target.value)}
          aria-label="Paste from the game"
          autoComplete="off"
          spellCheck={false}
        />
        {pasteError && (
          <p className="hint craft-paste-note" role="alert" data-paste-error>
            {pasteError}
          </p>
        )}
        {held && (
          <div className="craft-paste-note" role="alert" data-paste-name>
            <p className="hint">
              That text is from {held.name}, and this page is {character.name}’s. Use it only if it’s the same character.
            </p>
            <div className="button-row">
              <button type="button" className="button" onClick={() => take(held.applied)}>
                use it anyway
              </button>
              <button type="button" className="text-button" onClick={() => paste('')}>
                cancel
              </button>
            </div>
          </div>
        )}
        {notes.length > 0 && (
          <ul className="craft-paste-note craft-paste-list" data-paste-notes>
            {notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        )}
        <input
          className="craft-search"
          type="search"
          placeholder="filter, like “mooncloth”"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Filter recipes"
        />
        {groups.map(({ prof, all, essential, rest }) => {
          const restAll = all.filter((r) => !isEssential(r));
          const restTicked = restAll.filter((r) => ticked.has(r.id)).length;
          return (
            <section key={prof.id} className="craft-group" data-prof={prof.id}>
              <h2 className="section-title">
                {prof.name}{' '}
                <span className="craft-meta">
                  {pasted[prof.id] ?? character.skills[prof.id]} · {all.filter((r) => ticked.has(r.id)).length} of {all.length} ticked
                </span>
              </h2>
              {essential.length > 0 && <Ticks list={essential} ticked={ticked} onToggle={toggle} />}
              {rest.length > 0 && (
                <details className="craft-rest" open={filtering || undefined}>
                  <summary>
                    show the rest · {restTicked} of {restAll.length} ticked
                  </summary>
                  <Ticks list={rest} ticked={ticked} onToggle={toggle} />
                </details>
              )}
              {essential.length === 0 && rest.length === 0 && (
                <p className="hint">{all.length ? 'Nothing matches the filter.' : 'Nothing to log yet at this skill.'}</p>
              )}
            </section>
          );
        })}
        <div className="craft-save">
          <div>
            <span role="status">{status || (changes ? `${changes} change${changes === 1 ? '' : 's'} to save` : 'No changes')}</span>
            <button type="button" className={`button${changes ? ' primary' : ''}`} aria-disabled={!changes || saving} onClick={save}>
              {saving ? 'saving…' : 'save'}
            </button>
          </div>
        </div>
      </main>
    </>
  );
}

function Ticks({ list, ticked, onToggle }: { list: Recipe[]; ticked: Set<number>; onToggle: (id: number) => void }) {
  return (
    <ul className="craft-ticks">
      {list.map((r) => (
        <li key={r.id}>
          <label>
            <input type="checkbox" checked={ticked.has(r.id)} onChange={() => onToggle(r.id)} data-recipe={r.id} />
            <span>{recipeLabel(r)}</span>
            <span className="craft-meta">
              {r.skill} · {howLearned(r, LEARNED)}
            </span>
          </label>
        </li>
      ))}
    </ul>
  );
}
