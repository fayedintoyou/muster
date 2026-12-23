import { after } from './runtime';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { PollState } from '../core/types';
import { ANNOUNCE_NIGHTS, WORDS_MAX } from '../core/bot';
import { announceable, dayLabel } from '../core/discordBoard';
import { eventKey, playing, roster } from '../core/signup';
import { primaryRole, regularComposition } from '../core/teamview';
import { plain } from '../core/card';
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

/** Nights shown before "more nights": enough for a week's raids without pushing the message box off a phone's screen. */
const SHOWN = 5;

const keyOf = ({ r, n }: Offered) => `${r.owner}/${n.night}`;

export function rosterDraft(title: string, people: { role: string; name: string }[]): string {
  const groups = new Map<string, string[]>([['tank', []], ['healer', []], ['dps', []]]);
  const labels: Record<string, string> = { tank: 'Tanks', healer: 'Healers', dps: 'DPS', other: 'Other' };
  for (const { role, name } of people) {
    const key = role || 'other';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(plain(name));
  }
  return [title, ...Array.from(groups, ([role, names]) =>
    names.length ? (labels[role] ?? plain(role)) + ' · ' + names.join(', ') : '',
  ).filter(Boolean)].join('\n');
}

export function Announce({
  chats,
  channelIds,
  channelName,
  roles,
  state,
  onPost,
}: {
  chats: { id: string; name: string }[];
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
  const [queued, setQueued] = useState(false);
  const [limit, setLimit] = useState(false);
  const [gone, setGone] = useState(false);
  const timer = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => timer.current?.(), []);

  // A night that starts while the page sits open leaves the list on the next minute, as it would leave the Worker's.
  const [minute, setMinute] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setMinute((m) => m + 1), 60_000);
    return () => window.clearInterval(id);
  }, []);
  const offered = useMemo(() => announceable(state, Date.now()), [state, minute]);
  const shown = more ? offered : offered.slice(0, SHOWN);
  const chosen = offered.filter((o) => picked.includes(keyOf(o)));
  // Picked, and no longer coming up: said once, so the post doesn't go up short without a word.
  const lost = picked.length - chosen.length;
  useEffect(() => {
    if (lost === 0) return;
    setPicked((p) => p.filter((k) => offered.some((o) => keyOf(o) === k)));
    setGone(true);
  }, [lost, offered]);
  const channel = channelIds.includes(where) || chats.some(c => c.id === where) ? where : '';
  const [draftError, setDraftError] = useState('');
  const insertRoster = (key: string) => {
    const team = state.teams.find(t => t.id === key);
    const night = offered.find(o => keyOf(o) === key);
    let title = '';
    let members: { role: string; name: string }[] = [];
    if (team) {
      title = plain(team.name) + ' · regular roster';
      members = regularComposition(team, state.teams, state.people).members.map(p => ({ name: p.name, role: primaryRole(p) }));
    } else if (night) {
      const { r, n } = night;
      const event = state.signups[eventKey(r.owner, n.night)];
      title = plain(r.name) + ' · ' + dayOf(night) + ' · seated';
      const seats = roster(state.people, event, r.raid, r.seats, state.poll, null).seating.seated;
      members = seats.map(({ id, role }) => {
        const person = state.people.find(p => p.id === id)!;
        return { role, name: playing(person, event?.people[id], state.poll.roles).name };
      });
    }
    if (!members.length) return setDraftError(team ? 'This team has no members yet.' : 'No one is seated for this night yet.');
    const draft = [words.trim(), rosterDraft(title, members)].filter(Boolean).join('\n\n');
    if (draft.length > WORDS_MAX) return setDraftError('The roster won’t fit. Shorten your message or pick a smaller group.');
    setDraftError('');
    setWords(draft);
  };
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
    setGone(false);
    if (picked.includes(key)) return setPicked(picked.filter((k) => k !== key));
    if (chosen.length >= ANNOUNCE_NIGHTS) return setLimit(true);
    setPicked([...picked, key]);
  };

  const post = async () => {
    // aria-disabled, not disabled: the button keeps focus while it waits and afterwards.
    if (!channel || empty || sending) return;
    setSending(true);
    const ok = await onPost({ words, nights: chosen.map(({ r, n }) => ({ owner: r.owner, night: n.night })), channel, ping: sendPing });
    setSending(false);
    if (!ok) return;
    setWords('');
    setPicked([]);
    setPing('none');
    if (channelIds.includes(channel)) setWhere('');
    setDraftError('');
    setGone(false);
    setLimit(false);
    setQueued(true);
    timer.current?.();
    timer.current = after(2500, () => setQueued(false));
  };

  return (
    <div className="org-post">
      <h4 className="org-sub" id="org-post-heading">
        Post to Discord
      </h4>
      <div className="org-post-where">
        <label>
          <span>in</span>
          <select disabled={sending} value={channel} onChange={e => setWhere(e.target.value)}>
            <option value="">choose a channel</option>
            {chats.length > 0 && <optgroup label="Chat">
              {chats.map(c => <option key={c.id} value={c.id}>#{c.name}</option>)}
            </optgroup>}
            <optgroup label="Signup channels">
              {channelIds.map(id => <option key={id} value={id}>#{channelName(id) || id}</option>)}
            </optgroup>
          </select>
        </label>
        <label>
          <span>insert roster</span>
          <select disabled={sending} value="" onChange={e => insertRoster(e.target.value)}>
            <option value="">choose a roster</option>
            <optgroup label="Regular teams">
              {state.teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
            </optgroup>
            <optgroup label="Seated by night">
              {offered.map(o => <option key={keyOf(o)} value={keyOf(o)}>{dayOf(o)} · {o.r.name}</option>)}
            </optgroup>
          </select>
        </label>
      </div>
      {draftError && <p className="error" role="alert">{draftError}</p>}
      {channelIds.includes(channel) && <p className="hint">This post will appear in a signup channel.</p>}
      {offered.length > 0 && <p className="hint">Optionally add signup buttons for these nights.</p>}
      {offered.length > 0 && (
        <div className="org-nights" role="group" aria-labelledby="org-post-heading">
          {shown.map((o) => (
            <button disabled={sending} key={keyOf(o)} type="button" className="toggle org-night" aria-pressed={picked.includes(keyOf(o))} onClick={() => toggle(o)}>
              {dayOf(o)} · {o.r.name}
            </button>
          ))}
          {!more && offered.length > SHOWN && (
            <button type="button" className="text-button" onClick={() => setMore(true)}>
              more nights
            </button>
          )}
        </div>
      )}
      {limit && <p className="error">Pick up to {ANNOUNCE_NIGHTS} nights.</p>}
      {gone && (
        <p className="error" role="status">
          A night you picked isn’t coming up any more.
        </p>
      )}
      {teamOnly.map(({ r }) => (
        <p className="hint" key={r.owner}>
          {r.name} is team-only: only its team can sign up from the post.
        </p>
      ))}
      <textarea disabled={sending} aria-label="message" className="org-post-words" value={words} maxLength={WORDS_MAX} rows={4} onChange={(e) => setWords(e.target.value)} />
      <div className="org-post-where">
        <label>
          <span>ping</span>
          <select disabled={sending} value={ping} onChange={(e) => setPing(e.target.value)}>
            <option value="none">no one</option>
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                @{r.name}
              </option>
            ))}
          </select>
        </label>

      </div>
      {!empty && (
        <div className="org-preview">
          {channel && <strong>#{channelName(channel) || channel}</strong>}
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
              <p className="org-preview-buttons">
                {chosen.map((o) => (
                  <span key={keyOf(o)}>
                    {dayOf(o)} · {o.r.name}
                  </span>
                ))}
                <span>open muster</span>
              </p>
            </>
          )}
        </div>
      )}
      <p className="org-actions">
        <button type="button" className="button primary" aria-disabled={!channel || empty || sending} onClick={() => void post()}>
          {queued && empty ? 'queued' : 'post'}
        </button>
      </p>
    </div>
  );
}
