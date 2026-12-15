import * as Result from 'effect/Result';
import { moveChoice } from './moveChoice';
import { type FormEvent, useMemo, useState } from 'react';
import type { Mode, PollSettings, SlotSize } from '../core/types';
import { SLOT_SIZES, validateSettings } from '../core/validate';
import { WEEK_ORDER, slotKeys } from '../core/slots';
import { REALM_TIME, ROLES, WOW_CLASSES } from '../core/classes';
import { formatDuration, formatMinute, weekdayName } from '../core/format';
import { today, windowLength } from '../core/time';
import { DatePicker } from './DatePicker';
import { RaidSize } from './RaidSize';
import { classStyle } from './ClassPicker';
import { ClassIcon } from './icons';
import { ZonePicker } from './ZonePicker';
import { detectedZone } from './store';

export const DEFAULT_SETTINGS: PollSettings = {
  title: '',
  notes: '',
  mode: 'weekly',
  days: [...WEEK_ORDER],
  start: 0,
  end: 0,
  slot: 30,
  tz: detectedZone(),
  realm: REALM_TIME,
  roles: ['tank', 'healer', 'dps'],
  classes: [...WOW_CLASSES],
  length: 180,
  size: 0,
  makeup: {},
  discordOnly: false,
  closed: false,
};

const TIME_PRESETS: { label: string; start: number; end: number }[] = [
  { label: 'all 24 hours', start: 0, end: 0 },
  { label: 'afternoon & night', start: 12 * 60, end: 2 * 60 },
  { label: 'evening', start: 18 * 60, end: 60 },
];

const LENGTHS = Array.from({ length: 16 }, (_, i) => (i + 1) * 30);

const toggle = (list: string[], item: string) =>
  list.includes(item) ? list.filter((x) => x !== item) : [...list, item];

export function PollForm({
  initial,
  submitLabel,
  busyLabel,
  onSubmit,
  editing = false,
  answered = false,
}: {
  initial: PollSettings;
  submitLabel: string;
  busyLabel: string;
  onSubmit: (settings: PollSettings) => Promise<void>;
  /** Editing a poll: weekly or dates is fixed. */
  editing?: boolean;
  /** Someone has answered: slot size is fixed. */
  answered?: boolean;
}) {
  const [title, setTitle] = useState(initial.title);
  const [notes, setNotes] = useState(initial.notes);
  const [mode, setMode] = useState<Mode>(initial.mode);
  const [weekdays, setWeekdays] = useState<string[]>(initial.mode === 'weekly' ? initial.days : [...WEEK_ORDER]);
  const [dates, setDates] = useState<string[]>(initial.mode === 'dates' ? initial.days : []);
  const [start, setStart] = useState(initial.start);
  const [end, setEnd] = useState(initial.end);
  const [slot, setSlot] = useState<SlotSize>(initial.slot);
  const [tz, setTz] = useState(initial.tz);
  const [realm, setRealm] = useState(initial.realm);
  const [classes, setClasses] = useState(initial.classes.length ? initial.classes : DEFAULT_SETTINGS.classes);
  // The usual choices, plus any a poll already had that aren't among them.
  const classOptions = useMemo(() => [...new Set([...DEFAULT_SETTINGS.classes, ...initial.classes])], [initial.classes]);
  const [length, setLength] = useState(initial.length);
  const [size, setSize] = useState(initial.size);
  const [makeup, setMakeup] = useState(initial.makeup);
  const [discordOnly, setDiscordOnly] = useState(initial.discordOnly);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const settings: PollSettings = {
    title,
    notes,
    mode,
    days: mode === 'weekly' ? WEEK_ORDER.filter((d) => weekdays.includes(d)) : dates,
    start,
    end,
    slot,
    tz,
    realm,
    // Tank, healer and dps are counted from everyone's specs.
    roles: [...ROLES],
    classes: classOptions.filter((c) => classes.includes(c)),
    length,
    size,
    makeup: size ? makeup : {},
    discordOnly,
    // Opened and closed from the organizer tab, not here.
    closed: initial.closed,
  };

  const times = useMemo(() => Array.from({ length: 1440 / slot }, (_, i) => i * slot), [slot]);
  const span = windowLength(start, end);
  const cells = slotKeys(settings).length;

  const changeSlot = (next: SlotSize) => {
    setSlot(next);
    setStart((s) => Math.floor(s / next) * next);
    setEnd((e) => Math.floor(e / next) * next);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (settings.classes.length === 0) {
      setError('Pick at least one class.');
      return;
    }
    const checked = validateSettings(settings);
    if (Result.isFailure(checked)) {
      setError(checked.failure);
      return;
    }
    setError('');
    setBusy(true);
    try {
      await onSubmit(checked.success);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const toggleWeekday = (d: string) =>
    setWeekdays((list) => (list.includes(d) ? list.filter((x) => x !== d) : [...list, d]));

  return (
    <form className="poll-form" onSubmit={submit} noValidate>
      <div className="field">
        <label htmlFor="poll-title">What’s it for?</label>
        <input
          id="poll-title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Raid nights"
          maxLength={80}
          autoComplete="off"
          required
        />
      </div>

      {!editing && (
        <fieldset className="field">
          <legend>Which days?</legend>
          <div className="segmented" role="radiogroup" onKeyDown={moveChoice} aria-label="Kind of poll">
            <button type="button" role="radio" tabIndex={mode === 'weekly' ? 0 : -1} aria-checked={mode === 'weekly'} onClick={() => setMode('weekly')}>
              every week
            </button>
            <button type="button" role="radio" tabIndex={mode === 'dates' ? 0 : -1} aria-checked={mode === 'dates'} onClick={() => setMode('dates')}>
              specific dates
            </button>
          </div>
        </fieldset>
      )}

      {mode === 'weekly' ? (
        <fieldset className="field">
          <legend className={editing ? '' : 'visually-hidden'}>Days of the week</legend>
          <div className="day-chips week-chips">
            {WEEK_ORDER.map((d) => (
              <button
                type="button"
                key={d}
                className="chip"
                aria-pressed={weekdays.includes(d)}
                onClick={() => toggleWeekday(d)}
              >
                {weekdayName(Number(d.slice(1)))}
              </button>
            ))}
          </div>
        </fieldset>
      ) : (
        <fieldset className="field">
          <legend className={editing ? '' : 'visually-hidden'}>Dates</legend>
          <DatePicker value={dates} onChange={setDates} today={today(tz)} />
        </fieldset>
      )}

      <fieldset className="field">
        <legend>What times?</legend>
        <div className="day-chips time-presets" role="group" aria-label="Common time windows">
          {TIME_PRESETS.map((p) => (
            <button
              type="button"
              key={p.label}
              className="chip"
              aria-pressed={start === p.start && end === p.end}
              onClick={() => {
                setStart(p.start);
                setEnd(p.end);
              }}
            >
              {p.label}
            </button>
          ))}
        </div>
        <div className="time-row">
          <label className="select">
            <span className="visually-hidden">From</span>
            <select value={start} onChange={(e) => setStart(Number(e.target.value))}>
              {times.map((t) => (
                <option key={t} value={t}>
                  {formatMinute(t)}
                </option>
              ))}
            </select>
          </label>
          <span className="to">to</span>
          <label className="select">
            <span className="visually-hidden">Until</span>
            <select value={end} onChange={(e) => setEnd(Number(e.target.value))}>
              {times.map((t) => (
                <option key={t} value={t}>
                  {formatMinute(t)}
                  {t <= start ? ' (next day)' : ''}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="hint">
          {span === 1440
            ? start === 0
              ? 'All 24 hours each day.'
              : `All 24 hours a day, starting at ${formatMinute(start)}.`
            : `${formatDuration(span)} a night${end <= start && end !== 0 ? ', running past midnight' : ''}.`}{' '}
          Times are in this zone, and everyone sees them in their own:
        </p>
        <ZonePicker value={tz} onChange={setTz} detected={detectedZone()} />
      </fieldset>


      <fieldset className="field">
        <legend>How long is a raid, and how big?</legend>
        <div className="time-row">
          <label className="select">
            <span className="visually-hidden">Raid length</span>
            <select value={length} onChange={(e) => setLength(Number(e.target.value))}>
              {LENGTHS.map((m) => (
                <option key={m} value={m}>
                  {formatDuration(m)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <RaidSize
          size={size}
          makeup={makeup}
          onChange={(n, m) => {
            setSize(n);
            setMakeup(m);
          }}
        />
        {size > 0 && (
          <p className="hint">
            Best times seats each person once, in a role they play, and shows what a {size} still needs.
          </p>
        )}
      </fieldset>

      <fieldset className="field">
        <legend>Who can answer?</legend>
        <label className="check">
          <input type="checkbox" checked={discordOnly} onChange={(e) => setDiscordOnly(e.target.checked)} />
          <span>Everyone signs in with Discord to answer</span>
        </label>
        <p className="hint">
          {discordOnly
            ? 'No one can take someone else’s name, and everyone can sign in again on any device.'
            : 'Without it, anyone who types a name can change those answers, unless that person locked them.'}
        </p>
      </fieldset>

      <details className="field more" open={editing || undefined}>
        <summary>Classes, server time, slot size &amp; notes</summary>
        <fieldset className="field">
          <legend>Classes</legend>
          <div className="day-chips" role="group" aria-label="Classes to offer">
            {classOptions.map((c) => (
              <button
                type="button"
                key={c}
                className="chip class-chip icon-chip"
                style={classStyle(c)}
                aria-pressed={classes.includes(c)}
                onClick={() => setClasses((list) => toggle(list, c))}
              >
                <ClassIcon cls={c} />
                {c}
              </button>
            ))}
          </div>
          <p className="hint">
            Raid roles come from each player’s specs.
          </p>
        </fieldset>
        <fieldset className="field">
          <legend>Server time</legend>
          <label className="check">
            <input type="checkbox" checked={realm !== ''} onChange={(e) => setRealm(e.target.checked ? REALM_TIME : '')} />
            <span>Show the server’s time beside every time</span>
          </label>
          {realm !== '' && <ZonePicker value={realm} onChange={setRealm} label="Server time zone" />}
        </fieldset>
        <fieldset className="field">
          <legend>Slot size</legend>
          <div className="segmented" role="radiogroup" onKeyDown={moveChoice} aria-label="Slot size">
            {SLOT_SIZES.map((s) => (
              <button
                type="button"
                role="radio"
                key={s}
                tabIndex={slot === s ? 0 : -1} aria-checked={slot === s}
                disabled={answered && s !== initial.slot}
                onClick={() => changeSlot(s)}
              >
                {s} min
              </button>
            ))}
          </div>
          {answered && <p className="hint">Slot size is fixed once people have answered.</p>}
        </fieldset>
        <div className="field">
          <label htmlFor="poll-notes">Note for everyone</label>
          <textarea
            id="poll-notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={3}
            maxLength={600}
            placeholder="Mark every night you could make it, even if it’s not ideal."
          />
        </div>
      </details>

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {cells > 1000 && !error && <p className="error">That’s {cells} slots: pick fewer days, a shorter window or bigger slots.</p>}

      <button className="button primary wide" type="submit" disabled={busy}>
        {busy ? busyLabel : submitLabel}
      </button>
    </form>
  );
}
