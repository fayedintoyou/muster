import { after } from './runtime';
import * as Effect from 'effect/Effect';
import { moveChoice } from './moveChoice';
import { useContext, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { Person, Poll, PollState } from '../core/types';
import { type Absence, currentAbsences } from '../core/absence';
import { awayNights } from '../core/awayNights';
import { raidsOf } from '../core/event';
import { addDays, dateKey, today } from '../core/time';
import { LIMITS } from '../core/validate';
import { absenceRange, formatDay, plural } from '../core/format';
import { AbsenceEditor, AbsencesContext } from './Absences';
import { api } from './api';
import { navigate } from './App';
import { ClassName, ClassPicker } from './ClassPicker';
import { DiscordPanel } from './DiscordPanel';
import { GameCalendar } from './GameCalendar';
import { PollForm } from './PollForm';
import { useCopied } from './copy';
import { store } from './store';
import './controls.css';

// The organizer's tab, for a browser holding the poll's private link or an officer signed in with
// Discord: who's answered and who hasn't, helping someone who's locked out, adding, changing or removing people,
// closing the poll to new answers, sharing, and changing the poll. Only the maker's link picks officers
// and deletes the poll.

type PeopleFilter = 'all' | 'quiet' | 'unlinked' | 'levelling';

// The tab's three views. All three stay mounted, so a half-written post or a person being edited survives a switch.
const VIEWS = ['discord', 'people', 'hub'] as const;
type View = (typeof VIEWS)[number];

/** The view last open for this poll in this browser tab, so a refresh stays put. */
function savedView(pollId: string): View {
  try {
    const v = sessionStorage.getItem(`muster-org-view-${pollId}`);
    return VIEWS.find((x) => x === v) ?? 'discord';
  } catch {
    return 'discord';
  }
}

export function Organizer({
  state,
  admin,
  maker,
  byLink,
  meId,
  onState,
  onPerson,
  onRemove,
  onAbsences,
}: {
  state: PollState;
  admin: string;
  /** The maker's private link, rather than an officer's sign-in. */
  maker: boolean;
  /** This browser holds the private link itself, so it can copy it; an owner signed in elsewhere doesn't. */
  byLink: boolean;
  meId?: string;
  onState: (s: PollState) => void;
  onPerson: (person: Person) => void;
  onRemove: (id: string) => Promise<void>;
  onAbsences: (personId: string, list: Absence[]) => void;
}) {
  const { poll, people } = state;
  const absences = useContext(AbsencesContext);
  const now = today(poll.tz);
  const current = Object.fromEntries(people.map((p) => [p.id, currentAbsences(absences[p.id], now)] as const));
  const [awayWindow, setAwayWindow] = useState<'soon' | 'all'>('soon');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState(poll.title);
  const [savedTitle, setSavedTitle] = useState(false);
  const [copied, copy] = useCopied();
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<PeopleFilter>('all');
  const [view, setView] = useState<View>(() => savedView(poll.id));
  const addButtonRef = useRef<HTMLButtonElement | null>(null);
  const savedTimer = useRef<(() => void) | undefined>(undefined);
  const quiet = people.filter((p) => Object.keys(p.marks).length === 0);
  const unlinkedCount = people.filter((p) => !p.discord).length;
  const levellingCount = people.filter((p) => p.level60 === false).length;
  const pollLink = `${location.origin}/e/${poll.id}`;
  const adminLink = `${pollLink}#admin=${admin}`;

  useEffect(() => () => savedTimer.current?.(), []);

  useEffect(() => {
    if (copied === 'link') setStatus('Guild link copied.');
    else if (copied === 'admin') setStatus('Private organizer link copied.');
  }, [copied]);

  const filterOptions: { id: PeopleFilter; label: string }[] = [
    { id: 'all', label: `all (${people.length})` },
    ...(quiet.length > 0 ? [{ id: 'quiet' as const, label: `no times (${quiet.length})` }] : []),
    ...(unlinkedCount > 0 ? [{ id: 'unlinked' as const, label: `no discord (${unlinkedCount})` }] : []),
    ...(levellingCount > 0 ? [{ id: 'levelling' as const, label: `levelling (${levellingCount})` }] : []),
  ];
  const activeFilter: PeopleFilter = filterOptions.some((o) => o.id === filter) ? filter : 'all';
  const showPeopleTools = people.length >= 6;
  const query = search.trim().toLowerCase();
  const shownPeople = showPeopleTools
    ? people.filter((p) => {
        if (activeFilter === 'quiet' && Object.keys(p.marks).length > 0) return false;
        if (activeFilter === 'unlinked' && p.discord) return false;
        if (activeFilter === 'levelling' && p.level60 !== false) return false;
        if (!query) return true;
        const haystack = [p.name, p.cls, ...p.specs, p.spec].join(' ').toLowerCase();
        return haystack.includes(query);
      })
    : people;
  const filtered = showPeopleTools && (activeFilter !== 'all' || query.length > 0);

  const openView = (next: View) => {
    setView(next);
    try {
      sessionStorage.setItem(`muster-org-view-${poll.id}`, next);
    } catch {
      // Private windows and blocked site data: the view just isn't remembered.
    }
  };

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="organizer">
      <h2 className="panel-heading">Organizer</h2>
      <div className="segmented org-views" role="tablist" aria-label="Organizer sections" onKeyDown={moveChoice}>
        {VIEWS.map((v) => (
          <button
            key={v}
            type="button"
            role="tab"
            id={`org-tab-${v}`}
            aria-controls={`org-view-${v}`}
            aria-selected={view === v}
            tabIndex={view === v ? 0 : -1}
            onClick={() => openView(v)}
          >
            {v}
          </button>
        ))}
      </div>
      <div className="org-view" id="org-view-discord" role="tabpanel" aria-labelledby="org-tab-discord" hidden={view !== 'discord'}>
        <DiscordPanel state={state} admin={admin} />
      </div>
      <div className="org-view" id="org-view-people" role="tabpanel" aria-labelledby="org-tab-people" hidden={view !== 'people'}>
      <section className="org-section" aria-labelledby="org-people">
        <h3 className="org-title" id="org-people">
          People
          {people.length > 0 && <span className="org-title-count"> ({people.length})</span>}
        </h3>
        {quiet.length > 0 && (
          <p className="hint">
            No times yet: {quiet.map((p) => p.name).join(', ')}.
          </p>
        )}
        {adding ? (
          <PersonForm
            poll={poll}
            submitLabel="add"
            onCancel={() => {
              setAdding(false);
              window.requestAnimationFrame(() => addButtonRef.current?.focus());
            }}
            onSubmit={async (input) => {
              const name = (input.name ?? '').trim();
              onState((await Effect.runPromise(api.addPerson(poll.id, admin, { ...input, name }))).state);
              setAdding(false);
              setStatus(`Added ${name || 'person'}.`);
              window.requestAnimationFrame(() => addButtonRef.current?.focus());
            }}
          />
        ) : (
          <p className="org-add">
            <button ref={addButtonRef} type="button" className="button small" onClick={() => setAdding(true)}>
              add someone
            </button>
            <span className="hint">For a raider who hasn’t answered. They take the name over when they sign in.</span>
          </p>
        )}
        {showPeopleTools && (
          <div className="org-people-tools">
            <label className="visually-hidden" htmlFor="org-people-search">
              Search people
            </label>
            <input
              id="org-people-search"
              type="search"
              className="org-people-search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="search name, class, or spec"
              autoComplete="off"
            />
            {filterOptions.length > 1 && (
              <div className="org-people-filters" role="radiogroup" onKeyDown={moveChoice} aria-label="Filter people">
                {filterOptions.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    className="toggle org-filter-pill"
                    aria-checked={activeFilter === option.id}
                    tabIndex={activeFilter === option.id ? 0 : -1}
                    onClick={() => setFilter(option.id)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            )}
            {filtered && (
              <p className="org-people-shown" aria-live="polite">
                <span>
                  Showing {shownPeople.length} of {people.length}.
                </span>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => {
                    setSearch('');
                    setFilter('all');
                  }}
                >
                  clear filter
                </button>
              </p>
            )}
          </div>
        )}
        {people.length === 0 ? (
          <p className="hint">Share the link to invite people.</p>
        ) : shownPeople.length === 0 ? (
          <p className="hint">No one matches that filter.</p>
        ) : (
          <ul className="org-people">
            {shownPeople.map((p) => (
              <OrgPerson
                key={p.id}
                poll={poll}
                admin={admin}
                person={p}
                isMe={p.id === meId}
                officer={state.officers.includes(p.id)}
                onPerson={onPerson}
                onState={onState}
                onRemove={onRemove}
                onStatus={setStatus}
                absences={current[p.id] ?? []}
                onAbsences={(list) => onAbsences(p.id, list)}
              />
            ))}
          </ul>
        )}
      </section>

      <AwayList
        state={state}
        current={current}
        window={awayWindow}
        onWindow={setAwayWindow}
        onOpen={(id) => {
          setSearch('');
          setFilter('all');
          window.requestAnimationFrame(() => document.getElementById(`org-person-${id}`)?.scrollIntoView({ block: 'center' }));
        }}
      />

      {maker && <Officers state={state} admin={admin} onState={onState} onStatus={setStatus} />}

      </div>
      <div className="org-view" id="org-view-hub" role="tabpanel" aria-labelledby="org-tab-hub" hidden={view !== 'hub'}>
      <GameCalendar state={state} admin={admin} />
      <section className="org-section" aria-labelledby="org-name">
        <h3 className="org-title" id="org-name">
          Guild hub name
        </h3>
        <form
          className="org-rename"
          onSubmit={(e) => {
            e.preventDefault();
            const next = title.trim();
            if (!next || next === poll.title) return;
            void run(async () => {
              onState(await Effect.runPromise(api.update(poll.id, admin, { title: next })));
              setSavedTitle(true);
              setStatus(`Saved guild hub name as ${next}.`);
              savedTimer.current?.();
              savedTimer.current = after(2000, () => setSavedTitle(false));
            });
          }}
        >
          <label className="visually-hidden" htmlFor="org-title-input">
            Guild or schedule name
          </label>
          <input
            id="org-title-input"
            value={title}
            maxLength={LIMITS.title}
            onChange={(e) => {
              setTitle(e.target.value);
              setSavedTitle(false);
            }}
          />
          <button type="submit" className="button small" disabled={busy || !title.trim() || title.trim() === poll.title}>
            {savedTitle ? 'saved' : 'rename'}
          </button>
        </form>
      </section>

      <section className="org-section" aria-labelledby="org-answers">
        <h3 className="org-title" id="org-answers">
          Availability chart
        </h3>
        <p className="org-count">
          {people.length === 0
            ? 'No one on the chart yet.'
            : `${plural(people.length - quiet.length, 'person', 'people')} with times${quiet.length ? `, ${quiet.length} still to mark any` : ''}.`}
        </p>
        <div className="org-closed">
          <p className={poll.closed ? 'org-status' : 'muted'}>
            {poll.closed
              ? 'Closed to new people. People already on the chart can still update their hours.'
              : 'Open: anyone with the link can add themselves.'}
          </p>
          <button
            type="button"
            className="button small"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const nextClosed = !poll.closed;
                onState(await Effect.runPromise(api.update(poll.id, admin, { closed: nextClosed })));
                setStatus(nextClosed ? 'Closed hub to new people.' : 'Opened hub to new people.');
              })
            }
          >
            {poll.closed ? 'open to new people' : 'close to new people'}
          </button>
        </div>
      </section>

      <section className="org-section" aria-labelledby="org-share">
        <h3 className="org-title" id="org-share">
          Sharing
        </h3>
        <p className="org-actions">
          <button type="button" className="button small" onClick={() => copy('link', pollLink)}>
            {copied === 'link' ? 'link copied' : 'copy link'}
          </button>
          {byLink && (
            <button type="button" className="button small" onClick={() => copy('admin', adminLink)}>
              {copied === 'admin' ? 'private link copied' : 'copy private link'}
            </button>
          )}
        </p>
        {byLink && (
          <p className="hint">
            The private link is yours: whoever opens it can do everything you can, on any device, including delete this
            hub. To share the organizing, pick officers instead.
          </p>
        )}
      </section>

      <details className="org-section org-edit" id="org-edit">
        <summary>Change days, hours, server time and more</summary>
        <ChangePoll state={state} admin={admin} onState={onState} onStatus={setStatus} />
      </details>

      {maker && <DeletePoll state={state} admin={admin} />}
      </div>

      <p className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
        {status}
      </p>

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function OrgPerson({
  poll,
  admin,
  person: p,
  isMe,
  officer,
  onPerson,
  onState,
  onRemove,
  onStatus,
  absences,
  onAbsences,
}: {
  poll: Poll;
  admin: string;
  person: Person;
  isMe: boolean;
  officer: boolean;
  onPerson: (person: Person) => void;
  onState: (s: PollState) => void;
  onRemove: (id: string) => Promise<void>;
  onStatus: (message: string) => void;
  absences: Absence[];
  onAbsences: (list: Absence[]) => void;
}) {
  const pollId = poll.id;
  const [doing, setDoing] = useState<'change' | 'unlock' | 'remove' | 'away' | null>(null);
  const awayButtonRef = useRef<HTMLButtonElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const editButtonRef = useRef<HTMLButtonElement | null>(null);
  const unlockButtonRef = useRef<HTMLButtonElement | null>(null);
  const removeButtonRef = useRef<HTMLButtonElement | null>(null);
  // Your own lock you change under your times; unlocking yourself here would sign you out.
  const locked = (p.hasPassword || p.discord) && !isMe;

  const closeAction = (focusTarget: 'edit' | 'unlock' | 'remove' | 'away') => {
    setDoing(null);
    window.requestAnimationFrame(() => {
      if (focusTarget === 'unlock' && unlockButtonRef.current) unlockButtonRef.current.focus();
      else if (focusTarget === 'away' && awayButtonRef.current) awayButtonRef.current.focus();
      else if (focusTarget === 'remove' && removeButtonRef.current) removeButtonRef.current.focus();
      else editButtonRef.current?.focus();
    });
  };

  const run = async (work: () => Promise<void>, afterFocus?: 'edit' | 'unlock' | 'remove' | 'away') => {
    setBusy(true);
    setError('');
    try {
      await work();
      if (afterFocus) closeAction(afterFocus);
      else setDoing(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <li id={`org-person-${p.id}`}>
      <span className="org-name">
        {p.name}
        {isMe && <span className="muted"> (you)</span>}
        {absences.length > 0 && <span className="muted"> · away {absences.map(absenceRange).join(', ')}</span>}
      </span>
      <span className="person-meta org-meta">
        <ClassName cls={p.cls} specs={p.specs} spec={p.spec} />
        {officer && <span className="org-officer">officer</span>}
        {p.level60 === false && <span className="levelling">levelling</span>}
        {Object.keys(p.marks).length === 0 && <span>no times yet</span>}
        {p.discord && <span>discord</span>}
        {p.hasPassword && <span>password</span>}
      </span>
      {doing === 'change' ? (
        <PersonForm
          poll={poll}
          person={p}
          submitLabel="save"
          onCancel={() => closeAction('edit')}
          onSubmit={async (input) => {
            const saved = (await Effect.runPromise(api.save(pollId, p.id, { admin }, input))).person;
            onPerson(saved);
            onStatus(`Saved changes to ${saved.name}.`);
            closeAction('edit');
          }}
        />
      ) : doing === 'away' ? (
        <div className="org-away-edit">
          <AbsenceEditor
            poll={poll}
            personId={p.id}
            auth={{ admin }}
            absences={absences}
            onSaved={onAbsences}
            intro={`${p.name} sees these too.`}
            focusOnOpen
          />
          <button type="button" className="text-button" onClick={() => closeAction('away')}>
            done
          </button>
        </div>
      ) : doing === 'unlock' ? (
        <p className="org-do">
          Take off {p.name}’s {p.hasPassword && p.discord ? 'password and Discord link' : p.hasPassword ? 'password' : 'Discord link'}{' '}
          and sign them out everywhere? Then they sign back in by typing their name.{' '}
          <button
            type="button"
            className="button small"
            disabled={busy}
            aria-label={`confirm unlock ${p.name}`}
            onClick={() =>
              void run(async () => {
                onState(await Effect.runPromise(api.unlock(pollId, p.id, admin)));
                onStatus(`Unlocked ${p.name}.`);
              }, 'edit')
            }
          >
            unlock
          </button>{' '}
          <button type="button" className="text-button" aria-label={`cancel unlocking ${p.name}`} onClick={() => closeAction('unlock')}>
            cancel
          </button>
        </p>
      ) : doing === 'remove' ? (
        <p className="org-do">
          Remove {p.name} and their answers?{' '}
          <button
            type="button"
            className="button small danger"
            disabled={busy}
            aria-label={`confirm remove ${p.name}`}
            onClick={() =>
              void run(async () => {
                await onRemove(p.id);
                onStatus(`Removed ${p.name}.`);
              })
            }
          >
            remove
          </button>{' '}
          <button type="button" className="text-button" aria-label={`keep ${p.name}`} onClick={() => closeAction('remove')}>
            keep
          </button>
        </p>
      ) : (
        <span className="org-person-actions">
          <button
            ref={editButtonRef}
            type="button"
            className="text-button"
            onClick={() => setDoing('change')}
            aria-label={`edit ${p.name}`}
          >
            edit
          </button>
          <button
            ref={awayButtonRef}
            type="button"
            className="text-button"
            onClick={() => setDoing('away')}
            aria-label={`dates away for ${p.name}`}
          >
            dates away
          </button>
          {locked && (
            <button
              ref={unlockButtonRef}
              type="button"
              className="text-button"
              onClick={() => setDoing('unlock')}
              aria-label={`unlock ${p.name}`}
            >
              unlock
            </button>
          )}
          <button
            ref={removeButtonRef}
            type="button"
            className="text-button danger"
            onClick={() => setDoing('remove')}
            aria-label={`remove ${p.name}`}
          >
            remove
          </button>
        </span>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

/** Everyone with an absence not yet over, soonest first, with the raid nights it takes them out of. */
function AwayList({
  state,
  current,
  window: view,
  onWindow,
  onOpen,
}: {
  state: PollState;
  current: Record<string, Absence[]>;
  window: 'soon' | 'all';
  onWindow: (w: 'soon' | 'all') => void;
  onOpen: (personId: string) => void;
}) {
  const { poll, people } = state;
  const rows = people
    .flatMap((p) => (current[p.id] ?? []).map((a) => ({ person: p, a })))
    .sort((x, y) => (x.a.from < y.a.from ? -1 : x.a.from > y.a.from ? 1 : x.person.name.localeCompare(y.person.name)));
  if (rows.length === 0) return null;
  const soon = dateKey(addDays(today(poll.tz), 14));
  const far = rows.some((r) => r.a.from > soon);
  const shown = far && view === 'soon' ? rows.filter((r) => r.a.from <= soon) : rows;
  const raids = raidsOf(state, people.map((p) => p.id));
  return (
    <section className="org-section" aria-labelledby="org-away">
      <h3 className="org-title" id="org-away">
        Away
      </h3>
      {far && (
        <div className="segmented" role="radiogroup" onKeyDown={moveChoice} aria-label="Away window">
          <button type="button" role="radio" tabIndex={view === 'soon' ? 0 : -1} aria-checked={view === 'soon'} onClick={() => onWindow('soon')}>
            next 2 weeks
          </button>
          <button type="button" role="radio" tabIndex={view === 'all' ? 0 : -1} aria-checked={view === 'all'} onClick={() => onWindow('all')}>
            all
          </button>
        </div>
      )}
      <ul className="org-away">
        {shown.map(({ person, a }) => {
          const nights = awayNights(poll, raids, state.signups, person.id, a);
          const first = nights.slice(0, nights.length > 4 ? 3 : 4);
          const owners = [...new Set(first.map((n) => n.raid.owner))];
          const text = [
            ...owners.map((o) => {
              const mine = first.filter((n) => n.raid.owner === o);
              return `${mine[0].raid.name} ${mine.map((n) => formatDay(n.night)).join(', ')}`;
            }),
            ...(nights.length > 4 ? [`+${nights.length - 3} more`] : []),
          ].join('; ');
          return (
            <li key={`${person.id}/${a.from}/${a.to}`}>
              <span>
                <a
                  href={`#org-person-${person.id}`}
                  onClick={(e) => {
                    e.preventDefault();
                    onOpen(person.id);
                  }}
                >
                  {person.name}
                </a>{' '}
                {absenceRange(a)}
                {a.note && <span className="muted"> · {a.note}</span>}
              </span>
              {text && <span className="muted org-away-nights">{text}</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

type PersonInput = { name: string; cls?: string; specs?: string[]; note?: string; level60?: boolean };

/**
 * Someone's name, class, level and note, as an organizer sets them: for a new person, or over what one
 * has answered. Changing someone sends only what changed, so an answer from before classes keeps saving.
 */
export function PersonForm({
  poll,
  person,
  preset,
  nested,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  poll: Poll;
  person?: Person;
  /** A class and spec to start from, for a new person. */
  preset?: { cls: string; specs: string[] };
  /** Drawn inside another form: no form of its own, so Enter and the button submit this one only. */
  nested?: boolean;
  submitLabel: string;
  /** For a new person, with a name; for a change, only what changed. */
  onSubmit: (input: Partial<PersonInput>) => Promise<void>;
  onCancel: () => void;
}) {
  const [name, setName] = useState(person?.name ?? '');
  const [cls, setCls] = useState(person?.cls ?? preset?.cls ?? '');
  const [specs, setSpecs] = useState<string[]>(person?.specs ?? preset?.specs ?? []);
  const [level60, setLevel60] = useState(person?.level60 === true);
  const [note, setNote] = useState(person?.note ?? '');
  const [missing, setMissing] = useState<'class' | 'spec' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const id = person?.id ?? 'new';
  // Compared with them as they were when the form opened: the page refreshes under it, and what they
  // changed themselves meanwhile mustn't count as the organizer's change.
  const [was] = useState(person);
  const picked = cls !== (was?.cls ?? '') || specs.join('/') !== (was?.specs ?? []).join('/');

  const submit = () => {
    if (busy || !name.trim()) return;
    if (poll.classes.length && (picked || !was)) {
      const gap = !cls ? 'class' : specs.length === 0 ? 'spec' : null;
      setMissing(gap);
      if (gap) return;
    }
    const input: Partial<PersonInput> = {};
    if (!was || name.trim() !== was.name) input.name = name;
    if (poll.classes.length && (picked || !was)) Object.assign(input, { cls, specs });
    if (level60 !== (was?.level60 === true) || !was) input.level60 = level60;
    if (note !== (was?.note ?? '')) input.note = note;
    if (was && Object.keys(input).length === 0) return onCancel();
    setBusy(true);
    setError('');
    onSubmit(input)
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(false));
  };
  const Shell = nested ? 'div' : 'form';

  return (
    <Shell
      className="org-change"
      {...(nested
        ? {
            // Enter anywhere in it (but a note's new line) submits this form, never the team form around it.
            onKeyDown: (e: KeyboardEvent) => {
              if (e.key !== 'Enter' || (e.target as HTMLElement).tagName === 'TEXTAREA' || (e.target as HTMLElement).tagName === 'BUTTON') return;
              e.preventDefault();
              submit();
            },
          }
        : {
            noValidate: true,
            onSubmit: (e: FormEvent) => {
              e.preventDefault();
              submit();
            },
          })}
    >
      <div className="field">
        <label htmlFor={`org-name-${id}`}>Character name</label>
        <input id={`org-name-${id}`} value={name} onChange={(e) => setName(e.target.value)} maxLength={LIMITS.name} autoComplete="off" autoFocus />
      </div>
      {poll.classes.length > 0 && (
        <ClassPicker
          classes={poll.classes}
          cls={cls}
          specs={specs}
          idPrefix={`org-${id}`}
          missing={missing && (missing === 'class' ? (cls ? null : 'class') : specs.length ? null : 'spec')}
          onChange={(c, s) => {
            setCls(c);
            setSpecs(s);
          }}
        />
      )}
      <label className="check">
        <input type="checkbox" checked={level60} onChange={(e) => setLevel60(e.target.checked)} />
        <span>level 60</span>
      </label>
      <div className="field">
        <label htmlFor={`org-note-${id}`}>Note</label>
        <textarea id={`org-note-${id}`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={LIMITS.note} rows={2} />
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="team-actions">
        <button type={nested ? 'button' : 'submit'} className="button small primary" disabled={busy || !name.trim()} onClick={nested ? submit : undefined}>
          {busy ? 'saving…' : submitLabel}
        </button>
        <button type="button" className="text-button" disabled={busy} onClick={onCancel}>
          cancel
        </button>
      </div>
    </Shell>
  );
}

/** Officers organize too, signed in with Discord: everything here but picking officers and deleting the poll. */
function Officers({
  state,
  admin,
  onState,
  onStatus,
}: {
  state: PollState;
  admin: string;
  onState: (s: PollState) => void;
  onStatus: (message: string) => void;
}) {
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const officers = state.officers.map((id) => state.people.find((p) => p.id === id)).filter((p): p is Person => Boolean(p));
  const owners = state.owners.map((id) => state.people.find((p) => p.id === id)).filter((p): p is Person => Boolean(p));
  const candidates = state.people.filter((p) => p.discord && !state.officers.includes(p.id));
  const set = async (person: Person, officer: boolean) => {
    setBusy(true);
    setError('');
    try {
      onState(await Effect.runPromise(api.officer(state.poll.id, person.id, admin, officer)));
      setPick('');
      onStatus(officer ? `${person.name} is now an officer.` : `${person.name} stood down as officer.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="org-section" aria-labelledby="org-officers">
      <h3 className="org-title" id="org-officers">
        Officers
      </h3>
      <p className="hint">
        Officers can do everything here except pick officers or delete this hub. They sign in with Discord, so it works on
        any device and you can take it back.
      </p>
      {owners.length > 0 && (
        <p className="org-owners">
          {owners.length === 1 ? 'Owner' : 'Owners'}: {owners.map((p) => p.name).join(', ')}
          <span className="muted"> · opened the private link signed in with Discord, and can do everything on any device</span>
        </p>
      )}
      {officers.length > 0 && (
        <ul className="org-officers">
          {officers.map((p) => (
            <li key={p.id}>
              <span>{p.name}</span>
              <button
                type="button"
                className="text-button"
                disabled={busy}
                aria-label={`stand down ${p.name}`}
                onClick={() => void set(p, false)}
              >
                stand down
              </button>
            </li>
          ))}
        </ul>
      )}
      {candidates.length > 0 ? (
        <form
          className="org-actions"
          onSubmit={(e) => {
            e.preventDefault();
            const chosen = candidates.find((p) => p.id === pick);
            if (chosen) void set(chosen, true);
          }}
        >
          <select aria-label="Make an officer" value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">pick someone…</option>
            {candidates.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button type="submit" className="button small" disabled={busy || !pick}>
            make officer
          </button>
        </form>
      ) : (
        <p className="hint">
          {officers.length ? 'Anyone else' : 'Anyone'} you’d make an officer needs to answer and link Discord first.
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function ChangePoll({
  state,
  admin,
  onState,
  onStatus,
}: {
  state: PollState;
  admin: string;
  onState: (s: PollState) => void;
  onStatus: (message: string) => void;
}) {
  const [saved, setSaved] = useState(false);
  const savedTimer = useRef<(() => void) | undefined>(undefined);
  const answered = state.people.some((p) => Object.keys(p.marks).length > 0);
  useEffect(() => () => savedTimer.current?.(), []);
  return (
    <PollForm
      key={state.poll.updated}
      initial={state.poll}
      editing
      answered={answered}
      submitLabel={saved ? 'saved' : 'save changes'}
      busyLabel="saving…"
      onSubmit={async (settings) => {
        const next = await Effect.runPromise(api.update(state.poll.id, admin, settings));
        onState(next);
        store.remember(next.poll, true);
        setSaved(true);
        onStatus('Saved hub settings.');
        savedTimer.current?.();
        savedTimer.current = after(2000, () => setSaved(false));
      }}
    />
  );
}

function DeletePoll({ state, admin }: { state: PollState; admin: string }) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  const deleteButtonRef = useRef<HTMLButtonElement | null>(null);
  return (
    <div className="danger-zone">
      {deleting ? (
        <p className="org-do">
          Delete “{state.poll.title}” and everyone’s schedules?{' '}
          <button
            type="button"
            className="button small danger"
            aria-label={`confirm delete ${state.poll.title}`}
            onClick={async () => {
              try {
                await Effect.runPromise(api.destroy(state.poll.id, admin));
                store.forget(state.poll.id);
                navigate('/');
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
              }
            }}
          >
            delete it
          </button>{' '}
          <button
            type="button"
            className="button small"
            onClick={() => {
              setDeleting(false);
              window.requestAnimationFrame(() => deleteButtonRef.current?.focus());
            }}
          >
            keep it
          </button>
        </p>
      ) : (
        <button ref={deleteButtonRef} type="button" className="text-button danger" onClick={() => setDeleting(true)}>
          delete this hub
        </button>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
