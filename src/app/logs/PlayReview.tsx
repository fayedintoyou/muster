import type { PlayCheck } from '../../core/logs/coaching';

export function PlayReview({ checks, player, peer, size, spec, jump, selected }: {
  checks: PlayCheck[]; player: string; peer: string | null; size: number; spec: string;
  selected?: string;
  jump?: (name: string, time: number) => void;
}) {
  if (!checks.length) return null;
  const initial = checks.find(c => c.name === selected) ?? checks[0];
  return (
    <section className="play-review" aria-label="Class review">
      <h2 className="panel-title">{spec} · what to review</h2>
      <p className="logs-meta">{peer ? 'Compared with ' + peer : 'Compared with the median across ' + size + ' ranked kills'} · same boss and spec</p>
      {checks.map(check => {
        const { name, player: mine, reference, moment } = check;
        const scale = check.unit.startsWith('%') ? 100 : Math.max(mine, reference, 1);
        const bar = (value: number, label: string) => (
          <div className="play-line">
            <span>{label}</span>
            <span className="play-track"><i style={{ width: (value / scale * 100) + '%' }} /></span>
            <strong>{Number(value.toFixed(1))}</strong>
          </div>
        );
        return (
          <details key={name} open={check === initial}>
            <summary><strong>{name}</strong><span>{check.label}</span></summary>
            <div className="play-reading">
              <div>
                <p className="logs-meta">{check.unit}{!peer && check.sample !== size ? ' · ' + check.sample + ' of ' + size + ' recorded' : ''}</p>
                {bar(mine, player)}
                {bar(reference, peer ?? 'Median')}
              </div>
              <div>
                <p>{check.observation}</p>
                {moment && <p className="play-moment">{moment.text}</p>}
                <p className="logs-next">{check.action}</p>
                {moment && jump && <button className="text-button" onClick={() => jump(name, moment.at)}>review this moment →</button>}
              </div>
            </div>
          </details>
        );
      })}
    </section>
  );
}
