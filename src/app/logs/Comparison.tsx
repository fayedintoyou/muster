import { useEffect, useId, useState, type ReactNode } from 'react';
import { copyText } from '../copy';
import { CAST_MORE_QUESTION, whole } from '../../core/logs/words';
import type { ComparedRow, DamageRow, Finding } from '../../core/logs/types';
import { COPY } from './copy';
import { Cue, Heading, Link, day, go } from './shared';
import type { ComparisonReady, Other } from './types';
import { useAnswer } from './useAnswer';

const WCL_REPORTS = 'https://forever.warcraftlogs.com/reports/';
/** The most sources shown under "where the damage went", and under "depends on the group". */
const OWN_SOURCES = 6;
const GROUP_SOURCES = 3;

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
      {ready ? <Ready answer={ready} own={own} pick={pick} /> : <div className="logs-slot"><Cue answer={answer as Other | null} /></div>}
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
        <span className="logs-track"><span className="logs-bar you" style={{ width: width(you, scale) }} /></span>
        <span className="logs-num">{format(you)}</span>
      </div>
      <div className="logs-bar-row">
        <span className="logs-track"><span className="logs-bar them" style={{ width: width(them, scale) }} /></span>
        <span className="logs-num">{format(them)}</span>
      </div>
    </div>
  );
}

function Pair({ name, you, them, scale, format, picked, note, question }: { name: string; you: number; them: number; scale: number; format: (n: number) => string; picked: string | null; note?: string; question?: string }) {
  return (
    <li className="logs-pair">
      <div className="logs-pair-name">
        <span>{name}</span>
        {note && <span className="logs-meta">{note}</span>}
        {question && <span className="logs-meta">{question}</span>}
      </div>
      <span className="visually-hidden">{COPY.pairText(name, format(you), format(them), picked)}</span>
      <Bars you={you} them={them} scale={scale} format={format} />
    </li>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="logs-part">
      <h2 className="panel-title">{title}</h2>
      {children}
    </section>
  );
}

function Ready({ answer, own, pick }: { answer: ComparisonReady; own: string; pick: number | null }) {
  const { words, comparison: c, group, names } = answer;
  const picked = names.picked;
  const [copied, setCopied] = useState<'copied' | 'failed' | ''>('');
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(''), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  // The findings by what they are: before the pull, how often things were pressed, buffs kept up.
  const found = c.findings;
  const consumables = found.filter((f) => f.kind === 'consumable');
  const less = found.filter((f) => f.type === 'cast-less' && f.kind !== 'consumable');
  const more = found.filter((f) => f.type === 'cast-more' && f.kind !== 'consumable');
  const kept = found.filter((f) => f.type === 'buff' && f.kind !== 'consumable');
  const mine = c.damage.filter((d) => d.kind === 'own' && d.gap > 0).slice(0, OWN_SOURCES);
  const theirs = c.damage.filter((d) => d.kind === 'group' && d.gap > 0).slice(0, GROUP_SOURCES);
  const sourceScale = Math.max(0, ...[...mine, ...theirs].map((d) => Math.max(d.player, d.median)));
  const castScale = (list: Finding[]) => Math.max(0, ...list.map((f) => Math.max(f.player, f.median)));
  const lead = words.lead || COPY.noFindings(picked);
  const totalScale = Math.max(c.perSecond, c.medianPerSecond);

  const castPairs = (list: Finding[], question?: string) => {
    const scale = castScale(list);
    return (
      <ul className="logs-pairs">
        {list.map((f) => (
          <Pair key={f.name} name={f.name} you={f.player} them={f.median} scale={scale} format={rate} picked={picked} note={picked ? COPY.pickedCast(picked, rate(f.median)) : COPY.castItOf(f.had, f.of)} {...(question ? { question } : {})} />
        ))}
      </ul>
    );
  };
  const source = (d: DamageRow) => <Pair key={d.name} name={d.name} you={d.player} them={d.median} scale={sourceScale} format={rate} picked={picked} />;

  return (
    <div className="logs-body">
      <p className="logs-who">{`${answer.player.name}, ${answer.player.spec} ${answer.player.class}`}</p>

      <section className="logs-part logs-verdict">
        <p className="logs-headline">{words.headline}</p>
        <p className="visually-hidden">{COPY.pairText(c.metric === 'healing' ? 'Healing' : 'Damage', `${whole(c.perSecond)} a second`, `${whole(c.medianPerSecond)}`, picked)}</p>
        <Bars you={c.perSecond} them={c.medianPerSecond} scale={totalScale} format={whole} />
        <p className="logs-legend">
          <span className="logs-swatch you" aria-hidden="true" />
          {names.player}
          <span className="logs-swatch them" aria-hidden="true" />
          {picked ?? COPY.medianOf(c.groupSize)}
        </p>
        <p className="logs-lead">{lead}</p>
        {words.lengths && <p className="logs-meta logs-lengths">{words.lengths}</p>}
      </section>

      {consumables.length > 0 && (
        <Section title={COPY.beforePull}>
          <ul className="logs-states">
            {consumables.map((f) => (
              <li key={f.name}>
                <span>{f.name}</span>
                <span className="logs-state">{f.player === 0 ? COPY.missing : f.type === 'buff' ? COPY.up(pct(f.player)) : COPY.aMinute(rate(f.player))}</span>
                <span className="logs-meta">{picked ? (f.type === 'buff' ? COPY.pickedHadUp(picked, pct(f.median)) : COPY.pickedCast(picked, rate(f.median))) : COPY.hadItOf(f.had, f.of)}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {(mine.length > 0 || theirs.length > 0) && (
        <Section title={c.metric === 'healing' ? COPY.healingWent : COPY.damageWent}>
          {mine.length > 0 && <ul className="logs-pairs">{mine.map(source)}</ul>}
          {theirs.length > 0 && (
            <>
              <h3 className="logs-sub-head">{COPY.dependsOnGroup}</h3>
              <ul className="logs-pairs">{theirs.map(source)}</ul>
            </>
          )}
        </Section>
      )}

      {c.restricted && words.restriction && (
        <section className="logs-part">
          <p className="logs-meta logs-note">{words.restriction}</p>
        </section>
      )}
      {less.length > 0 && <Section title={COPY.pressedLess}>{castPairs(less)}</Section>}
      {more.length > 0 && <Section title={COPY.pressedMore}>{castPairs(more, CAST_MORE_QUESTION)}</Section>}

      {kept.length > 0 && (
        <Section title={COPY.buffsKept}>
          <ul className="logs-pairs">
            {kept.map((f) => (
              <Pair key={f.name} name={f.name} you={f.player} them={f.median} scale={1} format={pct} picked={picked} note={picked ? COPY.pickedHadUp(picked, pct(f.median)) : COPY.hadItOf(f.had, f.of)} />
            ))}
          </ul>
        </Section>
      )}

      {c.notYoursAlone.length > 0 && (
        <Section title={COPY.notYoursAlone}>
          <ul className="logs-pairs">
            {c.notYoursAlone.map((f) =>
              f.type === 'buff' ? (
                <Pair key={`${f.type}/${f.name}`} name={f.name} you={f.player} them={f.median} scale={1} format={pct} picked={picked} note={picked ? COPY.pickedHadUp(picked, pct(f.median)) : COPY.hadItOf(f.had, f.of)} />
              ) : (
                <Pair key={`${f.type}/${f.name}`} name={f.name} you={f.player} them={f.median} scale={castScale(c.notYoursAlone.filter((g) => g.type !== 'buff'))} format={rate} picked={picked} note={picked ? COPY.pickedCast(picked, rate(f.median)) : COPY.castItOf(f.had, f.of)} />
              ),
            )}
          </ul>
        </Section>
      )}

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
              <button type="button" className="toggle quiet" aria-pressed={pick === m.index} onClick={() => go(pick === m.index ? own : `${own}?pick=${m.index}`, answer.fight.name)}>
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
        <button type="button" className="button" onClick={() => void copyText(words.bundle).then((ok) => setCopied(ok ? 'copied' : 'failed'))}>
          {COPY.copyForChat}
        </button>
        <span className="logs-meta" role="status">
          {copied === 'copied' ? COPY.copied : copied === 'failed' ? COPY.copyFailed : ''}
        </span>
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

function Rows({ rows, caption, size, names, format }: { rows: ComparedRow[]; caption: string; size: number; names: { player: string; picked: string | null }; format: (n: number) => string }) {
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
