import { useState } from 'react';
import type { Evidence } from '../../core/logs/evidence';
import { clock } from '../../core/logs/windfury';

export function FightTimeline({ evidence: e }: { evidence: Evidence }) {
  const [skill, setSkill] = useState('');
  const [buff, setBuff] = useState('');
  const [index, setIndex] = useState(0);
  const selected = e.actions.find((a) => a.name === skill);
  const aura = e.buffs.find((b) => b.name === buff);
  const rows = e.windows.map((w, i) => {
    const inside = (t: number) => t >= w.start && (t < w.end || (i === e.windows.length - 1 && t === w.end));
    const count = selected ? selected.times.filter(inside).length : w.casts;
    const up = aura?.spans.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(w.end, b) - Math.max(a, w.start)), 0);
    const markers = e.markers.filter((m) => inside(m.time));
    return { w, count, markers, pct: up == null ? null : Math.round((up * 100) / (w.end - w.start)) };
  });
  const max = Math.max(1, ...rows.map((r) => r.count ?? 0));
  const current = rows[index];
  if (!current) return <p>Timeline unavailable for this fight.</p>;
  const { w, count, markers, pct } = current;
  return (
    <div className="logs-events">
      <p className="logs-meta">This kill only. Choose a cast or buff to see when it was recorded. A dash means there’s no usable sample.</p>
      {e.unavailable.length > 0 && <p>Unavailable or incomplete · {e.unavailable.join(', ')}</p>}
      <div className="logs-filters">
        <label>
          activity
          <select value={skill} onChange={(evt) => setSkill(evt.target.value)}>
            <option value="">all casts</option>
            {e.actions.map((a) => (
              <option key={a.name} value={a.name}>
                {a.name === 'Melee' ? 'landed melee hits' : a.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          buff
          <select value={buff} onChange={(evt) => setBuff(evt.target.value)}>
            <option value="">none selected</option>
            {e.buffs.map((b) => (
              <option key={b.name}>{b.name}</option>
            ))}
          </select>
        </label>
      </div>
      {aura && <p className="logs-meta">Recorded uptime · {aura.spans.map(([a, b]) => clock(a) + '–' + clock(b)).join(', ')}</p>}
      <p className="logs-meta">Choose a window · gold shows activity{aura ? ' and lavender shows buff uptime' : ''}.</p>
      <div className="logs-chart">
        {rows.map(({ w, count, pct }, i) => (
          <button
            type="button"
            key={w.start}
            onClick={() => setIndex(i)}
            aria-pressed={i === index}
            aria-label={
              clock(w.start) +
              ' to ' +
              clock(w.end) +
              ', ' +
              (count ?? 'unavailable') +
              ' events' +
              (pct == null ? '' : ', ' + pct + '% uptime')
            }
          >
            <span>{count ?? '—'}</span>
            <span className="logs-plot">
              <i style={{ height: ((count ?? 0) * 100) / max + '%' }} />
            </span>
            {pct != null && (
              <span className="logs-coverage">
                <i style={{ width: pct + '%' }} />
              </span>
            )}
            <span>{clock(w.start)}</span>
          </button>
        ))}
      </div>
      <ol aria-live="polite">
        <li key={w.start}>
          <span>
            {clock(w.start)}–{clock(w.end)}
          </span>
          <div>
            <span>
              {count ?? '—'} {selected ? (skill === 'Melee' ? 'landed swings' : skill) : 'casts'}
              {pct != null && ' · ' + pct + '% buff uptime'}
            </span>
            <div className="logs-meta">
              {w.movement == null ? '—' : Math.round(w.movement)} yd moved · {w.mana == null ? '—' : w.mana + '%'} mana low
            </div>
            {w.raidHits != null && (
              <div className="logs-meta">
                Raid · {w.raidHits} melee hits · {w.wind ?? '—'} Windfury
              </div>
            )}
            {markers.map((m, j) => (
              <div key={j} className="logs-event">
                {clock(m.time)} · {m.label}
              </div>
            ))}
          </div>
        </li>
      </ol>
      <p className="logs-meta">
        Movement connects sampled cast positions within each window. Mana is the lowest reading at a cast. Raid hits count damaging strikes
        only.
      </p>
    </div>
  );
}
