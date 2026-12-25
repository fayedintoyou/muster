import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { encounterNotes, noteFor } from '../../core/logs/encounters';
import { position, trail, type Replay, type Track } from '../../core/logs/replay';
import { deathsOf, leadIn, momentWords, replayMoments, type Moment } from '../../core/logs/replayMoments';
import type { RaidView } from '../../core/logs/raid';
import { classStyle } from '../ClassPicker';
import { ClassIcon } from '../icons';
import { paintFloor } from './arena';
import { joined, placeLabels, type Placed } from './labels';
import { FightNav, NightNav, Roster } from './Navigation';
import { Cue, Link } from './shared';
import { clock } from './raidCopy';
import type { NightAnswer, PlayerView } from './types';
import { useAnswer } from './useAnswer';
import './replay.css';

interface Ready {
  status: 'ready';
  start: number;
  fight: { name: string; id: number; encounterID: number; start: number; end: number; kill: boolean };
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
  const params = new URLSearchParams(location.search);
  const t = params.get('t') ?? '',
    who = params.get('who') ?? '';
  const reason =
    answer?.status !== 'ready' ? null
    : answer.replay.otherMaps ? 'This pull spans multiple maps and can’t be replayed.'
    : answer.replay.incomplete ? 'Warcraft Logs didn’t return the entire pull within the replay limit.'
    : !answer.replay.tracks.some((t) => t.points.length && answer.players.some((p) => p.id === t.id)) ? 'This pull has no recorded player positions.'
    : null;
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
          {reason ? (
            <p>{reason}</p>
          ) : (
            <Playback
              key={t + '/' + who}
              data={answer}
              path={night + '/' + fight}
              from={/^\d{1,5}(\.\d+)?$/.test(t) ? Number(t) * 1000 : 0}
              who={/^\d{1,9}$/.test(who) ? Number(who) : 0}
            />
          )}
        </section>
      ) : (
        <Cue answer={answer} />
      )}
      {pull?.kill && (!data || reason) && <div className="logs-slot"><Roster path={night + '/' + fight} fight={pull} /></div>}
    </>
  );
}

/** What the page says about the moment on screen. React hears of it only when a word of it changes. */
interface Said {
  clock: string;
  boss: string;
  standing: string;
  call: string;
  caption: number;
  followed: string;
  more: boolean;
}

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const NAMED_AFTER_DEATH = 3000;
const CAPTION = 8000;
/** More names than this at once is the clutter they were cut down from. */
const MOST_NAMES = 6;

/** Whether a player's name shows for low health: a reading under 25% in the last 1.5 s, so one good tick doesn't blink it. */
const isLow = (track: Track, time: number, hp: number | null) =>
  (hp !== null && hp < 25) || track.points.some((p) => p[0] <= time && time - p[0] < 1500 && p[3] !== null && p[3] < 25);

function Playback({ data, path, from, who }: { data: Ready; path: string; from: number; who: number }) {
  const { players, replay, fight } = data;
  const end = fight.end - fight.start;
  const [running, setRunning] = useState(() => !still());
  const [rate, setRate] = useState(1);
  const [focus, setFocus] = useState(() => (players.some((p) => p.id === who) ? who : 0));
  const [said, setSaid] = useState<Said>({ clock: '0:00', boss: '', standing: '', call: '', caption: -1, followed: '', more: true });

  // The time and everything that moves with it stay out of React: `paint` writes them to the elements.
  const time = useRef(from < end ? from : 0);
  const stage = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const lines = useRef<SVGPathElement>(null);
  const followedLine = useRef<SVGPathElement>(null);
  const leads = useRef<SVGPathElement>(null);
  const slider = useRef<HTMLInputElement>(null);
  const markers = useRef(new Map<number, HTMLElement>());
  const names = useRef(new Map<number, HTMLElement>());
  const widths = useRef(new Map<number, number>());
  const placed = useRef(new Map<number, Placed>());
  const spots = useRef<{ id: number; x: number; y: number }[]>([]);
  const size = useRef({ w: 320, h: 400 });
  const draw = useRef(() => {});

  const { moments, deaths, casts, captions, stacks, notes, tracks, middle } = useMemo(() => {
    const named = (id: number) => players.find((p) => p.id === id);
    const notes = encounterNotes(fight.encounterID);
    const casts = replay.casts.flatMap((c) => c.times.map((at) => ({ at, ability: c.ability, note: noteFor(notes, c.ability) }))).sort((a, b) => a.at - b.at);
    // Casts that land together share a caption, and each different caption is laid out once so the tallest keeps the room.
    const captions: { at: number; notes: { ability: string; response: string }[]; stack: number }[] = [];
    for (const { at, note } of casts) {
      if (!note) continue;
      const last = captions.at(-1);
      if (last && at - last.at <= 300) {
        if (!last.notes.includes(note)) last.notes.push(note);
      } else captions.push({ at, notes: [note], stack: 0 });
    }
    const stacks: (typeof captions)[number]['notes'][] = [];
    for (const caption of captions) {
      caption.notes.sort((a, b) => a.ability.localeCompare(b.ability));
      caption.stack = stacks.findIndex((s) => s.length === caption.notes.length && s.every((n, i) => n === caption.notes[i]));
      if (caption.stack < 0) caption.stack = stacks.push(caption.notes) - 1;
    }
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (const [, x, y] of replay.tracks.flatMap((t) => t.points)) {
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
    }
    return {
      notes, casts, captions, stacks,
      moments: replayMoments(replay, players.map((p) => p.id)),
      deaths: replay.tracks.flatMap((t) => (named(t.id) ? deathsOf(t).map((at) => ({ at, id: t.id })) : [])).sort((a, b) => a.at - b.at),
      tracks: replay.tracks.map((track) => ({ track, player: named(track.id), boss: replay.bosses.find((b) => b.id === track.id) })),
      middle: { x: (left + right) / 2, y: (top + bottom) / 2, w: Math.max(350, right - left), h: Math.max(350, bottom - top) },
    };
  }, [replay, players, fight.encounterID]);
  const nameOf = (id: number) => players.find((p) => p.id === id)?.name ?? '';
  const selected = players.find((p) => p.id === focus);

  function paint() {
    const now = time.current;
    const { w, h } = size.current;
    const scale = Math.min((w - 72) / middle.w, (h - 96) / middle.h);
    const x = (v: number) => w / 2 + (v - middle.x) * scale,
      y = (v: number) => h / 2 + 6 + (v - middle.y) * scale;
    const path = (track: Track, ms: number) =>
      trail(track, now - ms, now).map((line) => 'M' + line.map(([a, b]) => x(a).toFixed(1) + ' ' + y(b).toFixed(1)).join('L')).join('');
    const seen: typeof spots.current = [];
    const wanted: { id: number; x: number; y: number; width: number; rank: number }[] = [];
    let alive = 0, trails = '', followed = '', followedTrail = '';
    for (const { track, player, boss } of tracks) {
      const el = markers.current.get(track.id);
      if (!el) continue;
      const pos = position(track, now);
      const shown = !!pos && (!!player || pos.alive);
      el.style.visibility = shown ? 'visible' : 'hidden';
      const following = track.id === focus;
      if (following) {
        const last = track.points.findLast((p) => p[0] <= now);
        const life = track.life.findLast(([at]) => at <= now);
        followed = life && !life[1] ? `died at ${clock(life[0])}`
          : !track.points.length ? 'no positions in this pull'
          : !last ? 'not seen yet'
          : !pos || pos.stale ? `not seen since ${clock(last[0])}` : '';
        followedTrail = path(track, 10_000);
      }
      if (!shown) continue;
      const left = x(pos.x), top = y(pos.y);
      el.style.transform = `translate(${left.toFixed(1)}px, ${top.toFixed(1)}px) translate(-50%, -50%)` + (boss && !still() ? ` rotate(${now / 12}deg)` : '');
      const faded = pos.alive && pos.stale;
      if (!player) {
        el.style.opacity = faded ? '0.45' : '1';
        continue;
      }
      if (pos.alive) alive++;
      el.style.opacity = String((faded ? 0.5 : 1) * (focus && !following ? 0.45 : 1));
      el.classList.toggle('dead', !pos.alive);
      el.style.setProperty('--ring', !pos.alive ? '#e48178' : pos.hp === null ? '#536871' : `conic-gradient(${pos.hp < 25 ? '#ff7868' : '#70e5bc'} ${pos.hp}%, #293644 0)`);
      const power = el.querySelector('b')!;
      const stacks = pos.power ? String(pos.power) : '';
      if (power.textContent !== stacks) power.textContent = stacks;
      seen.push({ id: track.id, x: left, y: top });
      if (!focus && !faded) trails += path(track, 1500);
      const died = deaths.some((d) => d.id === track.id && d.at <= now && now - d.at < NAMED_AFTER_DEATH);
      const rank = following ? 0 : died ? 1 : pos.alive && !faded && isLow(track, now, pos.hp) ? 2 : 3;
      if (rank < 3) wanted.push({ id: track.id, x: left, y: top, width: widths.current.get(track.id) ?? 120, rank });
    }
    spots.current = seen;
    lines.current?.setAttribute('d', trails);
    followedLine.current?.setAttribute('d', followedTrail);

    wanted.sort((a, b) => a.rank - b.rank || a.id - b.id).splice(MOST_NAMES);
    placed.current = placeLabels(wanted, seen, size.current, placed.current);
    let joins = '';
    for (const [id, el] of names.current) {
      const at = placed.current.get(id);
      el.style.visibility = at ? 'visible' : 'hidden';
      if (!at) continue;
      el.style.transform = `translate(${at.left.toFixed(1)}px, ${at.top.toFixed(1)}px)`;
      const own = wanted.find((l) => l.id === id)!;
      if (joined(at.slot)) joins += `M${own.x.toFixed(1)} ${own.y.toFixed(1)}L${(at.left + Math.min(own.width, w - 8) / 2).toFixed(1)} ${(at.top + 11).toFixed(1)}`;
    }
    leads.current?.setAttribute('d', joins);
    if (slider.current) {
      slider.current.value = String(now);
      slider.current.setAttribute('aria-valuetext', clock(now));
    }

    const recent = deaths.filter((d) => d.at <= now && now - d.at < NAMED_AFTER_DEATH);
    const cast = casts.findLast((c) => c.at <= now && now - c.at < 2200 && !c.note);
    const caption = captions.findLast((c) => c.at <= now && now - c.at < CAPTION);
    const before = replay.health.findLastIndex(([at]) => at <= now);
    const a = replay.health[before], b = replay.health[before + 1];
    const hp = a && b ? Math.round(a[1] + ((b[1] - a[1]) * (now - a[0])) / (b[0] - a[0])) : a?.[1];
    const next: Said = {
      clock: clock(now),
      boss: hp === undefined ? '' : hp + '% boss health',
      standing: alive === players.length ? '' : `${alive} alive · ${players.length - seen.length} unseen`,
      // A death the field can't name on its marker is said here: several at once, or someone with no position.
      call: recent.length > 1 ? `${new Set(recent.map((d) => d.id)).size} died`
        : recent[0] && !placed.current.has(recent[0].id) ? `${nameOf(recent[0].id)} died` : (cast?.ability ?? ''),
      caption: caption?.stack ?? -1,
      followed,
      more: moments.some((m) => leadIn(m) > now),
    };
    setSaid((was) => ((Object.keys(next) as (keyof Said)[]).every((k) => was[k] === next[k]) ? was : next));
  }
  useLayoutEffect(() => {
    draw.current = paint;
    paint();
  });
  useLayoutEffect(() => {
    const el = canvas.current!;
    let on = true;
    const measure = () => {
      if (!on) return;
      for (const [id, name] of names.current) widths.current.set(id, name.offsetWidth);
      draw.current();
    };
    const observer = new ResizeObserver(() => {
      paintFloor(el);
      size.current = { w: el.clientWidth, h: el.clientHeight };
      measure();
    });
    observer.observe(el);
    void document.fonts.ready.then(measure);
    return () => {
      on = false;
      observer.disconnect();
    };
  }, []);
  useEffect(() => {
    if (!running) return;
    let last = performance.now(),
      frame = 0;
    function advance(now: number) {
      time.current = Math.min(end, time.current + Math.max(0, Math.min(150, now - last)) * rate);
      last = now;
      draw.current();
      if (time.current >= end) setRunning(false);
      else frame = requestAnimationFrame(advance);
    }
    frame = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(frame);
  }, [running, rate, end]);

  function seek(at: number, play = false) {
    time.current = at;
    setRunning(play);
    draw.current();
  }
  const watch = () => stage.current?.scrollIntoView({ block: 'nearest', behavior: still() ? 'auto' : 'smooth' });
  const follow = (id: number) => setFocus((was) => (was === id ? 0 : id));
  function jump(m: Moment) {
    seek(leadIn(m), true);
    watch();
  }
  function nextMoment() {
    const next = moments.find((m) => leadIn(m) > time.current);
    if (next) seek(leadIn(next), true);
  }
  return (
    <>
      {moments.length > 0 && (
        <ol className="replay-moments" aria-label="Moments">
          {moments.map((m) => (
            <li key={m.kind + m.at}>
              <button type="button" onClick={() => jump(m)}>
                <span>{clock(m.at)}</span> <span>{momentWords(m, nameOf)}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
      <div className="replay-stage" ref={stage}>
        <div className="replay-info">
          <span>{said.boss}</span>
          <span>{said.standing}</span>
        </div>
        <div
          className="replay-field"
          ref={field}
          onClick={(e) => {
            // The nearest marker within a finger's reach takes the tap, so neighbours share the ground between them.
            // A key press or a screen reader has no point: it means the button it is on.
            const button = (e.target as Element).closest<HTMLElement>('.replay-person');
            if (e.detail === 0) {
              if (button) follow(Number(button.dataset.id));
              return;
            }
            const box = field.current!.getBoundingClientRect();
            const away = (s: { x: number; y: number }) => Math.hypot(s.x - (e.clientX - box.left), s.y - (e.clientY - box.top));
            const near = spots.current.filter((s) => away(s) <= 32).sort((a, b) => away(a) - away(b))[0];
            if (near) follow(near.id);
          }}
        >
          <canvas ref={canvas} aria-hidden="true" />
          <svg className="replay-lines" aria-hidden="true">
            <path ref={lines} stroke="#92dec980" strokeWidth="3" fill="none" />
            <path ref={followedLine} stroke="#ffda91" strokeWidth="3" strokeLinejoin="round" fill="none" />
          </svg>
          {tracks.map(({ track, player, boss }) => {
            const ref = (el: HTMLElement | null) => {
              if (el) markers.current.set(track.id, el);
              else markers.current.delete(track.id);
            };
            if (!player) return boss ? <div key={track.id} ref={ref} title={boss.name} className="replay-boss" /> : null;
            const cls = player.class.toLowerCase();
            return (
              <button type="button" key={track.id} ref={ref} data-id={track.id} className="replay-person" aria-label={player.name} aria-pressed={focus === track.id} style={classStyle(cls)}>
                <span>
                  <i><ClassIcon cls={cls} /><svg className="cross" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17" /></svg></i>
                </span>
                <b />
              </button>
            );
          })}
          <svg className="replay-lines over" aria-hidden="true">
            <path ref={leads} stroke="#e9e2d6a0" strokeWidth="1" fill="none" />
          </svg>
          {players.map((p) => (
            <strong
              key={p.id}
              aria-hidden="true"
              className="replay-name"
              style={classStyle(p.class.toLowerCase())}
              ref={(el) => {
                if (el) names.current.set(p.id, el);
                else names.current.delete(p.id);
              }}
            >
              {p.name}
            </strong>
          ))}
          <div className="replay-call">{said.call}</div>
        </div>
        {stacks.length > 0 && (
          <div className="replay-caption">
            {stacks.map((stack, i) => (
              <div key={i} className={i === said.caption ? 'on' : undefined}>
                {stack.map((n) => <p key={n.ability}><strong>{n.ability}</strong> {n.response}</p>)}
              </div>
            ))}
          </div>
        )}
        <div className="replay-seek">
          <svg viewBox="0 0 1000 40" preserveAspectRatio="none" aria-hidden="true">
            <polygon points={['0,40', ...replay.health.map(([at, h]) => (1000 * at) / end + ',' + (40 - h * 0.29)), '1000,40'].join(' ')} fill="#803f46" />
            {moments.map((m) => (
              <path key={m.kind + m.at} d={`M${(1000 * m.at) / end} ${m.kind === 'died' ? 4 : 18}V40`} stroke={m.kind === 'died' ? '#ff796e' : '#ffb35c'} strokeWidth="3" vectorEffect="non-scaling-stroke" />
            ))}
          </svg>
          <input ref={slider} aria-label="Replay time" type="range" min="0" max={end} step="100" defaultValue={time.current} onChange={(e) => seek(Number(e.target.value))} />
        </div>
        <div className="replay-actions">
          <button
            type="button"
            className="button primary"
            onClick={() => {
              if (time.current >= end) time.current = 0;
              setRunning(!running);
            }}
          >
            {running ? 'pause' : 'play'}
          </button>
          <button type="button" className="button" onClick={() => seek(Math.max(0, time.current - 10000))}>
            −10s
          </button>
          {moments.length > 0 && (
            <button type="button" className="button" disabled={!said.more} onClick={nextMoment}>
              next moment
            </button>
          )}
          <button type="button" className="button" aria-label={`speed ${rate}×`} onClick={() => setRate(rate === 4 ? 0.5 : rate * 2)}>
            {rate}×
          </button>
          <span>
            {said.clock} / {clock(end)}
          </span>
        </div>
        <div className="replay-follow">
          {selected ? (
            <>
              <span className={said.followed ? 'who told' : 'who'}>
                <span className="name">{selected.name}</span>
                <span className="spec">· {[selected.spec, selected.class].filter(Boolean).join(' ')}</span>
                {said.followed && <span>· {said.followed}</span>}
              </span>
              <span className="what">
                {fight.kill && <Link to={path + '/' + focus} title={fight.name}>open comparison</Link>}
                <button type="button" className="text-button" onClick={() => setFocus(0)}>stop following</button>
              </span>
            </>
          ) : (
            <span className="logs-meta">Tap a marker to follow someone.</span>
          )}
        </div>
      </div>
      <p className="logs-meta">Positions come from casts. A faded marker has not been seen for 3.5 seconds.</p>
      {replay.tracks.some((t) => t.power.length > 0) && <p className="logs-meta">Purple numbers show Power Overwhelming stacks.</p>}
      {notes && stacks.length > 0 && (
        <p className="logs-meta">
          Boss notes from{' '}
          {notes.sources.map((s, i) => (
            <span key={s.url}>
              {i > 0 && ' and '}
              <a href={s.url} target="_blank" rel="noreferrer">{s.label}</a>
            </span>
          ))}
          .
        </p>
      )}
      <ul className="logs-list replay-players">
        {players.map((p) => (
          <li key={p.id}>
            {fight.kill ? (
              <Link className="logs-row" to={path + '/' + p.id} title={fight.name}>
                <span className="logs-name">{p.name}</span>
                <span className="logs-meta">{p.class}</span>
              </Link>
            ) : (
              <span className="logs-row">
                <span>{p.name}</span>
                <span className="logs-meta">{p.class}</span>
              </span>
            )}
            <button
              type="button"
              className="toggle quiet"
              aria-label={`follow ${p.name}`}
              aria-pressed={focus === p.id}
              onClick={() => {
                if (focus !== p.id) watch();
                follow(p.id);
              }}
            >
              follow
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
