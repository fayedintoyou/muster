import { FightTimeline } from './FightTimeline';
import { EVIDENCE_VERSION, describeLull, describeSample, type Detail, type Evidence } from '../../core/logs/evidence';
import { clock, type Windfury } from '../../core/logs/windfury';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { copyText } from '../copy';
import { whole } from '../../core/logs/words';
import type { ComparedRow, Comparison as Result } from '../../core/logs/types';
import { COPY } from './copy';
import { Cue, Heading, Link, day, go } from './shared';
import type { ComparisonReady, Other } from './types';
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
      <Heading text={ready?.fight.name} />
      {ready ? (
        <Ready key={own} report={report} answer={ready} own={own} pick={pick} />
      ) : (
        <div className="logs-slot">
          <Cue answer={answer as Other | null} />
        </div>
      )}
    </>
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

function Ability({ name, c, names, detail }: { detail?: Detail; name: string; c: Result; names: ComparisonReady['names'] }) {
  const output = c.damage.find((d) => d.name === name);
  const findings = c.findings.filter((f) => f.name === name);
  const metric = c.metric === 'healing' ? 'healing/sec' : 'damage/sec';
  const stats = [
    ...(output ? [{ ...output, unit: metric, format: rate }] : []),
    ...c.rows
      .filter((r) => r.name === name && !(c.restricted && r.type === 'cast'))
      .map((r) => (r.type === 'buff' ? { ...r, unit: 'buff uptime', format: pct } : { ...r, unit: 'casts/min', format: rate })),
  ];
  const primary = findings[0];
  const focus = stats.find((r) => r.unit === (primary?.type === 'buff' ? 'buff uptime' : primary ? 'casts/min' : metric)) ?? stats[0];
  const frequency = detail?.measures.find((m) => m.label.endsWith('/min'));
  const size = detail?.measures.find((m) => m.label.includes(' per '));
  const breakdown =
    frequency && size && output && output.gap > 0 && frequency.reference > 0 && size.reference > 0
      ? [frequency, size]
          .map((m) => {
            const delta = Math.round(100 * (m.player / m.reference - 1));
            return `${m.label} ${delta === 0 ? 'about even' : Math.abs(delta) + '% ' + (delta < 0 ? 'lower' : 'higher')}`;
          })
          .join(' · ')
      : '';
  const prompt =
    (primary?.type === 'cast-more' ? '' : breakdown || detail?.timing) ||
    (primary?.type === 'cast-more'
      ? 'Was this part of your assignment? Extra casts may have helped the raid.'
      : primary?.type === 'buff'
        ? 'Check when the buff was missing and whether you could refresh it.'
        : primary
          ? 'Check the cast timeline for gaps during movement or target changes.'
          : c.restricted
            ? 'Compare assignments and incoming damage before judging the difference.'
            : name === 'Melee'
              ? 'Check for time out of melee range during movement or target switches.'
              : '');
  return (
    <details className="logs-review">
      <summary>
        <strong>{name}</strong>
        <span>
          {focus.format(focus.player)} vs {focus.format(focus.median)} {focus.unit}
        </span>
        {prompt && <span className="logs-meta">{prompt}</span>}
      </summary>
      {!prompt && <p className="logs-meta">Compare time on target and damage per hit in the reports.</p>}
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
      {detail?.timing && prompt !== detail.timing && <p>{detail.timing}</p>}
      {detail?.measures.length && !names.picked ? (
        <p className="logs-meta">Hit statistics use players with recorded values. Each median is calculated separately.</p>
      ) : null}
    </details>
  );
}

function WindReview({ data, evidence }: { data: Windfury; evidence: Evidence }) {
  const [index, setIndex] = useState(0);
  const peer = index ? data.players[index] : undefined;
  const me = data.players[0];
  return (
    <section className="logs-wind">
      <h3>Windfury during this kill</h3>
      <p>{data.observed}</p>
      {evidence.lull && (
        <>
          <p>{describeLull(evidence.lull)[0]}</p>
          <p>
            {evidence.lull.shift != null && evidence.lull.shift >= 5
              ? `The target moved about ${Math.round(evidence.lull.shift)} yards between samples. `
              : ''}
            Check the raid’s position relative to the totem.
          </p>
        </>
      )}
      {!evidence.lull && data.check.split('\n\n').map((note) => <p key={note}>{note}</p>)}
      <p className="logs-meta">{data.limit}</p>
      <details className="logs-review">
        <summary>view Windfury timeline</summary>
        <p>{data.prePull}</p>
        {evidence.opportunities && <p>{evidence.opportunities}</p>}
        {evidence.lull && evidence.lull.outsideMelee >= 40 && <p>{describeLull(evidence.lull)[1]}</p>}
        {evidence.samples.map((s, i) => (
          <p key={i}>{describeSample(s)}</p>
        ))}
        <p>Recorded totem casts · {data.placements.join(', ') || 'none'}</p>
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

function Ready({ answer, report, own, pick }: { report: string; answer: ComparisonReady; own: string; pick: number | null }) {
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

  const consumables = c.findings.filter((f) => f.kind === 'consumable');
  const food = c.damage.filter((d) => d.kind === 'consumable' && d.gap > 0);
  const preparation = consumables.length + food.length > 0;
  const groupEffects = [...c.damage.filter((d) => d.kind === 'group' && d.gap > 0), ...c.notYoursAlone];
  const personal = c.findings.filter((f) => f.kind !== 'consumable');
  const priority = [...new Set([...c.largestGaps, ...personal.filter((f) => f.type !== 'cast-more').map((f) => f.name)])].slice(
    0,
    preparation ? 2 : 3,
  );
  const remaining = [
    ...new Set([
      ...personal.map((f) => f.name),
      ...c.damage.filter((d) => d.kind === 'own' && (d.gap > 0 || d.player > 0)).map((d) => d.name),
    ]),
  ].filter((name) => !priority.includes(name));
  const ability = (name: string) => (
    <Ability key={name} name={name} c={c} names={names} detail={answer.details?.find((d) => d.name === name)} />
  );
  const totalScale = Math.max(c.perSecond, c.medianPerSecond);

  return (
    <div className="logs-body logs-layout">
      <p className="logs-who">{`${answer.player.name}, ${answer.player.spec} ${answer.player.class}`}</p>

      <div className="logs-main logs-part">
        <h2 className="panel-title">what to review</h2>
        <p className="logs-meta">
          {names.player} vs {picked ?? COPY.medianOf(c.groupSize)}
        </p>
        {!preparation && !priority.length && <p>No major personal gaps flagged.</p>}
        {preparation && (
          <details className="logs-review" open>
            <summary>
              <strong>Check consumables</strong>
            </summary>
            <ul className="logs-states">
              {food.map((d) => (
                <li key={d.name}>
                  <span>{d.name}</span>
                  <span>
                    {rate(d.player)} vs {rate(d.median)}
                  </span>
                  <span className="logs-meta">consumable · {c.metric}/sec</span>
                </li>
              ))}
              {consumables.map((f) => (
                <li key={f.name}>
                  <span>{f.name}</span>
                  <span className="logs-state">
                    {f.player === 0 ? COPY.missing : f.type === 'buff' ? COPY.up(pct(f.player)) : COPY.aMinute(rate(f.player))}
                  </span>
                  <span className="logs-meta">
                    {picked
                      ? f.type === 'buff'
                        ? COPY.pickedHadUp(picked, pct(f.median))
                        : COPY.pickedCast(picked, rate(f.median))
                      : COPY.hadItOf(f.had, f.of)}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        )}
        {priority.map(ability)}
      </div>
      <aside className="logs-part logs-verdict">
        <h2 className="panel-title">fight context</h2>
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
        {words.lengths && <p className="logs-meta">{words.lengths}</p>}
        {c.playerSeconds > c.groupSecondsMax && (
          <p>This kill took longer than {picked ? 'the selected kill' : 'every comparison kill'}. Cooldowns may cover less of the fight.</p>
        )}
        {c.restricted && <p>{words.restriction}</p>}
        {groupEffects.length > 0 && (
          <>
            <h2 className="panel-title">raid effects</h2>
            <p className="logs-meta">Check group composition and assignments before changing how you play.</p>
            <ul className="logs-states">
              {groupEffects.map((d) => {
                const buff = 'type' in d && d.type === 'buff';
                const format = buff ? pct : rate;
                return (
                  <li key={d.name + ('type' in d ? d.type : 'output')}>
                    <span>{d.name}</span>
                    <span>
                      {format(d.player)} vs {format(d.median)}
                    </span>
                    <span className="logs-meta">{buff ? 'buff uptime' : 'type' in d ? 'casts/min' : c.metric + '/sec'}</span>
                  </li>
                );
              })}
            </ul>
          </>
        )}
        {current && answer.windfury ? (
          <WindReview data={answer.windfury} evidence={answer.evidence} />
        ) : (
          current &&
          groupEffects.some((d) => d.name === 'Windfury Totem') && (
            <p className="logs-meta">No usable Windfury timeline. Damage alone doesn’t establish totem uptime or range.</p>
          )
        )}
        <a href={WCL_REPORTS + report + '#fight=' + answer.fight.id} target="_blank" rel="noopener noreferrer">
          open fight in Warcraft Logs ↗
        </a>
      </aside>
      <div className="logs-more">
        {current ? (
          <Disclosure label="fight timeline">
            <FightTimeline evidence={answer.evidence} />
          </Disclosure>
        ) : (
          <p className="logs-meta">Fight details are updating. Refresh shortly for the timeline.</p>
        )}
        {remaining.length > 0 && <Disclosure label={`other abilities (${remaining.length})`}>{remaining.map(ability)}</Disclosure>}
        <Disclosure label={COPY.comparedWith(group.length)} open={pick !== null}>
          {pick !== null && (
            <p>
              <button type="button" className="text-button" onClick={() => go(own, answer.fight.name)}>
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
                  onClick={() => go(pick === m.index ? own : `${own}?pick=${m.index}`, answer.fight.name)}
                >
                  {COPY.compareAlone}
                </button>
              </li>
            ))}
          </ul>
        </Disclosure>

        <Disclosure label={COPY.factSheet}>
          <Rows rows={c.rows.filter((r) => r.type === 'cast')} caption={COPY.castsTable} size={c.groupSize} names={names} format={rate} />
          <Rows rows={c.rows.filter((r) => r.type === 'buff')} caption={COPY.buffsTable} size={c.groupSize} names={names} format={pct} />
          {!c.picked && <p className="logs-meta">{COPY.zeroMedianNote}</p>}
        </Disclosure>

        {words.notCompared.length > 0 && (
          <Disclosure label={COPY.notCompared(words.notCompared.length)}>
            <ul className="logs-findings">
              {words.notCompared.map((sentence, i) => (
                <li key={i}>{sentence}</li>
              ))}
            </ul>
          </Disclosure>
        )}

        <div className="logs-copy">
          <button
            type="button"
            className="button"
            onClick={() => void copyText(words.bundle).then((ok) => setCopied(ok ? 'copied' : 'failed'))}
          >
            {COPY.copyForChat}
          </button>
          <span className="logs-meta" role="status">
            {copied === 'copied' ? COPY.copied : copied === 'failed' ? COPY.copyFailed : ''}
          </span>
        </div>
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
