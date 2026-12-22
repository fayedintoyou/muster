import type { CSSProperties, ReactNode } from 'react';
import { formatMinute } from '../core/format';
import { tzOffset } from '../core/time';
import { glow } from './glow';

// The street from muster's first home page, with real hours in it: a house for each night, a window for each
// hour, brighter the more people are free. Used wherever hours are read, so they always look the same.

const ROOFS = ['gable', 'flat', 'steep', 'gable', 'chimney', 'flat', 'steep'];

export interface Pane {
  level: number;
  /** Pressing it does something; the label says what it is. */
  label?: string;
  onPress?: () => void;
}

/** A stretch of an evening with a raid in it, or the one picked: a single tall window, moonlit. */
export interface Tall {
  night: number;
  /** Hours of the evening, to the quarter: 21.5 is half past nine. */
  from: number;
  to: number;
  level: number;
  label?: string;
  onPress?: () => void;
}

export function Street({
  nights,
  hours,
  pane,
  tall = [],
  zone,
  realm,
  now = Date.now(),
  className = '',
}: {
  nights: { weekday: number; door: ReactNode; lit?: boolean }[];
  /** Hours of the evening on the reader's clock; 24 and later are after midnight. */
  hours: number[];
  pane: (night: number, hour: number) => Pane;
  tall?: Tall[];
  zone: string;
  realm: string;
  now?: number;
  className?: string;
}) {
  // Server time gets a column of its own when it reads differently.
  const shift = realm ? tzOffset(now, realm) - tzOffset(now, zone) : 0;
  // Where an hour falls down the front of a house: whole windows with their gaps, then part of one.
  const down = (hour: number, end: boolean) => {
    const at = Math.min(Math.max(hour - hours[0], 0), hours.length);
    const whole = end ? Math.max(0, Math.ceil(at) - 1) : Math.min(Math.floor(at), hours.length - 1);
    return `(var(--win-h) + var(--win-gap)) * ${whole} + var(--win-h) * ${at - whole}`;
  };
  // Two raids at once stand side by side.
  const lanes = (night: number) => {
    const list = tall.filter((t) => t.night === night && t.to > hours[0] && t.from < hours[hours.length - 1] + 1).sort((a, b) => a.from - b.from);
    const ends: number[] = [];
    const placed = list.map((t) => {
      const free = ends.findIndex((e) => e <= t.from);
      const lane = free < 0 ? ends.length : free;
      ends[lane] = t.to;
      return { t, lane };
    });
    return placed.map((x) => ({ ...x, of: ends.length }));
  };
  return (
    <div className={`street nights ${className}`} data-server={shift !== 0 || undefined}>
      <div className="street-row">
        <div className="street-times" aria-hidden="true">
          {hours.map((h) => (
            <span key={h}>{formatMinute(h * 60)}</span>
          ))}
        </div>
        {shift !== 0 && (
          <div className="street-times street-server" aria-hidden="true">
            {hours.map((h) => (
              <span key={h}>{formatMinute(h * 60 + shift)}</span>
            ))}
          </div>
        )}
        {nights.map((n, i) => (
          <div key={i} className="house" data-roof={ROOFS[i % 7]}>
            <span className="roof" />
            <span className="house-body">
              <span className="panes">
              {hours.map((h) => {
                const p = pane(i, h);
                const props = {
                  className: 'window',
                  'data-full': p.level > 0.97 || undefined,
                  style: { '--level': p.level, '--pane': glow(p.level) } as CSSProperties,
                };
                return p.onPress ? (
                  <button key={h} type="button" aria-label={p.label} onClick={p.onPress} {...props} />
                ) : (
                  <span key={h} {...props} />
                );
              })}
              {lanes(i).map(({ t, lane, of }) => {
                const props = {
                  className: 'window-tall',
                  style: {
                    '--level': t.level,
                    top: `calc(${down(t.from, false)})`,
                    height: `calc(${down(t.to, true)} - (${down(t.from, false)}))`,
                    left: `${(lane / of) * 100}%`,
                    width: `calc(${100 / of}% - ${of > 1 ? 1 : 0}px)`,
                  } as CSSProperties,
                };
                return t.onPress ? (
                  <button key={`${t.from}/${lane}`} type="button" aria-label={t.label} title={t.label} onClick={t.onPress} {...props} />
                ) : (
                  <span key={`${t.from}/${lane}`} {...props} />
                );
              })}
              </span>
              <span className="door" data-lit={n.lit || undefined}>
                {n.door}
              </span>
            </span>
          </div>
        ))}
      </div>
      {shift !== 0 && (
        <p className="street-key" aria-hidden="true">
          <span>you</span>
          <span>server</span>
        </p>
      )}
    </div>
  );
}
