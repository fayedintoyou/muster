import { useEffect, useState } from 'react';
import { COPY } from './copy';
import type { Other } from './types';

// Reads one address of the API. A waiting answer is asked for again after two seconds, except when it carries a
// reset time: then not again until then. Ready answers are kept by address, so going back shows the page at once
// and the read that follows only refreshes it.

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
    const ask = async () => {
      let next: A | Other;
      let again = 0;
      try {
        const response = await fetch(url, { signal: control.signal });
        const body = (await response.json().catch(() => undefined)) as (Record<string, unknown> & { status?: string }) | undefined;
        if (body?.status === 'waiting') {
          next = body as unknown as Other;
          const resetAt = typeof body.resetAt === 'number' ? body.resetAt : 0;
          again = body.why === 'budget' && resetAt > Date.now() ? resetAt - Date.now() + 1000 : POLL_MS;
        } else if (body?.status === 'ready') {
          next = body as unknown as A;
          kept.set(url, next);
        } else {
          const message = body?.message ?? body?.error;
          next = { status: body?.status === 'not-set-up' ? 'not-set-up' : 'refused', message: typeof message === 'string' ? message : COPY.unreadable } as Other;
          if (body?.status === 'unreadable') next = { status: 'unreadable', message: next.message };
        }
      } catch {
        if (control.signal.aborted) return;
        next = { status: 'offline', message: COPY.offline };
        again = RETRY_OFFLINE_MS;
      }
      setRead({ answer: next, url });
      if (again) timer = setTimeout(ask, again);
    };
    void ask();
    return () => {
      control.abort();
      clearTimeout(timer);
    };
  }, [url]);
  // An address already read shows its kept answer at once; the read that follows only refreshes it.
  const hit = kept.get(url) as A | undefined;
  return read.url === url || !hit ? read : { answer: hit, url };
}
