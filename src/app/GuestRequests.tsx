import * as Effect from 'effect/Effect';
import { createContext, useContext, useEffect, useState } from 'react';
import type { GuestAction, GuestRequests } from '../core/signup';
import type { Person, PollState } from '../core/types';
import { formatDate } from '../core/format';
import { parseDate } from '../core/time';
import { api } from './api';
import { read } from './runtime';

type Auth = { token?: string; admin?: string };
export const RequestsContext = createContext<GuestRequests>({});

// Keep personal requests out of the public hub state. A decision bumps the normal refresh version.
export function useRequests(id: string, token: string | undefined, admin: string | undefined, version: number, closed: boolean) {
  const [last, setLast] = useState<{ id: string; requests: GuestRequests } & Auth>();
  useEffect(() => {
    if (closed && (token || admin)) return read(api.guestRequests(id, { token, admin }), requests => setLast({ id, token, admin, requests }));
  }, [id, token, admin, version, closed]);
  return last && last.id === id && last.token === token && last.admin === admin ? last.requests : {};
}

export function RequestList({ requests, state, show }: {
  requests: GuestRequests; state: PollState; show: (owner: string, night: string) => void;
}) {
  const pending = Object.keys(requests).filter(key => Object.values(requests[key]).some(r => !r.declined));
  if (!pending.length) return null;
  return (
    <section className="stack">
      <h2>Guest requests</h2>
      {pending.sort((a, b) => a.split('/')[1].localeCompare(b.split('/')[1])).map(key => {
        const [owner, night] = key.split('/');
        const raid = [...state.events, ...state.teams].find(r => r.id === owner);
        const count = Object.values(requests[key]).filter(r => !r.declined).length;
        return raid && <div key={key}><button type="button" className="text-button" onClick={() => show(owner, night)}>
          {raid.name} · {formatDate(parseDate(night)!, 'short')} · {count} {count === 1 ? 'request' : 'requests'}
        </button></div>;
      })}
    </section>
  );
}

export function GuestControls({ state, nightKey, auth, me, teams, blocked, onState }: {
  state: PollState; nightKey: string; auth: Auth; me?: Person; teams: string; blocked: boolean; onState: (next: PollState) => void;
}) {
  const rows = useContext(RequestsContext)[nightKey] ?? {};
  const mine = me && rows[me.id];
  const pending = auth.admin ? state.people.filter(p => rows[p.id] && !rows[p.id].declined) : [];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const change = async (person: string, action: GuestAction) => {
    setBusy(true);
    setError('');
    try {
      onState(await Effect.runPromise(api.changeGuest(state.poll.id, auth, nightKey, person, action, rows[person]?.id)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {me && blocked && (
        <div className="event-me">
          {mine?.declined ? <span>An organizer declined your request for this night.</span> : mine ? (
            <>
              <span>Waiting for an organizer to approve your request.</span>
              <button type="button" className="text-button" disabled={busy} onClick={() => void change(me.id, 'withdraw')}>withdraw request</button>
            </>
          ) : (
            <>
              <span>Team only: for the people on {teams}. You can ask to sign up for this night.</span>
              <button type="button" className="button small" disabled={busy} onClick={() => void change(me.id, 'request')}>request a spot</button>
            </>
          )}
        </div>
      )}
      {me && state.signups[nightKey]?.guests?.includes(me.id) && !state.signups[nightKey].people[me.id] &&
        <p role="status">You’re approved for this night. Choose your answer above to sign up.</p>}
      {pending.length > 0 && (
        <section className="stack">
          <h3>Guest requests</h3>
          <p className="muted">Approved guests can sign up for this night. Team members get seats first.</p>
          {pending.map(p => (
            <div className="event-me" key={p.id}>
              <strong>{p.name}</strong>
              <button type="button" className="button small primary" disabled={busy} onClick={() => void change(p.id, 'approve')}>approve</button>
              <button type="button" className="text-button" disabled={busy} onClick={() => void change(p.id, 'decline')}>decline</button>
            </div>
          ))}
        </section>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </>
  );
}
