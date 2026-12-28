import * as Effect from 'effect/Effect';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { classLabel, rolesFor, specsFor } from '../core/classes';
import type { RaidOf } from '../core/event';
import type { PollState } from '../core/types';
import { eventKey, leadSpec, playing, roster, type Roster } from '../core/signup';
import { api, ApiError } from './api';
import { Sheet } from './Sheet';
import { useSay } from './Toast';
import './roster.css';

type PickSpec = { id: string; version: number; role?: string; spec?: string | null };

/** The team roster's role columns, scoped to the characters who are coming on this date. */
export function NightRoster({ state, of, night, date, lineup, admin, moving, onState, name, control }: {
  state: PollState; of: RaidOf; night: string; date: string; lineup: Roster; admin: string; moving: boolean;
  onState: (state: PollState) => void; name: (id: string) => ReactNode; control: (id: string, seated: boolean) => ReactNode;
}) {
  const { poll, people, version } = state;
  const event = state.signups[eventKey(of.owner, night)];
  const { seated, want } = lineup.seating;
  const say = useSay();
  const [drag, setDrag] = useState<string>();
  const [over, setOver] = useState<string>();
  const [pick, setPick] = useState<PickSpec>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  // A move replaces the button Sheet would normally return focus to.
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const saved = useRef<string | null>(null);
  useEffect(() => {
    if (!pick && saved.current) {
      rows.current.get(saved.current)?.focus();
      saved.current = null;
    }
  }, [pick]);
  const canDrag = typeof matchMedia === 'function' && matchMedia('(pointer: fine)').matches;
  const byId = new Map(people.map(p => [p.id, p]));
  const character = (id: string, usual = false) => {
    const p = byId.get(id)!;
    const signup = event.people[id];
    return playing(p, usual ? { as: signup.as } : signup, poll.roles, leadSpec(of.seats, p));
  };
  const choices = (id: string, role?: string) => {
    const { cls } = character(id);
    return specsFor(cls).filter(spec => rolesFor(cls, [spec]).some(r => poll.roles.includes(r) && (!role || role === r)));
  };
  const open = (id: string, role?: string) => {
    if (!byId.has(id) || !event.people[id] || moving) return;
    const specs = choices(id, role);
    if (!specs.length) return say(`${character(id).name} has no ${role} spec.`);
    setError('');
    setPick({ id, role, version, spec: role && specs.length === 1 ? specs[0] : undefined });
  };
  const save = async (choice: PickSpec) => {
    if (saving || choice.spec === undefined) return;
    setSaving(true);
    setError('');
    try {
      const updated = await Effect.runPromise(api.setSignupSpec(poll.id, admin, of.owner, night, choice.id, choice.version, choice.spec));
      saved.current = choice.id;
      onState(updated);
      setPick(undefined);
      say(`Saved ${character(choice.id).name}’s spec for ${date}.`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const fresh = await Effect.runPromise(api.read(poll.id, version)).catch(() => undefined);
        if (fresh) onState(fresh);
      }
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const row = (id: string, seated: boolean) => {
    const as = character(id);
    const editable = choices(id).length > 0;
    return (
      <li className="event-person" key={id}>
        <button type="button" className="seat-row" disabled={!editable || moving}
          ref={node => { if (node) rows.current.set(id, node); else rows.current.delete(id); }}
          aria-label={editable ? `Change spec for ${as.name}` : undefined}
          draggable={canDrag && editable && !moving}
          onDragStart={e => {
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('application/x-muster-night', id);
            setDrag(id);
          }}
          onDragEnd={() => { setDrag(undefined); setOver(undefined); }}
          onClick={() => open(id)}>
          {name(id)}
          <span className="seat-spec muted">{classLabel(as.cls, as.specs)}</span>
        </button>
        {control(id, seated)}
      </li>
    );
  };

  const editor = () => {
    if (!pick) return null;
    const { id, spec, role } = pick;
    const close = () => { if (!saving) setPick(undefined); };
    if (version !== pick.version || !byId.has(id) || !event.people[id]) {
      return <Sheet title="The roster changed" onClose={close}><p role="alert">Close this and choose the player again to see the latest seats.</p></Sheet>;
    }
    const as = character(id);
    const usual = character(id, true);
    const before = event.people[id];
    const same = spec === null ? !before.specs?.length : before.specs?.length === 1 && spec === before.specs[0];
    const proposed = { ...before, specs: spec ? [spec] : undefined };
    const next = spec === undefined ? lineup : roster(people, { ...event, people: { ...event.people, [id]: proposed } }, of.raid, of.seats, poll, null);
    const place = (r: Roster, who: string) => r.seating.seated.find(s => s.id === who)?.role ?? 'standby';
    const others = [...seated.map(s => s.id), ...lineup.standby].filter(who => who !== id && place(lineup, who) !== place(next, who));
    return (
      <Sheet title={as.name} sub={`${of.name} · ${date} only`} onClose={close}>
        <section className="pick">
          <h3>Change spec</h3>
          <p className="muted">Currently {classLabel(as.cls, as.specs)} · {place(lineup, id)}</p>
          <div className="day-chips" role="group" aria-label="Spec for this night">
            {choices(id, role).map(s => (
              <button key={s} type="button" className="chip" aria-pressed={s === spec} disabled={saving}
                onClick={() => setPick({ ...pick, spec: s })}>{rolesFor(as.cls, [s]).join('/')} · {s}</button>
            ))}
            {!role && before.specs?.length ? (
              <button type="button" className="chip" aria-pressed={spec === null} disabled={saving}
                onClick={() => setPick({ ...pick, spec: null })}>restore usual · {usual.specs.join(' / ') || usual.cls}</button>
            ) : null}
          </div>
        </section>
        <div className="night-result" aria-live="polite">
          {spec !== undefined && <>
            <strong>{as.name} · {place(next, id)}</strong>
            {event.moves[id] === 'bench' && <p>They’ll stay on standby until you undo the bench.</p>}
            {others.map(who => <p key={who}>{character(who).name} · {place(lineup, who)} → {place(next, who)}</p>)}
          </>}
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <button type="button" className="button primary" disabled={saving || same || spec === undefined}
          onClick={() => void save(pick)}>{saving ? 'saving…' : 'save for this night'}</button>
      </Sheet>
    );
  };

  const roles = [...new Set([...poll.roles, ...seated.map(s => s.role)])];
  return (
    <div className="night-edit">
      <p className="hint">Choose a player{canDrag ? ' or drag them to a role' : ''} to change their spec for {date} only.</p>
      <div className="roster-cols event-roster" aria-label="Seated">
        {roles.map(role => {
          const list = seated.filter(s => s.role === role);
          return (
            <section key={role} className="role" data-role={role} data-landing={over === role || undefined}
              onDragOver={e => { if (drag && role) { e.preventDefault(); setOver(role); } }}
              onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(undefined); }}
              onDrop={e => {
                if (!drag || !role || e.dataTransfer.getData('application/x-muster-night') !== drag) return;
                e.preventDefault();
                setDrag(undefined);
                setOver(undefined);
                if (!list.some(s => s.id === drag) && (seated.some(s => s.id === drag) || lineup.standby.includes(drag))) open(drag, role);
              }}>
              <h3><span>{role === 'dps' ? 'dps' : role ? role + 's' : 'no role yet'}</span>
                <span data-count={list.length < want[role] ? 'short' : undefined}>
                  {list.length}{want[role] !== undefined && `/${want[role]}`}
                </span>
              </h3>
              <ul>{list.map(s => row(s.id, true))}</ul>
            </section>
          );
        })}
      </div>
      {lineup.standby.length > 0 && (
        <section className="role event-line">
          <h3>standby <span>{lineup.standby.length}</span></h3>
          <ul>{lineup.standby.map(id => row(id, false))}</ul>
        </section>
      )}
      {editor()}
    </div>
  );
}
