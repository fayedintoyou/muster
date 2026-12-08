import { type KeyboardEvent, useId, useRef, useState } from 'react';
import type { Person, Poll, PollState } from '../core/types';
import { LIMITS, nameKey, validateName } from '../core/validate';
import { api } from './api';
import { ClassPicker } from './ClassPicker';
import { RoleIcon } from './icons';

/** The muted tag on someone an organizer added, until they claim the name themselves. */
export function NotJoined({ person }: { person: Pick<Person, 'added'> }) {
  return person.added ? <span className="added-tag">not joined yet</span> : null;
}

/**
 * An organizer adds someone who hasn't joined: a potential recruit, or a guildie who hasn't opened muster.
 * Not a <form>, so it can sit inside the team form without submitting the team.
 */
export function AddSomeone({
  poll,
  admin,
  onState,
  onAdded,
  onCancel,
}: {
  poll: Poll;
  admin: string;
  onState: (state: PollState) => void;
  onAdded: (person: Person) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState('');
  const [cls, setCls] = useState('');
  const [specs, setSpecs] = useState<string[]>([]);
  const [roles, setRoles] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [missing, setMissing] = useState<'class' | 'spec' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const nameField = useRef<HTMLInputElement>(null);
  const id = `add-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;

  const add = async () => {
    if (busy) return;
    setError('');
    const checked = validateName(name);
    if (!checked.ok) {
      setError('Add their character’s name.');
      nameField.current?.focus();
      return;
    }
    if (poll.classes.length) {
      const want = !cls ? 'class' : specs.length === 0 ? 'spec' : null;
      setMissing(want);
      if (want) return;
    }
    setBusy(true);
    try {
      const next = await api.addPerson(poll.id, admin, {
        name: checked.value,
        ...(poll.classes.length ? { cls, specs } : { roles }),
        note,
      });
      onState(next);
      const person = next.people.find((p) => nameKey(p.name) === nameKey(checked.value));
      if (person) onAdded(person);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  // Enter in a field adds them, and never reaches a form around this one.
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || !(e.target instanceof HTMLInputElement)) return;
    e.preventDefault();
    // A typed spec is kept when its field is left, so leave it first.
    if (e.target.id === `${id}-spec`) e.target.blur();
    else void add();
  };

  return (
    <div className="add-person" role="group" aria-labelledby={`${id}-title`} onKeyDown={onKeyDown}>
      <div>
        <h3 className="add-person-title" id={`${id}-title`}>
          Add someone
        </h3>
        <p className="hint">Someone who hasn’t joined yet. They claim the name when they do.</p>
      </div>
      <div className="field">
        <label htmlFor={`${id}-name`}>Character name</label>
        <input
          id={`${id}-name`}
          ref={nameField}
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={LIMITS.name}
          autoComplete="off"
          autoFocus
        />
      </div>
      {poll.classes.length > 0 ? (
        <ClassPicker
          classes={poll.classes}
          cls={cls}
          specs={specs}
          idPrefix={id}
          theirs
          missing={missing && (missing === 'class' ? (cls ? null : 'class') : specs.length ? null : 'spec')}
          onChange={(c, s) => {
            setCls(c);
            setSpecs(s);
          }}
        />
      ) : (
        poll.roles.length > 0 && (
          <fieldset className="field">
            <legend>What do they play?</legend>
            <div className="day-chips">
              {poll.roles.map((role) => (
                <button
                  type="button"
                  key={role}
                  className="chip icon-chip"
                  aria-pressed={roles.includes(role)}
                  onClick={() => setRoles((list) => (list.includes(role) ? list.filter((r) => r !== role) : [...list, role]))}
                >
                  <RoleIcon role={role} />
                  {role}
                </button>
              ))}
            </div>
          </fieldset>
        )
      )}
      <div className="field">
        <label htmlFor={`${id}-note`}>
          A note <span className="muted">(optional, everyone here can read it)</span>
        </label>
        <input id={`${id}-note`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={LIMITS.note} autoComplete="off" />
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="add-person-actions">
        <button type="button" className="button small primary" disabled={busy} onClick={() => void add()}>
          {busy ? 'adding…' : 'add them'}
        </button>
        <button type="button" className="text-button" onClick={onCancel}>
          cancel
        </button>
      </div>
    </div>
  );
}
