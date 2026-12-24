import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { continuous, position, type Replay } from '../../core/logs/replay';
import type { RaidView } from '../../core/logs/raid';
import { classStyle } from '../ClassPicker';
import { ClassIcon } from '../icons';
import { paintFloor } from './arena';
import { FightNav, NightNav, Roster } from './Navigation';
import { Cue, Link, go } from './shared';
import { clock } from './raidCopy';
import type { NightAnswer, PlayerView } from './types';
import { useAnswer } from './useAnswer';
import './replay.css';

interface Ready {
  status: 'ready';
  start: number;
  fight: { name: string; id: number; start: number; end: number; kill: boolean };
  players: PlayerView[];
  pulls: RaidView['pulls'];
  replay: Replay;
}

export function ReplayPage({ base, api, report, fight }: { base: string; api: string; report: string; fight: string }) {
  const { answer } = useAnswer<Ready>(`${api}/${report}/${fight}?replay=1`);
  const data = answer?.status === 'ready' ? answer : null;
  const night = base + '/' + report;
  const { answer: roster } = useAnswer<Extract<NightAnswer, { status: 'ready' }>>(`${api}/${report}`);
  const listing = roster?.status === 'ready' ? roster.night : undefined;
  const pull = listing?.fights.find(f => f.id === Number(fight));
  return (
    <>
      <NightNav base={base} api={api} report={report} start={data?.start} />
      <FightNav base={base} report={report} night={listing} fight={Number(fight)} view="replay" title={data?.fight.name} />
      {answer?.status === 'ready' ? (
        <section className="replay">
          <nav aria-label="Pulls">
            {answer.pulls.map((p, i) => (
              <Link
                key={p.fight}
                current={p.fight === answer.fight.id}
                to={night + '/' + p.fight + '?replay=1'}
                title={answer.fight.name}
              >
                pull {i + 1} · {p.kill ? 'kill' : p.bossPercent === null ? clock(p.seconds * 1000) : p.bossPercent + '%'}
              </Link>
            ))}
          </nav>
          {answer.replay.otherMaps ? (
            <p>This pull spans multiple maps and can’t be replayed.</p>
          ) : answer.replay.incomplete ? (
            <p>Warcraft Logs didn’t return the entire pull within the replay limit.</p>
          ) : !answer.replay.tracks.some((t) => t.points.length && answer.players.some((p) => p.id === t.id)) ? (
            <p>This pull has no recorded player positions.</p>
          ) : (
            <Playback data={answer} path={night + '/' + fight} />
          )}
        </section>
      ) : (
        <Cue answer={answer} />
      )}
      {pull?.kill && <div className="logs-slot"><Roster path={night + '/' + fight} fight={pull} /></div>}
    </>
  );
}

function Playback({ data, path }: { data: Ready; path: string }) {
  const { players, replay, fight } = data;
  const end = fight.end - fight.start;
  const [time, setTime] = useState(0);
  const [running, setRunning] = useState(() => !matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [rate, setRate] = useState(1);
  const [focus, setFocus] = useState(0);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 320, h: 400 });
  useLayoutEffect(() => {
    const el = canvas.current!;
    const observer = new ResizeObserver(() => {
      paintFloor(el);
      setSize({ w: el.clientWidth, h: el.clientHeight });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!running) return;
    let last = performance.now(),
      frame = 0;
    function advance(now: number) {
      const dt = now - last;
      if (dt >= 32) {
        last = now;
        setTime((t) => Math.min(end, t + Math.min(150, dt) * rate));
      }
      frame = requestAnimationFrame(advance);
    }
    frame = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(frame);
  }, [running, rate, end]);
  useEffect(() => {
    if (time >= end) setRunning(false);
  }, [time, end]);
  const { deaths, casts, centreX, centreY, scale } = useMemo(() => {
    const deaths = replay.tracks
      .flatMap((t) => t.life.flatMap(([at, alive]) => (!alive && players.some((p) => p.id === t.id) ? [{ at, id: t.id }] : [])))
      .sort((a, b) => a.at - b.at);
    const casts = replay.casts.flatMap((c) => c.times.map((at) => ({ at, name: c.ability }))).sort((a, b) => a.at - b.at);
    const points = replay.tracks.flatMap((t) => t.points);
    const xs = points.map((p) => p[1]),
      ys = points.map((p) => p[2]);
    const left = Math.min(...xs),
      right = Math.max(...xs),
      top = Math.min(...ys),
      bottom = Math.max(...ys);
    return {
      deaths,
      casts,
      centreX: (left + right) / 2,
      centreY: (top + bottom) / 2,
      scale: Math.min((size.w - 132) / Math.max(350, right - left), (size.h - 120) / Math.max(350, bottom - top)),
    };
  }, [replay, players, size]);
  const x = (v: number) => size.w / 2 + (v - centreX) * scale,
    y = (v: number) => size.h / 2 + (v - centreY) * scale;
  const next = deaths.find((d) => d.at > time);
  const recent = deaths.findLast((d) => d.at <= time && time - d.at < 3000);
  const cast = casts.findLast((c) => c.at <= time && time - c.at < 2200);
  const selected = players.find((p) => p.id === focus);
  const tracks = replay.tracks.map((track) => ({
    track,
    player: players.find((p) => p.id === track.id),
    pos: position(track, time),
  }));
  const before = replay.health.findLastIndex(([at]) => at <= time);
  const a = replay.health[before],
    b = replay.health[before + 1];
  const hp = a && b ? Math.round(a[1] + ((b[1] - a[1]) * (time - a[0])) / (b[0] - a[0])) : a?.[1];
  const seen = tracks.filter((t) => t.player && t.pos);
  const occupied: { x: number; y: number }[] = [];
  function seek(at: number) {
    setTime(at);
    setRunning(false);
  }
  return (
    <>
      <div className="replay-info">
        <span>{hp === undefined ? '' : hp + '% boss health'}</span>
        <span>
          {seen.filter((t) => t.pos!.alive).length} alive · {players.length - seen.length} unseen
        </span>
      </div>
      <div className="replay-field">
        <canvas ref={canvas} aria-hidden="true" />
        <svg className="replay-lines" aria-hidden="true">
          {tracks.map(({ track, pos }) => {
            if (!pos?.alive || pos.stale || !continuous(track, time - 1500, time)) return null;
            const trail = [1500, 1200, 900, 600, 300, 0].map((dt) => position(track, time - dt));
            if (trail.some((p) => !p?.alive || p.stale)) return null;
            return (
              <polyline
                key={track.id}
                points={trail.map((p) => x(p!.x) + ',' + y(p!.y)).join(' ')}
                stroke={track.id === focus ? '#ffda91' : '#92dec980'}
                strokeWidth="3"
                fill="none"
              />
            );
          })}
        </svg>
        {tracks.map(({ track, player, pos }) => {
          if (!pos) return null;
          const left = x(pos.x),
            top = y(pos.y);
          if (!player) {
            const boss = replay.bosses.find((b) => b.id === track.id);
            return boss && pos.alive ? (
              <div
                key={track.id}
                title={boss.name}
                className="replay-boss"
                style={{
                  left,
                  top,
                  opacity: pos.stale ? 0.45 : 1,
                  transform: 'translate(-50%, -50%) rotate(' + time / 12 + 'deg)',
                }}
              />
            ) : null;
          }
          const cls = player.class.toLowerCase();
          let X = left,
            Y = top;
          for (let i = 0; i < 240 && occupied.some((p) => Math.abs(p.x - X) < 106 && Math.abs(p.y - Y) < 52); i++) {
            X = Math.max(66, Math.min(size.w - 66, left + Math.cos(i * 2.4) * 12 * Math.sqrt(i)));
            Y = Math.max(50, Math.min(size.h - 42, top + Math.sin(i * 2.4) * 12 * Math.sqrt(i)));
          }
          occupied.push({ x: X, y: Y });
          return (
            <button
              type="button"
              key={track.id}
              className="replay-person"
              aria-label={player.name}
              aria-pressed={fight.kill ? undefined : focus === player.id}
              onClick={() => fight.kill ? go(path + '/' + player.id, fight.name) : setFocus(focus === player.id ? 0 : player.id)}
              style={{ ...classStyle(cls), left: X, top: Y, opacity: pos.stale && pos.alive ? 0.6 : 1 }}
            >
              {X !== left || Y !== top ? (
                <i
                  className="replay-lead"
                  style={{ width: Math.hypot(left - X, top - Y), transform: 'rotate(' + Math.atan2(top - Y, left - X) + 'rad)' }}
                />
              ) : null}
              <span
                style={{
                  background: !pos.alive
                    ? '#e48178'
                    : pos.hp === null
                      ? '#536871'
                      : `conic-gradient(${pos.hp < 25 ? '#ff7868' : '#70e5bc'} ${pos.hp}%,#293644 0)`,
                }}
              >
                <i>{pos.alive ? <ClassIcon cls={cls} /> : '×'}</i>
              </span>
              {!!pos.power && <b>{pos.power}</b>}
              <strong>{player.name}</strong>
            </button>
          );
        })}
        <div className="replay-call">{recent ? players.find((p) => p.id === recent.id)?.name + ' fell' : cast?.name}</div>
      </div>
      <div className="replay-seek">
        <svg viewBox="0 0 1000 40" preserveAspectRatio="none" aria-hidden="true">
          <polygon
            points={['0,40', ...replay.health.map(([at, h]) => (1000 * at) / end + ',' + (40 - h * 0.29)), '1000,40'].join(' ')}
            fill="#803f46"
          />
          {casts.map((a, i) => (
            <rect key={i} x={(1000 * a.at) / end} y="2" width="6" height="6" fill="#78cbd4" />
          ))}
          {deaths.map((a, i) => (
            <rect key={i} x={(1000 * a.at) / end} y="10" width="4" height="30" fill="#ff796e" />
          ))}
        </svg>
        <input
          aria-label="Replay time"
          type="range"
          min="0"
          max={end}
          step="100"
          value={time}
          aria-valuetext={clock(time)}
          onChange={(e) => seek(Number(e.target.value))}
        />
      </div>
      <div className="replay-actions">
        <button
          className="button primary"
          onClick={() => {
            if (time >= end) setTime(0);
            setRunning(!running);
          }}
        >
          {running ? 'pause' : 'play'}
        </button>
        <button className="button" onClick={() => seek(Math.max(0, time - 10000))}>
          −10s
        </button>
        <button
          className="button"
          disabled={!next}
          onClick={() => {
            if (next) {
              seek(next.at);
              setFocus(next.id);
            }
          }}
        >
          next death
        </button>
        <button className="button" onClick={() => setRate(rate === 4 ? 0.5 : rate * 2)}>
          {rate}×
        </button>
        <span>
          {clock(time)} / {clock(end)}
        </span>
      </div>
      {selected && (
        <p>
          {fight.kill ? <Link to={path + '/' + focus}>{selected.name}</Link> : selected.name} · {selected.spec} {selected.class}
        </p>
      )}
      <p className="logs-meta">
        {fight.kill ? 'Tap a character for their comparison.' : 'Tap a character to highlight them.'} Movement and boss health between samples are estimated. Faded markers show the last
        known position. Lines connect crowded markers to their locations. The ground is illustrative.
      </p>
      {tracks.some((t) => t.track.power.length > 0) && (
        <p className="logs-meta">Purple numbers show Power Overwhelming stacks.</p>
      )}
    </>
  );
}
