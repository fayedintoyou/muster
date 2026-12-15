import { after, start } from './runtime';
import * as Effect from 'effect/Effect';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PollState } from '../core/types';
import { type BotLink, LEAD_DAYS, NUDGE_HOURS, REMIND_MINUTES, WORDS_MAX, channelOf, pingOf } from '../core/bot';
import { POLL_RAID } from '../core/signup';
import { plural } from '../core/format';
import { notLinked } from '../core/linked';
import { api } from './api';
import { useCopied } from './copy';
import { DiscordIcon } from './icons';
import { moveChoice } from './moveChoice';

// The organizer's Discord section: adding the bot to the server, connecting the channel raid posts go to
// with a one-time code, and the guild's own choices once it's connected: how far ahead posts go up,
// reminders, nudges for people who haven't answered, who each raid's posts ping, and, for each channel the bot
// posts in, whether it gets a card for each raid night or one schedule message.

type Info = Effect.Success<ReturnType<typeof api.bot>>;

const remindLabel = (m: number) => (m === 0 ? 'no reminder' : m < 60 ? `${m} minutes before` : m === 60 ? 'an hour before' : `${m / 60} hours before`);
const nudgeLabel = (h: number) => (h === 0 ? 'no nudge' : h < 24 ? `${h} hours before` : h === 24 ? 'a day before' : `${h / 24} days before`);

export function DiscordPanel({ state, admin }: { state: PollState; admin: string }) {
  const { poll } = state;
  const [info, setInfo] = useState<Info | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, copy] = useCopied();

  const load = useCallback(() => Effect.match(api.bot(poll.id, admin), {
    onSuccess: setInfo,
    onFailure: err => setError(err.message),
  }), [poll.id, admin]);

  useEffect(() => start(load()), [load]);

  useEffect(() => {
    if (copied === 'command') setStatus('Discord connect command copied.');
  }, [copied]);

  // Waiting for `/muster connect` in Discord: look every few seconds until it's done.
  const linked = Boolean(info?.link);
  useEffect(() => {
    if (!code || linked) return;
    return start(Effect.forever(Effect.andThen(Effect.sleep(4000), load())));
  }, [code, linked, load]);

  const run = async (work: () => Promise<void>): Promise<boolean> => {
    setBusy(true);
    setError('');
    try {
      await work();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const command = `/muster connect code:${code}`;
  const link = info?.link;

  return (
    <section className="org-section org-discord" aria-labelledby="org-discord">
      <h3 className="org-title" id="org-discord">
        Discord
      </h3>
      {!info ? (
        error ? (
          <p className="error" role="alert">
            {error}
          </p>
        ) : (
          <p className="muted" role="status" aria-live="polite">
            Looking…
          </p>
        )
      ) : !info.ready ? (
        <p className="hint">The Discord bot isn’t set up on this copy of muster.</p>
      ) : link ? (
        <Connected
          link={link}
          info={info}
          state={state}
          busy={busy}
          onChange={(settings) =>
            void run(async () => {
              const { link: next } = await Effect.runPromise(api.botSettings(poll.id, admin, settings));
              setInfo({ ...info, link: next });
              setStatus('Saved Discord setting.');
            })
          }
          onPostNow={(words) =>
            run(async () => {
              await Effect.runPromise(api.botPostNow(poll.id, admin, words));
              setStatus(words ? 'Posted next raid nights to Discord, with your message.' : 'Posted next raid nights to Discord.');
            })
          }
          onDisconnect={() =>
            void run(async () => {
              await Effect.runPromise(api.botDisconnect(poll.id, admin));
              setCode('');
              setStatus('Disconnected from Discord.');
              await Effect.runPromise(load());
            })
          }
        />
      ) : (
        <>
          <p className="org-count">
            Post each raid night in a Discord channel, with buttons to sign up in one tap. The post keeps itself up to
            date.
          </p>
          <ol className="org-steps">
            <li>
              <a className="button small discord" href={info.invite} target="_blank" rel="noreferrer">
                <DiscordIcon /> add muster to your server
              </a>
            </li>
            <li>
              {code ? (
                <>
                  In the channel for raid posts, send:
                  <span className="org-command">
                    <code>{command}</code>
                    <button
                      type="button"
                      className="button small"
                      aria-label={copied === 'command' ? 'connect command copied' : 'copy connect command'}
                      onClick={() => copy('command', command)}
                    >
                      {copied === 'command' ? 'copied' : 'copy'}
                    </button>
                  </span>
                  <span className="hint">
                    The code works once, for half an hour. Waiting for it… Only people who can manage events can use
                    it; a server can change who under Server Settings → Integrations → muster.
                  </span>
                </>
              ) : (
                <button
                  type="button"
                  className="button small"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      setCode((await Effect.runPromise(api.botCode(poll.id, admin))).code);
                      setStatus('Connection code ready. Run the command in your Discord channel.');
                    })
                  }
                >
                  get a code to connect a channel
                </button>
              )}
            </li>
          </ol>
        </>
      )}
      <p className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
        {status}
      </p>
      {error && info && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function Connected({
  link,
  info,
  state,
  busy,
  onChange,
  onPostNow,
  onDisconnect,
}: {
  link: BotLink;
  info: Info;
  state: PollState;
  busy: boolean;
  onChange: (settings: Partial<BotLink['settings']>) => void;
  onPostNow: (words?: { words: string; channel: string; ping: string }) => Promise<boolean>;
  onDisconnect: () => void;
}) {
  const [leaving, setLeaving] = useState(false);
  const [posted, setPosted] = useState(false);
  // An officer's own message to go up with the nights: open, what it says, where, and which role it pings.
  const [writing, setWriting] = useState(false);
  const [words, setWords] = useState('');
  const [where, setWhere] = useState('');
  const [ping, setPing] = useState('none');
  const postedTimer = useRef<(() => void) | undefined>(undefined);
  const disconnectButtonRef = useRef<HTMLButtonElement | null>(null);
  const s = link.settings;
  const raids = [
    ...(state.raid ? [{ owner: POLL_RAID, name: state.poll.title }] : []),
    ...state.teams.map((t) => ({ owner: t.id, name: t.name })),
  ];
  // Every channel the bot posts in: the connected one, then each team's own, once.
  const channelIds = [link.channel, ...Object.values(s.channels ?? {})].filter((id, i, all) => id && all.indexOf(id) === i);
  const nameOf = (id: string) => (id === link.channel ? link.channelName : info.channels.find((ch) => ch.id === id)?.name) || '';
  const boards = (s.boards ?? []).filter((id) => channelIds.includes(id));
  const setBoard = (id: string, schedule: boolean) =>
    onChange({ boards: schedule ? [...boards.filter((b) => b !== id), id] : boards.filter((b) => b !== id) });
  const linkedCount = state.people.filter((p) => p.discord).length;
  const unlinked = state.people.filter((p) => notLinked(p, true));

  useEffect(() => () => postedTimer.current?.(), []);

  const channel = channelIds.includes(where) ? where : link.channel;
  const withWords = writing && words.trim() !== '';
  const closeWords = () => {
    setWriting(false);
    setWords('');
    setWhere('');
    setPing('none');
  };

  return (
    <>
      <p className="org-count">
        Raid posts go to <strong>#{link.channelName || 'a channel'}</strong>
        {link.guildName ? ` in ${link.guildName}` : ''}.
      </p>
      <p className="hint">
        {plural(linkedCount, 'person', 'people')} here {linkedCount === 1 ? 'is' : 'are'} linked to Discord, so their
        taps sign them up in one click. Anyone else can claim their name or pick a class right from a raid post.
      </p>
      {unlinked.length > 0 && (
        <p className="hint">
          Not linked yet ({unlinked.length}): {unlinked.map((p) => p.name).join(', ')}.
        </p>
      )}
      {info.problem && (
        <p className="error" role="alert">
          Discord said: {info.problem}
        </p>
      )}
      <div className="org-bot">
        <div className="org-bot-section">
          <fieldset className="org-bot-group">
            <legend>Timing</legend>
            <div className="org-bot-group-body">
              <label>
                <span>Posts go up</span>
                <select value={s.lead} disabled={busy} onChange={(e) => onChange({ lead: Number(e.target.value) })}>
                  {LEAD_DAYS.map((d) => (
                    <option key={d} value={d}>
                      {d === 1 ? 'a day before' : `${d} days before`}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Remind those coming</span>
                <select value={s.remind} disabled={busy} onChange={(e) => onChange({ remind: Number(e.target.value) })}>
                  {REMIND_MINUTES.map((m) => (
                    <option key={m} value={m}>
                      {remindLabel(m)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Nudge who hasn’t answered, privately</span>
                <select value={s.nudge} disabled={busy} onChange={(e) => onChange({ nudge: Number(e.target.value) })}>
                  {NUDGE_HOURS.map((h) => (
                    <option key={h} value={h}>
                      {nudgeLabel(h)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </fieldset>
        </div>
        <div className="org-bot-section">
          <fieldset className="org-bot-group">
            <legend>Channels</legend>
            <div className="org-bot-group-body">
              {channelIds.map((id) => {
                const on = boards.includes(id);
                const name = nameOf(id);
                return (
                  <div key={id} className="org-bot-channel">
                    <span className="org-bot-channel-name" id={`org-board-${id}`}>
                      {name ? `#${name}` : 'a channel'}
                    </span>
                    <div className="segmented" role="radiogroup" onKeyDown={moveChoice} aria-labelledby={`org-board-${id}`}>
                      <button type="button" role="radio" tabIndex={on ? -1 : 0} aria-checked={!on} disabled={busy} onClick={() => on && setBoard(id, false)}>
                        a card per raid
                      </button>
                      <button type="button" role="radio" tabIndex={on ? 0 : -1} aria-checked={on} disabled={busy} onClick={() => !on && setBoard(id, true)}>
                        one schedule
                      </button>
                    </div>
                  </div>
                );
              })}
              {boards.length > 0 && (
                <p className="hint">
                  People sign up from the schedule’s menu, on a private panel. Reminders, call-offs and time changes go to
                  them by direct message.
                </p>
              )}
            </div>
          </fieldset>
        </div>
        {raids.length > 0 && (
          <div className="org-bot-section">
            <fieldset className="org-bot-group">
              <legend>Per raid ({raids.length})</legend>
              <div className="org-bot-group-body">
                {raids.map((r) => (
                  <div key={r.owner} className="org-bot-raid">
                    <p className="org-bot-raid-name">{r.name}</p>
                    <div className="org-bot-raid-fields">
                      <label>
                        <span>New posts for {r.name} ping</span>
                        <select
                          value={pingOf(s, r.owner)}
                          disabled={busy}
                          onChange={(e) => onChange({ pings: { [r.owner]: e.target.value } })}
                        >
                          <option value="members">{r.owner === POLL_RAID ? 'everyone here on Discord' : 'the team’s people on Discord'}</option>
                          {info.roles.map((role) => (
                            <option key={role.id} value={role.id}>
                              @{role.name}
                            </option>
                          ))}
                          <option value="none">no one</option>
                        </select>
                      </label>
                      {info.channels.length > 1 && (
                        <label>
                          <span>Channel for {r.name}</span>
                          <select
                            value={s.channels?.[r.owner] ?? 'default'}
                            disabled={busy}
                            onChange={(e) => onChange({ channels: { [r.owner]: e.target.value } })}
                          >
                            <option value="default">#{link.channelName || 'default'} (default)</option>
                            {info.channels
                              .filter((ch) => ch.id !== link.channel)
                              .map((ch) => (
                                <option key={ch.id} value={ch.id}>
                                  #{ch.name}
                                </option>
                              ))}
                          </select>
                        </label>
                      )}
                    </div>
                    {boards.includes(channelOf(link, r.owner)) && ['members', 'none'].includes(pingOf(s, r.owner)) && (
                      <p className="hint">Pick a role to put this raid in the weekly heads-up and show “ask for people”.</p>
                    )}
                  </div>
                ))}
              </div>
            </fieldset>
          </div>
        )}
      </div>
      {raids.length > 0 && (
        <>
          {writing ? (
            <div className="org-words">
              <textarea
                aria-label="message"
                value={words}
                maxLength={WORDS_MAX}
                rows={3}
                disabled={busy}
                onChange={(e) => setWords(e.target.value)}
              />
              {channelIds.length > 1 && (
                <label>
                  <span>in</span>
                  <select value={channel} disabled={busy} onChange={(e) => setWhere(e.target.value)}>
                    {channelIds.map((id) => (
                      <option key={id} value={id}>
                        {nameOf(id) ? `#${nameOf(id)}` : 'a channel'}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                <span>ping</span>
                <select value={ping} disabled={busy} onChange={(e) => setPing(e.target.value)}>
                  <option value="none">no one</option>
                  {info.roles.map((role) => (
                    <option key={role.id} value={role.id}>
                      @{role.name}
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" className="text-button" disabled={busy} onClick={closeWords}>
                no message
              </button>
            </div>
          ) : (
            <p className="org-words-open">
              <button type="button" className="text-button" onClick={() => setWriting(true)}>
                add a message
              </button>
            </p>
          )}
          <p className="org-actions">
            <button
              type="button"
              className="button small"
              disabled={busy}
              onClick={() => {
                void onPostNow(withWords ? { words, channel, ping } : undefined).then((ok) => {
                  if (!ok) return;
                  closeWords();
                  setPosted(true);
                  postedTimer.current?.();
                  postedTimer.current = after(2500, () => setPosted(false));
                });
              }}
            >
              {posted ? 'posted' : withWords ? 'post with message' : 'post next raid nights now'}
            </button>
          </p>
        </>
      )}
      <p className="org-do">
        {leaving ? (
          <>
            Stop posting to Discord? Posts already there stay as they are.{' '}
            <button
              type="button"
              className="button small danger"
              disabled={busy}
              aria-label="confirm disconnect discord"
              onClick={onDisconnect}
            >
              disconnect
            </button>{' '}
            <button
              type="button"
              className="text-button"
              onClick={() => {
                setLeaving(false);
                window.requestAnimationFrame(() => disconnectButtonRef.current?.focus());
              }}
            >
              keep it
            </button>
          </>
        ) : (
          <button ref={disconnectButtonRef} type="button" className="text-button danger" onClick={() => setLeaving(true)}>
            disconnect discord
          </button>
        )}
      </p>
    </>
  );
}
