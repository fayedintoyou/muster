import { after, start } from './runtime';
import * as Effect from 'effect/Effect';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PollState } from '../core/types';
import { type BotLink, LEAD_DAYS, NUDGE_HOURS, REMIND_MINUTES, channelOf, pingOf } from '../core/bot';
import { POLL_RAID } from '../core/signup';
import { plural } from '../core/format';
import { notLinked } from '../core/linked';
import { api } from './api';
import { Announce, type AnnounceInput } from './Announce';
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
  const reloadTimer = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => reloadTimer.current?.(), []);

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
          error={error}
          onAnnounce={(input: AnnounceInput) =>
            run(async () => {
              await Effect.runPromise(api.botAnnounce(poll.id, admin, input));
              setStatus('Queued for Discord.');
              // The post is only queued: what Discord made of it shows as the problem line a few seconds on.
              reloadTimer.current?.();
              reloadTimer.current = after(4000, () => start(load()));
            })
          }
          onPostNow={() =>
            run(async () => {
              await Effect.runPromise(api.botPostNow(poll.id, admin));
              setStatus('Posted next raid nights to Discord.');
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
      {error && info && !link && (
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
  error,
  onChange,
  onAnnounce,
  onPostNow,
  onDisconnect,
}: {
  link: BotLink;
  info: Info;
  state: PollState;
  busy: boolean;
  error: string;
  onChange: (settings: Partial<BotLink['settings']>) => void;
  onAnnounce: (input: AnnounceInput) => Promise<boolean>;
  onPostNow: () => Promise<boolean>;
  onDisconnect: () => void;
}) {
  const [leaving, setLeaving] = useState(false);
  const [posted, setPosted] = useState(false);
  const postedTimer = useRef<(() => void) | undefined>(undefined);
  const disconnectButtonRef = useRef<HTMLButtonElement | null>(null);
  const s = link.settings;
  const raids = [
    ...(state.raid ? [{ owner: POLL_RAID, name: state.poll.title }] : []),
    ...state.teams.map((t) => ({ owner: t.id, name: t.name })),
  ];
  // Every channel the bot posts in: the connected one, then each team's own, once.
  const channelIds = [link.channel, ...Object.values(s.channels ?? {})].filter((id, i, all) => id && all.indexOf(id) === i);
  const destinations = s.announcementChannels ?? channelIds;
  const options = [...new Set([...channelIds, ...destinations, ...info.channels.map(c => c.id)])];
  const nameOf = (id: string) => (id === link.channel ? link.channelName : info.channels.find((ch) => ch.id === id)?.name) || '';
  const boards = (s.boards ?? []).filter((id) => channelIds.includes(id));
  const setBoard = (id: string, schedule: boolean) =>
    onChange({ boards: schedule ? [...boards.filter((b) => b !== id), id] : boards.filter((b) => b !== id) });
  const setChannel = (owner: string, id: string) => {
    const channels = { ...s.channels, [owner]: id };
    // Never post a legacy card (including public notes) while a new team schedule is being configured.
    if (s.featured && id !== 'default' && !channelIds.includes(id)) {
      const known = new Set([link.channel, ...Object.values(channels)]);
      onChange({ channels: { [owner]: id }, boards: [...boards.filter(ch => known.has(ch)), id] });
    } else {
      onChange({ channels: { [owner]: id } });
    }
  };
  const linkedCount = state.people.filter((p) => p.discord).length;
  const unlinked = state.people.filter((p) => notLinked(p, true));
  // Which of a raid's channels show a schedule decides the words its settings use.
  const defaultChannel = (owner: string) => {
    const parent = state.teams.find(t => t.id === owner)?.parent;
    const id = parent ? channelOf(link, parent, state.teams) : link.channel;
    return '#' + (nameOf(id) || id) + (id === link.channel ? ' (default)' : ' (from parent team)');
  };
  const onBoard = (owner: string) => boards.includes(channelOf(link, owner, state.teams));
  const someCards = channelIds.some((id) => !boards.includes(id));
  const someBoard = raids.some((r) => onBoard(r.owner));
  // The poll's own raid goes to the connected channel; it is listed only when it was once sent elsewhere, so that can be undone.
  const teamRaids = raids.filter((r) => r.owner !== POLL_RAID || Boolean(s.channels?.[POLL_RAID]));
  const teamChannels = channelIds.filter((id) => id !== link.channel);
  // A team's own channel is offered behind a quiet word until one has been given.
  const [teamsOpen, setTeamsOpen] = useState(teamChannels.length > 0);
  // Once there is one it stays open, so taking the last away doesn't pull the choice out from under the pointer.
  useEffect(() => {
    if (teamChannels.length > 0) setTeamsOpen(true);
  }, [teamChannels.length]);
  const showTeams = teamRaids.length > 0 && info.channels.length > 1 && teamsOpen;

  useEffect(() => () => postedTimer.current?.(), []);

  const segmented = (id: string, name: string) => {
    const on = boards.includes(id);
    return (
      <div key={id} className="org-bot-channel">
        <span className="org-bot-channel-name" id={`org-board-${id}`}>
          {name ? `#${name}` : 'a channel'}
        </span>
        <div className="segmented" role="radiogroup" onKeyDown={moveChoice} aria-labelledby={`org-board-${id}`}>
          <button type="button" role="radio" tabIndex={on ? 0 : -1} aria-checked={on} disabled={busy} onClick={() => !on && setBoard(id, true)}>
            one schedule
          </button>
          <button type="button" role="radio" tabIndex={on ? -1 : 0} aria-checked={!on} disabled={busy} onClick={() => on && setBoard(id, false)}>
            a card per raid
          </button>
        </div>
      </div>
    );
  };

  return (
    <>
      <p className="org-count">
        Posting in <strong>#{link.channelName || 'a channel'}</strong>
        {link.guildName ? ` in ${link.guildName}` : ''}.
      </p>
      {info.problem && (
        <p className="error" role="alert">
          Discord said: {info.problem}
        </p>
      )}
      <Announce key={link.guild}
        chats={info.channels.filter(c => destinations.includes(c.id) && !channelIds.includes(c.id))}
        channelIds={channelIds.filter(id => destinations.includes(id))}
        channelName={nameOf} roles={info.roles} state={state} onPost={onAnnounce}
        manageChannels={<details className="org-post-channels">
          <summary>choose posting channels</summary>
          <p className="hint">All organizers share this list. Automatic signup posts stay where they are.</p>
          <div className="org-nights">
            {options.map(id => <button key={id} type="button" disabled={busy}
              className="toggle org-night" aria-pressed={destinations.includes(id)}
              onClick={() => onChange({ announcementChannels: destinations.includes(id)
                ? destinations.filter(ch => ch !== id) : [...destinations, id] })}>
              #{nameOf(id) || id}
            </button>)}
          </div>
        </details>}
      />
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <details className="org-settings">
        <summary>settings</summary>
        <p className="hint">
          {plural(linkedCount, 'person', 'people')} here {linkedCount === 1 ? 'is' : 'are'} linked to Discord, so their
          taps sign them up in one click. Anyone else can claim their name or pick a class right from a raid post.
        </p>
        {unlinked.length > 0 && (
          <p className="hint">
            Not linked yet ({unlinked.length}): {unlinked.map((p) => p.name).join(', ')}.
          </p>
        )}
        <div className="org-bot">
          <div className="org-bot-section">
            <fieldset className="org-bot-group">
              <legend>Reminders</legend>
              <div className="org-bot-group-body">
                {someCards && (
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
                )}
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
          {raids.length > 0 && (
            <div className="org-bot-section">
              <fieldset className="org-bot-group">
                <legend>Roles</legend>
                <div className="org-bot-group-body">
                  {someBoard && <p className="hint">Pick a role for a raid to ping it in the weekly heads-up and to show “ask for people”.</p>}
                  {raids.map((r) => (
                    <label key={r.owner}>
                      <span>{r.name}</span>
                      <select value={pingOf(s, r.owner)} disabled={busy} onChange={(e) => onChange({ pings: { [r.owner]: e.target.value } })}>
                        <option value="members">
                          {onBoard(r.owner) ? 'no one yet' : r.owner === POLL_RAID ? 'everyone here on Discord' : 'the team’s people on Discord'}
                        </option>
                        {info.roles.map((role) => (
                          <option key={role.id} value={role.id}>
                            @{role.name}
                          </option>
                        ))}
                        <option value="none">no one</option>
                      </select>
                    </label>
                  ))}
                </div>
              </fieldset>
            </div>
          )}
          <div className="org-bot-section">
            <fieldset className="org-bot-group">
              <legend>This channel shows</legend>
              <div className="org-bot-group-body">
                {segmented(link.channel, link.channelName)}
                {boards.includes(link.channel) && (
                  <div>
                    <button type="button" className="toggle" aria-pressed={!!s.featured} disabled={busy}
                      onClick={() => onChange({ featured: !s.featured })}>
                      {s.featured ? '✓ ' : ''}show next raid per team
                    </button>
                    <p className="hint">
                      #{link.channelName} shows each team’s next raid with names and classes.
                      Choose dedicated signup channels below, separate from team chat. Each gets a pinned schedule
                      with regulars and recruiting contacts, plus a card for every raid in the next two weeks.
                      Cards disappear when raids end. For existing channels, choose “one schedule” to include them.
                    </p>
                  </div>
                )}
                {boards.length > 0 && (
                  <p className="hint">
                    People sign up from the schedule’s menu, on a private panel. Reminders, call-offs and time changes go to
                    them by direct message.
                  </p>
                )}
              </div>
            </fieldset>
          </div>
          {teamRaids.length > 0 && info.channels.length > 1 && (
            <div className="org-bot-section">
              {showTeams ? (
                <fieldset className="org-bot-group">
                  <legend>Team channels</legend>
                  <div className="org-bot-group-body">
                    {teamRaids.map((r) => (
                      <label key={r.owner}>
                        <span>Channel for {r.name}</span>
                        <select
                          value={s.channels?.[r.owner] ?? 'default'}
                          disabled={busy}
                          onChange={(e) => setChannel(r.owner, e.target.value)}
                        >
                          <option value="default">{defaultChannel(r.owner)}</option>
                          {info.channels
                            .filter((ch) => ch.id !== link.channel)
                            .map((ch) => (
                              <option key={ch.id} value={ch.id}>
                                #{ch.name}
                              </option>
                            ))}
                        </select>
                      </label>
                    ))}
                    {teamChannels.map((id) => segmented(id, nameOf(id)))}
                  </div>
                </fieldset>
              ) : (
                <button type="button" className="text-button" onClick={() => setTeamsOpen(true)}>
                  give a team its own channel
                </button>
              )}
            </div>
          )}
        </div>
        {raids.length > 0 && (
          <p className="org-actions">
            <button
              type="button"
              className="button small"
              disabled={busy}
              onClick={() => {
                void onPostNow().then((ok) => {
                  if (!ok) return;
                  setPosted(true);
                  postedTimer.current?.();
                  postedTimer.current = after(2500, () => setPosted(false));
                });
              }}
            >
              {posted ? 'posted' : someCards ? 'post next raid nights now' : 'bring the schedule up to date'}
            </button>
          </p>
        )}
        <p className="org-do">
          {leaving ? (
            <>
              Stop posting to Discord? Posts already there stay as they are.{' '}
              <button type="button" className="button small danger" disabled={busy} aria-label="confirm disconnect discord" onClick={onDisconnect}>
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
      </details>
    </>
  );
}
