import { Targets } from './Targets';
import { Equipment } from './Equipment';
import { moments } from '../../core/logs/moments';
import { preparationReading, readAbility } from './reading';
import { FightTimeline } from './FightTimeline';
import { Presses } from './Presses';
import { moveChoice } from '../moveChoice';
import { longestGap, EVIDENCE_VERSION, describeLull, describeSample, type Detail, type Evidence } from '../../core/logs/evidence';
import { clock, type Windfury } from '../../core/logs/windfury';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { copyText } from '../copy';
import { whole, prepStatus, uses } from '../../core/logs/words';
import type { ComparedRow, Comparison as Result, ConsumableSlot, RotationItem } from '../../core/logs/types';
import { COPY } from './copy';
import { Cue, Heading, Link, day, go } from './shared';
import type { ComparisonReady, NightView, Other } from './types';
import { useAnswer } from './useAnswer';

const WCL_REPORTS = 'https://forever.warcraftlogs.com/reports/';
const pct = (share: number) => `${Math.round(share * 100)}%`;
const rate = (n: number) => (Math.round(n * 10) / 10).toFixed(1);

interface Props {
  base: string;
  api: string;
  report: string;
  fight: string;
  actor: string;
  pick: number | null;
}

export function Comparison({ base, api, report, fight, actor, pick }: Props) {
  const own = `${base}/${report}/${fight}/${actor}`;
  const { answer } = useAnswer<ComparisonReady>(`${api}/${report}/${fight}/${actor}${pick === null ? '' : `?pick=${pick}`}`);
  // Picking someone else's kill reads kept sheets and answers at once: the page before it stays until then.
  const ready = answer?.status === 'ready' ? answer : null;
  return (
    <>
      <p className="logs-back">
        <Link to={`${base}?night=${report}&kill=${fight}`} title={ready?.fight.name}>
          {ready ? day(ready.night.start) : COPY.backToPlayers}
        </Link>
      </p>
      <EncounterPicker base={base} api={api} report={report} fight={fight} actor={actor} title={ready?.fight.name} />
      {ready ? (
        <Ready key={own} report={report} answer={ready} own={own} pick={pick} source={`${api}/${report}/${fight}/${actor}`} />
      ) : (
        <div className="logs-slot">
          <Cue answer={answer as Other | null} />
        </div>
      )}
    </>
  );
}

function EncounterPicker({ base, api, report, fight, actor, title }: Omit<Props, 'pick'> & { title: string | undefined }) {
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

  // Keep the picker available even while a new comparison is loading or has no ranked sample.
  const { answer: night } = useAnswer<{ status: 'ready'; night: NightView }>(`${api}/${report}`);
  const kills = night?.status === 'ready' ? night.night.fights.filter((f) => f.kill && f.encounterID > 0) : [];
  const current = kills.find((f) => f.id === Number(fight));
  const choices = kills.map((f) => {
    const playing = f.players.some((p) => p.id === Number(actor));
    const repeated = kills.some((other) => other.id !== f.id && other.name === f.name);
    const label = repeated ? `${f.name} (fight ${f.id})` : f.name;
    return { ...f, playing, label };
  });
  function changeEncounter(next: (typeof choices)[number]) {
    close();
    if (next.id === current?.id) return;
    // A ranked pick is an index into the old encounter's group.
    const path = next.playing
      ? `${base}/${report}/${next.id}/${actor}${location.hash}`
      : `${base}?night=${report}&kill=${next.id}`;
    go(path, next.name);
  }

  if (!current || choices.length < 2) return <Heading text={title ?? current?.name} />;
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
      <Heading text={current.name}>
        <button type="button" ref={trigger} className="encounter-trigger" aria-expanded={expanded} aria-controls={id}
          aria-label={current.name + ', change encounter'} onClick={() => setExpanded(!expanded)}>
          <span>{current.name}</span>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </button>
      </Heading>
      <div className="encounter-list" id={id} ref={list} hidden={!expanded} role="group" aria-label="Encounters">
        <div className="encounter-caption">
          <span>{night?.status === 'ready' && night.night.zoneName}</span>
          <span>kill time</span>
        </div>
        {choices.map((f) => (
          <button type="button" key={f.id} aria-current={f.id === current.id ? 'true' : undefined} onClick={() => changeEncounter(f)}>
            <span aria-hidden="true">{f.id === current.id ? '✓' : ''}</span>
            <span>{f.label}{!f.playing && <small>choose a player</small>}</span>
            <span>{clock(f.end - f.start)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** A figure's bar is its share of `scale`, the section's largest value. */
const width = (value: number, scale: number) => `${value > 0 && scale > 0 ? Math.min(100, Math.max(0.8, (value / scale) * 100)) : 0}%`;

/** Two bars on one scale, the player's over the comparison's, each with its number at the end. */
function Bars({ you, them, scale, format }: { you: number; them: number; scale: number; format: (n: number) => string }) {
  return (
    <div className="logs-bars" aria-hidden="true">
      <div className="logs-bar-row">
        <span className="logs-track">
          <span className="logs-bar you" style={{ width: width(you, scale) }} />
        </span>
        <span className="logs-num">{format(you)}</span>
      </div>
      <div className="logs-bar-row">
        <span className="logs-track">
          <span className="logs-bar them" style={{ width: width(them, scale) }} />
        </span>
        <span className="logs-num">{format(them)}</span>
      </div>
    </div>
  );
}

function Ability({
  name,
  c,
  names,
  detail,
  onTimeline,
  onGear,
  times,
}: {
  times?: number[];
  onTimeline?: () => void;
  onGear?: () => void;
  detail?: Detail;
  name: string;
  c: Result;
  names: ComparisonReady['names'];
}) {
  const output = c.damage.find((d) => d.name === name);
  const metric = c.metric === 'healing' ? 'healing/sec' : 'damage/sec';
  const stats = [
    ...(output ? [{ ...output, unit: metric, format: rate }] : []),
    ...c.rows
      .filter((r) => r.name === name && !(c.restricted && r.type === 'cast'))
      .map((r) => (r.type === 'buff' ? { ...r, unit: 'buff uptime', format: pct } : { ...r, unit: 'casts/min', format: rate })),
  ];
  const { category, observation, action } = readAbility(name, c, names.player, names.picked, detail, times);
  return (
    <article className="logs-advice">
      <span className="logs-category">{category}</span>
      <h3>{name}</h3>
      {stats.length > 0 && (
        <div className="ability-bars">
          <p className="logs-legend">
            <span className="logs-swatch you" />
            {names.player}
            <span className="logs-swatch them" />
            {names.picked ?? COPY.groupMedian}
          </p>
          {stats.map((r) => (
            <div key={r.unit}>
              {r.unit}
              <Bars you={r.player} them={r.median} scale={r.unit === 'buff uptime' ? 1 : Math.max(r.player, r.median)} format={r.format} />
            </div>
          ))}
        </div>
      )}
      <p>{observation}</p>
      {action && <p className="logs-next">{action}</p>}
      {onGear && (
        <button type="button" className="text-button logs-jump" onClick={onGear}>
          compare ranked gear →
        </button>
      )}
      {onTimeline && (
        <button type="button" className="text-button logs-jump" onClick={onTimeline}>
          see {name} on the timeline →
        </button>
      )}
      <details className="logs-review">
        <summary>
          see the evidence<span className="visually-hidden"> · {name}</span>
        </summary>
        <table className="logs-table">
          <thead>
            <tr>
              <td />
              <th scope="col">{names.player}</th>
              <th scope="col">{names.picked ?? COPY.groupMedian}</th>
            </tr>
          </thead>
          <tbody>
            {stats.map((r) => (
              <tr key={r.unit}>
                <th scope="row">{r.unit}</th>
                <td>{r.format(r.player)}</td>
                <td>{r.format(r.median)}</td>
              </tr>
            ))}
            {detail?.measures.map((m) => (
              <tr key={m.label}>
                <th scope="row">{m.label}</th>
                <td>{rate(m.player)}</td>
                <td>
                  {rate(m.reference)}
                  {!names.picked && m.count < c.groupSize && <span className="logs-meta"> (n={m.count})</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {detail?.notes.map((note) => (
          <p key={note}>{note}</p>
        ))}
        {detail?.timing && <p>{detail.timing}</p>}
        {detail?.measures.length && !names.picked ? (
          <p className="logs-meta">Hit statistics use players with recorded values. Each median is calculated separately.</p>
        ) : null}
      </details>
    </article>
  );
}

function WindReview({ data, evidence, comparison }: { data: Windfury; evidence: Evidence; comparison?: string }) {
  const [index, setIndex] = useState(0);
  const peer = index ? data.players[index] : undefined;
  const me = data.players[0];
  return (
    <section className="logs-wind logs-advice">
      <span className="logs-category">{evidence.lull ? 'Raid coordination' : 'Needs investigation'}</span>
      <h3>{evidence.lull ? 'Windfury nearly stopped across the raid' : 'Windfury Totem'}</h3>
      {evidence.lull ? (
        <>
          <p>
            From {clock(evidence.lull.start)} to {clock(evidence.lull.end)}, melee players kept hitting the same target.{' '}
            {evidence.lull.wind ? 'Windfury dealt damage just once.' : 'Windfury dealt no damage.'}
          </p>
          <p className="logs-next">When the boss moves, check whether the melee group is still within 30 yards of the totem.</p>
          <p className="logs-meta">The cause is uncertain. Range, totem downtime and chance can all affect Windfury hits.</p>
        </>
      ) : (
        <>
          <p>{data.observed}</p>
          <p className="logs-next">Compare the same stretch with another melee player before drawing conclusions about positioning.</p>
        </>
      )}
      <details className="logs-review logs-proof">
        <summary>
          see the evidence<span className="visually-hidden"> · Windfury</span>
        </summary>
        {comparison && <p>{comparison}</p>}
        {evidence.lull ? (
          <>
            <p>{data.observed}</p>
            {describeLull(evidence.lull).map((line) => (
              <p key={line}>{line}</p>
            ))}
          </>
        ) : (
          data.check.split('\n\n').map((note) => <p key={note}>{note}</p>)
        )}
        <p>{data.limit}</p>
        <p>{data.prePull}</p>
        {evidence.opportunities && <p>{evidence.opportunities}</p>}

        {evidence.samples.map((s, i) => (
          <p key={i}>{describeSample(s)}</p>
        ))}
        <p>Recorded totem casts · {data.placements.join(', ') || 'none'}</p>
      </details>
      <details className="logs-review logs-peers">
        <summary>compare melee players</summary>
        <table className="logs-table">
          <caption>Whole fight · select a raider to compare below</caption>
          <thead>
            <tr>
              <th scope="col">raider</th>
              <th scope="col">melee</th>
              <th scope="col">Windfury</th>
            </tr>
          </thead>
          <tbody>
            {data.players.map((player, i) => (
              <tr key={i} className={player.selected || (peer && index === i) ? 'quiet-window' : ''}>
                <th scope="row">
                  {player.selected ? (
                    player.name
                  ) : (
                    <button className="text-button" type="button" aria-pressed={index === i} onClick={() => setIndex(index === i ? 0 : i)}>
                      {player.name}
                    </button>
                  )}
                </th>
                <td>{player.melee}</td>
                <td>{player.hits}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="logs-meta">
          Melee counts include swings that may not qualify for Windfury. Windfury counts damaging totem hits only, excluding Windfury
          Weapon.
        </p>
        {peer && (
          <button className="text-button" type="button" onClick={() => setIndex(0)}>
            show all other raiders
          </button>
        )}
        <table className="logs-table">
          <caption>
            {peer
              ? 'Melee events / Windfury hits'
              : 'Melee events for this player and Windfury hits for this player vs the rest of the raid'}
          </caption>
          <thead>
            <tr>
              <th scope="col">time</th>
              {peer ? (
                <>
                  <th scope="col">{me?.name}</th>
                  <th scope="col">{peer.name}</th>
                </>
              ) : (
                <>
                  <th scope="col">melee</th>
                  <th scope="col">player</th>
                  <th scope="col">others</th>
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {data.windows.map((w, i) => (
              <tr key={w.start} className={w.melee >= 3 && !w.own ? 'quiet-window' : ''}>
                <th scope="row">
                  {clock(w.start)}–{clock(w.end)}
                </th>
                {peer ? (
                  <>
                    <td>
                      {w.melee} / {w.own}
                    </td>
                    <td>
                      {peer.bins[i]?.melee} / {peer.bins[i]?.hits}
                    </td>
                  </>
                ) : (
                  <>
                    <td>{w.melee}</td>
                    <td>{w.own}</td>
                    <td>{w.others}</td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  );
}

const icons = {
  overview: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  abilities: 'M14 2 4 14h7l-1 8 10-13h-7z',
  consumables: 'M8 3h8M10 3v6a7 7 0 1 0 4 0V3M6 14h12',
  gear: 'M4 7 8 3h8l4 4v5l-8 9-8-9zM4 8h16M8 8l4 13 4-13-4-5-4 5',
  raid: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M2 21v-2a7 6 0 0 1 14 0v2M16 4a4 4 0 0 1 0 7M18 14q4 1 4 7',
  timeline: 'M2 12h5l3-9 4 18 3-9h5',
};
const sections = [
  ['overview', 'Overview'],
  ['abilities', 'Rotation'],
  ['consumables', 'Consumables'],
  ['gear', 'Gear'],
  ['raid', 'Raid'],
  ['timeline', 'Timeline'],
] as const;

const SLOT_ORDER: Record<ConsumableSlot, number> = {
  flask: 0,
  elixir: 1,
  food: 2,
  prep: 3,
  scroll: 4,
  imbue: 5,
  potion: 6,
  conjured: 7,
  explosive: 8,
};

const SLOT_LABEL: Record<ConsumableSlot, string> = {
  flask: 'flask',
  elixir: 'elixir',
  food: 'food',
  prep: 'prep',
  scroll: 'scroll',
  imbue: 'weapon buff',
  potion: 'potion',
  conjured: 'rune / conjured',
  explosive: 'explosive',
};

function rotationMeta(item: RotationItem, metric: 'damage' | 'healing', groupSize: number, picked: string | null): string {
  const unit = metric === 'healing' ? 'HPS' : 'DPS';
  const parts: string[] = [];
  if (item.dps) parts.push(`${rate(item.dps.player)} vs ${rate(item.dps.median)} ${unit}`);
  if (item.casts) {
    if (item.role === 'gear' || item.role === 'cooldown' || item.role === 'off-rotation' || item.role === 'extra') {
      parts.push(
        picked
          ? `${uses(item.casts.playerCount)} vs ${uses(item.casts.medianCount)}`
          : item.role === 'off-rotation'
            ? `${uses(item.casts.playerCount)}`
            : `${uses(item.casts.playerCount)} (median ${uses(item.casts.medianCount)})`,
      );
    } else {
      parts.push(`${rate(item.casts.player)} vs ${rate(item.casts.median)}/min`);
    }
  }
  if (item.buff) parts.push(`${pct(item.buff.player)} vs ${pct(item.buff.median)} up`);
  const had = Math.max(item.dps?.had ?? 0, item.casts?.had ?? 0, item.buff?.had ?? 0);
  if (!picked && (item.role === 'extra' || item.role === 'gear' || item.role === 'off-rotation')) {
    parts.push(`${had} of ${groupSize} ranked`);
  }
  return parts.join(' · ');
}

function Ready({ answer, report, own, pick, source }: { report: string; answer: ComparisonReady; own: string; pick: number | null; source: string }) {
  const { words, comparison: c, group, names } = answer;
  // Assets and the guild object can roll out at different times. Keep the base comparison usable.
  const current = answer.evidence?.version === EVIDENCE_VERSION;
  const picked = names.picked;
  const [copied, setCopied] = useState<'copied' | 'failed' | ''>('');
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(''), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const [timeline, setTimeline] = useState<{ skill: string; buff: string; index: number; key: number } | null>(null);
  // The casts view's tables as text, once they have been fetched: "copy for chat" carries them.
  const [pressText, setPressText] = useState<{ text: string; pick: number | null } | null>(null);
  const [route, setRoute] = useState(() => location.hash.slice(1));
  const [filter, setFilter] = useState('');
  const anchor = useRef<HTMLElement>(null);
  const [path, raw = ''] = route.split('/');
  const view = sections.some(([key]) => key === path) || path === 'compare' ? path : 'overview';
  let item = '';
  try {
    item = decodeURIComponent(raw);
  } catch {
    /* Use the default item on a malformed link. */
  }
  useEffect(() => {
    const back = () => {
      setRoute(location.hash.slice(1));
      setFilter('');
    };
    window.addEventListener('popstate', back);
    window.addEventListener('hashchange', back);
    return () => {
      window.removeEventListener('popstate', back);
      window.removeEventListener('hashchange', back);
    };
  }, []);
  function open(section: string, value = '') {
    const hash = section + (value ? '/' + encodeURIComponent(value) : '');
    if (hash !== route) history.pushState(history.state, '', location.pathname + location.search + '#' + hash);
    setRoute(hash);
    setFilter('');
    requestAnimationFrame(() => {
      anchor.current?.focus({ preventScroll: true });
      const content = anchor.current;
      if (content && content.getBoundingClientRect().top < (content.previousElementSibling?.getBoundingClientRect().bottom ?? 0) - 1)
        content.scrollIntoView({ block: 'start' });
    });
  }
  function jump(name: string, moment?: number) {
    const times = answer.evidence.actions.find((a) => a.name === name)?.times ?? [];
    const { left, gap } = longestGap(times);
    let at = gap ? left + gap / 2 : (times[0] ?? 0);
    const buff = answer.evidence.buffs.find((b) => b.name === name);
    if (!times.length && buff) at = buff.spans[0]?.[1] ?? 0;
    at = moment ?? at;
    const index = answer.evidence.windows.findIndex(
      (w, i) => at >= w.start && (at < w.end || (i === answer.evidence.windows.length - 1 && at === w.end)),
    );
    setTimeline((prev) => ({
      skill: times.length ? name : '',
      buff: buff?.name ?? '',
      index: Math.max(0, index),
      key: (prev?.key ?? 0) + 1,
    }));
    open('timeline');
  }
  const consumables = c.findings.filter((f) => f.kind === 'consumable');
  const food = c.damage.filter((d) => d.kind === 'consumable' && d.gap > 0);
  const preparation = consumables.length + food.length > 0;
  const groupEffects = [...c.damage.filter((d) => d.kind === 'group' && d.gap > 0), ...c.notYoursAlone];
  const prep = preparationReading(
    names.player,
    consumables,
    food.map((d) => d.name),
  );
  const ref = picked ?? 'the group median';
  const showWind = current && answer.windfury;
  const wind = c.damage.find((d) => d.name === 'Windfury Totem');
  const otherEffects = groupEffects.filter((d) => !showWind || d.name !== 'Windfury Totem');
  const personal = c.findings.filter((f) => f.kind !== 'consumable');
  const tank = c.restricted && c.metric === 'damage';
  const { death, pause } = current
    ? moments(answer.evidence, names.player, tank ? 'tank' : c.metric === 'healing' ? 'healer' : 'dps')
    : { death: undefined, pause: undefined };
  const closest = group.reduce<(typeof group)[number] | undefined>(
    (best, m) => (!best || Math.abs(m.seconds - c.playerSeconds) < Math.abs(best.seconds - c.playerSeconds) ? m : best),
    undefined,
  );
  const rotation = c.rotation ?? { core: [], offRotation: [], cooldowns: [], extras: [], gear: [] };
  const rotationNames = [
    ...new Set([
      ...rotation.core.map((r) => r.name),
      ...rotation.offRotation.map((r) => r.name),
      ...rotation.cooldowns.map((r) => r.name),
      ...rotation.extras.map((r) => r.name),
      ...rotation.gear.map((r) => r.name),
    ]),
  ];
  const priority = [
    ...new Set([...(tank ? [] : c.largestGaps), ...personal.filter((f) => f.type !== 'cast-more').map((f) => f.name)]),
  ].slice(0, 3 - Number(preparation) - Number(!!pause) - Number(tank && !!c.largestGaps.length));
  const remaining = [
    ...new Set([
      ...rotationNames,
      ...personal.map((f) => f.name),
      ...c.damage.filter((d) => d.kind === 'own' && (d.gap > 0 || d.player > 0)).map((d) => d.name),
    ]),
  ].filter((name) => !priority.includes(name));
  const ability = (name: string) => {
    const isGear = rotation.gear.some((g) => g.name === name);
    return (
      <Ability
        times={current ? answer.evidence.actions.find((a) => a.name === name)?.times : undefined}
        onTimeline={
          current && (answer.evidence.actions.some((a) => a.name === name) || answer.evidence.buffs.some((b) => b.name === name))
            ? () => jump(name)
            : undefined
        }
        onGear={isGear ? () => open('gear') : undefined}
        key={name}
        name={name}
        c={c}
        names={names}
        detail={answer.details?.find((d) => d.name === name)}
      />
    );
  };
  const isUseSupply = (r: ComparedRow) => r.mode === 'use' || (r.mode === undefined && r.type === 'cast');
  const supplies = c.rows
    .filter((r) => r.kind === 'consumable')
    .sort((a, b) => (SLOT_ORDER[a.slot ?? 'prep'] ?? 9) - (SLOT_ORDER[b.slot ?? 'prep'] ?? 9) || b.had - a.had || a.name.localeCompare(b.name));
  // Deduplicate combat potions/bombs that have both a buff and cast row: keep the cast row (whole uses) for `mode === 'use'`.
  const useCastNames = new Set(supplies.filter((r) => r.type === 'cast' && isUseSupply(r)).map((r) => r.name));
  const dedupedSupplies = supplies.filter((r) => !(r.type === 'buff' && isUseSupply(r) && useCastNames.has(r.name)));
  const persistentSupplies = dedupedSupplies.filter((r) => !isUseSupply(r));
  const useSupplies = dedupedSupplies.filter((r) => isUseSupply(r));
  const standardThreshold = Math.ceil(c.groupSize * 0.5);
  const standardPrep = persistentSupplies.filter((r) => r.had >= standardThreshold || r.player > 0);
  const optionalPrep = persistentSupplies.filter((r) => r.had < standardThreshold && r.player === 0);

  // Only praise active in-combat buffs here — never "100% uptime" on a 2-hour flask or Well Fed.
  const strong = c.rows
    .filter(
      (r) =>
        r.type === 'buff' &&
        r.kind === 'own' &&
        r.player >= 0.95 &&
        r.player >= r.median &&
        r.had >= c.groupSize / 2 &&
        r.median >= 0.8,
    )
    .sort((a, b) => b.player - a.player || b.had - a.had);
  const standout = c.damage.find(
    (d) => !c.restricted && d.kind === 'own' && d.median > 0 && d.player > d.median && d.player >= c.perSecond * 0.1,
  );
  const fullPrep =
    !preparation &&
    standardPrep.length >= 2 &&
    standardPrep.every((r) => r.player >= 0.95)
      ? standardPrep
      : [];

  const totalScale = Math.max(c.perSecond, c.medianPerSecond);
  const output = c.metric === 'healing' ? 'HPS' : 'DPS';
  const all = [...priority, ...remaining];
  const query = filter.trim().toLowerCase();
  const matches = (name: string) => name.toLowerCase().includes(query);
  const options = all.filter(matches);
  const matchedRows = c.rows.filter((r) => matches(r.name));
  const raidSections = [
    ['', 'Targets & phases'],
    ...(showWind ? [['windfury', 'Windfury']] : []),
    ...(death ? [['survival', 'Deaths']] : []),
    ...(otherEffects.length ? [['effects', 'Raid buffs']] : []),
  ];
  const raidSection = raidSections.find(([key]) => key === item)?.[0] ?? '';
  const missingOnly = item === 'unseen';
  const visibleStandard = standardPrep.filter((f) => !missingOnly || f.player < 0.95);
  const visibleUses = useSupplies.filter((f) => !missingOnly || !f.player);
  const visibleOptional = optionalPrep.filter((f) => !missingOnly || !f.player);
  const visibleFood = food.filter((d) => !missingOnly || !d.player);
  const anyVisibleSupply = visibleStandard.length + visibleUses.length + visibleOptional.length + visibleFood.length > 0;
  const selected = options.includes(item) ? item : options[0];
  const sources = c.damage
    .filter((d) => d.kind === 'own' && all.includes(d.name))
    .sort((a, b) => Math.max(b.player, b.median) - Math.max(a.player, a.median))
    .slice(0, 5);
  const sourceScale = Math.max(1, ...sources.map((d) => Math.max(d.player, d.median)));
  const tasks = [
    ...(preparation ? [{ name: 'Check consumables', text: prep.observation, run: () => open('consumables') }] : []),
    ...(tank && c.largestGaps.length
      ? [{ name: 'Compare time on the boss', text: 'Review tank swaps before comparing damage.', run: () => open('abilities') }]
      : []),
    ...priority.map((name) => {
      const gap = c.findings.find((f) => f.name === name);
      const why =
        gap?.type === 'buff'
          ? pct(gap.player) + ' uptime vs ' + pct(gap.median) + ' for ' + ref + '.'
          : gap?.type === 'cast-less'
            ? rate(gap.player) + ' casts/min vs ' + rate(gap.median) + ' for ' + ref + '.'
            : readAbility(
                name,
                c,
                names.player,
                picked,
                answer.details?.find((d) => d.name === name),
                current ? answer.evidence.actions.find((a) => a.name === name)?.times : undefined,
              ).observation;
      return { name, text: why, run: () => open('abilities', name) };
    }),
    ...(pause ? [{ name: pause.title, text: pause.observation, run: () => jump('', pause.at) }] : []),
  ];
  const legend = (
    <p className="logs-legend">
      <span className="logs-swatch you" />
      {names.player}
      <span className="logs-swatch them" />
      {ref}
    </p>
  );
  const renderPrepRow = (f: ComparedRow) => {
    const status = prepStatus(f.player);
    const slotText = f.slot ? SLOT_LABEL[f.slot] : 'prep';
    return (
      <li key={f.type + f.name} className={status === 'missing' ? 'supply-missing' : status.startsWith('fell off') ? 'supply-warn' : ''}>
        <span>
          {f.name} <span className="logs-meta">· {slotText}</span>
        </span>
        <span>{status}</span>
        <span className="logs-meta">
          {picked
            ? COPY.pickedHadPrep(picked, prepStatus(f.median))
            : COPY.hadItOf(f.had, c.groupSize) + ' · ' + pct(f.had / c.groupSize)}
          {!picked && <i aria-hidden="true" className="supply-share" style={{ width: pct(f.had / c.groupSize) }} />}
        </span>
      </li>
    );
  };
  const renderUseRow = (f: ComparedRow) => {
    const myUses = f.playerCount !== undefined ? (f.playerCount === 0 ? COPY.notUsed : uses(f.playerCount)) : !f.player ? COPY.notUsed : COPY.aMinute(rate(f.player));
    const theirUses =
      f.medianCount !== undefined
        ? f.medianCount === 0
          ? COPY.notUsed
          : uses(f.medianCount)
        : COPY.aMinute(rate(f.median));
    const tag = f.prof ?? (f.slot ? SLOT_LABEL[f.slot] : 'use');
    return (
      <li key={f.type + f.name}>
        <span>
          {f.name} <span className="logs-meta">· {tag}</span>
        </span>
        <span>{myUses}</span>
        <span className="logs-meta">
          {picked
            ? !f.had
              ? picked + ' · ' + COPY.notUsed
              : COPY.pickedUsed(picked, theirUses)
            : COPY.usedItOf(f.had, c.groupSize) +
              ' · ' +
              pct(f.had / c.groupSize) +
              (f.medianCount !== undefined && f.medianCount >= 1 ? ` · median ${uses(f.medianCount)}` : '')}
          {!picked && <i aria-hidden="true" className="supply-share" style={{ width: pct(f.had / c.groupSize) }} />}
        </span>
      </li>
    );
  };
  const rotationGroups: { key: string; title: string; subtitle?: string; items: RotationItem[]; gearLink?: boolean }[] = [
    { key: 'core', title: 'Core rotation', items: rotation.core.filter((r) => matches(r.name)) },
    {
      key: 'off',
      title: 'Off-rotation casts in this kill',
      subtitle: 'Abilities you spent fight time on that ranked players rarely use here.',
      items: rotation.offRotation.filter((r) => matches(r.name)),
    },
    { key: 'cd', title: 'Cooldowns & active buffs', items: rotation.cooldowns.filter((r) => matches(r.name)) },
    {
      key: 'extras',
      title: 'Optional extras',
      subtitle: 'Bonus techniques used by some top kills — optional once the core loop is steady.',
      items: rotation.extras.filter((r) => matches(r.name)),
    },
    {
      key: 'gear',
      title: 'Gear & enchant procs',
      subtitle: 'Triggered by weapons, trinkets or enchants — not class rotation casts.',
      items: rotation.gear.filter((r) => matches(r.name)),
      gearLink: true,
    },
  ].filter((g) => g.items.length > 0);
  return (
    <div className="logs-body review-page">
      <header className="review-player">
        <p className="logs-who">
          {answer.player.name}, {answer.player.spec} {answer.player.class}
        </p>
        <button className="text-button" onClick={() => open('compare')} aria-pressed={view === 'compare'}>
          compare with · {picked ?? group.length + ' ranked kills'} ⇄
        </button>
      </header>
      {answer.specNote && <p className="logs-meta">{answer.specNote}</p>}
      <nav className="review-nav" aria-label="Fight review">
        {sections.map(([key, label]) => (
          <button key={key} type="button" aria-pressed={view === key} onClick={() => open(key)}>
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round">
              <path d={icons[key]} />
            </svg>
            {label}
          </button>
        ))}
      </nav>
      <section
        ref={anchor}
        tabIndex={-1}
        className="review-content"
        aria-label={sections.find(([key]) => key === view)?.[1] ?? 'Comparison'}
      >
        {view === 'overview' && (
          <>
            <div className="review-score">
              <div>
                <span>
                  {names.player} · {output}
                </span>
                <strong>{whole(c.perSecond)}</strong>
              </div>
              <div>
                <span>
                  {picked ?? 'Median'} · {output}
                </span>
                <strong>{whole(c.medianPerSecond)}</strong>
              </div>
              <div>
                <span>Kill time</span>
                <strong>{clock(Math.round(c.playerSeconds * 1000))}</strong>
              </div>
            </div>
            {c.restricted && (
              <p className="logs-meta">
                {c.metric === 'healing'
                  ? 'Healing depends on incoming damage and assignments.'
                  : 'Time spent actively tanking affects damage output.'}
              </p>
            )}
            <div className="review-columns">
              <div className="logs-main">
                <h2 className="panel-title">For the next pull</h2>
                {tasks.length === 0 && <p>No major personal gaps stood out in this comparison.</p>}
                <ol className="review-tasks">
                  {tasks.map((t, i) => (
                    <li key={i}>
                      <button type="button" onClick={t.run}>
                        <span aria-hidden="true">{i + 1}</span>
                        <span>
                          <strong>{t.name}</strong>
                          {t.text}
                        </span>
                        <span aria-hidden="true">→</span>
                      </button>
                    </li>
                  ))}
                </ol>
                {(strong.length > 0 || standout || fullPrep.length > 0) && (
                  <article className="logs-advice">
                    <span className="logs-category">Keep it up</span>
                    <h3>
                      {strong.length
                        ? 'Steady combat uptime'
                        : standout
                          ? 'Strong ' + standout.name + ' damage'
                          : 'Full raid prep'}
                    </h3>
                    {strong.length > 0 && (
                      <p>
                        {names.player} matched or beat {ref} on combat uptime for{' '}
                        {new Intl.ListFormat('en').format(strong.slice(0, 3).map((r) => r.name + ' (' + pct(r.player) + ')'))}.
                      </p>
                    )}
                    {standout && (
                      <p>
                        {standout.name} contributed {rate(standout.player)} damage per second for {names.player}, above{' '}
                        {rate(standout.median)} for {ref}.
                      </p>
                    )}
                    {!strong.length && !standout && fullPrep.length > 0 && (
                      <p>
                        All standard pre-pull consumables were active ({new Intl.ListFormat('en').format(fullPrep.slice(0, 4).map((r) => r.name))}).
                      </p>
                    )}
                  </article>
                )}
              </div>
              <aside>
                {sources.length > 0 && (
                  <>
                    <h2 className="panel-title">{output} by ability</h2>
                    {legend}
                    <div className="review-chart">
                      {sources.map((d) => (
                        <button key={d.name} type="button" onClick={() => open('abilities', d.name)}>
                          <span>{d.name}</span>
                          <span className="visually-hidden">
                            {names.player} {rate(d.player)} {output}, {ref} {rate(d.median)} {output}
                          </span>
                          <Bars you={d.player} them={d.median} scale={sourceScale} format={rate} />
                        </button>
                      ))}
                    </div>
                    <button type="button" className="text-button logs-jump" onClick={() => open('abilities')}>
                      rotation, cooldowns and procs →
                    </button>
                  </>
                )}
                <h2 className="panel-title review-explore">Explore this kill</h2>
                <div className="review-shortcuts">
                  <button onClick={() => open('timeline', 'casts')}>
                    Cast order beside a ranked kill <span>→</span>
                  </button>
                  <button onClick={() => go(own.slice(0, own.lastIndexOf('/')), answer.fight.name)}>
                    The raid’s view of this kill <span>→</span>
                  </button>
                  <button onClick={() => open('raid')}>
                    Targets and phases <span>→</span>
                  </button>
                  {death && (
                    <button onClick={() => open('raid', 'survival')}>
                      {death.title} <span>→</span>
                    </button>
                  )}
                  {showWind && (
                    <button onClick={() => open('raid', 'windfury')}>
                      Windfury hits <span>→</span>
                    </button>
                  )}
                  <button onClick={() => open('gear', 'pairs')}>
                    Trinket combinations <span>→</span>
                  </button>
                  <button onClick={() => open('gear', 'main')}>
                    Weapon buffs <span>→</span>
                  </button>
                </div>
              </aside>
            </div>
          </>
        )}
        {view === 'consumables' && (
          <div className="logs-main review-detail">
            {(preparation || dedupedSupplies.length > 0 || food.length > 0) && (
              <article className="logs-advice logs-prep">
                <span className="logs-category">Preparation</span>
                <h3>{preparation ? 'Check consumables' : 'Consumables'}</h3>
                {preparation && (
                  <>
                    <p>{prep.observation}</p>
                    <p className="logs-next">{prep.action}</p>
                  </>
                )}
                {dedupedSupplies.length > 0 && (
                  <div className="review-choices">
                    <button className="toggle quiet" aria-pressed={!missingOnly} onClick={() => open('consumables')}>
                      all
                    </button>
                    <button className="toggle quiet" aria-pressed={missingOnly} onClick={() => open('consumables', 'unseen')}>
                      missing on {names.player}
                    </button>
                  </div>
                )}
                {missingOnly && !anyVisibleSupply ? (
                  <p>All standard pre-pull consumables were active for {names.player}.</p>
                ) : (
                  <p className="logs-meta">
                    Recorded for {names.player} · compared with {picked ?? c.groupSize + ' ranked kills'}
                  </p>
                )}
                {(visibleStandard.length > 0 || visibleFood.length > 0) && (
                  <section className="prep-section">
                    <h4>Pre-pull prep</h4>
                    <ul className="logs-states">
                      {visibleStandard.map(renderPrepRow)}
                      {visibleFood.map((d) => (
                        <li key={d.name} className={!d.player ? 'supply-missing' : ''}>
                          <span>
                            {d.name} <span className="logs-meta">· food proc</span>
                          </span>
                          <span>{d.player ? `${rate(d.player)} ${output}` : 'not seen'}</span>
                          <span className="logs-meta">
                            {picked
                              ? `${picked} · ${rate(d.median)} ${output}`
                              : `${COPY.hadItOf(d.had, c.groupSize)} · ${pct(d.had / c.groupSize)} · median ${rate(d.median)} ${output}`}
                            {!picked && <i aria-hidden="true" className="supply-share" style={{ width: pct(d.had / c.groupSize) }} />}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
                {visibleUses.length > 0 && (
                  <section className="prep-section">
                    <h4>Combat uses</h4>
                    <ul className="logs-states">{visibleUses.map(renderUseRow)}</ul>
                  </section>
                )}
                {visibleOptional.length > 0 && (
                  <section className="prep-section">
                    <h4>Optional prep</h4>
                    <p className="logs-meta">Used by fewer than half of the ranked kills.</p>
                    <ul className="logs-states">{visibleOptional.map(renderPrepRow)}</ul>
                  </section>
                )}
              </article>
            )}

            {!preparation && !dedupedSupplies.length && !food.length && <p>No comparable consumables recorded.</p>}
          </div>
        )}
        {view === 'gear' && (
          <Equipment
            url={'/api' + own + '?gear=1'}
            player={names.player}
            spec={answer.player.spec + ' ' + answer.player.class}
            item={item}
            choose={(value) => open('gear', value)}
          />
        )}
        {view === 'abilities' && (
          <div className="logs-main">
            <label className="review-search">
              Find an ability, buff or proc
              <input type="search" value={filter} placeholder="Search by name" onChange={(e) => setFilter(e.target.value)} />
            </label>
            {rotation.summary && !query && (
              <div className="rot-summary">
                <span className="logs-category">
                  {answer.player.spec} {answer.player.class} rotation
                </span>
                <p>{rotation.summary}</p>
                {rotation.source && (
                  <a href={rotation.source.url} target="_blank" rel="noopener noreferrer" className="logs-meta">
                    Reference: {rotation.source.label} ↗
                  </a>
                )}
              </div>
            )}
            {tank && c.largestGaps.length > 0 && (
              <article className="logs-advice">
                <span className="logs-category">Raid assignment</span>
                <h3>Compare time on the boss</h3>
                <p>
                  {names.player} dealt less damage with {new Intl.ListFormat('en').format(c.largestGaps)}. A tank swap can change which
                  abilities are available.
                </p>
                <p className="logs-next">Check when each tank held the boss before changing the rotation.</p>
                <details className="logs-review">
                  <summary>see the tank comparison</summary>
                  {c.largestGaps.map((name) => {
                    const row = c.damage.find((d) => d.name === name)!;
                    return (
                      <p key={name}>
                        {name} · {names.player} dealt {rate(row.player)} damage per second. The comparison was {rate(row.median)}.
                      </p>
                    );
                  })}
                </details>
              </article>
            )}

            <div className="review-columns review-skills">
              <div>
                {rotationGroups.map((group) => (
                  <section key={group.key} className="rot-group">
                    <div className="rot-group-head">
                      <h2 className="panel-title">{group.title}</h2>
                      {group.gearLink && (
                        <button type="button" className="text-button" onClick={() => open('gear')}>
                          Gear tab →
                        </button>
                      )}
                    </div>
                    {group.subtitle && <p className="logs-meta">{group.subtitle}</p>}
                    <ul className="rot-list">
                      {group.items.map((r) => (
                        <li key={r.name}>
                          <button
                            type="button"
                            className={`rot-row${selected === r.name ? ' active' : ''}`}
                            aria-pressed={selected === r.name}
                            onClick={() => open('abilities', r.name)}
                          >
                            <span className="rot-row-top">
                              <strong>{r.name}</strong>
                              {r.status !== 'ok' && (
                                <span className={`rot-flag rot-${r.status}`}>
                                  {r.status === 'missing'
                                    ? 'missing'
                                    : r.role === 'off-rotation'
                                      ? 'off-rotation'
                                      : r.status === 'high'
                                        ? 'extra casts'
                                        : 'below median'}
                                </span>
                              )}
                            </span>
                            <span className="logs-meta">{rotationMeta(r, c.metric, c.groupSize, picked)}</span>
                            {r.note && (r.role === 'extra' || r.role === 'gear') && (
                              <span className="logs-meta rot-note">{r.note}</span>
                            )}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
                {!rotationGroups.length && !matchedRows.length && <p>No matching ability or buff.</p>}
              </div>
              <div>
                {selected && (
                  <div>
                    <div className="logs-filters">
                      <label>
                        Inspect ability
                        <select value={selected ?? ''} onChange={(e) => open('abilities', e.target.value)}>
                          {options.map((name) => (
                            <option key={name}>{name}</option>
                          ))}
                        </select>
                      </label>
                    </div>
                    {ability(selected)}
                  </div>
                )}
                {matchedRows.length > 0 && (
                  <details className="logs-review rot-raw" open={query.length > 0}>
                    <summary>
                      Full raw log (all casts &amp; buffs · {matchedRows.length})
                    </summary>
                    <Rows
                      rows={matchedRows.filter((r) => r.type === 'cast')}
                      caption={COPY.castsTable}
                      size={c.groupSize}
                      names={names}
                      format={rate}
                    />
                    <Rows
                      rows={matchedRows.filter((r) => r.type === 'buff')}
                      caption={COPY.buffsTable}
                      size={c.groupSize}
                      names={names}
                      format={pct}
                    />
                    {!c.picked && <p className="logs-meta">{COPY.zeroMedianNote}</p>}
                  </details>
                )}

                {words.notCompared.length > 0 && (
                  <Disclosure label={COPY.notCompared(words.notCompared.length)}>
                    <ul className="logs-findings">
                      {words.notCompared.map((sentence, i) => (
                        <li key={i}>{sentence}</li>
                      ))}
                    </ul>
                  </Disclosure>
                )}
              </div>
            </div>
          </div>
        )}
        {view === 'raid' && (
          <div className="logs-verdict review-detail">
            <div className="review-choices">
              {raidSections.map(([key, title]) => (
                <button
                  type="button"
                  key={key}
                  className="toggle quiet"
                  aria-pressed={raidSection === key}
                  onClick={() => open('raid', key)}
                >
                  {title}
                </button>
              ))}
            </div>
            {!raidSection && (
              <Targets
                boss={answer.fight.name}
                player={names.player}
                url={'/api' + own + '?targets=1'}
                jump={current ? (time) => jump('', time) : undefined}
              />
            )}
            {item === 'windfury' && showWind && (
              <WindReview
                data={showWind}
                evidence={answer.evidence}
                comparison={
                  wind
                    ? `${names.player} dealt ${rate(wind.player)} Windfury damage per second. For ${ref}, that figure was ${rate(wind.median)}.`
                    : undefined
                }
              />
            )}
            {item === 'survival' && death && (
              <article className="logs-advice">
                <span className="logs-category">Survival</span>
                <h3>{death.title}</h3>
                <p>{death.observation}</p>
                <p className="logs-next">{death.action}</p>
                <button type="button" className="text-button logs-jump" onClick={() => jump('', death.at)}>
                  see the first death on the timeline →
                </button>
                {death.lead.length > 1 && (
                  <details className="logs-review">
                    <summary>{names.player}’s casts in the preceding ten seconds</summary>
                    {death.lead.map((line, i) => (
                      <p key={i}>{line}</p>
                    ))}
                  </details>
                )}
              </article>
            )}
            {item === 'effects' && otherEffects.length > 0 && (
              <article className="logs-advice">
                <span className="logs-category">Raid coordination</span>
                <h3>
                  {otherEffects[0].name}
                  {otherEffects.length > 1 ? ' and other raid effects' : ''}
                </h3>
                <p>
                  {'type' in otherEffects[0] && otherEffects[0].type === 'buff'
                    ? `${names.player} had less coverage from ${otherEffects[0].name} than ${ref}.`
                    : `${otherEffects[0].name} differed from the comparison. The group’s setup may explain the difference.`}
                </p>
                <p className="logs-next">Check who provided the effect and whether everyone who needed it could reach it.</p>
                <details className="logs-review">
                  <summary>review raid effects</summary>
                  {otherEffects.map((d) => {
                    const buff = 'type' in d && d.type === 'buff';
                    const format = buff ? pct : rate;
                    return (
                      <p key={d.name + ('type' in d ? d.type : 'output')}>
                        <strong>{d.name}</strong> · {buff ? 'uptime' : 'type' in d ? 'casts per minute' : c.metric + ' per second'}
                        <br />
                        {names.player} {format(d.player)} · {ref} {format(d.median)}
                      </p>
                    );
                  })}
                  {!showWind && wind && <p>No usable Windfury timeline. Damage alone doesn’t establish totem uptime or range.</p>}
                </details>
              </article>
            )}
          </div>
        )}
        {view === 'timeline' && (
          <div className="review-detail">
            <h2 className="panel-title">Fight timeline</h2>
            {current && (
              <div className="segmented" role="radiogroup" onKeyDown={moveChoice} aria-label="Timeline view">
                {(['windows', 'casts'] as const).map((choice) => (
                  <button
                    key={choice}
                    type="button"
                    role="radio"
                    tabIndex={(item === 'casts') === (choice === 'casts') ? 0 : -1}
                    aria-checked={(item === 'casts') === (choice === 'casts')}
                    onClick={() => open('timeline', choice === 'casts' ? 'casts' : '')}
                  >
                    {choice}
                  </button>
                ))}
              </div>
            )}
            {current && item === 'casts' ? (
              <Presses
                source={source}
                own={own}
                title={answer.fight.name}
                pick={pick}
                names={names}
                evidence={answer.evidence}
                groupSize={group.length}
                onAbility={(name) => open('abilities', name)}
                onBundle={setPressText}
              />
            ) : current ? (
              <FightTimeline key={timeline?.key ?? 0} initial={timeline ?? { skill: '', buff: '', index: 0 }} evidence={answer.evidence} />
            ) : (
              <p>Timeline unavailable for this kill.</p>
            )}
            {item !== 'casts' && pause && (
              <article className="logs-advice">
                <h3>{pause.title}</h3>
                <p>{pause.observation}</p>
                <p className="logs-next">{pause.action}</p>
              </article>
            )}
          </div>
        )}
        {view === 'compare' && (
          <div className="review-columns logs-verdict">
            <article className="logs-advice">
              <span className="logs-category">Fight context</span>
              <h3>
                {c.playerSeconds > c.groupSecondsMax
                  ? 'A longer fight'
                  : c.playerSeconds < c.groupSecondsMin
                    ? 'A shorter fight'
                    : 'How the fights compare'}
              </h3>
              <p>
                This kill lasted {clock(Math.round(c.playerSeconds) * 1000)}.{' '}
                {picked
                  ? `${picked}’s kill lasted ${clock(Math.round(c.groupSecondsMin) * 1000)}.`
                  : c.groupSecondsMax === c.groupSecondsMin
                    ? `The ranked kills lasted ${clock(Math.round(c.groupSecondsMin) * 1000)}.`
                    : `The ranked kills lasted ${clock(Math.round(c.groupSecondsMin) * 1000)} to ${clock(Math.round(c.groupSecondsMax) * 1000)}.`}
              </p>
              {c.restricted ? (
                <p className="logs-next">
                  {c.metric === 'healing'
                    ? 'Check healing assignments and incoming damage before using healing output as a target.'
                    : 'Compare time spent actively tanking before judging damage output.'}
                </p>
              ) : (
                <p className="logs-next">
                  {c.playerSeconds > c.groupSecondsMax
                    ? 'Short bursts of damage can account for more of a fast kill. Compare cooldown timing before treating the gap as lost damage.'
                    : 'Compare when each player used cooldowns and how many uses fit into each kill.'}
                </p>
              )}
              {!picked && closest && (
                <button
                  type="button"
                  className="text-button logs-jump"
                  onClick={() => go(own + '?pick=' + closest.index + '#compare', answer.fight.name)}
                >
                  compare the closest kill by duration · {closest.name} ({clock(Math.round(closest.seconds) * 1000)})
                </button>
              )}
              <details className="logs-review">
                <summary>compare {c.metric} per second</summary>
                <p className="logs-headline">{words.headline}</p>
                <p className="visually-hidden">
                  {COPY.pairText(
                    c.metric === 'healing' ? 'Healing' : 'Damage',
                    `${whole(c.perSecond)} a second`,
                    `${whole(c.medianPerSecond)}`,
                    picked,
                  )}
                </p>
                <Bars you={c.perSecond} them={c.medianPerSecond} scale={totalScale} format={whole} />
                <p className="logs-legend">
                  <span className="logs-swatch you" aria-hidden="true" />
                  {names.player}
                  <span className="logs-swatch them" aria-hidden="true" />
                  {picked ?? COPY.medianOf(c.groupSize)}
                </p>
              </details>
            </article>
            <section>
              <h2 className="panel-title">Ranked kills</h2>
              {pick !== null && (
                <p>
                  <button type="button" className="text-button" onClick={() => go(own + '#compare', answer.fight.name)}>
                    {COPY.allOfThem(group.length)}
                  </button>
                </p>
              )}
              <ul className="logs-list">
                {group.map((m) => (
                  <li key={m.index} className="logs-ranked">
                    <a href={`${WCL_REPORTS}${m.report}#fight=${m.fight}`} target="_blank" rel="noopener noreferrer" className="logs-name">
                      {m.name}
                    </a>
                    <span className="logs-meta">{COPY.seconds(m.seconds)}</span>
                    <button
                      type="button"
                      className="toggle quiet"
                      aria-pressed={pick === m.index}
                      onClick={() => go((pick === m.index ? own : `${own}?pick=${m.index}`) + '#compare', answer.fight.name)}
                    >
                      {COPY.compareAlone}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        )}
      </section>
      <div className="logs-copy">
        <button
          type="button"
          className="button"
          onClick={() =>
            void copyText([words.bundle, ...[pause, death].flatMap((m) => (m ? [m.title, m.observation, m.action] : [])), ...(pressText && pressText.pick === pick ? [pressText.text] : [])].join('\n')).then(
              (ok) => setCopied(ok ? 'copied' : 'failed'),
            )
          }
        >
          {COPY.copyForChat}
        </button>
        <span className="logs-meta" role="status">
          {copied === 'copied' ? COPY.copied : copied === 'failed' ? COPY.copyFailed : ''}
        </span>
        <a href={WCL_REPORTS + report + '#fight=' + answer.fight.id} target="_blank" rel="noopener noreferrer">
          open fight in Warcraft Logs ↗
        </a>
      </div>
    </div>
  );
}

function Disclosure({ label, open: initially = false, children }: { label: string; open?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(initially);
  const id = useId();
  return (
    <section className="logs-part">
      <button type="button" className="text-button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        {label}
      </button>
      <div id={id} hidden={!open} className="logs-open">
        {open && children}
      </div>
    </section>
  );
}

function Rows({
  rows,
  caption,
  size,
  names,
  format,
}: {
  rows: ComparedRow[];
  caption: string;
  size: number;
  names: { player: string; picked: string | null };
  format: (n: number) => string;
}) {
  if (!rows.length) return null;
  const picked = names.picked !== null;
  return (
    <table className="logs-table">
      <caption>{caption}</caption>
      <colgroup>
        <col className={picked ? 'wide' : 'name'} />
        <col />
        <col />
        {!picked && <col className="had" />}
      </colgroup>
      <thead>
        <tr>
          <td />
          <th scope="col">{names.player}</th>
          <th scope="col">{picked ? names.picked : COPY.groupMedian}</th>
          {!picked && <th scope="col">{COPY.hadIt}</th>}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.name}>
            <th scope="row">{r.name}</th>
            <td>{format(r.player)}</td>
            <td>{format(r.median)}</td>
            {!picked && <td>{COPY.hadOf(r.had, size)}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
