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
import { AbsencesContext } from './Absences';
import { api } from './api';
import { navigate } from './App';
import { ClassPicker } from './ClassPicker';
import { DiscordPanel } from './DiscordPanel';
import { GameCalendar } from './GameCalendar';
import { PollForm } from './PollForm';
import { useCopied } from './copy';
import { store } from './store';
import { useBot } from './useBot';
import './controls.css';

// The guild tab, for a browser holding the hub's private link or an officer signed in with Discord: what the
// bot posts, the raids for the game's calendar, who's away, officers, sharing, and the hub's own settings.
// People are on the roster. Only the maker's link picks officers and deletes the hub.


// The tab's two views. Both stay mounted, so a half-written post or a person being edited survives a switch.
const VIEWS = ['discord', 'hub'] as const;
const VIEW_NAMES: Record<View, string> = { discord: 'discord', hub: 'settings' };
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
  onState,
}: {
  state: PollState;
  admin: string;
  /** The maker's private link, rather than an officer's sign-in. */
  maker: boolean;
  /** This browser holds the private link itself, so it can copy it; an owner signed in elsewhere doesn't. */
  byLink: boolean;
  onState: (s: PollState) => void;
}) {
  const { poll, people } = state;
  const bot = useBot(poll.id, admin);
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
  const [view, setView] = useState<View>(() => savedView(poll.id));
  const savedTimer = useRef<(() => void) | undefined>(undefined);
  const quiet = people.filter((p) => Object.keys(p.marks).length === 0);
  const pollLink = `${location.origin}/e/${poll.id}`;
  const adminLink = `${pollLink}#admin=${admin}`;

  useEffect(() => () => savedTimer.current?.(), []);

  useEffect(() => {
    if (copied === 'link') setStatus('Guild link copied.');
    else if (copied === 'admin') setStatus('Private organizer link copied.');
  }, [copied]);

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
      <h1>Guild</h1>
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
            {VIEW_NAMES[v]}
          </button>
        ))}
      </div>
      <div className="org-view" id="org-view-discord" role="tabpanel" aria-labelledby="org-tab-discord" hidden={view !== 'discord'}>
        <DiscordPanel state={state} admin={admin} bot={bot} />
      </div>
      <div className="org-view" id="org-view-hub" role="tabpanel" aria-labelledby="org-tab-hub" hidden={view !== 'hub'}>
      <GameCalendar state={state} bot={bot} />
      <AwayList
        state={state}
        current={current}
        window={awayWindow}
        onWindow={setAwayWindow}
      />

      {maker && <Officers state={state} admin={admin} onState={onState} onStatus={setStatus} />}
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

/** Everyone with an absence not yet over, soonest first, with the raid nights it takes them out of. */
function AwayList({
  state,
  current,
  window: view,
  onWindow,
}: {
  state: PollState;
  current: Record<string, Absence[]>;
  window: 'soon' | 'all';
  onWindow: (w: 'soon' | 'all') => void;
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
                {person.name}{' '}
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
