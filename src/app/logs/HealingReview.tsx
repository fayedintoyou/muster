import { windowText, type HealingReview as Review, type HealingWindow } from '../../core/logs/healing';

export function HealingReview({ review, jump }: { review: Review; jump: (at: number) => void }) {
  const [first, ...rest] = review.windows;
  const moment = (w: HealingWindow) => {
    const [title, ...lines] = windowText(w);
    return <article key={w.at} className="logs-advice">
      <h3>{title}</h3>
      {lines.map((text, i) => <p key={i} className={text === w.response || text.startsWith('Check your assignment') ? 'logs-next' : undefined}>{text}</p>)}
      <button type="button" className="text-button logs-jump" onClick={() => jump(w.low?.at ?? w.at)}>review on timeline →</button>
    </article>;
  };
  return <>
    {review.ranks.length > 0 && <article className="logs-advice">
      <h3>Check your spell ranks</h3>
      {review.ranks.map(({ spell, text }) => <p key={spell}>{text}</p>)}
      <p className="logs-next">If you meant to use the highest rank, check your spellbook, action bars and healing macros. Keep a lower rank bound separately if you use it for smaller heals.</p>
    </article>}
    <h2 className="panel-title">Healing under pressure</h2>
    {review.unavailable ? <p>{review.unavailable}</p> : !first ? <p>No damage windows to review.</p> : <>
      <p className="logs-meta">Each window names the largest source of damage. Healing includes direct and periodic heals, excluding absorbs. {review.healthSamples ? 'Low health is flagged only when no effective healing followed within 3 seconds.' : 'No target health readings. Damage alone can’t show a missed heal.'}</p>
      {moment(first)}
      {rest.length > 0 && <details className="logs-review">
        <summary>more damage windows</summary>
        {rest.map(moment)}
      </details>}
    </>}
  </>;
}
