import { read } from './runtime';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import { createContext, useEffect, useRef, useState } from 'react';
import type { Poll } from '../core/types';
import { ABSENCE_LIMITS, type Absence, validateAbsences } from '../core/absence';
import { absenceRange } from '../core/format';
import { addDays, dateKey, today } from '../core/time';
import { api } from './api';

// Dated absences: "away December 22 to January 2", on the person, so every raid night in the span counts
// them out. They come in their own read, never in the poll's state, so only organizers and the person see them.

type Auth = { token?: string; admin?: string };

/** Everyone's absences this browser may see, by person id: read by each night's roster. */
export const AbsencesContext = createContext<Record<string, Absence[]>>({});

/** Reads the absences again whenever the poll changes, for anyone signed in or organizing. */
export function useAbsences(pollId: string, auth: Auth, version: number | undefined) {
  const [absences, setAbsences] = useState<Record<string, Absence[]>>({});
  const { token, admin } = auth;
  useEffect(() => {
    if (version === undefined) return;
    if (!token && !admin) {
      setAbsences({});
      return;
    }
    // A failed refresh leaves the last known absences on screen.
    return read(api.absences(pollId, { token, admin }), (r) => setAbsences(r.absences));
  }, [pollId, token, admin, version]);
  const setFor = (personId: string, list: Absence[]) =>
    setAbsences((prev) => {
      const next = { ...prev };
      if (list.length) next[personId] = list;
      else delete next[personId];
      return next;
    });
  return [absences, setFor] as const;
}

/**
 * Someone's absences: add one, change one, take one off. Under your own times it saves with your sign-in;
 * from an organizer's people list, with the organizer's key.
 */
export function AbsenceEditor({
  poll,
  personId,
  auth,
  absences,
  onSaved,
  intro,
  focusOnOpen = false,
}: {
  poll: Poll;
  personId: string;
  auth: Auth;
  absences: Absence[];
  onSaved: (list: Absence[]) => void;
  intro: string;
  /** Take focus when it appears, for an editor opened by a button that then goes away. */
  focusOnOpen?: boolean;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (focusOnOpen) rootRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
    // Only when it first appears.
  }, []);
  // The absence being edited: its place in the list, or -1 for a new one.
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState<Absence>({ from: '', to: '', note: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // The Worker counts from yesterday in the poll's zone; so does this.
  const since = addDays(today(poll.tz), -1);
  const first = dateKey(since);

  const save = async (list: Absence[]) => {
    const checked = validateAbsences(list, since);
    if (Result.isFailure(checked)) {
      setError(checked.failure);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const saved = await Effect.runPromise(api.setAbsences(poll.id, personId, auth, checked.success));
      onSaved(saved.absences);
      setEditing(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const open = (i: number) => {
    setDraft(i < 0 ? { from: '', to: '', note: '' } : absences[i]);
    setError('');
    setEditing(i);
  };

  return (
    <div className="my-away" ref={rootRef}>
      <p className="muted">{intro}</p>
      {absences.length > 0 && (
        <ul className="my-away-list">
          {absences.map((a, i) => (
            <li key={i}>
              <span>
                {absenceRange(a)}
                {a.note && <span className="muted"> · {a.note}</span>}
              </span>
              {editing === null && (
                <span className="my-away-actions">
                  <button type="button" className="text-button" onClick={() => open(i)}>
                    change
                  </button>
                  <button
                    type="button"
                    className="text-button"
                    disabled={busy}
                    onClick={() => void save(absences.filter((_, j) => j !== i))}
                  >
                    remove
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {editing !== null ? (
        <form
          className="my-away-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save(editing < 0 ? [...absences, draft] : absences.map((a, j) => (j === editing ? draft : a)));
          }}
        >
          <label>
            <span className="muted">first night away</span>
            <input
              type="date"
              required
              min={first}
              value={draft.from}
              onChange={(e) => {
                const from = e.target.value;
                // A new last night follows the first one, so a single night is one pick.
                setDraft((d) => ({ ...d, from, to: !d.to || d.to < from ? from : d.to }));
              }}
            />
          </label>
          <label>
            <span className="muted">last night away</span>
            <input
              type="date"
              required
              min={draft.from || first}
              value={draft.to}
              onChange={(e) => setDraft((d) => ({ ...d, to: e.target.value }))}
            />
          </label>
          <label className="my-away-note">
            <span className="muted">note</span>
            <input
              value={draft.note}
              maxLength={ABSENCE_LIMITS.note}
              placeholder="optional, like “visiting family”"
              autoComplete="off"
              onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))}
            />
          </label>
          <div className="my-away-actions">
            <button type="submit" className="button small primary" disabled={busy || !draft.from || !draft.to}>
              {busy ? 'saving…' : 'save'}
            </button>
            <button
              type="button"
              className="text-button"
              onClick={() => {
                setEditing(null);
                setError('');
              }}
            >
              cancel
            </button>
          </div>
        </form>
      ) : (
        absences.length < ABSENCE_LIMITS.absences && (
          <button type="button" className="text-button" onClick={() => open(-1)}>
            add dates away
          </button>
        )
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
