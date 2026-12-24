import { FightNav, NightNav } from './Navigation';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { uptimeText, type RaidView as View } from '../../core/logs/raid';
import { copyText } from '../copy';
import { Cue, Link } from './shared';
import { KIND, RAID, clock, group } from './raidCopy';
import type { NightAnswer, Other } from './types';
import { useAnswer } from './useAnswer';
import './raid.css';

// The raid's view of one fight (docs/logs-deeper.md): how the kill stands, the night's pulls, the boss over time, what the
// boss did, who died, and what the group brought. Names appear only where tied to an event; nothing here is a per-player
// figure or a list ordered by one.

const WCL_REPORTS = 'https://forever.warcraftlogs.com/reports/';
type Ready = View & { status: 'ready' };

export function RaidView({ base, api, report, fight }: { base: string; api: string; report: string; fight: string }) {
  const { answer } = useAnswer<Ready>(`${api}/${report}/${fight}`);
  const { answer: roster } = useAnswer<Extract<NightAnswer, { status: 'ready' }>>(`${api}/${report}`);
  const v = answer?.status === 'ready' ? answer : null;
  const to = (actor: number) => `${base}/${report}/${fight}/${actor}`;
  // Anchors (#mechanics, #deaths, #prep, #pulls) are there only once the answer is, so the jump waits for it.
  useEffect(() => {
    if (v && location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: 'start' });
  }, [v === null]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <NightNav base={base} api={api} report={report} start={v?.night.start} />
      <FightNav base={base} report={report} night={roster?.status === 'ready' ? roster.night : undefined}
        fight={Number(fight)} view="raid" title={v?.fight.name} />
      <div className="logs-slot raid">
        {v ? (
          <Body v={v} base={base} report={report} fight={fight} to={v.fight.kill ? to : undefined} />
        ) : (
          <Cue answer={answer as Other | null} />
        )}
      </div>
    </>
  );
}

function Body({ v, base, report, fight, to }: { v: Ready; base: string; report: string; fight: string; to: ((actor: number) => string) | undefined }) {
  const [copied, setCopied] = useState<'copied' | 'failed' | null>(null);
  const who = (actor: number, name: string): ReactNode => (to ? <Link to={to(actor)}>{name}</Link> : name);
  const noted = v.sources.length > 0;
  return (
    <>
      <Standing v={v} />
      {v.pulls.length > 1 && (
        <section id="pulls" className="logs-part">
          <h2 className="panel-title">{RAID.pulls}</h2>
          <ol className="raid-pulls">
            {v.pulls.map((p) => (
              <li key={p.fight}>
                <Link to={`${base}/${report}/${p.fight}`} title={v.fight.name} className="raid-pull" current={String(p.fight) === fight}>
                  <span className="raid-pull-bar" aria-hidden="true">
                    <i className={p.kill ? 'kill' : ''} style={{ height: p.kill || p.bossPercent === null ? '100%' : `${Math.max(4, 100 - p.bossPercent)}%` }} />
                  </span>
                  <span className="raid-pull-time">{clock(p.seconds * 1000)}</span>
                  <span className="logs-meta">{p.kill ? RAID.pullKill : p.bossPercent === null ? '' : RAID.pullAt(p.bossPercent)}</span>
                </Link>
              </li>
            ))}
          </ol>
        </section>
      )}
      {(v.health.length > 1 || v.bossCasts.length > 0 || v.deaths.length > 0) && (
        <section id="chart" className="logs-part">
          <h2 className="panel-title">{RAID.chart}</h2>
          <Chart v={v} />
        </section>
      )}
      {(v.mechanics.length > 0 || v.handled.length > 0) && (
        <section id="mechanics" className="logs-part">
          <h2 className="panel-title">{RAID.mechanics}</h2>
          {v.reference.length > 0 && <p className="logs-meta raid-others">{RAID.othersAre(v.reference.length)}</p>}
          <ul className="raid-rows">
            {v.mechanics.map((m) => (
              <li key={m.ability} className={m.finding ? 'finding' : undefined}>
                <div className="raid-row-head">
                  <strong>{m.ability}</strong>
                  <span>{RAID.damageAMinute(group(m.perMinute))}</span>
                </div>
                <p className="logs-meta">
                  {RAID.hitPlayers(m.playersHit)}
                  {m.reference && ` · ${RAID.others(group(m.reference.perMinute), m.reference.had, m.reference.of)}`}
                </p>
                {m.note ? (
                  <p className="raid-note">
                    <span>{KIND[m.note.kind]}</span> · {m.note.response}
                  </p>
                ) : (
                  noted && <p className="logs-meta">{RAID.noNote}</p>
                )}
              </li>
            ))}
          </ul>
          {v.handled.length > 0 && (
            <>
              <h3 className="logs-sub-head">{RAID.handled}</h3>
              <ul className="raid-rows">
                {v.handled.map((h) => (
                  <li key={`${h.type}/${h.ability}`}>
                    <div className="raid-row-head">
                      <strong>{h.ability}</strong>
                      <span>{(h.type === 'dispel' ? RAID.dispels : RAID.interrupts)(h.count)}</span>
                    </div>
                    <p className="logs-meta">
                      {RAID.aMinute(h.perMinute.toFixed(1))}
                      {h.reference !== null && ` · ${RAID.handledOthers(h.reference.toFixed(1))}`}
                    </p>
                    {h.note && (
                      <p className="raid-note">
                        <span>{KIND[h.note.kind]}</span> · {h.note.response}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          {noted && (
            <p className="logs-meta raid-sources">
              {RAID.notesFrom}{' '}
              {v.sources.map((s, i) => (
                <span key={s.url}>
                  {i > 0 && ', '}
                  <a href={s.url} target="_blank" rel="noopener noreferrer">
                    {s.label}
                  </a>
                </span>
              ))}
            </p>
          )}
        </section>
      )}
      <section id="deaths" className="logs-part">
        <h2 className="panel-title">{RAID.deaths}</h2>
        {v.deaths.length ? (
          <>
          <ol className="raid-deaths">
            {v.deaths.map((d, i) => (
              <li key={`${d.actor}/${d.at}`} className={d.echo ? 'echo' : undefined}>
                <span className={i === 0 ? 'raid-time first' : 'raid-time'}>{clock(d.at)}</span>
                <div>
                  <p>
                    {who(d.actor, d.name)}
                    {d.by && ` · ${RAID.killedBy(d.by)}`}
                    {d.kind && <span className="logs-meta"> · {KIND[d.kind]}</span>}
                    {!d.by && d.hits.length === 0 && <span className="logs-meta"> · {RAID.causeUnrecorded}</span>}
                  </p>
                  {d.hits.length > 0 && (
                    <p className="logs-meta">
                      {RAID.lastHits}: {d.hits.map((h) => `${h.ability} ${group(h.amount)}`).join(', ')}
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ol>
          {v.deaths.some((d) => d.echo) && <p className="logs-meta raid-echo">{RAID.echoNote(v.deaths.filter((d) => d.echo).length)}</p>}
          </>
        ) : (
          !v.unavailable.some((u) => u.startsWith('Deaths')) && <p className="logs-sentence">{RAID.noDeaths}</p>
        )}
      </section>
      {(v.prep.length > 0 || v.debuffs.length > 0) && (
        <section id="prep" className="logs-part">
          <h2 className="panel-title">{RAID.prep}</h2>
          {v.prep.map((p) => (
            <div key={p.slot} className="raid-prep">
              <div className="raid-row-head">
                <strong>{RAID.slot[p.slot]}</strong>
                <span>{RAID.hadOf(p.had, p.of)}</span>
              </div>
              <span className="raid-track" aria-hidden="true">
                <i style={{ width: `${(100 * p.had) / p.of}%` }} />
              </span>
              {p.without.length > 0 && (
                <details className="logs-review">
                  <summary>{RAID.without[p.slot]}</summary>
                  <ul className="raid-without">
                    {p.without.map((w) => (
                      <li key={w.actor}>{who(w.actor, w.name)}</li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          ))}
          {v.debuffs.length > 0 && (
            <>
              <h3 className="logs-sub-head">{RAID.debuffs}</h3>
              <p className="logs-meta raid-others">{RAID.debuffsNote}</p>
              {v.debuffs.some((d) => !onlyHere(d)) && (
                <ul className="raid-rows">
                  {v.debuffs.filter((d) => !onlyHere(d)).map((d) => (
                    <Debuff key={d.name} d={d} />
                  ))}
                </ul>
              )}
              {v.debuffs.some(onlyHere) && (
                <details className="logs-review raid-only">
                  <summary>{RAID.onlyHere}</summary>
                  <ul className="raid-rows">
                    {v.debuffs.filter(onlyHere).map((d) => (
                      <Debuff key={d.name} d={d} />
                    ))}
                  </ul>
                </details>
              )}
            </>
          )}
        </section>
      )}
      {v.unavailable.length > 0 && (
        <ul className="logs-meta raid-unavailable">
          {v.unavailable.map((u) => (
            <li key={u}>{u}</li>
          ))}
        </ul>
      )}
      <div className="logs-copy">
        <button
          type="button"
          className="button"
          onClick={() => void copyText(v.words.bundle).then((ok) => setCopied(ok ? 'copied' : 'failed'))}
        >
          {RAID.copy}
        </button>
        <span className="logs-meta" role="status">
          {copied === 'copied' ? RAID.copied : copied === 'failed' ? RAID.copyFailed : ''}
        </span>
        <a href={`${WCL_REPORTS}${report}#fight=${fight}`} target="_blank" rel="noopener noreferrer">
          {RAID.fightOnLogs}
        </a>
      </div>
      {v.reference.length > 0 && (
        <p className="logs-meta raid-sources">
          {RAID.referenceTitle}:{' '}
          {v.reference.map((r, i) => (
            <span key={`${r.report}/${r.fight}`}>
              {i > 0 && ', '}
              <a href={`${WCL_REPORTS}${r.report}#fight=${r.fight}`} target="_blank" rel="noopener noreferrer">
                {RAID.referenceKill(r.guild, clock(r.seconds * 1000))}
              </a>
            </span>
          ))}
        </p>
      )}
    </>
  );
}

/** A debuff we had that none of the fastest kills had. */
const onlyHere = (d: Ready['debuffs'][number]) => d.others === 0 && d.reference !== null && d.uptime > 0;

function Debuff({ d }: { d: Ready['debuffs'][number] }) {
  return (
    <li>
      <div className="raid-row-head">
        <strong>{d.name}</strong>
        <span>{uptimeText(d.uptime)}</span>
      </div>
      {d.reference !== null && <p className="logs-meta">{RAID.debuffOthers(Math.round(d.reference * 100))}</p>}
    </li>
  );
}

const SHOWN_FINDINGS = 5;

function Standing({ v }: { v: Ready }) {
  const [all, setAll] = useState(false);
  const f = v.standing.fastest;
  const [min, mid, max] = f?.seconds ?? [0, 0, 0];
  const ours = v.standing.ours.seconds;
  // The scale runs from the fastest of the 50 to the larger of their slowest and our time.
  const end = Math.max(max, ours);
  const place = (s: number) => (end > min ? Math.min(100, Math.max(0, (100 * (s - min)) / (end - min))) : 50);
  const findings = all ? v.words.findings : v.words.findings.slice(0, SHOWN_FINDINGS);
  return (
    <section className="raid-standing">
      <p className="logs-headline">{v.words.headline}</p>
      {v.fight.kill && f && (
        <>
          <div className="raid-range" role="img" aria-label={RAID.rangeLabel(clock(ours * 1000), clock(min * 1000), clock(max * 1000))}>
            <i className="fast" style={{ left: 0, width: `${place(max)}%` }} />
            <i className="median" style={{ left: `${place(mid)}%` }} />
            <i className="ours" style={{ left: `${place(ours)}%` }} />
            <span className={`raid-ours${place(ours) > 85 ? ' end' : place(ours) < 15 ? ' start' : ''}`} style={{ left: `${place(ours)}%` }}>
              {clock(ours * 1000)}
            </span>
          </div>
          <p className="logs-meta raid-key">
            <span className="item">
              <span className="key-ours" aria-hidden="true" /> {RAID.keyOurs}
            </span>
            <span className="item">
              <span className="key-median" aria-hidden="true" /> {RAID.keyMedian(f.count)}
            </span>
          </p>
          <dl className="raid-figures">
            <div>
              <dt>{RAID.fastest}</dt>
              <dd>{clock(min * 1000)}</dd>
            </div>
            <div>
              <dt>{RAID.median}</dt>
              <dd>{clock(mid * 1000)}</dd>
            </div>
            <div>
              <dt>{RAID.slowest}</dt>
              <dd>{clock(max * 1000)}</dd>
            </div>
          </dl>
        </>
      )}
      {v.words.standing.length > (v.fight.kill && f ? 1 : 0) && (
        <ul className="raid-lines">
          {v.words.standing.slice(v.fight.kill && f ? 1 : 0).map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      )}
      {findings.length > 0 && (
        <ul className="logs-findings">
          {findings.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      )}
      {v.words.findings.length > SHOWN_FINDINGS && (
        <button type="button" className="text-button" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? RAID.showFewer : RAID.showAll(v.words.findings.length)}
        </button>
      )}
    </section>
  );
}

// The chart's measures, in pixels: it is drawn at its own size and the box around it scrolls, never the page.
const LEFT = 44;
const RIGHT = 16;
const HEALTH_H = 120;
const LANE_H = 36;
const AXIS_H = 26;
/** Close up is this many pixels a second. The whole fight fits the box when that leaves at least MIN_FIT; below it, it scrolls. */
const PX_PER_SECOND = 3;
const MIN_FIT = 1.5;

type Scale = 'whole' | 'close';

function Chart({ v }: { v: Ready }) {
  const [scale, setScale] = useState<Scale>('whole');
  const box = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(0);
  const [more, setMore] = useState({ left: false, right: false });
  const seconds = Math.max(1, v.fight.seconds);
  const fits = room > 0 && (room - LEFT - RIGHT) / seconds >= MIN_FIT;
  const whole = fits ? room : LEFT + RIGHT + Math.ceil(seconds * MIN_FIT);
  // Close up is never narrower than the whole fight.
  const width = scale === 'close' ? Math.max(whole, LEFT + RIGHT + Math.max(seconds * PX_PER_SECOND, 360)) : whole;
  const edges = () => {
    const el = box.current;
    if (el) setMore({ left: el.scrollLeft > 1, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 1 });
  };
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      setRoom(el.clientWidth);
      edges();
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  useLayoutEffect(edges, [width]);
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const next: Scale = e.key === 'ArrowLeft' ? 'whole' : 'close';
    setScale(next);
    (e.currentTarget.querySelector(`[data-scale=${next}]`) as HTMLElement | null)?.focus();
  };
  const x = (ms: number) => LEFT + (Math.min(Math.max(ms, 0), seconds * 1000) / 1000 / seconds) * (width - LEFT - RIGHT);
  // Times past the fight's end are not drawn; without a health line (under two samples) there is no band for it.
  const end = seconds * 1000 + 1000;
  const lanes = v.bossCasts.map((l) => ({ ...l, times: l.times.filter((t) => t >= 0 && t <= end) }));
  const deaths = v.deaths.filter((d) => d.at >= 0 && d.at <= end);
  const healthH = v.health.length > 1 ? HEALTH_H : 0;
  const height = healthH + lanes.length * LANE_H + AXIS_H;
  const y = (percent: number) => 6 + ((100 - percent) / 100) * (healthH - 12);
  const pixelsPerSecond = (width - LEFT - RIGHT) / seconds;
  const step = pixelsPerSecond >= 2.5 ? 30 : pixelsPerSecond >= 1.2 ? 60 : 120;
  const ticks = Array.from({ length: Math.floor(seconds / step) + 1 }, (_, i) => i * step);
  const line = v.health.filter(([ms]) => ms >= 0 && ms <= end).map(([ms, p], i) => `${i ? 'L' : 'M'}${x(ms).toFixed(1)} ${y(p).toFixed(1)}`).join('');
  return (
    <>
      <div className="segmented raid-scale" role="radiogroup" aria-label={RAID.chart} onKeyDown={move}>
        {(['whole', 'close'] as const).map((k) => (
          <button key={k} type="button" role="radio" data-scale={k} aria-checked={scale === k} tabIndex={scale === k ? 0 : -1} onClick={() => setScale(k)}>
            {k === 'whole' ? RAID.wholeFight : RAID.closeUp}
          </button>
        ))}
      </div>
      <div className="raid-chart">
        <div className="raid-lanes" style={{ paddingTop: healthH }}>
          {lanes.map((l) => (
            <span key={l.ability} style={{ height: LANE_H }} title={l.ability}>
              <em>{l.ability}</em>
            </span>
          ))}
        </div>
        <div
          ref={box}
          className={`raid-scroll${more.left ? ' more-left' : ''}${more.right ? ' more-right' : ''}`}
          onScroll={edges}
          tabIndex={0}
          role="region"
          aria-label={RAID.chartLabel(v.fight.name)}
        >
          <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={RAID.chartLabel(v.fight.name)}>
            {(healthH ? [0, 50, 100] : []).map((p) => (
              <g key={p}>
                <line className="raid-grid" x1={LEFT} x2={width - RIGHT} y1={y(p)} y2={y(p)} />
                <text className="logs-axis" x={LEFT - 6} y={y(p) + 4} textAnchor="end">{`${p}%`}</text>
              </g>
            ))}
            {line && <path className="raid-health" d={line} />}
            {lanes.map((l, i) => {
              const top = healthH + i * LANE_H;
              return (
                <g key={l.ability}>
                  <line className="raid-grid" x1={LEFT} x2={width - RIGHT} y1={top + LANE_H} y2={top + LANE_H} />
                  {l.times.map((t, n) => (
                    <line key={n} className="raid-cast" x1={x(t)} x2={x(t)} y1={top + 9} y2={top + LANE_H - 9} />
                  ))}
                </g>
              );
            })}
            {deaths.map((d) => (
              <line key={`${d.actor}/${d.at}`} className="raid-death" x1={x(d.at)} x2={x(d.at)} y1={0} y2={height - AXIS_H}>
                <title>{RAID.deathAt(clock(d.at), d.name)}</title>
              </line>
            ))}
            {ticks.map((s) => (
              <text key={s} className="logs-axis" x={x(s * 1000)} y={height - 8} textAnchor={x(s * 1000) > width - 24 ? 'end' : 'middle'}>
                {clock(s * 1000)}
              </text>
            ))}
          </svg>
        </div>
      </div>
      <details className="logs-review">
        <summary>{RAID.chartText}</summary>
        <ul className="raid-rows">
          {v.health.length > 1 && (
            <li>
              <strong>{RAID.bossHealth}</strong>
              <p className="logs-meta">{healthSteps(v.health).join(' · ')}</p>
            </li>
          )}
          {lanes.map((l) => (
            <li key={l.ability}>
              <strong>{l.ability}</strong>
              <p className="logs-meta">{l.times.map((t) => clock(t)).join(' · ')}</p>
            </li>
          ))}
          {v.deaths.length > 0 && (
            <li>
              <strong>{RAID.deaths}</strong>
              <p className="logs-meta">{v.deaths.map((d) => RAID.deathAt(clock(d.at), d.name)).join(' · ')}</p>
            </li>
          )}
        </ul>
      </details>
    </>
  );
}

/** The samples that tell the story: the first and the last, each fall of 10 points from the last one told, and every rise (a heal)
 *  with the low just before it. */
function healthSteps(health: [number, number][]): string[] {
  const told: [number, number][] = [];
  const tell = (s: [number, number]) => {
    if (!told.some((t) => t[0] === s[0])) told.push(s);
  };
  health.forEach((s, i) => {
    const before = health[i - 1];
    if (i === 0 || i === health.length - 1 || Math.abs(s[1] - told[told.length - 1]![1]) >= 10 || (before && s[1] > before[1])) {
      if (before && s[1] > before[1]) tell(before);
      tell(s);
    }
  });
  return told.sort((a, b) => a[0] - b[0]).map(([ms, p]) => RAID.healthAt(p, clock(ms)));
}
