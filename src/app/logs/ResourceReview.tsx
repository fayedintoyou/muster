import { useEffect, useState } from 'react';
import { clock } from '../../core/logs/windfury';
import type { PracticeSummary } from '../../core/logs/resources';
import type { ComparisonReady, FightView, Other } from './types';
import { Cue, Link } from './shared';
import { useAnswer } from './useAnswer';

export function ResourceReview({ answer, jump }: { answer: ComparisonReady; jump: (skill: string, time: number) => void }) {
  const r = answer.resources;
  if (!r) return null;
  const points = answer.evidence.power?.[r.kind] ?? [];
  const end = answer.fight.seconds * 1000;
  const compareNames = answer.player.class === 'Warrior' ? ['Heroic Strike', 'Cleave']
    : answer.player.class === 'Mage' && answer.player.spec === 'Arcane' ? ['Arcane Blast', 'Arcane Wrath', 'Arcane Missiles'] : [];
  const rates = answer.comparison.rows.filter(row => row.type === 'cast' && compareNames.includes(row.name));
  return (
    <section className="power-review" aria-label="Resource review">
      <h2 className="panel-title">{r.kind === 'mana' ? 'Mana' : r.kind === 'rage' ? 'Rage' : 'Energy'} and timing</h2>
      <p>{r.stats.join(' · ')}</p>
      {points.length > 0 ? (
        <>
          <svg viewBox="0 0 600 108" preserveAspectRatio="none" aria-hidden="true">
            {[4,54,104].map(y => <line key={y} x1="0" y1={y} x2="600" y2={y} stroke="var(--line-strong)" />)}
            {points.map(([t,v]) => <circle key={t} cx={3+594*t/end} cy={104-v} r="2.7" fill={v === 100 ? 'var(--lamp)' : 'var(--moon)'} />)}
          </svg>
          <div className="power-axis logs-meta"><span>0:00</span><span>{points.length} samples · gold at cap</span><span>{clock(end)}</span></div>
          <p className="logs-meta">Each dot is a reading at a cast or melee hit. Gaps are unsampled time.</p>
        </>
      ) : <p className="logs-meta">No usable {r.kind} readings on this fight.</p>}
      {rates.length > 0 && (
        <>
          <table className="logs-table">
            <thead><tr><th>Casts/min</th><th>{answer.names.player}</th><th>{answer.names.picked ?? 'Median'}</th></tr></thead>
            <tbody>{rates.map(row => <tr key={row.name}><td>{row.name}</td><td>{row.player.toFixed(1)}</td><td>{row.median.toFixed(1)}</td></tr>)}</tbody>
          </table>
          <p className="logs-meta">{r.kind === 'rage'
            ? 'Compare time tanking, incoming damage and available targets before treating these rates as goals.'
            : 'Fight length, mana recovery and proc timing can change the mix of spells.'}</p>
        </>
      )}
      {r.cycles && (
        <details className="logs-review">
          <summary>Arcane Blast, Missiles and Wrath · {r.cycles.length} intervals</summary>
          <p className="logs-meta">From pull or the previous Wrath to this cast. Compare how many Blasts you fit in at different mana levels. Cast counts don’t establish stack counts. A dash means no usable reading.</p>
          <table className="logs-table">
            <thead><tr><th>Wrath</th><th>Blasts</th><th>Missiles</th><th>Mana</th></tr></thead>
            <tbody>{r.cycles.map((c,i) => (
              <tr key={i}>
                <td><button className="text-button" onClick={() => jump('Arcane Wrath', c.time)}>{clock(c.time)}</button>{c.power && ' ★'}</td>
                <td>{c.blasts}{c.clear ? ' (' + c.clear + ')' : ''}</td>
                <td>{c.missiles ?? '—'}</td>
                <td>{c.mana === undefined ? '—' : c.mana + '%'}</td>
              </tr>
            ))}</tbody>
          </table>
          <p className="logs-meta">★ Arcane Power at Wrath. Parentheses count Blasts recorded during Clearcasting. Mana is sampled at Wrath.</p>
        </details>
      )}
      {r.notes.map(n => (
        <article key={n.title} className="logs-advice">
          <h3>{n.title}</h3>
          <p>{n.detail}</p>
          <p className="logs-next">{n.action}</p>
          <button className="text-button logs-jump" onClick={() => jump(n.skill, n.at)}>review {clock(n.at)} on the timeline →</button>
        </article>
      ))}
    </section>
  );
}

type Result = { fight: FightView; summary?: PracticeSummary };
function ReadFight({ fight, source, done }: { fight: FightView; source: string; done: (result: Result) => void }) {
  const { answer } = useAnswer<PracticeSummary>(source);
  useEffect(() => {
    if (answer?.status === 'ready') done({ fight, summary: answer });
    else if (answer && answer.status !== 'waiting' && answer.status !== 'offline') done({ fight });
  }, [answer, fight, done]);
  if (answer?.status === 'ready') return null;
  return <Cue answer={answer as Other | null} />;
}

export function NightPractice({ fights, own, player }: { fights: FightView[]; own: string; player: ComparisonReady['player'] }) {
  const [active, setActive] = useState(false);
  const [rows, setRows] = useState<Result[]>([]);
  const [ranked, setRanked] = useState(false);
  const [attempted, setAttempted] = useState<number[]>([]);
  const parts = own.split('/');
  const actor = parts.at(-1);
  const root = parts.slice(0, -2).join('/');
  const eligible = fights.filter(f => f.kill && f.encounterID > 0 && f.players.some(p => p.id === Number(actor)));
  if (eligible.length < 2) return null;
  const missing = rows.filter(r => r.summary && !r.summary.ranked && !attempted.includes(r.fight.id));
  const next = ranked ? missing[0]?.fight : eligible.find(f => !rows.some(r => r.fight.id === f.id));
  function record(result: Result) {
    if (ranked) {
      setAttempted(ids => [...ids, result.fight.id]);
      if (result.summary) setRows(prev => prev.map(r => r.fight.id === result.fight.id ? result : r));
    } else {
      setRows(prev => prev.some(r => r.fight.id === result.fight.id) ? prev : [...prev, result]);
    }
  }
  const path = (f: FightView) => root + '/' + f.id + '/' + actor;
  const matching = rows.filter(r => r.summary?.spec === player.spec && r.summary.role === player.role);
  const counts = new Map<string, number>();
  for (const row of matching) for (const topic of row.summary!.topics) counts.set(topic, (counts.get(topic) ?? 0) + 1);
  const repeats = [...counts].filter(([, n]) => n > 1).sort((a,b) => b[1]-a[1]);
  return (
    <section className="night-practice" aria-label="Across fights">
      <h2 className="panel-title">Across fights</h2>
      <p className="logs-meta">Check {player.name}’s {eligible.length} kills this night for recurring patterns. Each boss uses its own ranked sample when available.</p>
      {next && <button className="text-button" onClick={() => setActive(!active)}>
        {active ? 'pause' : rows.length ? 'continue review' : 'review this night'}
      </button>}
      {!next && !ranked && missing.length > 0 && (
        <button className="text-button" onClick={() => { setRanked(true); setActive(true); }}>
          load ranked comparisons for {missing.length} more {missing.length === 1 ? 'kill' : 'kills'}
        </button>
      )}
      {active && next && (
        <>
          <p role="status">Checking {next.name} · {ranked ? attempted.length + 1 : rows.length + 1} of {ranked ? missing.length + attempted.length : eligible.length}</p>
          <ReadFight key={next.id + ':' + ranked} fight={next} source={'/api' + path(next) + '?practice=' + (ranked ? 'ranked' : '1')} done={record} />
        </>
      )}
      {repeats.length > 0 && (
        <>
          <h3>Repeated as {player.spec} · {player.role}</h3>
          {repeats.map(([topic, n]) => <p key={topic}>{topic} · {n} kills</p>)}
        </>
      )}
      {rows.map(({ fight, summary }) => (
        <div className="practice-kill" key={fight.id}>
          {path(fight) === own ? <strong>{fight.name} · current</strong> :
            <Link to={path(fight) + '#abilities'} title={fight.name}>{fight.name}</Link>}
          {summary ? <>
            <span className="logs-meta"> · {summary.spec} {summary.role} · {clock(summary.seconds * 1000)}</span>
            {summary.stats.length > 0 && <p>{summary.stats.join(' · ')}</p>}
            {summary.topics.length > 0 && <p>{summary.topics.join(' / ')}</p>}
            {!summary.ranked && <p className="logs-meta">{attempted.includes(fight.id) ? 'Ranked comparison unavailable.' : 'Personal log only.'}</p>}
            {summary.ranked && !summary.topics.length && <p className="logs-meta">No checks flagged in the available data.</p>}
          </> : <span className="logs-meta"> · unavailable</span>}
        </div>
      ))}
    </section>
  );
}
