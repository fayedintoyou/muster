import { ReplayPage } from './ReplayPage';
import { FightNav, NightNav } from './Navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { Wordmark } from '../App';
import { Comparison } from './Comparison';
import { RaidView } from './RaidView';
import { Cue, Heading, Link, day } from './shared';
import { COPY } from './copy';
import { RAID } from './raidCopy';
import type { FightView, NightAnswer, NightsAnswer, NightView, Other } from './types';
import { useAnswer } from './useAnswer';
import './logs.css';

// /logs/<guild>/<key> is the guild's nights; a night and its kill are `?night=<report>&kill=<fight>` on that address,
// so back and forward move between them; /logs/<guild>/<key>/<report>/<fight>/<actor> is one comparison, and the
// same address without the player is the raid's view of that fight.

function useHref(): string {
  const [href, setHref] = useState(location.pathname + location.search);
  useEffect(() => {
    const onPop = () => setHref(location.pathname + location.search);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  return href;
}

export function Logs({ guild, pageKey }: { guild: string; pageKey: string }) {
  const href = useHref();
  const url = new URL(href, location.origin);
  const base = `/logs/${guild}/${pageKey}`;
  const api = `/api/logs/${guild}/${pageKey}`;
  const parts = url.pathname.slice(base.length).split('/').filter(Boolean);
  const night = url.searchParams.get('night');
  const kill = Number(url.searchParams.get('kill'));
  let view: ReactNode;
  if (parts.length === 2 && /^[A-Za-z0-9]{8,24}$/.test(parts[0]!) && /^\d{1,7}$/.test(parts[1]!)) {
    const [report, fight] = parts as [string, string];
    view = url.searchParams.get('replay') === '1'
      ? <ReplayPage key={`${report}/${fight}`} base={base} api={api} report={report} fight={fight} />
      : <RaidView key={`${report}/${fight}`} base={base} api={api} report={report} fight={fight} />;
  } else if (parts.length === 3) {
    const [report, fight, actor] = parts as [string, string, string];
    const pick = url.searchParams.get('pick');
    view = <Comparison key={`${report}/${fight}/${actor}`} base={base} api={api} report={report} fight={fight} actor={actor} pick={pick === null || !/^\d{1,2}$/.test(pick) ? null : Number(pick)} />;
  } else if (night && /^[A-Za-z0-9]{8,24}$/.test(night)) {
    view = <NightPage key={night} base={base} api={api} code={night} kill={kill > 0 ? kill : null} />;
  } else {
    view = <NightsPage base={base} api={api} />;
  }
  return (
    <>
      <header className="topbar">
        <Wordmark />
      </header>
      <main className="page logs">{view}</main>
    </>
  );
}

function NightsPage({ base, api }: { base: string; api: string }) {
  const { answer } = useAnswer<Extract<NightsAnswer, { status: 'ready' }>>(api);
  const ready = answer?.status === 'ready' ? answer : null;
  const nights = ready ? [...ready.nights].sort((a, b) => b.start - a.start) : [];
  return (
    <>
      <Heading text={ready ? (ready.guild ?? COPY.title) : undefined} />
      <div className="logs-slot">
        {ready ? (
          nights.length ? (
            <ul className="logs-list">
              {nights.map((n) => (
                <li key={n.code}>
                  <Link className="logs-row stack" to={`${base}?night=${n.code}`} title={day(n.start)}>
                    <span className="logs-name">{day(n.start)}</span>
                    <span className="logs-meta">{n.zoneName}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="logs-sentence">{COPY.noNights}</p>
          )
        ) : (
          <Cue answer={answer as Other | null} />
        )}
      </div>
    </>
  );
}

function NightPage({ base, api, code, kill }: { base: string; api: string; code: string; kill: number | null }) {
  const { answer } = useAnswer<Extract<NightAnswer, { status: 'ready' }>>(`${api}/${code}`);
  const ready = answer?.status === 'ready' ? answer.night : null;
  const fight = ready && kill ? ready.fights.find((f) => f.id === kill && f.kill) : undefined;
  return (
    <>
      <NightNav base={base} api={api} report={code} start={ready?.start} heading={!fight} />
      {fight && <FightNav base={base} report={code} night={ready ?? undefined} fight={fight.id} title={fight.name} />}
      <div className="logs-slot">
        {!ready ? (
          <Cue answer={answer as Other | null} />
        ) : fight ? (
          <ul className="logs-list">
            {fight.players.map((p) => (
              <li key={p.id}>
                <Link className="logs-row" to={`${base}/${code}/${fight.id}/${p.id}`} title={fight.name}>
                  <span className="logs-name">{p.name}</span>
                  <span className="logs-meta">{p.class}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <>
            <p className="logs-meta logs-sub">{ready.zoneName}</p>
            <KillList base={base} night={ready} />
          </>
        )}
      </div>
    </>
  );
}

/** The night's kills, with the wipes between them: consecutive wipes of one boss are one row. */
function rows(fights: FightView[]): { id: number; name: string; kill: boolean; wipes: number }[] {
  const out: { id: number; name: string; kill: boolean; wipes: number }[] = [];
  for (const f of fights) {
    const last = out[out.length - 1];
    // A run of wipes is one row, and its raid view is the last of them.
    if (!f.kill && last && !last.kill && last.name === f.name) {
      last.wipes++;
      last.id = f.id;
    } else out.push({ id: f.id, name: f.name, kill: f.kill, wipes: 1 });
  }
  return out;
}

function KillList({ base, night }: { base: string; night: NightView }) {
  return (
    <ul className="logs-list">
      {rows(night.fights).map((f) => (
        <li key={f.id} className="logs-fight">
          {f.kill ? (
            <Link className="logs-row" to={`${base}?night=${night.code}&kill=${f.id}`} title={f.name}>
              <span className="logs-name">{f.name}</span>
            </Link>
          ) : (
            <span className="logs-row off">{COPY.wipes(f.name, f.wipes)}</span>
          )}
          <Link to={`${base}/${night.code}/${f.id}?replay=1`} title={f.name}>replay</Link>
          <Link className="logs-raid-link" to={`${base}/${night.code}/${f.id}`} title={f.name}>
            {RAID.title}
          </Link>
        </li>
      ))}
    </ul>
  );
}
