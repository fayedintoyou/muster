import { useEffect, useId, useRef, useState } from 'react';
import { clock } from '../../core/logs/windfury';
import { Heading, Link, day, go } from './shared';
import { COPY } from './copy';
import type { FightView, NightsAnswer, NightView } from './types';
import { useAnswer } from './useAnswer';

interface Choice {
  id: string | number;
  label: string;
  detail: string;
  hint?: string | undefined;
  select: () => void;
}

function Picker({ label, kind, group, caption, column, current, choices, heading = false }: {
  label: string;
  kind: string;
  group: string;
  caption: string;
  column: string;
  current: string | number;
  choices: Choice[];
  heading?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!expanded) return;
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setExpanded(false);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [expanded]);

  function close() {
    setExpanded(false);
    trigger.current?.focus({ preventScroll: true });
  }

  const control = (
    <button type="button" ref={trigger} className="encounter-trigger" aria-expanded={expanded} aria-controls={id}
      aria-label={label + ', change ' + kind} onClick={() => setExpanded(!expanded)}>
      <span>{label}</span>
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="m6 9 6 6 6-6" />
      </svg>
    </button>
  );
  return (
    <div className="logs-encounter" ref={root} onKeyDown={(e) => {
      if (e.key === 'Escape' && expanded) {
        e.preventDefault();
        close();
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      setExpanded(true);
      const buttons = Array.from(list.current?.querySelectorAll('button') ?? []);
      const index = buttons.indexOf(e.target as HTMLButtonElement);
      const last = buttons.length - 1;
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? last
        : e.key === 'ArrowDown' ? (index + 1) % buttons.length : index <= 0 ? last : index - 1;
      if (expanded) buttons[next]?.focus();
      else requestAnimationFrame(() => buttons[next]?.focus());
    }}>
      {heading ? <Heading text={label}>{control}</Heading> : control}
      <div className="encounter-list" id={id} ref={list} hidden={!expanded} role="group" aria-label={group}>
        <div className="encounter-caption">
          <span>{caption}</span>
          <span>{column}</span>
        </div>
        {choices.map((choice) => (
          <button type="button" key={choice.id} aria-current={choice.id === current ? 'true' : undefined}
            onClick={() => {
              close();
              if (choice.id !== current) choice.select();
            }}>
            <span aria-hidden="true">{choice.id === current ? '✓' : ''}</span>
            <span>{choice.label}{choice.hint && <small>{choice.hint}</small>}</span>
            <span>{choice.detail}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

interface Route {
  base: string;
  api: string;
  report: string;
}

export function NightNav({ base, api, report, start, heading = false }: Route & { start: number | undefined; heading?: boolean }) {
  const { answer } = useAnswer<Extract<NightsAnswer, { status: 'ready' }>>(api);
  const nights = answer?.status === 'ready' ? [...answer.nights].sort((a, b) => b.start - a.start) : [];
  const dates = nights.map(n => ({ ...n, label: day(n.start) }));
  const counts = new Map<string, number>();
  for (const { label } of dates) counts.set(label, (counts.get(label) ?? 0) + 1);
  const time = start ?? nights.find(n => n.code === report)?.start;
  const date = time === undefined ? undefined : day(time);
  const picker = date && nights.some(n => n.code !== report) ? (
    <Picker label={date} kind="raid date" group="Raid dates" caption="raid date" column="raid"
      heading={heading} current={report} choices={dates.map(n => ({
        id: n.code, label: n.label, detail: n.zoneName,
        hint: counts.get(n.label) !== 1 ? n.title : undefined,
        select: () => go(base + '?night=' + n.code, n.label),
      }))} />
  ) : heading ? <Heading text={date} /> : date ?? null;
  return (
    <>
      <nav className="logs-back" aria-label="Raid logs">
        <Link to={base}>{COPY.backToNights}</Link>
        {!heading && <Link to={base + '?night=' + report} title={date}>all fights</Link>}
        {!heading && picker}
      </nav>
      {heading && picker}
    </>
  );
}

export function FightLinks({ path, view, kill, title }: {
  path: string;
  view: 'replay' | 'raid' | 'players' | 'character';
  kill: boolean;
  title?: string;
}) {
  return (
    <nav className="logs-roster fight-links" aria-label="Fight views">
      <Link to={path + '?replay=1'} current={view === 'replay'} title={title}>replay</Link>
      <Link to={path} current={view === 'raid'} title={title}>raid view</Link>
      {kill && <Link to={path + '?players=1'} current={view === 'players'} title={title}>{COPY.backToPlayers}</Link>}
    </nav>
  );
}

export function Roster({ path, fight }: { path: string; fight: Pick<FightView, 'name' | 'players'> }) {
  return (
    <ul className="logs-list">
      {fight.players.map(p => (
        <li key={p.id}>
          <Link className="logs-row" to={path + '/' + p.id} title={fight.name}>
            <span className="logs-name">{p.name}</span>
            <span className="logs-meta">{p.class}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function FightNav({ base, report, night, fight, actor, title, character, view = 'character' }: {
  base: string;
  report: string;
  night: NightView | undefined;
  fight: number;
  actor?: number;
  view?: 'replay' | 'raid' | 'players' | 'character';
  character?: string | undefined;
  title?: string | undefined;
}) {
  const kills = night?.fights.filter(f => (f.kill || f.id === fight) && f.encounterID > 0) ?? [];
  const suffix = view === 'raid' ? '' : view === 'players' ? '?players=1' : '?replay=1';
  const current = kills.find(f => f.id === fight);
  const player = current?.players.find(p => p.id === actor);
  const name = character ?? player?.name;
  return (
    <>
      {night && current && kills.length > 1 ? (
        <Picker heading label={current.name} kind="encounter" group="Encounters" caption={night.zoneName}
          column="duration" current={fight} choices={kills.map(f => {
            const playing = actor !== undefined && f.players.some(p => p.id === actor);
            const repeated = kills.some(other => other.id !== f.id && other.name === f.name);
            return {
              id: f.id, label: repeated ? `${f.name} (fight ${f.id})` : f.name,
              detail: clock(f.end - f.start),
              hint: actor !== undefined && !playing ? 'open replay' : undefined,
              select: () => go(playing ? `${base}/${report}/${f.id}/${actor}${location.hash}` : `${base}/${report}/${f.id}${suffix}`, f.name),
            };
          })} />
      ) : <Heading text={title ?? current?.name} />}
      {actor !== undefined && (
        <div className="logs-roster">
          {player && current && current.players.length > 1 ? (
            <Picker label={name ?? player.name} kind="character" group="Characters" caption="character" column="class"
              current={actor} choices={current.players.map(p => ({
                id: p.id, label: p.name, detail: p.class,
                select: () => go(`${base}/${report}/${fight}/${p.id}${location.hash}`, current.name),
              }))} />
          ) : name && <span>{name}</span>}
        </div>
      )}
      <FightLinks path={`${base}/${report}/${fight}`} view={view} kill={current?.kill ?? (actor !== undefined || view === 'players')} title={current?.name ?? title} />
    </>
  );
}
