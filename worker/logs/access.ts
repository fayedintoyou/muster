const GUILD_ID = /^\d{1,10}$/;
const PAGE_KEY = /^[a-z0-9]{12}$/;
const MAX_GUILD = 2 ** 31 - 1;

/** Equal strings, in time that doesn't depend on where they first differ. */
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** The guild's id as a number, if `LOGS_GUILDS` lists this id with this key. */
export function allowed(env: Pick<Env, 'LOGS_GUILDS'>, id: string | undefined, key: string | undefined): number | undefined {
  if (!GUILD_ID.test(id ?? '') || !PAGE_KEY.test(key ?? '') || Number(id) > MAX_GUILD) return undefined;
  let found = false;
  for (const pair of (env.LOGS_GUILDS ?? '').split(/[\s,;]+/)) {
    const [pairId, pairKey] = pair.split(':');
    if (pairId === id && pairKey !== undefined && same(pairKey, key!)) found = true;
  }
  return found ? Number(id) : undefined;
}

/** A hub link grants everyone with its address access to the mapped guild's logs. */
export function hubLogs(env: Pick<Env, 'LOGS_HUBS' | 'LOGS_GUILDS'>, hub: string): string | undefined {
  if (!env.LOGS_HUBS) return;
  const links = env.LOGS_HUBS.split(/[\s,;]+/).filter((entry) => entry.startsWith(hub + ':'));
  if (links.length !== 1) return;
  const id = links[0]!.slice(hub.length + 1);
  if (!GUILD_ID.test(id) || Number(id) < 1 || Number(id) > MAX_GUILD) return;
  for (const pair of (env.LOGS_GUILDS ?? '').split(/[\s,;]+/)) {
    const [guild, key] = pair.split(':');
    if (guild === id && key && PAGE_KEY.test(key)) return `/logs/${id}/${key}`;
  }
}
