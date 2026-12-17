import { type RaidOf, nightsOf } from './event';
import { POLL_RAID } from './signup';
import { DAY_MINUTES, MINUTE, localTime } from './time';
import type { Poll } from './types';

// The coming raid nights as one line of text an officer pastes into the Muster Roll addon (addon/MusterRoll), which
// puts them in the game's calendar. The game lets nothing outside it write to the calendar, so this text is
// the only way in. The addon reads exactly this format (addon/MusterRoll/Codec.lua); both sides are checked
// against the same file, addon/tests/fixture.txt.
//
//   muster1:<base64 of the lines below, as UTF-8>
//   muster <tab> 1 <tab> poll id <tab> how many nights follow <tab> when it was copied (Unix seconds)
//   key <tab> year <tab> month <tab> day <tab> hour <tab> minute <tab> 1 if called off <tab> title <tab> description
//   end
//
// The last line is there so a paste that was cut short can't pass for a whole one, and the time it was
// copied so the addon can refuse an older copy pasted after a newer one. Times are the game server's,
// which is what its calendar shows.

export const GAME_PREFIX = 'muster1:';
/** How far ahead nights go into the game: the calendar limits how many events one character can have made. */
export const GAME_DAYS = 21;
/** What the game's calendar keeps, counted in bytes: 31 for a title is its own window's limit. */
export const GAME_LIMITS = { title: 31, description: 255 } as const;

export interface GameNight {
  /** '<raid, team or event id>/<night>': the addon knows a night by it when its time or name changes. */
  key: string;
  title: string;
  description: string;
  y: number;
  m: number;
  d: number;
  hour: number;
  minute: number;
  off: boolean;
}

/** One line of plain text the game can show: `|` starts its colour and link codes, so it goes. */
function gameText(text: string, bytes: number): string {
  const clean = text.replace(/[|\t\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  const encoder = new TextEncoder();
  let out = '';
  for (const ch of clean) {
    if (encoder.encode(out + ch).length > bytes) break;
    out += ch;
  }
  return out.trim();
}

/**
 * The nights of the next three weeks, soonest first, called-off ones included so the addon can take them
 * out. `where(owner)` says where people sign up for that raid ("#signups on Discord", or the page).
 * Empty without the server's time zone (`poll.realm`): the calendar shows server time, and a guess at it
 * would put every night at the wrong hour.
 */
export function gameNights(
  poll: Pick<Poll, 'tz' | 'realm'>,
  raids: readonly RaidOf[],
  where: (owner: string) => string,
  now = Date.now(),
): GameNight[] {
  const zone = poll.realm;
  if (!zone) return [];
  const until = now + GAME_DAYS * DAY_MINUTES * MINUTE;
  // A night that began within the hour stays in: left out, a browser clock running ahead of the server's
  // would have the addon take a night out just before it starts.
  const from = now - 60 * MINUTE;
  return raids
    .flatMap((r) =>
      nightsOf(poll, r, now, r.mode === 'weekly' ? 4 : 1)
        .filter((n) => n.start > from && n.start <= until)
        .map((n) => ({ r, n })),
    )
    .sort((a, b) => a.n.start - b.n.start || a.r.owner.localeCompare(b.r.owner))
    .map(({ r, n }) => {
      const t = localTime(n.start, zone);
      const note = r.event?.note ?? '';
      return {
        key: `${r.owner}/${n.night}`,
        title: gameText(r.owner === POLL_RAID ? 'Guild raid' : r.name, GAME_LIMITS.title),
        description: gameText(`Sign up in ${where(r.owner)}.${note ? ` ${note}` : ''}`, GAME_LIMITS.description),
        y: t.y,
        m: t.m,
        d: t.d,
        hour: Math.floor(t.minutes / 60),
        minute: t.minutes % 60,
        off: n.off || Boolean(r.event?.off),
      };
    });
}

/** The text to paste into the addon. */
export function gameCalendarText(pollId: string, nights: readonly GameNight[], now = Date.now()): string {
  const lines = [
    ['muster', 1, pollId, nights.length, Math.floor(now / 1000)].join('\t'),
    ...nights.map((n) => [n.key, n.y, n.m, n.d, n.hour, n.minute, n.off ? 1 : 0, n.title, n.description].join('\t')),
    'end',
  ];
  let binary = '';
  for (const byte of new TextEncoder().encode(lines.join('\n'))) binary += String.fromCharCode(byte);
  return GAME_PREFIX + btoa(binary);
}
