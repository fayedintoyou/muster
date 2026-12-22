import { useEffect, useRef, useState, type Dispatch, type DragEvent, type SetStateAction } from 'react';
import type { Person, Poll } from '../core/types';
import { ROLES, classLabel, rolesFor } from '../core/classes';
import { formatDuration } from '../core/format';
import { notLinked } from '../core/linked';
import type { Spot, Team } from '../core/team';
import { flexRoles, primaryRole, specsLeading } from '../core/teamview';
import { moveChoice } from './moveChoice';
import { ClassName, ClassPicker } from './ClassPicker';
import { Composition } from './Composition';
import { RoleIcon } from './icons';
import { PersonForm } from './Organizer';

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
 * "remove" takes one off; with a mouse a row can be dragged across instead. Someone who plays a second role
 * moves to its column by their "flex" button or by a drag onto it, which selects that spec for this team. A role
 * or a team over its count is allowed, and says so.
 */
/** How many empty seats a short column draws; a 40's DPS column doesn't need twenty-six of them. */
const OPEN_SHOWN = 3;

export function RosterEditor({
  people,
  members,
  setMembers,
  inherited,
  parentTeam,
  viaSub,
  elsewhereOf,
  slot,
  classes,
  size,
  want,
  poll,
  spots,
  setSpots,
  addPerson,
  usesDiscord,
  onMain,
}: {
  people: Person[];
  /** Added to this team directly. */
  members: string[];
  setMembers: Dispatch<SetStateAction<string[]>>;
  /** On the team through a sub-group: shown on the roster, not removable here. */
  inherited: ReadonlySet<string>;
  parentTeam?: Team;
  viaSub: (id: string) => string[];
  elsewhereOf: (id: string) => string[];
  slot: number;
  classes: string[];
  /** The raid's size, when chosen, and the seats it wants in each role. */
  size: number | null | undefined;
  want: Record<string, number> | null;
  poll: Poll;
  /** Seats held for someone not in the hub yet, drawn in their role's column. */
  spots: Spot[];
  setSpots: Dispatch<SetStateAction<Spot[]>>;
  /** Adds someone to the hub, for them to claim later; resolves to their id. */
  addPerson: (input: { name: string; cls?: string; specs?: string[]; note?: string; level60?: boolean }) => Promise<string>;
  /** The hub has linked Discord, so someone who hasn't is worth a tag. */
  usesDiscord: boolean;
  /** Someone's specs in a new order, the first for this team: they move to that role's column. */
  onMain: (id: string, specs: string[]) => void;
}) {
  const [query, setQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [showOthers, setShowOthers] = useState(false);
  const [drag, setDrag] = useState<Drag | null>(null);
  // The column a held person is over, when it's one they'd move to.
  const [overCol, setOverCol] = useState<string | null>(null);
  const [said, setSaid] = useState('');
  // A seat being made, the seat the next person picked goes in, and a person being added by name (for that seat, if any).
  const [placing, setPlacing] = useState<{ role: string; cls: string; specs: string[] } | null>(null);
  const [filling, setFilling] = useState<string | null>(null);
  const [naming, setNaming] = useState<{ spot: Spot | null } | null>(null);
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
  // Sub-groups start with the parent’s direct roster. A search must not silently widen it.
  const outside = (id: string) => parentTeam ? !parentTeam.members.includes(id) : elsewhereOf(id).length > 0;
  const hiddenCount = candidates.filter((p) => outside(p.id)).length;
  const pool = candidates
    .filter((p) => showOthers || (!parentTeam && needle) || !outside(p.id))
    .sort((a, b) => Number(outside(a.id)) - Number(outside(b.id)) || byFreeHours(a, b));
  const subgroupOnly = roster.filter((p) => !members.includes(p.id));

  const dragged = drag ? people.find((p) => p.id === drag.id) : undefined;
  // The specs that would put the held person in this column, when it isn't the one they're counted under now.
  const moveTo = (p: Person | undefined, role: string) => (p && primaryRole(p) !== role ? specsLeading(p, role) : null);
  // Where a held person lands: from the pool, the column they're over if they play it, else their own; from
  // the roster, every other column they play.
  const landing = drag?.from === 'pool' && dragged ? (overCol ?? primaryRole(dragged)) : null;
  const lands = (role: string) => (drag?.from === 'roster' ? moveTo(dragged, role) !== null : landing === role);
  const cols = [...ROLES, ...(roster.some((p) => primaryRole(p) === 'other') || landing === 'other' ? ['other'] : [])];
  const over = size ? Math.max(0, roster.length - size) : 0;

  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? 'someone';
  const spotName = (spot: Spot) => (spot.cls ? classLabel(spot.cls, spot.specs) : spot.role);
  // Someone goes on the roster, and the seat they took, if any, is no longer open.
  const place = (id: string, name: string, spot: Spot | null) => {
    setMembers((list) => (list.includes(id) ? list : [...list, id]));
    if (spot) setSpots((list) => list.filter((s) => s.id !== spot.id));
    setFilling(null);
    setSaid(spot ? `${name} took the ${spotName(spot)} spot` : `added ${name}`);
  };
  const add = (id: string) => {
    if (isOn(id)) return;
    const taking = spots.find((s) => s.id === filling) ?? null;
    if (taking) return place(id, nameOf(id), taking);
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
  }, [members, people]);

  const startDrag = (id: string, from: Drag['from']) => (e: DragEvent) => {
    e.dataTransfer.setData('text/plain', id);
    e.dataTransfer.effectAllowed = 'move';
    setDrag({ id, from });
  };
  const endDrag = () => {
    setDrag(null);
    setOverCol(null);
  };
  const main = (p: Person, role: string, specs: string[]) => {
    refocus.current = `${p.id}/flex`;
    onMain(p.id, specs);
    setSaid(`${p.name} moved to ${ROLE_TITLES[role] ?? role}, ${specs[0]} on this team`);
  };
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
      endDrag();
      act(id);
    },
  });
  // A role's column takes someone who plays it as a second spec: from the roster they change column, from the
  // pool they join in it. Anyone else held over it falls through to the roster as a whole.
  const dropsOnCol = (role: string) => ({
    onDragOver: (e: DragEvent) => {
      const can = moveTo(dragged, role) !== null;
      if (drag?.from === 'pool') setOverCol(can ? role : null);
      if (!can) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
    },
    onDrop: (e: DragEvent) => {
      const specs = moveTo(dragged, role);
      if (!drag || !dragged || !specs) return;
      e.preventDefault();
      e.stopPropagation();
      const from = drag.from;
      endDrag();
      if (from === 'pool') add(dragged.id);
      main(dragged, role, specs);
    },
  });

  return (
    <div className="team-pick-grid">
      <fieldset className="field team-roster-edit">
        <legend>
          Who’s on it?{' '}
          <span>
            {size ? `${roster.length} of ${size}` : `${roster.length} picked`}
            {over > 0 && <span className="team-over">{` · ${over} over`}</span>}
            {spots.length > 0 && ` + ${spots.length} open`}
          </span>
        </legend>
        {roster.some((p) => p.specs.length > 1) && (
          <p className="hint">Flex changes apply only to this team. Other teams and player profiles stay the same.</p>
        )}
        {subgroupOnly.length > 0 && (
          <p className="hint">
            {roster.length - subgroupOnly.length} direct + {subgroupOnly.length} only in sub-groups. Each player counts once.
          </p>
        )}
        {roster.length > 0 && <Composition people={roster} classes={classes} />}
        <div className="team-pick-roles" ref={rosterRef} {...dropsOn('pool', add)}>
          {cols.map((role) => {
            const rows = roster.filter((p) => primaryRole(p) === role);
            const target = want && role in want ? want[role] : undefined;
            const short = target !== undefined && rows.length < target;
            const extra = target !== undefined && size ? Math.max(0, rows.length - target) : 0;
            return (
              <section key={role} className="team-pick-col" data-role={role} data-landing={lands(role)} aria-label={ROLE_TITLES[role] ?? role} {...dropsOnCol(role)}>
                <h4 className="team-role-head">
                  <RoleIcon role={role} />
                  <span>{ROLE_TITLES[role] ?? role}</span>
                  <span className={extra ? 'team-role-count team-role-over' : short ? 'team-role-count team-role-short' : 'team-role-count'}>
                    {rows.length}
                    {target !== undefined && (target > 0 || extra > 0) ? `/${target}` : ''}
                    {extra > 0 && ` · ${extra} over`}
                  </span>
                </h4>
                <ul className="team-pick">
                  {rows.map((p) => {
                    const mine = members.includes(p.id);
                    const via = mine ? [] : viaSub(p.id);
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
                            {notLinked(p, usesDiscord) && <span className="unlinked-tag">not linked</span>}
                            {flexRoles(p, role).map((r) => {
                              const specs = specsLeading(p, r);
                              return (
                                specs && (
                                  <button
                                    key={r}
                                    type="button"
                                    className="flex-tag flex-swap"
                                    data-pick={`${p.id}/flex`}
                                    aria-label={`use ${specs[0]} for ${p.name} on this team`}
                                    onClick={() => main(p, r, specs)}
                                  >
                                    flex {r} ⇄
                                  </button>
                                )
                              );
                            })}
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
                  {spots
                    .filter((spot) => spot.role === role)
                    .map((spot) => (
                      <li
                        key={spot.id}
                        className="pick-spot"
                        data-spot={spot.id}
                        data-filling={filling === spot.id || undefined}
                        onDragOver={(e) => {
                          if (drag?.from !== 'pool') return;
                          e.preventDefault();
                          e.dataTransfer.dropEffect = 'move';
                        }}
                        onDrop={(e) => {
                          if (drag?.from !== 'pool') return;
                          e.preventDefault();
                          e.stopPropagation();
                          const id = drag.id;
                          // Taking a seat in their second role's column makes that their role, as the column's mark says.
                          const specs = moveTo(dragged, spot.role);
                          endDrag();
                          place(id, nameOf(id), spot);
                          if (dragged && specs) main(dragged, spot.role, specs);
                        }}
                      >
                        <span className="pick-who">
                          <span className="pick-meta">
                            <span className="muted">open</span>
                            {spot.cls && <ClassName cls={spot.cls} specs={spot.specs} spec="" />}
                          </span>
                        </span>
                        <span className="pick-spot-actions">
                          <button
                            type="button"
                            className="text-button"
                            aria-pressed={filling === spot.id}
                            aria-label={`fill the ${spotName(spot)} spot`}
                            onClick={() => setFilling(filling === spot.id ? null : spot.id)}
                          >
                            {filling === spot.id ? 'cancel' : 'fill'}
                          </button>
                          <button
                            type="button"
                            className="text-button"
                            aria-label={`remove the ${spotName(spot)} spot`}
                            onClick={() => {
                              setSpots((list) => list.filter((s) => s.id !== spot.id));
                              if (filling === spot.id) setFilling(null);
                              setSaid(`removed the ${spotName(spot)} spot`);
                            }}
                          >
                            remove
                          </button>
                        </span>
                      </li>
                    ))}
                  {/* A seat still to fill is drawn as an empty row, so a short column shows its gap and where a drop lands. */}
                  {Array.from({ length: Math.min(OPEN_SHOWN, Math.max(0, (target ?? 0) - rows.length - spots.filter((x) => x.role === role).length)) }, (_, i) => (
                    <li key={`open-${i}`} className="pick-open" aria-hidden="true" />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
        {roster.length === 0 && !want && spots.length === 0 && <p className="empty">No one yet.</p>}
        {placing ? (
          <div className="team-spot-form">
            <div className="segmented" role="radiogroup" onKeyDown={moveChoice} aria-label="Role to hold">
              {ROLES.filter((r) => poll.roles.includes(r)).map((r) => (
                <button
                  key={r}
                  type="button"
                  role="radio"
                  tabIndex={placing.role === r ? 0 : -1}
                  aria-checked={placing.role === r}
                  onClick={() => setPlacing({ role: r, cls: '', specs: [] })}
                >
                  {r}
                </button>
              ))}
            </div>
            {poll.classes.length > 0 && (
              <ClassPicker
                classes={poll.classes}
                role={placing.role}
                cls={placing.cls}
                specs={placing.specs}
                idPrefix="spot"
                onChange={(cls, specs) => setPlacing({ ...placing, cls, specs })}
              />
            )}
            <div className="team-actions">
              <button
                type="button"
                className="button small primary"
                onClick={() => {
                  setSpots((list) => [...list, { id: Math.random().toString(36).slice(2, 10), role: placing.role, cls: placing.cls, specs: placing.specs }]);
                  setSaid(`added an open ${placing.role} spot`);
                  setPlacing(null);
                }}
              >
                add spot
              </button>
              <button type="button" className="text-button" onClick={() => setPlacing(null)}>
                cancel
              </button>
            </div>
          </div>
        ) : (
          (size ? roster.length + spots.length < size : spots.length < 10) && (
            <button
              type="button"
              className="text-button team-spot-open"
              onClick={() => setPlacing({ role: ROLES.find((r) => poll.roles.includes(r)) ?? 'dps', cls: '', specs: [] })}
            >
              add a placeholder
            </button>
          )
        )}
      </fieldset>
      <section className="team-pool" aria-label="Add people" data-landing={drag?.from === 'roster'} {...dropsOn('roster', (id) => remove(id, roster))}>
        <h4 className="team-pool-head">{filling ? `Fill the ${spotName(spots.find((x) => x.id === filling)!)} spot` : 'Add people'}</h4>
        {parentTeam && <p className="hint">{showOthers ? <>Players you add also count on {parentTeam.name}.</> : <>Showing members of {parentTeam.name}.</>}</p>}
        {(!parentTeam || showOthers) && (naming ? (
          <PersonForm
            poll={poll}
            nested
            preset={naming.spot ? { cls: naming.spot.cls, specs: naming.spot.specs } : undefined}
            submitLabel="add"
            onCancel={() => setNaming(null)}
            onSubmit={async (input) => {
              const name = (input.name ?? '').trim();
              const id = await addPerson({ ...input, name });
              place(id, name, naming.spot);
              setNaming(null);
            }}
          />
        ) : (
          <button
            type="button"
            className="text-button team-pool-new"
            onClick={() => setNaming({ spot: spots.find((x) => x.id === filling) ?? null })}
          >
            add someone
          </button>
        ))}
        {(parentTeam || people.length >= 6) && (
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
        {(parentTeam || (!needle && hiddenCount > 0)) && (
          <button type="button" className="toggle team-pick-others" aria-pressed={showOthers} onClick={() => setShowOthers(!showOthers)}>
            {parentTeam ? 'include whole guild' : `include other teams (${hiddenCount})`}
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
                        {parentTeam && outside(p.id) && <span className="muted">outside {parentTeam.name}</span>}
                        {elsewhere.length > 0 && <span className="muted">on {elsewhere.join(', ')}</span>}
                      </span>
                    </span>
                    <span className="pick-add-word" aria-hidden="true">
                      {filling ? 'fill' : 'add'}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {pool.length === 0 &&
          (parentTeam && !showOthers ? (
            <p className="empty">{needle || roleFilter !== 'all' ? 'No matches' : 'No one left to add'} on {parentTeam.name}.</p>
          ) : people.length === 0 ? (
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
