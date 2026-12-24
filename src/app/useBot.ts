import * as Effect from 'effect/Effect';
import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import { start } from './runtime';

export type BotInfo = Effect.Success<ReturnType<typeof api.bot>>;

/** The guild tab's one copy of what the bot knows. The Discord section and the game calendar both read it, so the
 *  tab asks the server (and, through it, Discord) once. A failed load keeps what is already held. */
export type Bot = {
  info: BotInfo | null;
  setInfo: (info: BotInfo) => void;
  /** Loads again, writing the shared value. */
  load: () => Effect.Effect<void>;
  /** The last load's failure; a new object each time, so the same message shows again. */
  loadError: { message: string } | null;
};

export function useBot(pollId: string, admin: string): Bot {
  const [info, setInfo] = useState<BotInfo | null>(null);
  const [loadError, setLoadError] = useState<{ message: string } | null>(null);
  const load = useCallback(() => Effect.match(api.bot(pollId, admin), {
    onSuccess: setInfo,
    onFailure: (err) => setLoadError({ message: err.message }),
  }), [pollId, admin]);
  useEffect(() => start(load()), [load]);
  return { info, setInfo, load, loadError };
}
