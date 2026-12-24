import type { PollState } from '../core/types';
import { channelOf } from '../core/bot';
import { raidsOf } from '../core/event';
import { plural } from '../core/format';
import { gameCalendarText, gameNights } from '../core/gameCalendar';
import { useCopied } from './copy';
import type { Bot } from './useBot';

// The organizer's way into the game's calendar: one copy of every raid night of the next three weeks,
// pasted into the Muster Roll addon (addon/MusterRoll), which adds, moves and takes out its own events from it.

export function GameCalendar({ state, bot: { info: bot } }: { state: PollState; bot: Bot }) {
  const { poll } = state;
  // Where each raid's sign-ups are: its Discord channel once the bot is connected, else this page. The tab
  // loads it ahead of the click, since a copy that waits on a request loses the tap in Safari.
  const [copied, copy] = useCopied();
  const signUpsAt = (owner: string) => {
    const link = bot?.link;
    const id = link && channelOf(link, owner);
    const name = id && (id === link.channel ? link.channelName : bot.channels.find((ch) => ch.id === id)?.name);
    return name ? `#${name} on Discord` : `${location.host}/e/${poll.id}`;
  };
  const raids = raidsOf(state, state.people.map((p) => p.id));
  const nights = gameNights(poll, raids, signUpsAt);
  const on = nights.filter((n) => !n.off).length;

  return (
    <section className="org-section" aria-labelledby="org-game">
      <h3 className="org-title" id="org-game">
        In-game calendar
      </h3>
      {!poll.realm ? (
        <p className="hint">Set the server time zone in settings first: the game’s calendar shows server time.</p>
      ) : nights.length === 0 ? (
        <p className="hint">No raid nights in the next three weeks.</p>
      ) : (
        <>
          <p className="org-actions">
            <button type="button" className="button small" onClick={() => {
                // As of the click: the addon refuses a copy older than the one it holds.
                const at = Date.now();
                copy('game', gameCalendarText(poll.id, gameNights(poll, raids, signUpsAt, at), at));
              }}>
              {copied ? 'copied' : 'copy raid nights'}
            </button>
          </p>
          <p className="hint">
            {plural(on, 'night', 'nights')} in the next three weeks. In game, type /muster and paste; the Muster Roll addon
            adds what’s new and takes out what was called off.
          </p>
        </>
      )}
    </section>
  );
}
