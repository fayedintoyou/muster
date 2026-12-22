import type { CSSProperties, ReactNode } from 'react';
import { formatMinute } from '../core/format';
import { tzOffset } from '../core/time';
import { glow } from './glow';

// The street from muster's first home page, with real hours in it: a house for each night, a window for each
// hour, brighter the more people are free. Used wherever hours are read, so they always look the same.

const ROOFS = ['gable', 'flat', 'steep', 'gable', 'chimney', 'flat', 'steep'];

export interface Pane {
  level: number;
  /** Outlined: a raid, or the time picked. */
  on?: boolean;
  /** Pressing it does something; the label says what it is. */
  label?: string;
  onPress?: () => void;
}

export function Street({
  nights,
  hours,
  pane,
  zone,
  realm,
  now = Date.now(),
  className = '',
}: {
  nights: { weekday: number; door: ReactNode; lit?: boolean }[];
  /** Hours of the evening on the reader's clock; 24 and later are after midnight. */
  hours: number[];
  pane: (night: number, hour: number) => Pane;
  zone: string;
  realm: string;
  now?: number;
  className?: string;
}) {
  // Server time gets a column of its own when it reads differently.
  const shift = realm ? tzOffset(now, realm) - tzOffset(now, zone) : 0;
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
              {hours.map((h) => {
                const p = pane(i, h);
                const props = {
                  className: 'window',
                  'data-on': p.on || undefined,
                  'data-full': p.level > 0.97 || undefined,
                  style: { '--level': p.level, '--pane': glow(p.level) } as CSSProperties,
                };
                return p.onPress ? (
                  <button key={h} type="button" aria-label={p.label} onClick={p.onPress} {...props} />
                ) : (
                  <span key={h} {...props} />
                );
              })}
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
