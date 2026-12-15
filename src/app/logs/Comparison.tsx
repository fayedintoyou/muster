import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { copyText } from '../copy';
import type { ComparedRow } from '../../core/logs/types';
import { COPY } from './copy';
import { Cue, Heading, Link, day, go } from './shared';
import type { ComparisonReady, Other } from './types';
import { useAnswer } from './useAnswer';

const FIRST = 5;
/** Hiding one or two findings would only add a button: show all of them then. */
const SLACK = 2;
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
      {ready ? <Ready answer={ready} own={own} pick={pick} /> : <div className="logs-slot"><Cue answer={answer as Other | null} /></div>}
    </>
  );
}

function Ready({ answer, own, pick }: { answer: ComparisonReady; own: string; pick: number | null }) {
  const { words, comparison: c, group } = answer;
  const [all, setAll] = useState(false);
  const [copied, setCopied] = useState<'copied' | 'failed' | ''>('');
  const fresh = useRef<HTMLLIElement>(null);
  const folded = words.findings.length > FIRST + SLACK && !all;
  const shown = folded ? words.findings.slice(0, FIRST) : words.findings;
  const { names } = answer;
  // Opening the rest puts the keyboard on the first finding that wasn't there.
  useEffect(() => {
    if (all) fresh.current?.focus({ preventScroll: true });
  }, [all]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(''), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <div className="logs-body">
      <p className="logs-who">{`${answer.player.name}, ${answer.player.spec} ${answer.player.class}`}</p>
      {words.lengths && <p>{words.lengths}</p>}
      {words.restriction && <p className="logs-meta">{words.restriction}</p>}

      <section className="logs-part">
        {shown.length ? (
          <ul className="logs-findings">
            {shown.map((sentence, i) => (
              <li key={i} ref={all && i === FIRST ? fresh : undefined} tabIndex={all && i === FIRST ? -1 : undefined}>
                {sentence}
              </li>
            ))}
          </ul>
        ) : (
          <p>{COPY.noFindings(names.picked)}</p>
        )}
        {folded && (
          <button type="button" className="text-button" onClick={() => setAll(true)}>
            {COPY.showAll(words.findings.length)}
          </button>
        )}
      </section>

      {words.notYoursAlone.length > 0 && (
        <section className="logs-part">
          <h2 className="panel-title">{COPY.notYoursAlone}</h2>
          <ul className="logs-findings">
            {words.notYoursAlone.map((sentence, i) => (
              <li key={i}>{sentence}</li>
            ))}
          </ul>
        </section>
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

      <Disclosure label={COPY.factSheet}>
        <Rows rows={c.rows.filter((r) => r.type === 'cast')} caption={COPY.castsTable} size={c.groupSize} names={names} format={rate} />
        <Rows rows={c.rows.filter((r) => r.type === 'buff')} caption={COPY.buffsTable} size={c.groupSize} names={names} format={pct} />
        {!c.picked && <p className="logs-meta">{COPY.zeroMedianNote}</p>}
      </Disclosure>

      <section className="logs-part">
        <div className="logs-group-head">
          <h2 className="panel-title">{COPY.group}</h2>
          {pick !== null && (
            <button type="button" className="text-button" onClick={() => go(own, answer.fight.name)}>
              {COPY.allOfThem(group.length)}
            </button>
          )}
        </div>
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
      </section>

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

function Disclosure({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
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
