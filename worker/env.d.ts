// Secrets aren't in wrangler.jsonc, so `wrangler types` can't see them. Set with `wrangler secret put`.
interface Env {
  /** The Discord app's client secret, for signing in with Discord. Missing on the preview Worker. */
  DISCORD_CLIENT_SECRET?: string;
  /** The bot's token, for posting and editing raid cards. Without it the bot stays quiet. */
  DISCORD_BOT_TOKEN?: string;
  /** The app's public key (hex), which every request from Discord is signed with. */
  DISCORD_PUBLIC_KEY?: string;
  /** Where the site is, when that isn't the request's own origin: `wrangler dev` reports the live route's. */
  SITE_ORIGIN?: string;
  /** '1' only in the end-to-end run, which can't move the date: it lets an organizer's settings carry a clock for the weekly heads-up. */
  BOT_TEST_CLOCK?: string;
  /** Only the end-to-end run sets it: how many times faster the bot's short waits run (see `brief()` in poll-object.ts). Not in wrangler.jsonc. */
  BOT_QUICK_SPEED?: string;
  /** Only the end-to-end run sets it: how many times LONGER crafting's cooldowns, staleness and daily checks are (a fraction shortens them); muster's `BOT_*_SPEED` divide durations instead. Not in wrangler.jsonc. */
  CRAFT_TIME_SCALE?: string;
  /** Only the end-to-end run sets it: how long (milliseconds) crafting waits after a change before editing the board, and before trying again after Discord said no for now. */
  CRAFT_BOARD_DELAY_MS?: string;
  /** The key for the routes that move a server's crafting data in from anvil (`/api/craft/admin/…`, docs/crafting-migration.md): sent as `Authorization: Bearer <key>`. Without it those routes answer 404. Set while the move is under way and deleted after. */
  CRAFT_MIGRATE_KEY?: string;
  /** Warcraft Logs' API client secret, for the raid logs. Without it the logs say they aren't set up and nothing is fetched. */
  WCL_CLIENT_SECRET?: string;
  /** Which guilds' log pages exist: `id:key` pairs (the Warcraft Logs guild id and the page's 12-character key), separated by commas. */
  LOGS_GUILDS?: string;
  /** Optional hub id:Warcraft Logs guild id pairs. Everyone with that hub link can open its logs. */
  LOGS_HUBS?: string;
  /** Only the end-to-end run sets it: how many times faster the logs' retry and hold waits run. Not in wrangler.jsonc. */
  WCL_WAIT_SPEED?: string;
}
