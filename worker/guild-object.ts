import { DurableObject } from 'cloudflare:workers';
import { DiscordError, Wire } from './discord-api';

interface Expiry {
  token: string;
  due: number;
  stop: number;
}

// One object per Discord server: which poll each of its channels posts for, so a slash command typed in a
// channel finds its poll. `/muster connect` fills it in; disconnecting takes it out.

export class GuildObject extends DurableObject<Env> {
  private get kv() {
    return this.ctx.storage.kv;
  }

  // Separate objects named roster-reply:<interaction id> never share storage or an alarm
  // with a server (numeric id). A replay must not postpone the original deadline.
  async expireRoster(token: string, opened: number): Promise<void> {
    if (this.kv.get('expiry')) return;
    const speed = Math.max(1, Math.min(100, Number(this.env.BOT_WAIT_SPEED) || 1));
    const due = opened + 600_000 / speed;
    // Discord interaction tokens last 15 minutes. Leave room for the final request.
    const stop = opened + 870_000;
    if (Date.now() >= stop) return;
    this.kv.put('expiry', { token, due, stop });
    try {
      await this.ctx.storage.setAlarm(due);
    } catch {
      this.kv.delete('expiry');
    }
  }

  async alarm(): Promise<void> {
    const expiry = this.kv.get<Expiry>('expiry');
    if (!expiry) return;
    const { token, due, stop } = expiry;
    if (Date.now() < due) return this.ctx.storage.setAlarm(due);
    if (Date.now() < stop) {
      // This private reply belongs to an interaction, independent of any guild connection.
      const calls = new Wire(this.env, { n: 0 }).under({ live: () => false, here: () => false });
      try {
        await calls.dismiss('regardless', token);
      } catch (error) {
        // Already dismissed, expired, or otherwise refused is final. Never log the token.
        if (error instanceof DiscordError && (error.status === 429 || error.status >= 500)) {
          const retry = Date.now() + Math.max(30_000, error.retryAfter ?? 0);
          if (retry < stop) return this.ctx.storage.setAlarm(retry);
        }
      }
    }
    this.kv.delete('expiry');
  }

  async link(channels: string | string[], poll: string): Promise<void> {
    const list = Array.isArray(channels) ? [...new Set(channels.filter(Boolean))] : [channels];
    // Replace this poll's channel list: connecting elsewhere or changing team channels stays in sync.
    for (const [k, v] of this.kv.list<string>({ prefix: 'ch:' })) if (v === poll) this.kv.delete(k);
    for (const channel of list) this.kv.put(`ch:${channel}`, poll);
  }

  async unlink(poll: string): Promise<void> {
    for (const [k, v] of this.kv.list<string>({ prefix: 'ch:' })) if (v === poll) this.kv.delete(k);
  }

  /** The channel's poll, or the server's only one when it posts for one poll in all. */
  async pollFor(channel: string, exact = false): Promise<string | null> {
    const here = this.kv.get<string>(`ch:${channel}`);
    if (here || exact) return here ?? null;
    const all = new Set<string>();
    for (const [, v] of this.kv.list<string>({ prefix: 'ch:' })) all.add(v);
    return all.size === 1 ? [...all][0] : null;
  }
}
