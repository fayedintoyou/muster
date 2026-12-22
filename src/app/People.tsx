import { useState } from 'react';
import type { Person } from '../core/types';
import { formatDuration } from '../core/format';
import type { Crafter } from '../core/crafting/hub';
import { PROFESSIONS } from '../core/crafting/types';
import { ClassName } from './ClassPicker';

// Who's answered. Untick someone to leave them out of the glow and the best times (a bench, an alt);
// mark someone "must come" (the raid leader, the only tank) and best times only offers windows with them.
// Once you've answered, each person says how long they're free when you are, and "show" traces their
// times on the grid (pointing at a row does the same on a desktop).

const PROFESSION_NAME: Record<string, string> = Object.fromEntries(PROFESSIONS.map((p) => [p.id, p.name]));

/** `Alchemy 300 · Tailoring 285 · Brakka: Enchanting 300`: a person's own, then each alt's or other character's under its name.
 *  A line that wraps breaks after a dot, never before one, and never between a profession and its level (no-break spaces). */
const DOT = '\u00a0· ';
function craftersLine(person: Person, crafters: Crafter[]): string {
  return crafters
    .flatMap((c) => {
      // An alt the hub has since lost has no name to show it under, until the next answer drops it.
      const label = c.name ?? (c.alt === undefined ? undefined : person.alts.find((a) => a.id === c.alt)?.name);
      if (c.alt !== undefined && label === undefined) return [];
      const profs = c.profs.map(([id, skill]) => `${PROFESSION_NAME[id]}\u00a0${skill}`).join(DOT);
      return [label === undefined ? profs : `${label}:\u00a0${profs}`];
    })
    .join(DOT);
}

export function People({
  people,
  crafters,
  meId,
  excluded,
  required,
  onExclude,
  onRequire,
  onHighlight,
  pinned,
  onPin,
  withYou,
  canRemove,
  onRemove,
}: {
  people: Person[];
  /** Each person's primary professions, by their id, from the crafting of the server the hub is connected to. */
  crafters?: Record<string, Crafter[]>;
  meId?: string;
  excluded: ReadonlySet<string>;
  required: ReadonlySet<string>;
  onExclude: (id: string, out: boolean) => void;
  onRequire: (id: string, must: boolean) => void;
  onHighlight: (id: string | null) => void;
  pinned: string | null;
  onPin: (id: string | null) => void;
  /** Minutes each other person is free when you are, once you've answered. */
  withYou?: ReadonlyMap<string, number>;
  canRemove: (id: string) => boolean;
  onRemove: (id: string) => Promise<void>;
}) {
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState('');

  if (people.length === 0) {
    return <p className="empty">Share the link to invite your guild.</p>;
  }

  return (
    <div className="people">
      <ul className="people-list">
        {people.map((p) => {
          const marked = Object.keys(p.marks).length;
          const out = excluded.has(p.id);
          const must = required.has(p.id);
          const crafts = crafters?.[p.id] ? craftersLine(p, crafters[p.id]) : '';
          const shared = p.id === meId || marked === 0 ? undefined : withYou?.get(p.id);
          return (
            <li
              key={p.id}
              data-out={out || undefined}
              onPointerEnter={(e) => e.pointerType === 'mouse' && onHighlight(p.id)}
              onPointerLeave={() => onHighlight(null)}
            >
              <label className="person-count">
                <input type="checkbox" checked={!out} onChange={(e) => onExclude(p.id, !e.target.checked)} />
                <span className="person-name">
                  {p.name}
                  {p.id === meId && <span className="muted"> (you)</span>}
                </span>
              </label>
              <span className="person-meta">
                {p.roles.length > 0 && <span className="person-roles">{p.roles.join(', ')}</span>}
                <ClassName cls={p.cls} specs={p.specs} spec={p.spec} />
                {crafts && <span className="person-crafts">{crafts}</span>}
                {p.level60 === false && <span className="levelling">levelling</span>}
                {marked === 0 && <span className="muted">no times yet</span>}
                {shared !== undefined && (
                  <span className="with-you" data-none={shared === 0 || undefined}>
                    {shared === 0 ? 'never free when you are' : `${formatDuration(shared)} with you`}
                  </span>
                )}
              </span>
              {p.note && <p className="person-note">{p.note}</p>}
              <span className="person-actions">
                {marked > 0 && (
                  <button
                    type="button"
                    className="toggle quiet"
                    aria-pressed={pinned === p.id}
                    onClick={() => onPin(pinned === p.id ? null : p.id)}
                    title={`Trace ${p.id === meId ? 'your' : `${p.name}’s`} times on the grid`}
                    aria-label={`show ${p.id === meId ? 'your' : `${p.name}’s`} times`}
                  >
                    show
                  </button>
                )}
                <button
                  type="button"
                  className="toggle quiet"
                  aria-pressed={must}
                  disabled={out}
                  onClick={() => onRequire(p.id, !must)}
                  title={`Only show best times ${p.name} can make`}
                >
                  must come
                </button>
                {canRemove(p.id) &&
                  (confirming === p.id ? (
                    <span className="confirm">
                      <button
                        type="button"
                        className="text-button danger"
                        onClick={() => {
                          setError('');
                          onRemove(p.id)
                            .then(() => setConfirming(null))
                            .catch((err) => setError(err instanceof Error ? err.message : String(err)));
                        }}
                      >
                        remove {p.id === meId ? 'my answers' : p.name}
                      </button>
                      <button type="button" className="text-button" onClick={() => setConfirming(null)}>
                        keep
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => setConfirming(p.id)}
                      aria-label={`Remove ${p.name}`}
                    >
                      remove
                    </button>
                  ))}
              </span>
            </li>
          );
        })}
      </ul>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
