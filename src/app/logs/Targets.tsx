import { useState } from 'react';
import type { TargetAnswer } from '../../core/logs/targets';
import { clock } from '../../core/logs/windfury';
import { whole } from '../../core/logs/words';
import { useAnswer } from './useAnswer';
import { Cue } from './shared';

interface Props {
  boss: string;
  url: string;
  player: string;
  jump?: (time: number) => void;
}
const pct = (n: number, d: number) => (d ? Number(((100 * n) / d).toFixed(1)) + '%' : '—');
function Breakdown({ url, player, jump, boss }: Props) {
  const { answer } = useAnswer<TargetAnswer>(url);
  const [index, select] = useState(0);
  if (!answer || answer.status !== 'ready') return <Cue answer={answer} />;
  const { sections, guide } = answer;
  if (!sections?.length) return <p>Target details are unavailable for this kill.</p>;
  const current = sections[index] ?? sections[0];
  const total = current.rows.reduce((sum, r) => sum + r.player, 0);
  const raid = current.rows.reduce((sum, r) => sum + r.raid, 0);
  const primary = current.rows.find((r) => r.name === boss);
  return (
    <>
      {!guide && ['Onyxia', 'Elder Tangleclaw'].includes(boss) && (
        <p className="logs-meta">No reliable phase markers for this kill. Showing the whole fight.</p>
      )}
      {guide && (
        <>
          <p className="logs-meta">
            {guide === 'onyxia'
              ? 'Estimated from Onyxia’s health near 65% and 40%, checked against Fireball and Bellowing Roar.'
              : 'Split at the recorded Totemic Resurgence cast.'}{' '}
            <a
              target="_blank"
              rel="noopener noreferrer"
              href={
                'https://www.method.gg/wow-forever/raids/' +
                (guide === 'onyxia' ? 'onyxias-lair/onyxia' : 'the-barrow-deeps/elder-tangleclaw')
              }
            >
              Method guide ↗
            </a>
          </p>
          <div className="logs-phases" role="group" aria-label="Fight segment">
            {sections.map((part, i) => (
              <button type="button" className="toggle quiet" key={part.name} aria-pressed={part === current} onClick={() => select(i)}>
                {part.name} · {clock(part.start)}–{clock(part.end)}
              </button>
            ))}
          </div>
        </>
      )}
      <p aria-live="polite">
        {player} dealt {whole(total)} damage {current === sections[0] ? 'on this kill' : 'during this segment'}.
      </p>
      {raid > 0 && (
        <>
          {primary && total > 0 && current.rows.length > 1 && (
            <p className="logs-next">
              {player} dealt {pct(total - primary.player, total)} of their damage to targets other than {boss}. For the raid it was{' '}
              {pct(raid - primary.raid, raid)}.
            </p>
          )}
          <p className="logs-meta">
            Each percentage shows the share of damage dealt to that target. Assignments and area damage can change the split.
          </p>
          <ul className="logs-states">
            {current.rows.map((r) => (
              <li key={r.name}>
                <span>{r.name}</span>
                <span>{whole(r.player)}</span>
                <span className="logs-meta">
                  {player} {pct(r.player, total)} · raid {pct(r.raid, raid)}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {jump && current !== sections[0] && (
        <button type="button" className="text-button logs-jump" onClick={() => jump(current.start)}>
          see {clock(current.start)} on the timeline ↓
        </button>
      )}
    </>
  );
}
export function Targets(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <article className="logs-advice logs-targets">
      <span className="logs-category">This kill</span>
      <h3>{['Onyxia', 'Elder Tangleclaw'].includes(props.boss) ? 'Phases and target damage' : 'Damage by target'}</h3>
      <button type="button" className="text-button logs-jump" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'hide damage breakdown' : 'compare targets with the raid'}
      </button>
      {open && <Breakdown {...props} />}
    </article>
  );
}
