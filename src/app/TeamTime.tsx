import { useId, useState } from 'react';
import type { Grid, GridColumn, GridSlot } from '../core/grid';
import type { Poll } from '../core/types';
import type { Raid } from '../core/raid';
import { formatDate, formatDuration, formatRange, formatTime, serverTime, weekdayName } from '../core/format';
import { parseSlotKey } from '../core/slots';
import { MINUTE, compareDates, localTime } from '../core/time';
import { lengthChoices } from './BestTimes';

/** Where the choice starts: the coming night's slot nearest 8pm, in the reader's zone. */
function usualStart(grid: Grid, zone: string): string {
  const column = grid.columns.find((c) => c.slots[c.slots.length - 1].instant > Date.now()) ?? grid.columns[0];
  const far = (s: GridSlot) => Math.abs(localTime(s.instant, zone).minutes - 20 * 60);
  return column.slots.reduce((best, s) => (far(s) < far(best) ? s : best)).key;
}

/**
 * An organizer sets a team's raid time by hand: one of the chart's own slots, read in their zone, and how
 * long it runs. The choice is held as the slot's key, so changing the zone shown doesn't move it.
 */
export function TeamTime({
  poll,
  grid,
  zone,
  raid,
  onSave,
  onCancel,
}: {
  poll: Poll;
  grid: Grid;
  zone: string;
  raid: Raid | null;
  onSave: (raid: Pick<Raid, 'start' | 'minutes' | 'skips'>) => Promise<void>;
  onCancel: () => void;
}) {
  const [key, setKey] = useState(() => (raid && grid.byKey.has(raid.start) ? raid.start : usualStart(grid, zone)));
  const [minutes, setMinutes] = useState(raid?.minutes ?? poll.length);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const id = `time-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  // The hub's hours can change while this is open.
  const slot = grid.byKey.get(key) ?? grid.byKey.get(usualStart(grid, zone))!;
  const column = grid.columns[slot.col];
  const dayName = (c: GridColumn) =>
    grid.mode === 'dates' ? `${weekdayName(c.weekday)} ${formatDate(c.date)}` : weekdayName(c.weekday, 'long');
  const end = slot.instant + minutes * MINUTE;
  const server = serverTime(poll.realm, zone, slot.instant, end);
  // The day it falls on for the reader, as the card will say it: past midnight that isn't the night's.
  const on = localTime(slot.instant, zone);

  return (
    <form
      className="team-time"
      aria-label="Set the team’s time"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        // Nights called off stay called off when the raid stays on the same day.
        const sameDay = raid && parseSlotKey(raid.start)?.day === parseSlotKey(slot.key)?.day;
        try {
          await onSave({ start: slot.key, minutes, skips: sameDay ? raid.skips : [] });
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
          setBusy(false);
        }
      }}
    >
      <div className="team-time-fields">
        <label htmlFor={`${id}-day`}>
          <span>Night</span>
          <select
            id={`${id}-day`}
            value={slot.col}
            onChange={(e) => {
              const col = Number(e.target.value);
              // The same time of day on the other night.
              setKey((grid.cells[slot.row][col] ?? grid.columns[col].slots[0]).key);
            }}
          >
            {grid.columns.map((c, i) => (
              <option key={c.day} value={i}>
                {dayName(c)}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor={`${id}-start`}>
          <span>Starts</span>
          <select id={`${id}-start`} value={slot.key} onChange={(e) => setKey(e.target.value)}>
            {column.slots.map((s) => (
              <option key={s.key} value={s.key}>
                {formatTime(s.instant, zone)}
                {compareDates(localTime(s.instant, zone), column.date) > 0 ? ' (next day)' : ''}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor={`${id}-length`}>
          <span>Runs for</span>
          <select id={`${id}-length`} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
            {lengthChoices(poll.length, raid?.minutes ?? poll.length).map((m) => (
              <option key={m} value={m}>
                {formatDuration(m)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="team-time-when">
        {grid.mode === 'weekly' ? `${weekdayName(on.weekday, 'long')}s` : `${weekdayName(on.weekday)} ${formatDate(on)}`},{' '}
        {formatRange(slot.instant, end, zone)}
      </p>
      {server && <p className="best-server">{server} server time</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="team-actions">
        <button type="submit" className="button small primary" disabled={busy}>
          {busy ? 'saving…' : 'set this time'}
        </button>
        <button type="button" className="text-button" onClick={onCancel}>
          cancel
        </button>
      </div>
    </form>
  );
}
