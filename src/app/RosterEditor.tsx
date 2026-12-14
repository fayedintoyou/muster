import { useEffect, useRef, useState, type Dispatch, type DragEvent, type SetStateAction } from 'react';
import type { Person } from '../core/types';
import { ROLES, rolesFor } from '../core/classes';
import { formatDuration } from '../core/format';
import { primaryRole } from '../core/teamview';
import { moveChoice } from './moveChoice';
import { ClassName } from './ClassPicker';
import { Composition } from './Composition';
import { RoleIcon } from './icons';

export const ROLE_TITLES: Record<string, string> = { tank: 'Tanks', healer: 'Healers', dps: 'DPS', other: 'Unassigned role' };

/** Hours marked available, which helps when picking people who play a lot. */
export function freeHours(p: Person, slot: number): string {
  if (Object.keys(p.marks).length === 0) return 'no hours yet';
  const n = Object.values(p.marks).filter((m) => m === 2).length;
  return n ? `${formatDuration(n * slot)} free` : 'only if needed';
}

/** Who is likeliest to say yes: most hours free, then most hours if needed, then by name. */
function byFreeHours(a: Person, b: Person): number {
  const count = (p: Person, mark: number) => Object.values(p.marks).filter((m) => m === mark).length;
  return count(b, 2) - count(a, 2) || count(b, 1) - count(a, 1) || a.name.localeCompare(b.name);
}

/** Drag works with a mouse or a pen; on touch it fights scrolling, so a tap does the job. */
function useFinePointer(): boolean {
  const query = '(pointer: fine)';
  const [fine, setFine] = useState(() => typeof matchMedia === 'function' && matchMedia(query).matches);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const list = matchMedia(query);
    const on = () => setFine(list.matches);
    list.addEventListener('change', on);
    return () => list.removeEventListener('change', on);
  }, []);
  return fine;
}

type Drag = { id: string; from: 'pool' | 'roster' };

/**
 * Who is on a team, and who could be added, as two separate lists. The roster is the team now, in role
 * columns; the pool is everyone else, most hours free first. A tap on a pool row adds that person, a tap on
 * "remove" takes one off; with a mouse a row can be dragged across instead.
 */
/** How many empty seats a short column draws; a 40's DPS column doesn't need twenty-six of them. */
const OPEN_SHOWN = 3;

export function RosterEditor({
  people,
  members,
  setMembers,
  inherited,
  viaSub,
  elsewhereOf,
  slot,
  classes,
  size,
  want,
}: {
  people: Person[];
  /** Added to this team directly. */
  members: string[];
  setMembers: Dispatch<SetStateAction<string[]>>;
  /** On the team through a sub-group: shown on the roster, not removable here. */
  inherited: ReadonlySet<string>;
  viaSub: (id: string) => string[];
  elsewhereOf: (id: string) => string[];
  slot: number;
  classes: string[];
  /** The raid's size, when chosen, and the seats it wants in each role. */
  size: number | null | undefined;
  want: Record<string, number> | null;
}) {
  const [query, setQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [showOthers, setShowOthers] = useState(false);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [said, setSaid] = useState('');
  const fine = useFinePointer();
  const rosterRef = useRef<HTMLDivElement>(null);
  const poolRef = useRef<HTMLUListElement>(null);
  // Where focus goes once a row has left its list, so a keyboard user carries on from the same place.
  const refocus = useRef<string | null>(null);

  const isOn = (id: string) => inherited.has(id) || members.includes(id);
  const roster = people.filter((p) => isOn(p.id)).sort((a, b) => a.name.localeCompare(b.name));
  const needle = query.trim().toLowerCase();
  const candidates = people.filter((p) => {
    if (isOn(p.id)) return false;
    if (roleFilter !== 'all') {
      const roles = p.cls && p.specs.length > 0 ? rolesFor(p.cls, p.specs) : p.roles;
      if (!roles.includes(roleFilter)) return false;
    }
    if (!needle) return true;
    return `${p.name} ${p.cls} ${p.specs.join(' ')} ${p.spec}`.toLowerCase().includes(needle);
  });
  // People on another team stay out of the way until asked for, or looked up by name. The count is of those
  // the toggle would bring in under the role being looked at.
  const hiddenCount = needle ? 0 : candidates.filter((p) => elsewhereOf(p.id).length > 0).length;
  const pool = candidates
    .filter((p) => showOthers || needle || elsewhereOf(p.id).length === 0)
    // Those on no team first, each group with the most hours free first.
    .sort((a, b) => Number(elsewhereOf(a.id).length > 0) - Number(elsewhereOf(b.id).length > 0) || byFreeHours(a, b));

  const dragged = drag ? people.find((p) => p.id === drag.id) : undefined;
  const landing = drag?.from === 'pool' && dragged ? primaryRole(dragged) : null;
  const cols = [...ROLES, ...(roster.some((p) => primaryRole(p) === 'other') || landing === 'other' ? ['other'] : [])];

  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? 'someone';
  const add = (id: string) => {
    if (isOn(id)) return;
    const at = pool.findIndex((p) => p.id === id);
    // The next person in the pool, or, with the pool emptied, the one just added, now a row of the roster.
    refocus.current = (pool[at + 1] ?? pool[at - 1])?.id ?? id;
    setMembers((list) => (list.includes(id) ? list : [...list, id]));
    setSaid(`added ${nameOf(id)}`);
  };
  const remove = (id: string, list: Person[]) => {
    if (!members.includes(id)) return;
    // The next row down the screen that can itself be removed; with none left, the person's new row in the pool.
    const shown = cols.flatMap((role) => list.filter((p) => primaryRole(p) === role)).filter((p) => members.includes(p.id));
    const at = shown.findIndex((p) => p.id === id);
    refocus.current = (shown[at + 1] ?? shown[at - 1])?.id ?? id;
    setMembers((all) => all.filter((m) => m !== id));
    setSaid(inherited.has(id) ? `${nameOf(id)} is still on through a sub-group` : `removed ${nameOf(id)}`);
  };
  useEffect(() => {
    const id = refocus.current;
    if (id === null) return;
    refocus.current = null;
    const next = [...(rosterRef.current?.querySelectorAll<HTMLElement>('[data-pick]') ?? []), ...(poolRef.current?.querySelectorAll<HTMLElement>('[data-pick]') ?? [])];
    next.find((e) => e.dataset.pick === id)?.focus({ preventScroll: true });
  }, [members]);

  const startDrag = (id: string, from: Drag['from']) => (e: DragEvent) => {
    e.dataTransfer.setData('text/plain', id);
    e.dataTransfer.effectAllowed = 'move';
    setDrag({ id, from });
  };
  const endDrag = () => setDrag(null);
  const dropsOn = (from: Drag['from'], act: (id: string) => void) => ({
    onDragOver: (e: DragEvent) => {
      if (drag?.from === from) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
      }
    },
    onDrop: (e: DragEvent) => {
      if (drag?.from !== from) return;
      e.preventDefault();
      const id = drag.id;
      setDrag(null);
      act(id);
    },
  });

  return (
    <div className="team-pick-grid">
      <fieldset className="field team-roster-edit">
        <legend>
          Who’s on it?{' '}
          <span>
            {size ? `${roster.length} of ${size}` : `${roster.length} picked`}
            {inherited.size > 0 && ` (${inherited.size} via sub-groups)`}
          </span>
        </legend>
        {roster.length > 0 && <Composition people={roster} classes={classes} />}
        <div className="team-pick-roles" ref={rosterRef} {...dropsOn('pool', add)}>
          {cols.map((role) => {
            const rows = roster.filter((p) => primaryRole(p) === role);
            const target = want && role in want ? want[role] : undefined;
            const short = target !== undefined && rows.length < target;
            return (
              <section key={role} className="team-pick-col" data-role={role} data-landing={landing === role} aria-label={ROLE_TITLES[role] ?? role}>
                <h4 className="team-role-head">
                  <RoleIcon role={role} />
                  <span>{ROLE_TITLES[role] ?? role}</span>
                  <span className={short ? 'team-role-count team-role-short' : 'team-role-count'}>
                    {rows.length}
                    {target !== undefined && target > 0 ? `/${target}` : ''}
                  </span>
                </h4>
                <ul className="team-pick">
                  {rows.map((p) => {
                    const via = viaSub(p.id);
                    const mine = members.includes(p.id);
                    return (
                      <li
                        key={p.id}
                        data-person={p.id}
                        draggable={fine && mine}
                        onDragStart={fine && mine ? startDrag(p.id, 'roster') : undefined}
                        onDragEnd={endDrag}
                      >
                        <span className="pick-who">
                          <span className="person-name">{p.name}</span>
                          <span className="pick-meta">
                            <ClassName cls={p.cls} specs={p.specs} spec={p.spec} />
                            {via.length > 0 && <span className="subgroup-tag">via {via.join(', ')}</span>}
                          </span>
                        </span>
                        {mine && (
                          <button
                            type="button"
                            className="text-button pick-remove"
                            data-pick={p.id}
                            aria-label={`remove ${p.name}`}
                            onClick={() => remove(p.id, roster)}
                          >
                            remove
                          </button>
                        )}
                      </li>
                    );
                  })}
                  {/* A seat still to fill is drawn as an empty row, so a short column shows its gap and where a drop lands. */}
                  {Array.from({ length: Math.min(OPEN_SHOWN, Math.max(0, (target ?? 0) - rows.length)) }, (_, i) => (
                    <li key={`open-${i}`} className="pick-open" aria-hidden="true" />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
        {roster.length === 0 && !want && <p className="empty">No one yet.</p>}
      </fieldset>
      <section className="team-pool" aria-label="Add people" data-landing={drag?.from === 'roster'} {...dropsOn('roster', (id) => remove(id, roster))}>
        <h4 className="team-pool-head">Add people</h4>
        {people.length >= 6 && (
          <div className="team-pick-filter">
            <input
              type="search"
              aria-label="Filter guild members"
              placeholder="Filter by name or class…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              // Enter in a filter would otherwise save the whole team.
              onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
            />
            <div className="segmented small" role="radiogroup" onKeyDown={moveChoice} aria-label="Filter by role">
              {(['all', ...ROLES] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  role="radio"
                  tabIndex={roleFilter === r ? 0 : -1}
                  aria-checked={roleFilter === r}
                  onClick={() => setRoleFilter(r)}
                >
                  {r}
                </button>
              ))}
            </div>
          </div>
        )}
        {hiddenCount > 0 && (
          <button type="button" className="toggle team-pick-others" aria-pressed={showOthers} onClick={() => setShowOthers(!showOthers)}>
            include other teams ({hiddenCount})
          </button>
        )}
        {pool.length > 0 && (
          <ul className="team-pool-list" ref={poolRef}>
            {pool.map((p) => {
              const elsewhere = elsewhereOf(p.id);
              return (
                <li key={p.id} draggable={fine} onDragStart={fine ? startDrag(p.id, 'pool') : undefined} onDragEnd={endDrag}>
                  {/* Named for what it does; what a person chooses by (spec, hours, other team) is its description. */}
                  <button type="button" className="pick-add" data-pick={p.id} aria-label={`add ${p.name}`} aria-describedby={`pool-${p.id}`} onClick={() => add(p.id)}>
                    <span className="pick-who">
                      <span className="person-name">{p.name}</span>
                      <span className="pick-meta" id={`pool-${p.id}`}>
                        <ClassName cls={p.cls} specs={p.specs} spec={p.spec} />
                        <span className="muted">{freeHours(p, slot)}</span>
                        {elsewhere.length > 0 && <span className="muted">on {elsewhere.join(', ')}</span>}
                      </span>
                    </span>
                    <span className="pick-add-word" aria-hidden="true">
                      add
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {pool.length === 0 &&
          (people.length === 0 ? (
            <p className="empty">No one on the roster yet.</p>
          ) : candidates.length === 0 && (needle || roleFilter !== 'all') ? (
            <p className="empty">No one matches that filter.</p>
          ) : (
            hiddenCount === 0 && <p className="empty">No one left to add.</p>
          ))}
        <span className="visually-hidden" role="status">
          {said}
        </span>
      </section>
    </div>
  );
}
