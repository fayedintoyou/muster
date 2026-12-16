import { after } from './runtime';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { PollState } from '../core/types';
import { ANNOUNCE_NIGHTS, type BotLink, WORDS_MAX } from '../core/bot';
import { announceable, dayLabel } from '../core/discordBoard';
import { dateKey, localTime } from '../core/time';

// The composer at the top of the Discord section: pick raid nights, write a message, choose one role to ping, and post
// it to a channel with a button per night. The Worker queues it (POST /bot/announce) and the alarm sends it. What it
// offers is `announceable`, the same list the Worker checks the request against.

export interface AnnounceInput {
  words: string;
  nights: { owner: string; night: string }[];
  channel: string;
  ping: string;
}

type Offered = ReturnType<typeof announceable>[number];

const keyOf = ({ r, n }: Offered) => `${r.owner}/${n.night}`;

export function Announce({
  link,
  channelIds,
  channelName,
  roles,
  state,
  onPost,
}: {
  link: BotLink;
  /** Every channel the bot posts in, the connected one first. */
  channelIds: string[];
  channelName: (id: string) => string;
  roles: { id: string; name: string }[];
  state: PollState;
  /** Resolves true once the request was accepted; a refusal is the section's error. */
  onPost: (input: AnnounceInput) => Promise<boolean>;
}) {
  const [words, setWords] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [where, setWhere] = useState('');
  const [ping, setPing] = useState('none');
  const [more, setMore] = useState(false);
  const [sending, setSending] = useState(false);
  const [posted, setPosted] = useState(false);
  const [limit, setLimit] = useState(false);
  const timer = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => timer.current?.(), []);

  const offered = useMemo(() => announceable(state, Date.now()), [state]);
  const shown = more ? offered : offered.slice(0, ANNOUNCE_NIGHTS);
  const chosen = offered.filter((o) => picked.includes(keyOf(o)));
  const channel = channelIds.includes(where) ? where : link.channel;
  const role = ping === 'none' ? null : roles.find((r) => r.id === ping);
  // A role that has gone from the server since is no one.
  const sendPing = ping === 'none' || role ? ping : 'none';
  const empty = !words.trim() && chosen.length === 0;
  const teamOnly = chosen.filter(({ r }) => r.seats?.closed);
  const tz = state.poll.tz;
  const dayOf = (o: Offered) => dayLabel(dateKey(localTime(o.n.start, tz)), tz);
  const when = (o: Offered) =>
    new Date(o.n.start).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).replace(',', '');

  const toggle = (o: Offered) => {
    const key = keyOf(o);
    setLimit(false);
    if (picked.includes(key)) return setPicked(picked.filter((k) => k !== key));
    if (chosen.length >= ANNOUNCE_NIGHTS) return setLimit(true);
    setPicked([...picked, key]);
  };

  const post = async () => {
    // aria-disabled, not disabled: the button keeps focus while it waits and afterwards.
    if (empty || sending) return;
    setSending(true);
    const ok = await onPost({ words, nights: chosen.map(({ r, n }) => ({ owner: r.owner, night: n.night })), channel, ping: sendPing });
    setSending(false);
    if (!ok) return;
    setWords('');
    setPicked([]);
    setPing('none');
    setWhere('');
    setPosted(true);
    timer.current?.();
    timer.current = after(2500, () => setPosted(false));
  };

  return (
    <div className="org-post">
      <h4 className="org-sub" id="org-post-heading">
        Post to #{channelName(channel) || 'a channel'}
      </h4>
      {offered.length > 0 && (
        <div className="org-nights" role="group" aria-labelledby="org-post-heading">
          {shown.map((o) => (
            <button key={keyOf(o)} type="button" className="toggle org-night" aria-pressed={picked.includes(keyOf(o))} onClick={() => toggle(o)}>
              {dayOf(o)} · {o.r.name}
            </button>
          ))}
          {!more && offered.length > ANNOUNCE_NIGHTS && (
            <button type="button" className="text-button" onClick={() => setMore(true)}>
              more nights
            </button>
          )}
        </div>
      )}
      {limit && <p className="error">Pick up to {ANNOUNCE_NIGHTS} nights.</p>}
      {teamOnly.map(({ r }) => (
        <p className="hint" key={r.owner}>
          {r.name} is team-only: only its team can sign up from the post.
        </p>
      ))}
      <textarea aria-label="message" className="org-post-words" value={words} maxLength={WORDS_MAX} rows={4} onChange={(e) => setWords(e.target.value)} />
      <div className="org-post-where">
        <label>
          <span>ping</span>
          <select value={ping} onChange={(e) => setPing(e.target.value)}>
            <option value="none">no one</option>
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                @{r.name}
              </option>
            ))}
          </select>
        </label>
        {channelIds.length > 1 && (
          <label>
            <span>in</span>
            <select value={channel} onChange={(e) => setWhere(e.target.value)}>
              {channelIds.map((id) => (
                <option key={id} value={id}>
                  {channelName(id) ? `#${channelName(id)}` : 'a channel'}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {!empty && (
        <div className="org-preview">
          {role && <p className="org-preview-ping">@{role.name}</p>}
          {words.trim() && <p className="org-preview-words">{words.trim()}</p>}
          {chosen.length > 0 && (
            <>
              <ul className="org-preview-nights">
                {chosen.map((o) => (
                  <li key={keyOf(o)}>
                    <strong>{o.r.name}</strong> · {when(o)}
                  </li>
                ))}
              </ul>
              <p className="org-preview-pills">
                {chosen.map((o) => (
                  <span key={keyOf(o)} className="org-preview-pill">
                    {dayOf(o)} · {o.r.name}
                  </span>
                ))}
                <span className="org-preview-pill">open muster</span>
              </p>
            </>
          )}
        </div>
      )}
      <p className="org-actions">
        <button type="button" className="button primary" aria-disabled={empty || sending} onClick={() => void post()}>
          {posted && empty ? 'posted' : 'post'}
        </button>
      </p>
    </div>
  );
}
