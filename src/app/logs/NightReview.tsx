import { useEffect, useState } from 'react';
import type { Line, NightBoss, NightReview as Review, RaiderNight as Raider, Spot } from '../../core/logs/night';
import { clock } from '../../core/logs/raid';
import { useCopied } from '../copy';
import { NightNav } from './Navigation';
import { Cue, Heading, Link, day } from './shared';
import type { Since } from '../../core/logs/since';
import type { NightAnswer, Other } from './types';
import { useAnswer } from './useAnswer';
import './night.css';

// A night read as a whole, and one raider's part in it (docs/logs-night.md). The sentences come from the API as they are
// shown. It fills in while Warcraft Logs is read: a boss not read yet says so, in the line its reading will take.

interface Reading {
  read: { done: number; of: number };
  refreshing: boolean;
  resetAt?: number;
}
type ReviewReady = { status: 'ready'; review: Review } & Reading;
type RaiderReady = { status: 'ready'; raider: Raider } & Reading;
interface Route {
  base: string;
  api: string;
  code: string;
}

/** Whose night was opened last in this browser, so it is offered first next week. */
const LAST = 'muster:logs-raider';
const lastRaider = (): string | null => {
  try {
    return localStorage.getItem(LAST);
  } catch {
    return null;
  }
};
const remember = (name: string) => {
  try {
    localStorage.setItem(LAST, name);
  } catch {
    // A private window: nothing is offered first.
  }
};

const replay = (route: Route, spot: Spot, who?: number) =>
  `${route.base}/${route.code}/${spot.fight}?replay=1${spot.t === undefined ? '' : `&t=${spot.t}`}${who === undefined ? '' : `&who=${who}`}`;

function Progress({ read, refreshing, resetAt }: Reading) {
  if (!refreshing || read.done >= read.of) return null;
  const at = resetAt ? new Date(resetAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : '';
  return (
    <p className="logs-wait night-progress" role="status">
      <span className="logs-dot" aria-hidden="true" />
      <span>{read.done} of {read.of} fights read{at ? `. The rest wait for Warcraft Logs’ hourly allowance, back at ${at}` : ''}.</span>
    </p>
  );
}

function Said({ route, line, title, who }: { route: Route; line: Line; title: string; who?: number }) {
  return (
    <p>
      {line.text}
      {line.spot && <> <Link to={replay(route, line.spot, who)} title={title}>watch</Link></>}
    </p>
  );
}

export function NightReview({ route, night }: { route: Route; night: Extract<NightAnswer, { status: 'ready' }>['night'] }) {
  const { answer } = useAnswer<ReviewReady>(`${route.api}/${route.code}?review=1`);
  const [copied, copy] = useCopied();
  if (answer?.status !== 'ready') {
    return (
      <>
        <p className="logs-meta logs-sub">{night.zoneName}</p>
        <Cue answer={answer as Other | null} />
      </>
    );
  }
  const { review } = answer;
  if (!review.bosses.length) return <p className="logs-sentence">No boss fights were logged that night.</p>;
  return (
    <div className="night">
      <p className="logs-meta logs-sub">{night.zoneName}</p>
      <p className="logs-headline">{review.headline}</p>
      <Progress {...answer} />
      <ul className="logs-list">
        {review.bosses.map((b) => <Boss key={b.encounter} route={route} boss={b} waiting={answer.refreshing} />)}
      </ul>
      {review.next.length > 0 && (
        <section className="logs-part">
          <h2 className="panel-title">for next time</h2>
          <ul className="logs-findings">
            {review.next.map((n) => (
              <li key={n.kind + n.title}>
                <strong>{n.title}</strong>
                <Said route={route} line={n} title={n.title} />
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className="night-share">
        <button type="button" className="button" onClick={() => copy('share', review.share)}>{copied === 'share' ? 'copied' : 'copy a summary for Discord'}</button>
      </p>
      <Raiders route={route} raiders={review.raiders} />
    </div>
  );
}

function Boss({ route, boss, waiting }: { route: Route; boss: NightBoss; waiting: boolean }) {
  const wipes = boss.pulls.filter((p) => !p.kill);
  const best = wipes.flatMap((p) => (p.bossPercent === null || p.bossPercent <= 1 ? [] : [p.bossPercent]));
  const tally = boss.kill
    ? boss.pulls.length > 1 ? `pull ${boss.pulls.findIndex((p) => p.kill) + 1}` : ''
    : `${boss.pulls.length === 1 ? 'one wipe' : `${boss.pulls.length} wipes`}${best.length ? `, best ${Math.round(Math.min(...best))}%` : ''}`;
  const before = boss.before;
  return (
    <li className="night-boss">
      <Link className="logs-row" to={replay(route, { fight: boss.fight })} title={boss.name}>
        <span className="logs-name">{boss.name}</span>
        <span className="night-time">
          {boss.kill && clock(boss.seconds * 1000)}
          {tally && <small>{tally}</small>}
        </span>
      </Link>
      {boss.lines.map((l) => <Said key={l.text} route={route} line={l} title={boss.name} />)}
      {!boss.lines.length && boss.read < boss.pulls.length && <p className="logs-meta">{waiting ? 'Still being read.' : 'This fight couldn’t be read.'}</p>}
      {before && (
        <p className="logs-meta">
          {day(before.start)}: {clock(before.seconds * 1000)}{before.pulls > 1 ? `, pull ${before.pulls}` : ''}{before.size !== boss.size ? `, with ${before.size} ${before.size === 1 ? 'player' : 'players'}; ${boss.size} this time` : ''}
        </p>
      )}
    </li>
  );
}

function Raiders({ route, raiders }: { route: Route; raiders: Review['raiders'] }) {
  const [last] = useState(lastRaider);
  const first = raiders.find((p) => p.name === last);
  const to = (id: number) => `${route.base}?night=${route.code}&raider=${id}`;
  return (
    <section className="logs-part">
      <h2 className="panel-title">one raider’s night</h2>
      {first && <p><Link className="night-mine" to={to(first.id)} title={first.name}>{first.name}</Link></p>}
      <ul className="night-raiders">
        {raiders.filter((p) => p !== first).map((p) => <li key={p.id}><Link to={to(p.id)} title={p.name}>{p.name}</Link></li>)}
      </ul>
    </section>
  );
}

export function RaiderPage({ base, api, code, raider }: Route & { raider: number }) {
  const route = { base, api, code };
  const { answer } = useAnswer<RaiderReady>(`${api}/${code}?raider=${raider}`);
  const mine = answer?.status === 'ready' ? answer.raider : null;
  const name = mine?.player.name;
  useEffect(() => {
    if (name) remember(name);
  }, [name]);
  return (
    <>
      <NightNav base={base} api={api} report={code} start={undefined} />
      <Heading text={mine?.player.name} />
      <div className="logs-slot night">
        {!mine || answer?.status !== 'ready' ? <Cue answer={answer as Other | null} /> : (
          <>
            <Progress {...answer} />
            {mine.one ? (
              <p className="logs-headline">
                {mine.one.text}
                {mine.one.spot && <> <Link to={replay(route, mine.one.spot, raider)}>watch</Link></>}
              </p>
            ) : mine.kills.length > 0 && mine.read === mine.kills.length && mine.kills.every((k) => !k.death) ? (
              <p className="logs-headline">No deaths on {mine.read === 1 ? 'the one kill' : `${mine.read} kills`}.</p>
            ) : null}
            {mine.kills.length ? (
              <ul className="logs-list">
                {mine.kills.map((k) => (
                  <li key={k.fight} className="night-boss">
                    <Link className="logs-row" to={`${base}/${code}/${k.fight}/${raider}`} title={k.name}>
                      <span className="logs-name">{k.name}</span>
                      <span className="night-time">{clock(k.seconds * 1000)}</span>
                    </Link>
                    {k.death && <Said route={route} line={{ text: k.death.text, spot: { fight: k.fight, t: Math.max(0, Math.floor(k.death.at / 1000) - 6) } }} title={k.name} who={raider} />}
                    {k.death?.guide && <p className="night-guide">{k.death.guide}</p>}
                    {k.lacked && <p>{k.lacked}</p>}
                    {!k.read && <p className="logs-meta">{answer.refreshing ? 'Still being read.' : 'Deaths and consumables couldn’t be read.'}</p>}
                    {k.before && <LastKill key={k.before.code} source={`${api}/${code}/${k.fight}/${raider}?since=${k.before.code}`} date={day(k.before.start)} seconds={k.before.seconds} />}
                  </li>
                ))}
              </ul>
            ) : <p className="logs-sentence">No kills that night to compare.</p>}
          </>
        )}
      </div>
    </>
  );
}

/** A raider's own last kill of the boss. What changed is read only when asked for: it takes both kills' casts and buffs. */
function LastKill({ source, date, seconds }: { source: string; date: string; seconds: number }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <p className="logs-meta">
        {date}: {clock(seconds * 1000)}. <button type="button" className="text-button" aria-expanded={open} onClick={() => setOpen(!open)}>what changed</button>
      </p>
      {open && <Changes source={source} date={date} />}
    </>
  );
}

function Changes({ source, date }: { source: string; date: string }) {
  const { answer } = useAnswer<{ status: 'ready'; since: Since }>(source);
  if (answer?.status !== 'ready') return <div className="night-changes"><Cue answer={answer as Other | null} /></div>;
  const { output, changes } = answer.since;
  const per = (n: number) => n.toLocaleString('en-US');
  return (
    <div className="night-changes">
      <table className="logs-table">
        <thead>
          <tr><td /><th scope="col">{date}</th><th scope="col">this kill</th></tr>
        </thead>
        <tbody>
          <tr><th scope="row">{output.metric} a second</th><td>{per(output.then)}</td><td>{per(output.now)}</td></tr>
          {changes.map((c) => (
            <tr key={c.name}><th scope="row">{c.name}{c.unit && <small> {c.unit}</small>}</th><td>{c.then}</td><td>{c.now}</td></tr>
          ))}
        </tbody>
      </table>
      {!changes.length && <p className="logs-meta">Nothing else compared here moved much.</p>}
    </div>
  );
}
