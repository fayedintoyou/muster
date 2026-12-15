import type { MouseEvent, ReactNode } from 'react';
import { COPY } from './copy';
import type { Other } from './types';

export function go(path: string): void {
  if (path === location.pathname + location.search) return;
  history.pushState(null, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
  window.scrollTo(0, 0);
}

/** A link that moves inside the page without loading it again. */
export function Link({ to, className, children }: { to: string; className?: string; children: ReactNode }) {
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    go(to);
  };
  return (
    <a href={to} className={className} onClick={onClick}>
      {children}
    </a>
  );
}

/** What stands in for a heading until there is one: it keeps the line's height, so nothing moves when the words arrive. */
export function Heading({ text }: { text?: string | undefined }) {
  return (
    <h1 className="title" aria-hidden={text ? undefined : true} style={text ? undefined : { visibility: 'hidden' }}>
      {text ?? COPY.title}
    </h1>
  );
}

/** Whatever isn't the data: a calm cue while something is read, or one plain sentence. */
export function Cue({ answer }: { answer: Other | null }) {
  if (!answer) return null;
  if (answer.status !== 'waiting') return <p className="logs-sentence">{answer.message}</p>;
  const time = answer.why === 'budget' && answer.resetAt ? new Date(answer.resetAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : '';
  return (
    <p className="logs-wait" role="status">
      <span className="logs-dot" aria-hidden="true" />
      <span>
        {answer.message}
        {time ? ` ${COPY.resetsAt(time)}` : ''}
      </span>
    </p>
  );
}

export const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

