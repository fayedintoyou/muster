import { describe, expect, it } from 'vitest';
import { type BoardEntry, board, entryFrom, eventPanel } from './discordBoard';
import type { DiscordMessage } from './card';
import { LATE_STEPS, type EventSignups } from './signup';
import type { Person } from './types';
import { zonedInstant } from './time';

// A seeded sweep of crowded and hostile inputs through the two builders that cut text to fit Discord, checking
// every message against Discord's limits. It is deterministic: a failure names its case, and the same seed gives it again.

const NY = 'America/New_York';
const NOW = zonedInstant({ y: 2026, m: 12, d: 13 }, 12 * 60, NY);
const SEED = 20261213;
const CASES = 500;
/** A board lays out up to two weeks of days through Intl, which is slower: fewer, still crowded, cases. */
const BOARD_CASES = 100;

/** mulberry32: a small seeded generator, so a failing case can be run again. */
function rng(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  const pick = <T,>(xs: readonly T[]) => xs[int(0, xs.length - 1)];
  return { next, int, pick };
}
type Rng = ReturnType<typeof rng>;

// Whole pieces only (never half a surrogate pair): ordinary names, wide and combined characters, and markdown or mentions.
const PIECES = ['Aeliana', 'Zoë', '日本語', '🔥', '👨‍👩‍👧‍👦', '‮', '**b**', '_i_', '`c`', '@everyone', '<@1>', '[x](http://e)', '||s||', '~~t~~', '> q', 'a', 'W', ' ', '—'];
const text = (r: Rng, max: number) => {
  let out = '';
  for (let n = r.int(0, max); n > 0; n--) {
    const piece = r.pick(PIECES);
    if (out.length + piece.length > max) break;
    out += piece;
  }
  return out;
};

const CLASSES: [string, string][] = [['mage', 'frost'], ['warrior', 'protection'], ['priest', 'holy'], ['rogue', 'combat'], ['druid', 'restoration']];
const ROLES = ['tank', 'healer', 'dps'];
const STATUSES = ['in', 'in', 'in', 'late', 'tentative', 'out'] as const;

function panelCase(r: Rng) {
  const crowd = r.pick([0, 5, 40, 90, 140, 140]);
  const people: Person[] = Array.from({ length: r.next() < 0.7 ? crowd : r.int(0, crowd) }, (_, i) => {
    const [cls, spec] = r.pick(CLASSES);
    const name = text(r, r.pick([6, 24, 40])) || `p${i}`;
    return { id: `p${String(i).padStart(3, '0')}`, name, roles: [r.pick(ROLES)], cls, specs: [spec], spec: '', note: '', level60: true, marks: {}, hasPassword: false, discord: true, alts: [], updated: 0 };
  });
  const noteMax = r.pick([0, 30, 60, 100, 100]);
  const event: EventSignups = {
    people: Object.fromEntries(
      people.map((p, i) => [p.id, { status: r.pick(STATUSES), at: i, late: r.pick(LATE_STEPS), ...(noteMax ? { note: text(r, noteMax) } : {}) }]),
    ),
    moves: Object.fromEntries(people.flatMap((p) => (r.next() < 0.3 ? [[p.id, r.pick(['seat', 'bench'] as const)]] : []))),
  };
  const size = r.pick([0, 10, 25, 40]);
  const poll = { id: 'abcdefgh', title: text(r, 80) || 'Raid', tz: NY, realm: r.pick(['', 'America/Chicago']), size, makeup: { tank: r.int(0, 4), healer: r.int(0, 10) }, slot: 30 as const, roles: ROLES, mode: 'weekly' as const };
  const night = { night: '2026-12-17', start: zonedInstant({ y: 2026, m: 12, d: 17 }, 20 * 60, NY), end: zonedInstant({ y: 2026, m: 12, d: 17 }, 23 * 60, NY), off: r.next() < 0.1 };
  const entry = entryFrom({ poll, owner: 'raid', name: text(r, r.pick([20, 300])) || 'Night', people, team: null, raid: { start: 'w4/1200', minutes: 180 }, night, event, ...(r.next() < 0.3 ? { curation: { published: r.next() < 0.5 } } : {}) });
  return eventPanel({
    poll, people, team: null, raid: { start: 'w4/1200', minutes: 180 }, entry, event, url: 'https://x', officer: r.next() < 0.6, viewer: people.length ? r.pick(people).id : null,
    detail: Array.from({ length: r.int(0, 4) }, () => text(r, 200)),
  });
}

function boardCase(r: Rng) {
  const entries: BoardEntry[] = Array.from({ length: r.pick([0, 1, 5, 30, 80]) }, (_, i) => {
    const d = r.int(10, 30);
    const h = r.int(0, 22);
    const size = r.pick([0, 10, 25]);
    return {
      poll: 'abcdefgh', owner: `k${String(i).padStart(4, '0')}`, night: `2026-12-${String(d).padStart(2, '0')}`, name: text(r, r.pick([10, 60, 300])) || 'Night',
      start: zonedInstant({ y: 2026, m: 12, d }, h * 60, NY), end: zonedInstant({ y: 2026, m: 12, d }, (h + 1) * 60, NY),
      state: r.pick(['on', 'on', 'off', 'moved'] as const), selection: r.pick(['open', 'curated'] as const), size,
      want: (size ? { tank: 2, healer: 3, dps: size - 5 } : {}) as Record<string, number>, filled: (size ? { tank: r.int(0, 2), healer: r.int(0, 3), dps: r.int(0, size - 5) } : {}) as Record<string, number>,
      seated: r.int(0, size), waiting: r.int(0, 30), maybe: r.int(0, 30), ...(r.next() < 0.5 ? { published: true } : {}),
    };
  });
  return board({ channel: '123456789012', tz: NY, realm: r.pick(['', 'America/Chicago']), url: 'https://x', entries, now: NOW, ...(r.next() < 0.5 ? { title: text(r, 400) } : {}) });
}

type Part = { custom_id?: string; label?: string; placeholder?: string; options?: { label: string; value: string; description?: string }[]; components?: Part[] };
type Embed = { title?: string; description?: string; fields?: { name: string; value: string }[] };

/** Discord's limits, as far as a message of ours can break them. Returns what it broke, or nothing. */
function broken(m: DiscordMessage): string[] {
  const bad: string[] = [];
  const over = (what: string, got: number, max: number) => got > max && bad.push(`${what} is ${got}, over ${max}`);
  over('content', (m.content ?? '').length, 2000);
  let all = 0;
  for (const e of (m.embeds ?? []) as Embed[]) {
    const fields = e.fields ?? [];
    const size = (e.title ?? '').length + (e.description ?? '').length + fields.reduce((n, f) => n + f.name.length + f.value.length, 0);
    all += size;
    over('title', (e.title ?? '').length, 256);
    over('description', (e.description ?? '').length, 4096);
    over('fields', fields.length, 25);
    for (const f of fields) {
      over(`field “${f.name.slice(0, 20)}” value`, f.value.length, 1024);
      over('field name', f.name.length, 256);
      if (!f.value || !f.name) bad.push('an empty field name or value');
    }
  }
  over('the embeds together', all, 6000);
  const rows = (m.components ?? []) as Part[];
  over('action rows', rows.length, 5);
  for (const part of rows.flatMap((row) => row.components ?? [])) {
    over('custom id', (part.custom_id ?? '').length, 100);
    over('label', (part.label ?? '').length, 100);
    over('placeholder', (part.placeholder ?? '').length, 150);
    over('options', (part.options ?? []).length, 25);
    for (const o of part.options ?? []) for (const [k, v] of Object.entries(o)) over(`option ${k}`, String(v).length, 100);
  }
  return bad;
}

/** In a panel, each cut field's lines shown plus its “N more” must equal the total its name gives. */
function miscounted(m: DiscordMessage): string[] {
  const bad: string[] = [];
  for (const f of ((m.embeds?.[0] as Embed).fields ?? [])) {
    const total = f.name.match(/ (\d+)(?:\/\d+)?$/);
    if (!total || f.name === 'Your answer' || /can’t make it$/.test(f.value) || /^Available \d+$/.test(f.name)) continue;
    const lines = f.value.split('\n');
    const more = lines.at(-1)!.match(/^…and (\d+) more on muster$/);
    const shown = more ? lines.length - 1 : f.value === '—' ? 0 : lines.length;
    if (shown + Number(more?.[1] ?? 0) !== Number(total[1])) bad.push(`“${f.name}”: ${shown} shown + ${more?.[1] ?? 0} more is not ${total[1]}`);
  }
  return bad;
}

describe('a sweep of crowded and hostile inputs', () => {
  it('keeps every private panel inside Discord’s limits and counts what it cuts', () => {
    const r = rng(SEED);
    for (let i = 0; i < CASES; i++) {
      const m = panelCase(r);
      expect([...broken(m), ...miscounted(m)], `panel case ${i} of seed ${SEED}`).toEqual([]);
    }
  });

  it('keeps every board inside Discord’s limits', () => {
    const r = rng(SEED + 1);
    for (let i = 0; i < BOARD_CASES; i++) expect(broken(boardCase(r)), `board case ${i} of seed ${SEED + 1}`).toEqual([]);
  });
});
