import { useEffect, useState } from 'react';
import type { Evidence } from '../../core/logs/evidence';
import { gapText, type Lane, type PressesView } from '../../core/logs/presses';
import { clock } from '../../core/logs/windfury';
import { Cue, go } from './shared';
import type { Other } from './types';
import { useAnswer } from './useAnswer';
import './presses.css';

// The Timeline tab's casts view. Its words are here, not in copy.ts: this file is the view's own.
const WORDS = {
  finished: 'Each cast is shown where it finished, so a spell with a cast time lands later than it began, and nothing cast before the pull is here.',
  noFindings: 'Nothing is marked for healers and tanks: what they cast follows what the fight asked of them. The tables are the same.',
  nothingToCompare: 'Not enough of the ranked kills did this the same way to compare.',
  chart: 'casts over the fight',
  textTable: 'read the cast times as a table',
  upFor: 'up',
  previous: 'previous',
  next: 'next',
  left: (unread: number, of: number) => `${unread} of ${of} ranked kills are left out: their casts couldn’t be read.`,
  others: (n: number) => `and ${n} other ${n === 1 ? 'ability' : 'abilities'}, cast too rarely for a lane`,
  alone: (name: string) => `compare the tables with ${name} alone`,
  together: 'compare the tables with all of them',
  endsAt: (name: string, at: string) => `${name}’s kill ended at ${at}.`,
  deaths: (player: string) => `A dashed line is a death: the raid’s first, and ${player}’s own.`,
};

/** Seconds on the chart: wide enough that a phone scrolls the chart's own box sideways, never the page. */
export const PX_PER_SECOND = 6;
const LANE = 44;
const AXIS_ROOM = 26;
const TICK = 12;

type Ready = { status: 'ready' } & PressesView;

interface Props {
  /** The comparison's address in the API, without its query. */
  source: string;
  /** The comparison's own page address, for narrowing the tables to one member. */
  own: string;
  title: string;
  pick: number | null;
  names: { player: string; picked: string | null };
  evidence: Evidence;
  /** How many were in the group, for "left out". */
  groupSize: number;
  onAbility: (name: string) => void;
  /** The tables as text, once fetched, for "copy for chat". */
  onBundle: (text: string) => void;
}

export function Presses({ source, own, title, pick, names, evidence, groupSize, onAbility, onBundle }: Props) {
  const { answer } = useAnswer<Ready>(`${source}?presses=1${pick === null ? '' : `&pick=${pick}`}`);
  const ready = answer?.status === 'ready' ? answer : null;
  const [shown, setShown] = useState<number | null>(pick);
  useEffect(() => setShown(pick), [pick]);
  useEffect(() => {
    if (ready) onBundle(ready.words.bundle);
  }, [ready, onBundle]);
  if (!ready)
    return (
      <div className="logs-slot">
        <Cue answer={answer as Other | null} />
      </div>
    );
  const members = ready.members;
  const at = Math.max(0, members.findIndex((m) => m.index === (shown ?? members[0]?.index)));
  const member = members[at];
  const step = (by: number) => members.length && setShown(members[(at + by + members.length) % members.length]!.index);
  const reference = names.picked ?? 'ranked kills';
  const deaths = evidence.markers.filter((m) => m.selfDeath !== undefined);
  return (
    <div className="logs-casts">
      <p className="logs-meta">{WORDS.finished}</p>
      {member && (
        <>
          <div className="logs-stepper">
            <button type="button" className="text-button" onClick={() => step(-1)}>
              {WORDS.previous}
            </button>
            <span className="logs-stepper-name" aria-live="polite">
              <strong>{member.name}</strong>
              <span className="logs-meta">
                {clock(Math.round(member.seconds) * 1000)} · {at + 1} of {members.length}
              </span>
            </span>
            <button type="button" className="text-button" onClick={() => step(1)}>
              {WORDS.next}
            </button>
            <button
              type="button"
              className="text-button"
              onClick={() => go(`${own}${pick === member.index ? '' : `?pick=${member.index}`}#timeline/casts`, title)}
            >
              {pick === member.index ? WORDS.together : WORDS.alone(member.name)}
            </button>
          </div>
          {ready.unread > 0 && <p className="logs-meta">{WORDS.left(ready.unread, groupSize)}</p>}
          <Lanes
            you={ready.player.lanes}
            them={member.lanes}
            youSeconds={ready.fightSeconds}
            themSeconds={member.seconds}
            themName={member.name}
            player={names.player}
            deaths={deaths}
            others={ready.others}
          />
        </>
      )}
      {!ready.findings && <p className="logs-meta">{WORDS.noFindings}</p>}

      <h3>Opener</h3>
      {ready.words.opener.map((line) => (
        <p key={line} className="logs-found">
          {line}
        </p>
      ))}
      {ready.opener.length ? (
        <table className="logs-ptable">
          <thead>
            <tr>
              <th scope="col">cast</th>
              <th scope="col">{reference}</th>
              <th scope="col">{names.player}</th>
            </tr>
          </thead>
          <tbody>
            {ready.opener.map((s, i) => (
              <tr key={i}>
                <th scope="row">{i + 1}</th>
                <td>
                  {s.usual ?? 'mixed'}
                  <small>
                    {s.usual === null ? `${s.top} · ` : ''}
                    {s.agreed} of {s.of}
                  </small>
                </td>
                <td className={s.marked ? 'differs' : undefined}>{s.player ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="logs-meta">{WORDS.nothingToCompare}</p>
      )}

      <h3>Cooldown timing</h3>
      {ready.words.cooldowns.map((line) => (
        <p key={line} className="logs-found">
          {line}
        </p>
      ))}
      {ready.cooldowns.length ? (
        <table className="logs-ptable">
          <thead>
            <tr>
              <th scope="col" />
              <th scope="col">{names.player}</th>
              <th scope="col">{reference}</th>
              <th scope="col">cast it</th>
            </tr>
          </thead>
          <tbody>
            {ready.cooldowns.map((c) => (
              <tr key={c.name}>
                <th scope="row">
                  <AbilityLink name={c.name} onAbility={onAbility} />
                </th>
                <td className={c.finding ? 'differs' : undefined}>
                  {c.playerFirst === null ? '—' : clock(c.playerFirst)}
                  <small>{casts(c.playerCount)}</small>
                </td>
                <td>
                  {clock(c.medianFirst)}
                  <small>{casts(c.medianCount)}</small>
                </td>
                <td>
                  {c.had} of {ready.members.length}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="logs-meta">{WORDS.nothingToCompare}</p>
      )}

      <h3>Cadence</h3>
      {ready.words.cadence.map((line) => (
        <p key={line} className="logs-found">
          {line}
        </p>
      ))}
      {ready.cadence.length ? (
        <table className="logs-ptable">
          <thead>
            <tr>
              <th scope="col" />
              <th scope="col">{names.player}</th>
              <th scope="col">{reference}</th>
              <th scope="col">cast it</th>
            </tr>
          </thead>
          <tbody>
            {ready.cadence.map((c) => (
              <tr key={c.name}>
                <th scope="row">
                  <AbilityLink name={c.name} onAbility={onAbility} />
                </th>
                <td className={c.finding ? 'differs' : undefined}>
                  {gapText(c.playerGap!)}
                  <small>{casts(c.playerCount)}</small>
                </td>
                <td>{gapText(c.medianGap)}</td>
                <td>
                  {c.had} of {ready.members.length}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="logs-meta">{WORDS.nothingToCompare}</p>
      )}
      <p className="logs-meta">{ready.words.caveat}</p>
    </div>
  );
}

const casts = (n: number) => `${n} ${n === 1 ? 'cast' : 'casts'}`;

function AbilityLink({ name, onAbility }: { name: string; onAbility: (name: string) => void }) {
  return (
    <button type="button" className="text-button" onClick={() => onAbility(name)}>
      {name}
    </button>
  );
}

/** The lanes: a row an ability, the player's casts on top in the lamp and the member's beneath in the moon, on one
 *  time scale. The names are outside the scrolling box. */
function Lanes({
  you,
  them,
  youSeconds,
  themSeconds,
  themName,
  player,
  deaths,
  others,
}: {
  you: Lane[];
  them: Lane[];
  youSeconds: number;
  themSeconds: number;
  themName: string;
  player: string;
  deaths: Evidence['markers'];
  others: number;
}) {
  const seconds = Math.max(youSeconds, themSeconds);
  const x = (ms: number) => Math.round((ms / 1000) * PX_PER_SECOND * 10) / 10;
  const width = Math.ceil(seconds * PX_PER_SECOND) + 24;
  const height = you.length * LANE + AXIS_ROOM;
  const marks = Array.from({ length: Math.floor(seconds / 30) + 1 }, (_, i) => i * 30_000);
  const ticks = (times: readonly number[], top: number) => times.map((t) => `M${x(t)} ${top}v${TICK}`).join('');
  const band = (lane: Lane, top: number, who: 'you' | 'them') =>
    lane.spans?.map(([a, b], i) => <rect key={who + i} className={`logs-span ${who}`} x={x(a)} y={top} width={Math.max(1, x(b) - x(a))} height="3" />);
  const label = `${WORDS.chart}, ${player} and ${themName}`;
  return (
    <>
      <div className="logs-lanes" style={{ ['--lane' as string]: LANE + 'px' }}>
        <ul className="logs-lane-names">
          {you.map((l) => (
            <li key={l.name}>{l.name}</li>
          ))}
        </ul>
        <div className="logs-lane-scroll" tabIndex={0} role="region" aria-label={label}>
          <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label}>
            {you.map((l, i) => {
              const top = i * LANE;
              const other = them[i]!;
              return (
                <g key={l.name}>
                  {i > 0 && <line className="logs-lane-rule" x1="0" x2={width} y1={top} y2={top} />}
                  {band(l, top + 17, 'you')}
                  <path className="logs-tick you" d={ticks(l.presses, top + 4)} />
                  {band(other, top + 36, 'them')}
                  <path className="logs-tick them" d={ticks(other.presses, top + 22)} />
                </g>
              );
            })}
            {deaths.map((m, i) => (
              <line key={i} className={`logs-death ${m.selfDeath ? 'you' : 'raid'}`} x1={x(m.time)} x2={x(m.time)} y1="0" y2={you.length * LANE} />
            ))}
            {themSeconds < youSeconds && (
              <line className="logs-death end" x1={x(themSeconds * 1000)} x2={x(themSeconds * 1000)} y1="0" y2={you.length * LANE} />
            )}
            {marks.map((t) => (
              <g key={t}>
                <line className="logs-axis-tick" x1={x(t)} x2={x(t)} y1={you.length * LANE} y2={you.length * LANE + 5} />
                <text className="logs-axis" x={x(t) + 3} y={you.length * LANE + 18}>
                  {clock(t)}
                </text>
              </g>
            ))}
          </svg>
        </div>
      </div>
      <p className="logs-legend">
        <span className="logs-swatch you" aria-hidden="true" />
        {player}
        <span className="logs-swatch them" aria-hidden="true" />
        {themName}
      </p>
      {themSeconds < youSeconds && <p className="logs-meta">{WORDS.endsAt(themName, clock(Math.round(themSeconds) * 1000))}</p>}
      {deaths.length > 0 && <p className="logs-meta">{WORDS.deaths(player)}</p>}
      {others > 0 && <p className="logs-meta">{WORDS.others(others)}</p>}
      <details className="logs-review">
        <summary>{WORDS.textTable}</summary>
        <table className="logs-ptable times">
          <thead>
            <tr>
              <th scope="col" />
              <th scope="col">{player}</th>
              <th scope="col">{themName}</th>
            </tr>
          </thead>
          <tbody>
            {you.map((l, i) => (
              <tr key={l.name}>
                <th scope="row">{l.name}</th>
                <td>{laneText(l)}</td>
                <td>{laneText(them[i]!)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </>
  );
}

function laneText(l: Lane): string {
  return [l.presses.map(clock).join(', '), l.spans?.length ? `${WORDS.upFor} ${l.spans.map(([a, b]) => `${clock(a)}–${clock(b)}`).join(', ')}` : '']
    .filter(Boolean)
    .join(' · ') || '—';
}
