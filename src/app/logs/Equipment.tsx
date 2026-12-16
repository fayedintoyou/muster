import { useState } from 'react';
import { categories, usage, unrecorded, type Category, type GearAnswer } from '../../core/logs/gear';
import { useAnswer } from './useAnswer';
import { Cue } from './shared';

const share = (n: number, size: number) => Number(((100 * n) / size).toFixed(1)) + '%';
function Distribution({ data, category, player }: { data: GearAnswer; category: Category; player: string }) {
  const { rows, size, own } = usage(data, category);
  const [all, setAll] = useState(false);
  if (!size) return category === 'pairs' ? <p>No complete ranked trinket pairs recorded.</p> : null;
  const visible = rows.filter((r, i) => all || i < 4 || r.mine || category === 'main' || category === 'off');
  return (
    <section className="gear-group">
      <h4>{categories[category]}</h4>
      {category === 'pairs' && <p className="logs-meta">{size} kills with both slots recorded. Slot order doesn’t matter.</p>}
      {data.player && !own.length && (
        <p className="logs-meta">
          {player} · {category === 'pairs' ? 'No complete pair recorded' : 'No item recorded'}
        </p>
      )}
      <ul>
        {visible.map(({ name, count, mine }) => (
          <li key={name}>
            <span>
              {name}
              {mine && <strong> · {player}</strong>}
            </span>
            <span>
              {count}/{size} · {share(count, size)}
            </span>
            <i aria-hidden="true" style={{ width: share(count, size) }} />
          </li>
        ))}
      </ul>
      {rows.length > visible.length && (
        <button type="button" className="text-button" onClick={() => setAll(true)}>
          show all {rows.length} choices
        </button>
      )}
    </section>
  );
}
export function Equipment({
  url,
  player,
  spec,
  item,
  choose,
}: {
  url: string;
  player: string;
  spec: string;
  item: string;
  choose: (value: string) => void;
}) {
  const { answer } = useAnswer<GearAnswer>(url);
  if (!answer || answer.status !== 'ready') return <Cue answer={answer} />;
  const { ranked, total } = answer;
  if (!ranked?.length) return <p>No readable ranked gear for this boss and spec.</p>;
  const top = usage(answer, 'main').rows.find((r) => r.name !== unrecorded && r.count);
  const keys = (Object.keys(categories) as Category[]).filter((key) => key === 'pairs' || usage(answer, key).size > 0);
  const category = keys.find((k) => k === item) ?? 'main';
  return (
    <article className="logs-advice logs-gear review-detail">
      <h2 className="panel-title">Ranked gear</h2>
      <p>
        {ranked.length === total
          ? 'Top ' + total + ' ' + spec + ' kills on this boss.'
          : 'Gear was readable for ' + ranked.length + ' of the top ' + total + ' ' + spec + ' kills on this boss.'}
      </p>
      <div className="review-choices">
        {keys.map((k) => (
          <button type="button" key={k} aria-pressed={k === category} className="toggle quiet" onClick={() => choose(k)}>
            {categories[k]}
          </button>
        ))}
      </div>
      {category === 'main' && top && (
        <p className="logs-next">
          {top.name} appeared on {top.count} of {ranked.length} main hands ({share(top.count, ranked.length)}).{' '}
          {answer.player && answer.player.main[0] !== unrecorded ? player + ' had ' + answer.player.main[0] + '.' : ''}
        </p>
      )}
      {!answer.player && <p>Warcraft Logs didn’t report readable gear for {player}.</p>}

      <Distribution key={category} data={answer} category={category} player={player} />
      <p className="logs-meta">
        Each row counts kills with that choice.{' '}
        {['pairs', 'trinkets'].includes(category) && 'These are equipped trinkets. Activation times aren’t shown here. '}{' '}
        {category === 'trinkets' ? 'A kill can include two trinkets. ' : ''}Popularity alone can’t tell you which option performs best.
      </p>
    </article>
  );
}
