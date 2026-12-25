import { useEffect, useState } from 'react';
import { COPY } from './copy';
import type { Other } from './types';

// Reads one address of the API. A waiting answer is asked for again after two seconds, except when it carries a
// reset time or a retry time: then not again until then. A list that is being read again (`refreshing`) is asked
// for every two seconds too, and replaced in place. Nothing is asked while the tab is hidden; coming back asks at
// once. A 5xx, or an answer that isn't JSON, is treated as being offline. Ready answers are kept by address, so
// going back shows the page at once and the read that follows only refreshes it.

const POLL_MS = 2000;
const RETRY_OFFLINE_MS = 5000;
const kept = new Map<string, unknown>();

export interface Read<A> {
  /** The latest answer, and the address it answers (a picked player changes the address, not the page). */
  answer: A | Other | null;
  url: string | null;
}

export function useAnswer<A extends { status: string }>(url: string): Read<A> {
  const [read, setRead] = useState<Read<A>>(() => ({ answer: (kept.get(url) as A | undefined) ?? null, url: kept.has(url) ? url : null }));
  useEffect(() => {
    const control = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let due = false;
    const later = (ms: number) => {
      timer = setTimeout(() => {
        if (document.visibilityState === 'visible') void ask();
        else due = true;
      }, ms);
    };
    const visible = () => {
      if (due && document.visibilityState === 'visible') {
        due = false;
        void ask();
      }
    };
    const ask = async () => {
      let next: A | Other;
      let again = 0;
      try {
        const response = await fetch(url, { signal: control.signal });
        const body = (await response.json().catch(() => undefined)) as (Record<string, unknown> & { status?: string }) | undefined;
        if (control.signal.aborted) return;
        if (!body || (response.status >= 500 && body.status !== 'not-set-up')) throw new Error('offline');
        if (body.status === 'waiting') {
          next = body as unknown as Other;
          const at = Number(body.why === 'budget' ? body.resetAt : body.why === 'down' ? body.retryAt : 0) || 0;
          again = Math.max(POLL_MS, at - Date.now() + (body.why === 'budget' ? 1000 : 0));
        } else if (body.status === 'ready') {
          next = body as unknown as A;
          kept.set(url, next);
          // What is still being read may be held up (the hour's points, a retry): then there is nothing new until `nextAt`.
          if (body.refreshing === true) again = Math.max(POLL_MS, (Number(body.nextAt) || 0) - Date.now() + 1000);
        } else {
          const message = body.message ?? body.error;
          const status = body.status === 'not-set-up' || body.status === 'unreadable' ? body.status : 'refused';
          next = { status, message: typeof message === 'string' ? message : COPY.unreadable };
        }
      } catch {
        if (control.signal.aborted) return;
        next = { status: 'offline', message: COPY.offline };
        again = RETRY_OFFLINE_MS;
      }
      setRead({ answer: next, url });
      if (again) later(again);
    };
    document.addEventListener('visibilitychange', visible);
    void ask();
    return () => {
      control.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [url]);
  // An address already read shows its kept answer at once; the read that follows only refreshes it.
  const hit = kept.get(url) as A | undefined;
  return read.url === url || !hit ? read : { answer: hit, url };
}
