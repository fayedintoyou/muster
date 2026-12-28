// Local Wrangler entry only. Production has no route or RPC for moving time.
import worker, { PollObject as Poll } from '../worker/index';
export { GuildObject, CraftingObject, LogsObject } from '../worker/index';

export class PollObject extends Poll {
  protected override get clockOffset() {
    return this.ctx.storage.kv.get<number>('test-offset') ?? 0;
  }

  pendingNotices() {
    return [...this.ctx.storage.kv.list({ prefix: 'q:' })].length;
  }

  /** Makes this poll's posts look as they did before CARD_VERSION (with `forget`), and runs the alarm now. */
  redraw(forget: boolean) {
    if (forget) {
      for (const [k, record] of this.ctx.storage.kv.list<{ v?: number }>({ prefix: 'c:' })) {
        delete record.v;
        this.ctx.storage.kv.put(k, record);
      }
    }
    return this.ctx.storage.setAlarm(Date.now());
  }

  moveClock(target: number) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const alarm = await this.ctx.storage.getAlarm();
      const deadline = alarm === null ? null : alarm + this.clockOffset;
      const offset = Math.max(this.clockOffset, target - Date.now());
      this.ctx.storage.kv.put('test-offset', offset);
      // Preserve the application's chosen deadline. Never create an alarm for it.
      if (deadline !== null) await this.ctx.storage.setAlarm(deadline - offset);
      return { offset, deadline };
    });
  }
}

export default {
  async fetch(request: Parameters<typeof worker.fetch>[0], env: Env, ctx: ExecutionContext) {
    const match = /^\/api\/test-clock\/([a-z0-9]+)$/.exec(new URL(request.url).pathname);
    if (match) {
      const poll = env.POLLS.getByName(match[1]) as unknown as DurableObjectStub<PollObject>;
      if (request.method === 'GET') return Response.json(await poll.pendingNotices());
      if (request.method === 'PUT') return Response.json((await poll.redraw(await request.json<boolean>())) ?? null);
      return Response.json(await poll.moveClock(await request.json<number>()));
    }
    return worker.fetch(request, env, ctx);
  },
};
