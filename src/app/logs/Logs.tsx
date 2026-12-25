import { ReplayPage } from './ReplayPage';
import { FightNav, NightNav, Roster } from './Navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { Wordmark } from '../App';
import { Comparison } from './Comparison';
import { RaidView } from './RaidView';
import { Cue, Heading, Link, day } from './shared';
import { COPY } from './copy';
import { NightReview, RaiderPage } from './NightReview';
import type { NightAnswer, NightsAnswer, Other } from './types';
import { useAnswer } from './useAnswer';
import './logs.css';

// /logs/<guild>/<key> lists nights. Older ?night=<report>&kill=<fight> links also open replay,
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
  const raider = url.searchParams.get('raider');
  let view: ReactNode;
  if (parts.length === 2 && /^[A-Za-z0-9]{8,24}$/.test(parts[0]!) && /^\d{1,7}$/.test(parts[1]!)) {
    const [report, fight] = parts as [string, string];
    view = url.searchParams.get('players') === '1'
      ? <NightPage key={report} base={base} api={api} code={report} kill={Number(fight)} />
      : url.searchParams.get('replay') === '1'
      ? <ReplayPage key={`${report}/${fight}`} base={base} api={api} report={report} fight={fight} />
      : <RaidView key={`${report}/${fight}`} base={base} api={api} report={report} fight={fight} />;
  } else if (parts.length === 3) {
    const [report, fight, actor] = parts as [string, string, string];
    const pick = url.searchParams.get('pick');
    view = <Comparison key={`${report}/${fight}/${actor}`} base={base} api={api} report={report} fight={fight} actor={actor} pick={pick === null || !/^\d{1,2}$/.test(pick) ? null : Number(pick)} />;
  } else if (night && /^[A-Za-z0-9]{8,24}$/.test(night)) {
    view = Number.isInteger(kill) && kill > 0 && kill <= 9999999
      ? <ReplayPage key={night + '/' + kill} base={base} api={api} report={night} fight={String(kill)} />
      : raider && /^\d{1,7}$/.test(raider)
        ? <RaiderPage key={`${night}/${raider}`} base={base} api={api} code={night} raider={Number(raider)} />
        : <NightPage key={night} base={base} api={api} code={night} kill={null} />;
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
      {fight && <FightNav view="players" base={base} report={code} night={ready ?? undefined} fight={fight.id} title={fight.name} />}
      <div className="logs-slot">
        {!ready ? (
          <Cue answer={answer as Other | null} />
        ) : fight ? (
          <Roster path={`${base}/${code}/${fight.id}`} fight={fight} />
        ) : (
          <NightReview route={{ base, api, code }} night={ready} />
        )}
      </div>
    </>
  );
}
