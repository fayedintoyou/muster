import { MAX_NAME, MAX_SKILL, PROFESSIONS } from '../../src/core/crafting/types';

// The one place that says what a server's crafting data looks like when it is moved from anvil: the export of
// anvil's `GET /api/admin/export/<server>`, read by `CraftingObject.importFromAnvil`. The tables are anvil's, so
// each table's columns are the ones in `CREATE TABLE` in the object's constructor (and `quantity` and
// `crafter_note`, which `addColumns` adds to requests). The check is strict: a table or column that is not
// named here, a missing one, a value of the wrong type or past its bound, refuses the whole dump. `edit_links`
// (two-hour passwords) and muster's own `dm_channels` are never in a dump.
//
// What is not checked here is whether rows clash with one another (two rows with one primary key): the write
// finds that, inside its transaction, and rolls back.

/** A dump larger than this is refused before it is read: the most a real server's holds is a small part of it. */
export const MAX_DUMP_BYTES = 1024 * 1024;

type Column =
  | { kind: 'text'; max: number; min: number; nullable: boolean; pattern?: RegExp; oneOf?: readonly string[] }
  | { kind: 'int'; min: number; max: number; nullable: boolean };

const SAFE = Number.MAX_SAFE_INTEGER;
const SPELL = 2_147_483_647;
const text = (max: number, more: Partial<Extract<Column, { kind: 'text' }>> = {}): Column => ({ kind: 'text', max, min: 1, nullable: false, ...more });
const int = (min = 0, max = SAFE): Column => ({ kind: 'int', min, max, nullable: false });
const maybe = (column: Column): Column => ({ ...column, nullable: true });

/** A Discord id: digits only. The object takes them from interactions, so they are never anything else. */
const id = text(25, { pattern: /^\d{5,25}$/ });
/** A person's name as the server shows it (a nickname, or an account's display name): Discord allows 32 characters. */
const person = text(100);
/** A character's key (its lower-cased name) and its name: 32 characters at most, as `checkCharacterName` allows. */
const key = text(MAX_NAME * 2);
const name = text(MAX_NAME);
const profession = text(32, { oneOf: PROFESSIONS.map((p) => p.id) });

/** Tables in the order they are written, each with its columns and the most rows it may carry. */
export const TABLES = {
  characters: { max: 2_000, columns: { key, name, owner: id, owner_name: person, updated: int() } },
  skills: { max: 8_000, columns: { character: key, profession, skill: int(1, MAX_SKILL) } },
  recipes: { max: 30_000, columns: { character: key, recipe: int(1, SPELL) } },
  last_used: { max: 2_000, columns: { owner: id, character: key } },
  requests: {
    max: 5_000,
    columns: {
      id: int(1),
      recipe: int(1, SPELL),
      asker: id,
      asker_name: person,
      // A message's worth: the note is at most 200 characters, and the rest is the recipe's link and what it takes.
      body: text(2_000),
      claimer: maybe(id),
      claimer_name: maybe(person),
      status: text(9, { oneOf: ['open', 'claimed', 'done', 'cancelled'] }),
      created: int(),
      updated: int(),
      quantity: int(1, 200),
      crafter_note: maybe(text(200)),
    },
  },
  cooldowns: { max: 5_000, columns: { character: key, cooldown: text(64, { pattern: /^[a-z0-9-]+$/ }), ends: int(), notified: int(0, 1) } },
  people: { max: 5_000, columns: { owner: id, reminders: int(0, 1), nudged: int() } },
  events: {
    max: 10_000,
    columns: {
      id: int(1),
      at: int(),
      kind: text(7, { oneOf: ['skill', 'recipe', 'first', 'request'] }),
      character: maybe(name),
      owner: maybe(id),
      recipe: maybe(int(1, SPELL)),
      profession: maybe(profession),
      before: maybe(int()),
      after: maybe(int()),
    },
  },
  // Waiting announcements: a post is a channel message, at most 2,000 characters, and the digest may run longer
  // than that before it is cut, so this takes twice.
  outbox: { max: 500, columns: { id: int(1), content: text(4_000) } },
  bounties: {
    max: 3_000,
    columns: { recipe: int(1, SPELL), reward: text(80, { min: 0 }), set_by: person, created: int(), finder: maybe(name), found_at: maybe(int()) },
  },
} as const satisfies Record<string, { max: number; columns: Record<string, Column> }>;

export type TableName = keyof typeof TABLES;
export const TABLE_NAMES = Object.keys(TABLES) as TableName[];
export type Row = Record<string, string | number | null>;

/** The settings that are copied, each checked. Everything else in a dump's settings is skipped (see `splitSettings`). */
const COPIED: Record<string, { min: number; max: number; pattern?: RegExp }> = {
  pageKey: { min: 12, max: 12, pattern: /^[a-z0-9]{12}$/ },
  title: { min: 0, max: 60 },
  digestAt: { min: 1, max: 16, pattern: /^\d+$/ },
  lastDigest: { min: 1, max: 16, pattern: /^\d+$/ },
  boardSince: { min: 1, max: 16, pattern: /^\d+$/ },
  boardChannel: { min: 5, max: 25, pattern: /^\d{5,25}$/ },
};
export const COPIED_SETTINGS = Object.keys(COPIED);
const MAX_SETTINGS = 32;

export interface Dump {
  server: string;
  exportedAt: number;
  retired: boolean;
  tables: Record<TableName, Row[]>;
  settings: Record<string, string>;
}

class Refusal extends Error {}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Names the first thing wrong with `obj`'s keys: one the schema doesn't have, or one it lacks. */
function exactKeys(obj: Record<string, unknown>, expected: readonly string[], where: string) {
  for (const k of Object.keys(obj)) if (!expected.includes(k)) throw new Refusal(`${where}: there is no "${k.slice(0, 40)}" here.`);
  for (const k of expected) if (!Object.hasOwn(obj, k)) throw new Refusal(`${where}: "${k}" is missing.`);
}

function checkValue(column: Column, value: unknown, where: string): string | number | null {
  if (value === null) {
    if (column.nullable) return null;
    throw new Refusal(`${where} can't be empty.`);
  }
  if (column.kind === 'int') {
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new Refusal(`${where} must be a whole number.`);
    if (value < column.min || value > column.max) throw new Refusal(`${where} is out of range.`);
    return value;
  }
  if (typeof value !== 'string') throw new Refusal(`${where} must be text.`);
  if (value.length < column.min || value.length > column.max) throw new Refusal(`${where} is too ${value.length < column.min ? 'short' : 'long'}.`);
  if (column.pattern && !column.pattern.test(value)) throw new Refusal(`${where} isn't in the form this holds.`);
  if (column.oneOf && !column.oneOf.includes(value)) throw new Refusal(`${where} isn't one this knows.`);
  return value;
}

/** The settings a dump's own are split into: the ones muster keeps, and the names of those it doesn't (never their values). */
export function splitSettings(settings: Record<string, string>): { copied: [string, string][]; skipped: string[] } {
  const copied: [string, string][] = [];
  const skipped: string[] = [];
  for (const [n, v] of Object.entries(settings)) {
    if (COPIED_SETTINGS.includes(n)) copied.push([n, v]);
    else skipped.push(n);
  }
  return { copied, skipped: skipped.sort() };
}

/** Reads and checks a dump, all of it, before anything is written. The error names the table and row (or the
 *  field), never a value from it. */
export function parseDump(raw: string, server: string): { ok: true; dump: Dump } | { ok: false; error: string } {
  try {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Refusal('The body isn’t valid JSON.');
    }
    if (!isObject(parsed)) throw new Refusal('The dump must be a JSON object.');
    exactKeys(parsed, ['version', 'server', 'exportedAt', 'retired', 'tables', 'settings'], 'The dump');
    if (parsed.version !== 1) throw new Refusal('This reads version 1 of the export.');
    if (parsed.server !== server) throw new Refusal('The dump is for a different server than the address names.');
    const exportedAt = checkValue(int(), parsed.exportedAt, 'exportedAt');
    if (typeof parsed.retired !== 'boolean') throw new Refusal('retired must be true or false.');
    if (!isObject(parsed.tables)) throw new Refusal('tables must be an object.');
    exactKeys(parsed.tables, TABLE_NAMES, 'tables');
    const tables = {} as Record<TableName, Row[]>;
    for (const table of TABLE_NAMES) {
      const spec = TABLES[table];
      const rows = parsed.tables[table];
      if (!Array.isArray(rows)) throw new Refusal(`${table} must be a list of rows.`);
      if (rows.length > spec.max) throw new Refusal(`${table} has more than the ${spec.max} rows this takes.`);
      const columns = Object.keys(spec.columns);
      tables[table] = rows.map((row: unknown, n) => {
        const where = `${table} row ${n + 1}`;
        if (!isObject(row)) throw new Refusal(`${where} must be an object.`);
        exactKeys(row, columns, where);
        const out: Row = {};
        for (const [column, rule] of Object.entries(spec.columns)) out[column] = checkValue(rule, row[column], `${where}: ${column}`);
        return out;
      });
    }
    if (!isObject(parsed.settings)) throw new Refusal('settings must be an object.');
    const names = Object.keys(parsed.settings);
    if (names.length > MAX_SETTINGS) throw new Refusal(`settings has more than the ${MAX_SETTINGS} this takes.`);
    const settings: Record<string, string> = {};
    for (const n of names) {
      if (!/^[A-Za-z]{1,32}$/.test(n)) throw new Refusal('settings has a name this can’t hold.');
      const value = parsed.settings[n];
      const rule = COPIED[n];
      if (typeof value !== 'string' || value.length > (rule?.max ?? 200)) throw new Refusal(`setting ${n} must be text of ${rule?.max ?? 200} characters at most.`);
      if (rule && (value.length < rule.min || (rule.pattern && !rule.pattern.test(value)))) throw new Refusal(`setting ${n} isn’t in the form this holds.`);
      settings[n] = value;
    }
    return { ok: true, dump: { server, exportedAt: exportedAt as number, retired: parsed.retired, tables, settings } };
  } catch (e) {
    if (e instanceof Refusal) return { ok: false, error: e.message };
    throw e;
  }
}
