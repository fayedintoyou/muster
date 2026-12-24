import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import * as Effect from 'effect/Effect';
import { afterEach, expect, it, vi } from 'vitest';
import { craft } from './handlers';
import { CraftingObject } from './object';
import { craftPage } from './routes';

// Discord asks for choices on each pause in typing, and the free plan counts the rows read for it. These run the
// real handlers and the real object over an in-memory SQLite, and count the rows the object is handed.

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(protected ctx: unknown, protected env: unknown) {}
  },
}));

afterEach(() => vi.unstubAllGlobals());

const ME = '100000000000000001';
const MOONCLOTH = 18560; // tailoring 230, logged rather than counted
const PAGE_KEY = 'abcdefghjkmn';

/** A guild with two characters of mine and `others` of other people's, each with skills and logged recipes. */
function guild(others: number) {
  const db = new DatabaseSync(':memory:');
  let rows = 0;
  let scans: string[] = []; // tables gone through whole, which returned rows alone don't show
  let alarm: number | null = 1; // one is coming, as in a guild that has changed something
  const sql = {
    exec(query: string, ...args: SQLInputValue[]) {
      if (!args.length && query.trim().replace(/;$/, '').includes(';')) {
        db.exec(query);
        return { toArray: () => [], one: () => undefined, rowsWritten: 0, [Symbol.iterator]: () => [][Symbol.iterator]() };
      }
      const statement = db.prepare(query);
      const reads = statement.columns().length > 0;
      const found = reads ? statement.all(...args) : [];
      if (reads) scans.push(...db.prepare(`EXPLAIN QUERY PLAN ${query}`).all(...args).map((step) => String(step.detail)).filter((step) => step.startsWith('SCAN')));
      const rowsWritten = reads ? 0 : Number(statement.run(...args).changes);
      rows += found.length;
      return { toArray: () => found, one: () => found[0], rowsWritten, [Symbol.iterator]: () => found[Symbol.iterator]() };
    },
  };
  const storage = { sql, getAlarm: async () => alarm, setAlarm: async (at: number) => void (alarm = at) };
  const object = new CraftingObject({ storage } as unknown as DurableObjectState, {} as Env);

  const add = (name: string, owner: string, ownerName: string) => {
    const key = name.toLocaleLowerCase();
    sql.exec('INSERT INTO characters VALUES (?, ?, ?, ?, 0)', key, name, owner, ownerName);
    sql.exec("INSERT INTO skills VALUES (?, 'tailoring', 250)", key);
    for (const id of [MOONCLOTH, 22902, 18401]) sql.exec('INSERT INTO recipes VALUES (?, ?)', key, id);
  };
  add('Thalia', ME, 'Faye');
  add('Ána', ME, 'Faye');
  for (let n = 0; n < others; n++) add(`Ana${String.fromCharCode(97 + Math.floor(n / 26), 97 + (n % 26))}`, `2000000000000${n}`, 'Brakka');
  sql.exec('INSERT INTO last_used VALUES (?, ?)', ME, 'thalia');
  sql.exec("INSERT INTO settings VALUES ('pageKey', ?)", PAGE_KEY);

  const env = {
    CRAFTING: { getByName: () => object },
    ASSETS: { fetch: async () => new Response('<html></html>') },
  } as unknown as Env;
  /** What `work` answers, and how many rows the object read for it. */
  const counted = async <T>(work: () => Promise<T>) => {
    rows = 0;
    scans = [];
    return { answer: await work(), rows, scans };
  };
  const ask = (sub: string, group: string, options: object[], manager = false) =>
    counted(async () => {
      const interaction = {
        type: 4,
        guild_id: '123456789',
        member: { user: { id: ME, username: 'faye' }, permissions: manager ? '32' : '0' },
        data: { name: 'craft', options: [{ type: 2, name: group, options: [{ type: 1, name: sub, options }] }] },
      };
      const answer = await Effect.runPromise(craft(env, interaction, 'https://muster.test', () => {}));
      return (answer as { data: { choices: { name: string; value: string }[] } }).data.choices;
    });
  return { env, ask, counted, alarm: () => alarm, stopAlarm: () => void (alarm = null) };
}

const typing = (name: string, value: string) => ({ type: 3, name, value, focused: true });
const character = (value: string) => ({ type: 3, name: 'character', value });

it('reads one character for recipe choices, however many the guild has', async () => {
  const small = guild(1);
  const big = guild(200);
  for (const [sub, options] of [
    ['add', [character('THALIA'), typing('recipe', 'mooncloth')]],
    ['add', [typing('recipe', 'mooncloth')]], // no character named: the last one changed
    ['remove', [character('ána'), typing('recipe', '')]],
  ] as const) {
    const few = await small.ask(sub, 'recipe', [...options]);
    const many = await big.ask(sub, 'recipe', [...options]);
    expect(many.answer).toEqual(few.answer);
    expect(many.answer.length).toBeGreaterThan(0);
    expect(many.rows).toBe(few.rows);
    expect(many.rows).toBeLessThanOrEqual(10);
    expect(many.scans).toEqual([]);
  }
});

it('reads only names and owners for character choices', async () => {
  const g = guild(40);
  const mine = await g.ask('set', 'prof', [typing('character', '')]);
  expect(mine.answer).toEqual([{ name: 'Ána', value: 'Ána' }, { name: 'Thalia', value: 'Thalia' }]);
  expect(mine.rows).toBe(42);
  const all = await g.ask('set', 'prof', [typing('character', 'an')], true);
  expect(all.answer).toHaveLength(25);
  expect(all.answer[0]).toEqual({ name: 'Anaaa (Brakka)', value: 'Anaaa' });
  expect(all.rows).toBe(42);
});

it('counts the characters for the page’s link preview without reading them', async () => {
  let description = '';
  vi.stubGlobal(
    'HTMLRewriter',
    class {
      on(selector: string, handler: { element(el: object): void }) {
        if (selector === 'meta[name="description"]') handler.element({ setAttribute: (_: string, value: string) => void (description = value) });
        return this;
      }
      transform(response: Response) {
        return response;
      }
    },
  );
  const g = guild(200);
  const url = new URL(`https://muster.test/craft/123456789/${PAGE_KEY}`);
  const { rows } = await g.counted(() => Effect.runPromise(craftPage(new Request(url), g.env, url)));
  expect(description).toMatch(/^202 characters logged\./);
  expect(rows).toBeLessThanOrEqual(3);
});

it('still restarts a stopped alarm from autocomplete', async () => {
  const g = guild(1);
  for (const options of [[typing('character', '')], [typing('recipe', '')]]) {
    g.stopAlarm();
    await g.ask('add', 'recipe', options);
    expect(g.alarm()).not.toBeNull();
  }
});
