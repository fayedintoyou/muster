import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react';
import { COPY } from './copy';
import type { Other } from './types';

// After a move inside the page the new heading takes focus, once it has words.
let focusDue = false;

/** Moves within the page. `title` is the next view's heading when it is already known, so its line doesn't change height when the answer comes. */
export function go(path: string, title?: string): void {
  if (path === location.pathname + location.search) return;
  history.pushState(title ? { title } : null, '', path);
  focusDue = true;
  window.dispatchEvent(new PopStateEvent('popstate'));
  window.scrollTo(0, 0);
}

/** A link that moves inside the page without loading it again. */
export function Link({ to, title, className, current, children }: { to: string; title?: string | undefined; className?: string; current?: boolean; children: ReactNode }) {
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    go(to, title);
  };
  return (
    <a href={to} className={className} onClick={onClick} aria-current={current ? 'page' : undefined}>
      {children}
    </a>
  );
}

/** What this history entry's view was called when it was last shown, or what the view before it said it would be. */
const carried = (): string | undefined => {
  const state = history.state as { title?: unknown } | null;
  return typeof state?.title === 'string' ? state.title : undefined;
};

/**
 * The page's heading. Until the view knows its words it shows the ones carried in the history entry, else a hidden
 * stand-in that keeps the line's height. Whatever it shows is remembered in the entry, so back and forward have it.
 */
export function Heading({ text, children }: { text?: string | undefined; children?: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  const shown = text ?? carried();
  useEffect(() => {
    if (text && carried() !== text) history.replaceState({ ...(history.state as object | null), title: text }, '');
    if (focusDue && shown) {
      focusDue = false;
      ref.current?.focus({ preventScroll: true });
    }
  });
  return (
    <h1 ref={ref} tabIndex={-1} className="title" aria-hidden={shown ? undefined : true} style={shown ? undefined : { visibility: 'hidden' }}>
      {children ?? shown ?? COPY.title}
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
      <span>{time ? COPY.budget(time) : answer.message}</span>
    </p>
  );
}

const narrow = () => typeof matchMedia === 'function' && matchMedia('(max-width: 560px)').matches;

/** A night's date in the viewer's locale: short on a phone, so a heading stays on one line. */
export const day = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, narrow() ? { weekday: 'short', month: 'short', day: 'numeric' } : { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
