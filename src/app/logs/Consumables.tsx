import { GATE_SHARE_PERCENT } from '../../core/logs/threshold';
import { coverage, type preparationReview } from '../../core/logs/preparation';
import { uses } from '../../core/logs/words';
import { clock } from '../../core/logs/windfury';
import { COPY } from './copy';

type Review = ReturnType<typeof preparationReview>;

export function Consumables({ review, player, picked, size, output, gapsOnly, filter, jump }: {
  review: Review;
  player: string;
  picked: string | null;
  size: number;
  output: string;
  gapsOnly: boolean;
  filter: (gaps: boolean) => void;
  jump: (name: string, time: number) => void;
}) {
  const { missing, partial, full, other, issues, combat, effects, end } = review;
  const total = issues.length + full.length;
  if (!total && !other.length && !combat.length && !effects.length) return <p>No comparable consumables recorded.</p>;
  const section = (title: string, checks: Review['issues'], note?: string) => checks.length > 0 && (
    <section className="prep-section">
      <h4>{title} · {checks.length}</h4>
      {note && <p className="logs-meta">{note}</p>}
      <ul className="logs-states">
        {checks.map(({ row, timing, state }) => (
          <li key={row.name} className={state === 'missing' || state === 'partial' ? 'supply-warn' : ''}>
            <span>{row.name} {row.median !== undefined && <span className="logs-meta">· {row.slot === 'imbue' ? 'weapon buff' : row.slot ?? 'prep'}</span>}</span>
            <span>{coverage(row.player)}</span>
            <div className="prep-detail">
              {timing && state === 'partial' && (
                <>
                  <div className="prep-track" aria-hidden="true">
                    {timing.spans.map(([a,b]) => (
                      <i key={a} style={{ left: a / end * 100 + '%', width: (b-a) / end * 100 + '%' }} />
                    ))}
                  </div>
                  <p>{timing.detail} {timing.action} <button className="text-button" onClick={() => jump(row.name, timing.at)}>see timeline →</button></p>
                </>
              )}
              <span className="logs-meta">{row.median === undefined
                ? COPY.hadItOf(row.had, size) + ' · choices varied'
                : picked ? picked + ' · ' + coverage(row.median)
                : COPY.hadItOf(row.had, size) + ' · median coverage ' + coverage(row.median)}</span>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
  return (
    <article className="logs-advice logs-prep">
      <span className="logs-category">{player} · {clock(end)} · compared with {picked ?? size + ' ranked kills'}</span>
      <h3>Consumables</h3>
      {total > 0 && (
        <>
          <div className="prep-counts">
            <span><strong>{missing.length}</strong>Not seen</span>
            <span><strong>{partial.length}</strong>Partial</span>
            <span><strong>{full.length}</strong>Full fight</span>
          </div>
          <div className="review-choices">
            <button className="toggle quiet" aria-pressed={!gapsOnly} onClick={() => filter(false)}>all</button>
            <button className="toggle quiet" aria-pressed={gapsOnly} onClick={() => filter(true)}>coverage gaps · {issues.length}</button>
          </div>
          {gapsOnly && !issues.length && <p>No gaps in the tracked buffs.</p>}
        </>
      )}
      {section('Not seen', missing, picked
        ? `${picked} had these buffs. Check which ones fit your setup before the next pull.`
        : `At least ${GATE_SHARE_PERCENT}% of the comparison kills had these buffs. Check which ones fit your setup before the next pull.`)}
      {section('Partial coverage', partial, partial.some(b => b.timing) ? 'Gold shows when each buff was active, from pull to kill.' : 'Only total coverage is available for these buffs.')}
      {(!gapsOnly || !total) && (
        <>
          {section('Full fight', full)}
          {section('Other choices', other, 'Less common buffs or a different flask. These don’t count as gaps.')}
          {combat.length > 0 && (
            <section className="prep-section">
              <h4>Combat uses</h4>
              {review.potionNote && <p>{review.potionNote} Check whether that potion fits your plan for this fight.</p>}
              <p className="logs-meta">Counts reflect recorded casts. A buff alone only confirms the effect.</p>
              <ul className="logs-states">
                {combat.map(r => (
                  <li key={r.name}>
                    <span>{r.name} <span className="logs-meta">{r.prof ?? r.slot}</span></span>
                    <span>{r.playerCount ? uses(r.playerCount) : r.effectSeen ? 'effect seen' : 'not seen'}</span>
                    <span className="logs-meta">
                      {picked ? picked : r.had + ' of ' + size + ' recorded · median'} · {r.medianCount !== undefined
                        ? uses(r.medianCount) : coverage(r.median) + ' coverage'}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {effects.length > 0 && (
            <section className="prep-section">
              <h4>Consumable effects</h4>
              <p className="logs-meta">Output alone can’t tell us whether a buff was active.</p>
              <ul className="logs-states">
                {effects.map(d => (
                  <li key={d.name}>
                    <span>{d.name}</span><span>{d.player.toFixed(1)} {output}</span>
                    <span className="logs-meta">{picked ?? 'Median'} · {d.median.toFixed(1)} {output}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </article>
  );
}
