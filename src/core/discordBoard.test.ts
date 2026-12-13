import { describe, expect, it } from 'vitest';
import {
  type BoardEntry,
  type EntryInput,
  board,
  boardDays,
  boardSync,
  dayHeading,
  entryFrom,
  entryLine,
  entryValue,
  eventPanel,
  fingerprint,
  needsText,
  nextRefresh,
  panelId,
  parseBoardSelectId,
  parseEntryValue,
  parsePanelId,
  standing,
  weekOf,
  weeklyDigest,
} from './discordBoard';
import { parseCustomId } from './card';
import type { EventSignups } from './signup';
import type { Person } from './types';
import { zonedInstant } from './time';

const NY = 'America/New_York';
const CHI = 'America/Chicago';
// Sunday 13 December 2026, noon in New York.
const NOW = zonedInstant({ y: 2026, m: 12, d: 13 }, 12 * 60, NY);
const at = (d: number, hour: number) => zonedInstant({ y: 2026, m: 12, d }, hour * 60, NY);

function person(id: string, cls: string, specs: string[], roles: string[]): Person {
  return { id, name: id, roles, cls, specs, spec: '', note: '', level60: true, marks: {}, hasPassword: false, discord: true, alts: [], updated: 0 };
}

const people = [
  person('tank1', 'warrior', ['protection'], ['tank']),
  person('heal1', 'priest', ['holy'], ['healer']),
  person('heal2', 'druid', ['restoration'], ['healer']),
  person('dps1', 'mage', ['frost'], ['dps']),
  person('dps2', 'rogue', ['combat'], ['dps']),
  person('dps3', 'hunter', ['marksmanship'], ['dps']),
];
const poll = { id: 'abcdefgh', title: 'Barrow Deeps', tz: NY, realm: CHI, size: 10, makeup: { tank: 2, healer: 3 }, slot: 30 as const, roles: ['tank', 'healer', 'dps'], mode: 'weekly' as const };

function input(event: EventSignups, extra: Partial<EntryInput> = {}): EntryInput {
  return {
    poll,
    owner: 'raid',
    name: 'Barrow Deeps',
    people,
    team: null,
    raid: { start: 'w4/1200', minutes: 180 },
    night: { night: '2026-12-17', start: at(17, 20), end: at(17, 23), off: false },
    event,
    ...extra,
  };
}

const signups: EventSignups = {
  people: {
    tank1: { status: 'in', at: 1 },
    heal1: { status: 'late', late: 30, at: 2, note: 'hard stop 11' },
    dps1: { status: 'in', at: 3 },
    dps2: { status: 'tentative', at: 4 },
    dps3: { status: 'out', at: 5, note: 'family thing' },
  },
  moves: {},
};

function entry(over: Partial<BoardEntry>): BoardEntry {
  return {
    poll: 'abcdefgh',
    owner: 'raid',
    night: '2026-12-17',
    name: 'Barrow Deeps',
    start: at(17, 20),
    end: at(17, 23),
    state: 'on',
    selection: 'open',
    size: 10,
    want: { tank: 2, healer: 3, dps: 5 },
    filled: { tank: 1, healer: 1, dps: 1 },
    seated: 3,
    waiting: 0,
    maybe: 1,
    ...over,
  };
}

type Row = { components: { type: number; custom_id?: string; label?: string; style?: number; url?: string; options?: { label: string; value: string; description: string }[] }[] };

describe('board entries', () => {
  it('summarises an open night from the same roster as the card', () => {
    const e = entryFrom(input(signups));
    expect(e).toMatchObject({ selection: 'open', seated: 3, maybe: 1, waiting: 0, size: 10, state: 'on' });
    expect(e.filled).toEqual({ tank: 1, healer: 1, dps: 1 });
    expect(needsText(e)).toBe('needs 1 tank, 2 healers, 4 dps');
  });

  it('says full, or a count for a raid of any size', () => {
    expect(needsText(entry({ filled: { tank: 2, healer: 3, dps: 5 }, seated: 10 }))).toBe('full');
    expect(needsText(entry({ size: 0, want: {}, filled: {}, seated: 6 }))).toBe('6 coming');
  });

  it('keeps a curated night’s picks private until the roster is published', () => {
    const curated: EventSignups = { ...signups, moves: { tank1: 'seat', heal1: 'seat', dps1: 'bench' } };
    const before = entryFrom(input(curated, { curation: { published: false } }));
    expect(before).toMatchObject({ selection: 'curated', seated: 0, waiting: 3, published: false });
    expect(before.filled).toEqual({});
    expect(needsText(before)).toBe('3 available for 10');
    const after = entryFrom(input(curated, { curation: { published: true } }));
    expect(after).toMatchObject({ seated: 2, waiting: 1, published: true });
    expect(after.filled).toEqual({ tank: 1, healer: 1 });
    expect(needsText(after)).toBe('needs 1 tank, 2 healers, 5 dps');
  });

  it('writes a line with local and server time, counts and need, and no names', () => {
    const line = entryLine(entryFrom(input(signups)), CHI);
    expect(line).toBe(`<t:${at(17, 20) / 1000}:t> (7–10pm server) **Barrow Deeps** · 3/10 · needs 1 tank, 2 healers, 4 dps · 1 maybe`);
    for (const id of ['tank1', 'heal1', 'dps3', 'family']) expect(line).not.toContain(id);
    expect(entryLine(entry({ state: 'off' }), '')).toBe(`~~<t:${at(17, 20) / 1000}:t> Barrow Deeps~~ · called off`);
    expect(entryLine(entry({ selection: 'curated', published: false, waiting: 31, size: 40, rosterBy: at(16, 20) }), '')).toContain(
      `roster <t:${at(16, 20) / 1000}:R> · 31 available for 40`,
    );
    expect(entryLine(entry({ only: 'Ember Hall' }), '')).toContain('Ember Hall only');
  });
});

describe('the board', () => {
  const entries = [
    entry({ night: '2026-12-13', start: at(13, 20), end: at(13, 23), name: 'Sunday clears' }),
    entry({ night: '2026-12-14', start: at(14, 21), end: at(14, 23), name: 'Pug night', owner: 'pug001', state: 'off' }),
    entry({}),
    entry({ night: '2026-12-26', start: at(26, 20), end: at(26, 23), name: 'Last day in view' }),
    entry({ night: '2026-12-27', start: at(27, 20), end: at(27, 23), name: 'Too far' }),
    entry({ night: '2026-12-12', start: at(12, 20), end: at(12, 23), name: 'Ended' }),
  ];

  it('groups two weeks by the guild’s days, today first, dropping ended and later nights', () => {
    const days = boardDays(entries, NY, NOW);
    expect(days.map((d) => d.date)).toEqual(['2026-12-13', '2026-12-14', '2026-12-17', '2026-12-26']);
    expect(dayHeading('2026-12-13', NY, NOW)).toBe('today · Sun Dec 13');
    expect(dayHeading('2026-12-14', NY, NOW)).toBe('tomorrow · Mon Dec 14');
    expect(dayHeading('2026-12-17', NY, NOW)).toBe('Thu Dec 17');
  });

  it('shows a night still under way after midnight under today', () => {
    const late = entry({ night: '2026-12-12', start: at(12, 23), end: at(13, 2) });
    const justAfter = at(13, 1);
    expect(boardDays([late], NY, justAfter).map((d) => d.date)).toEqual(['2026-12-13']);
  });

  it('is one message with a menu in place of buttons per night, and mentions nobody', () => {
    const msg = board({ channel: '123456789012', tz: NY, realm: CHI, url: 'https://muster.fayelore.com/e/abcdefgh', entries, now: NOW });
    expect(msg.allowed_mentions).toEqual({ parse: [] });
    expect(msg.content).toBeUndefined();
    const json = JSON.stringify(msg);
    expect(json).not.toMatch(/<@/);
    const embed = msg.embeds![0] as { fields: { name: string; value: string }[] };
    expect(embed.fields.map((f) => f.name)).toEqual(['today · Sun Dec 13', 'tomorrow · Mon Dec 14', 'Thu Dec 17', 'Sat Dec 26']);
    const rows = msg.components as Row[];
    expect(rows).toHaveLength(2);
    const select = rows[0].components[0];
    expect(parseBoardSelectId(select.custom_id!)).toEqual({ channel: '123456789012', page: 0 });
    // Called-off nights are on the board but not in the menu.
    expect(select.options!.map((o) => o.label)).toEqual(['today · Sunday clears', 'Thu Dec 17 · Barrow Deeps', 'Sat Dec 26 · Last day in view']);
    expect(select.options![1].description).toBe('7–10pm server · needs 1 tank, 2 healers, 4 dps');
    expect(parseEntryValue(select.options![1].value)).toEqual({ poll: 'abcdefgh', owner: 'raid', night: '2026-12-17' });
    expect(rows[1].components[0]).toMatchObject({ style: 5, label: 'open muster' });
  });

  it('says so when nothing is planned', () => {
    const msg = board({ channel: '123456789012', tz: NY, realm: '', url: 'https://x', entries: [], now: NOW });
    expect((msg.embeds![0] as { description: string }).description).toBe('Nothing planned in the next two weeks.');
    expect(msg.components).toHaveLength(1);
  });

  it('stays inside Discord’s limits with a crowded fortnight', () => {
    const many: BoardEntry[] = [];
    for (let d = 13; d <= 26; d++) {
      for (let h = 0; h < 9; h++) {
        many.push(entry({ night: `2026-12-${d}`, owner: `ev${String(d * 10 + h).padStart(4, '0')}`, start: at(d, 13 + h), end: at(d, 14 + h), name: `A rather long event name number ${h}` }));
      }
    }
    const msg = board({ channel: '123456789012', tz: NY, realm: CHI, url: 'https://x', entries: many, now: NOW });
    const rows = msg.components as Row[];
    expect(rows.length).toBeLessThanOrEqual(5);
    for (const row of rows.slice(0, -1)) expect(row.components[0].options!.length).toBeLessThanOrEqual(25);
    const embed = msg.embeds![0] as { title: string; description?: string; fields: { name: string; value: string }[] };
    expect(embed.fields.length).toBeLessThanOrEqual(25);
    for (const f of embed.fields) expect(f.value.length).toBeLessThanOrEqual(1024);
    const total = embed.title.length + (embed.description ?? '').length + embed.fields.reduce((n, f) => n + f.name.length + f.value.length, 0);
    expect(total).toBeLessThanOrEqual(6000);
    expect(embed.description).toMatch(/^\d+ more on muster\.$/);
  });

  it('is edited only when something people see changed', () => {
    const a = board({ channel: '123456789012', tz: NY, realm: CHI, url: 'https://x', entries, now: NOW });
    const b = board({ channel: '123456789012', tz: NY, realm: CHI, url: 'https://x', entries, now: NOW + 60_000 });
    expect(fingerprint(a)).toBe(fingerprint(b));
    expect(boardSync(undefined, a)).toBe('post');
    expect(boardSync({ channel: '1', message: '2', fingerprint: fingerprint(a) }, b)).toBe('skip');
    expect(boardSync({ channel: '1', message: '2', fingerprint: fingerprint(a), lost: true }, b)).toBe('post');
    const c = board({ channel: '123456789012', tz: NY, realm: CHI, url: 'https://x', entries: [entry({ seated: 4 })], now: NOW });
    expect(boardSync({ channel: '1', message: '2', fingerprint: fingerprint(a) }, c)).toBe('edit');
  });

  it('refreshes at the next night’s end or the guild’s midnight, whichever is first', () => {
    expect(nextRefresh(entries, NY, NOW)).toBe(at(13, 23));
    expect(nextRefresh([], NY, NOW)).toBe(at(14, 0));
  });
});

describe('the private panel', () => {
  const base = { poll, people, team: null, raid: { start: 'w4/1200', minutes: 180 }, url: 'https://x', detail: ['Bring fire resistance'] };

  it('keeps the existing sign-up actions, privately, on panel ids', () => {
    const e = entryFrom(input(signups));
    const msg = eventPanel({ ...base, entry: e, event: signups, viewer: 'tank1', officer: false });
    expect(msg.flags).toBe(64);
    expect(msg.allowed_mentions).toEqual({ parse: [] });
    const rows = msg.components as Row[];
    const labels = rows.flatMap((r) => r.components.map((c) => c.label));
    expect(labels).toEqual(['in', 'late', 'maybe', 'out', 'role / spec', 'on my alt', 'add note', 'muster']);
    expect(rows[0].components[0].style).toBe(3);
    const presses = rows.flatMap((r) => r.components).filter((c) => c.custom_id).map((c) => parsePanelId(c.custom_id!)?.press);
    expect(presses).toEqual(['in', 'late', 'tentative', 'out', 'spec', 'alt', 'note']);
    // Panel ids never collide with the old cards' ids, so both work during the switch-over.
    expect(parseCustomId(panelId('abcdefgh', 'raid', '2026-12-17', 'in'))).toBeNull();
    expect(parsePanelId('m:abcdefgh:raid:2026-12-17:in')).toBeNull();
  });

  it('shows names to members but out notes only to officers and their owner', () => {
    const e = entryFrom(input(signups));
    const member = JSON.stringify(eventPanel({ ...base, entry: e, event: signups, viewer: 'tank1', officer: false }));
    expect(member).toContain('tank1 · warrior');
    expect(member).toContain('heal1 · priest (30m late)');
    expect(member).not.toContain('hard stop 11');
    expect(member).not.toContain('family thing');
    expect(member).toContain('1 can’t make it');
    expect(member).toContain('Bring fire resistance');
    const officer = JSON.stringify(eventPanel({ ...base, entry: e, event: signups, viewer: 'tank1', officer: true }));
    expect(officer).toContain('family thing');
    expect(officer).toContain('hard stop 11');
    const own = JSON.stringify(eventPanel({ ...base, entry: e, event: signups, viewer: 'heal1', officer: false }));
    expect(own).toContain('hard stop 11');
  });

  it('tells the viewer where they stand, open or curated', () => {
    const open = entryFrom(input(signups));
    const s = (viewer: string | null, entry: BoardEntry, event: EventSignups) => standing({ ...base, entry, event, viewer });
    expect(s('tank1', open, signups)).toBe('seated');
    expect(s('dps2', open, signups)).toBe('maybe');
    expect(s('dps3', open, signups)).toBe('out');
    expect(s('heal2', open, signups)).toBe('none');
    expect(s(null, open, signups)).toBe('none');
    const curated: EventSignups = { ...signups, moves: { tank1: 'seat', dps1: 'bench' } };
    const draft = entryFrom(input(curated, { curation: { published: false } }));
    expect(s('tank1', draft, curated)).toBe('pending');
    expect(s('heal1', draft, curated)).toBe('pending');
    const posted = entryFrom(input(curated, { curation: { published: true } }));
    expect(s('tank1', posted, curated)).toBe('picked');
    expect(s('dps1', posted, curated)).toBe('standby');
    expect(s('heal1', posted, curated)).toBe('not picked');
  });

  it('hides a curated draft from members, shows it to officers, and says available', () => {
    const curated: EventSignups = { ...signups, moves: { tank1: 'seat' } };
    const draft = entryFrom(input(curated, { curation: { published: false } }));
    const member = eventPanel({ ...base, entry: draft, event: curated, viewer: 'dps1', officer: false });
    const memberJson = JSON.stringify(member);
    expect(memberJson).not.toContain('tank1');
    expect(memberJson).toContain('Available 3');
    expect(memberJson).toContain('1 tank · 1 healer · 1 dps');
    expect(memberJson).toContain('Officers pick the roster');
    const labels = (member.components as Row[])[0].components.map((c) => c.label);
    expect(labels).toEqual(['available', 'late', 'maybe', 'can’t']);
    const officer = JSON.stringify(eventPanel({ ...base, entry: draft, event: curated, viewer: 'dps1', officer: true }));
    expect(officer).toContain('Picked so far (only officers see this) 1/10');
    expect(officer).toContain('Available, not picked 2');
  });

  it('fits a full 40 with long notes inside one embed', () => {
    const forty = Array.from({ length: 90 }, (_, i) => person(`raider${String(i).padStart(2, '0')}`, 'mage', ['frost'], [i < 6 ? 'tank' : i < 20 ? 'healer' : 'dps']));
    const status = (i: number) => (i < 60 ? 'in' : i < 75 ? 'tentative' : 'out') as 'in' | 'tentative' | 'out';
    const event: EventSignups = { people: Object.fromEntries(forty.map((p, i) => [p.id, { status: status(i), at: i, note: 'x'.repeat(100) }])), moves: {} };
    const big = { ...input(event), people: forty, poll: { ...poll, size: 40, makeup: { tank: 4, healer: 10 } } };
    // Two event notes at their 200-character limit, as the description's detail lines.
    const detail = ['n'.repeat(200), 'm'.repeat(200)];
    const msg = eventPanel({ ...base, detail, poll: big.poll, people: forty, entry: entryFrom(big), event, viewer: 'raider00', officer: true });
    const embed = msg.embeds![0] as { title: string; description: string; fields: { name: string; value: string }[] };
    const total = embed.title.length + embed.description.length + embed.fields.reduce((n, f) => n + f.name.length + f.value.length, 0);
    expect(total).toBeLessThanOrEqual(6000);
    for (const f of embed.fields) expect(f.value.length).toBeLessThanOrEqual(1024);
  });

  it('offers only the link on a called-off night', () => {
    const off = entryFrom(input(signups, { night: { night: '2026-12-17', start: at(17, 20), end: at(17, 23), off: true } }));
    const msg = eventPanel({ ...base, entry: off, event: signups, viewer: 'tank1', officer: false });
    expect((msg.embeds![0] as { title: string }).title).toBe('Called off: Barrow Deeps');
    expect((msg.components as Row[]).flatMap((r) => r.components).map((c) => c.label)).toEqual(['open muster']);
  });
});

describe('pings', () => {
  const entries = [entry({}), entry({ night: '2026-12-25', start: at(25, 20), end: at(25, 23), filled: { tank: 2, healer: 3, dps: 5 }, seated: 10 })];
  const base = { channel: '123456789012', roles: ['555555555555'], entries, tz: NY, boardUrl: 'https://discord.com/channels/1/2/3' };

  it('sends one role-only heads-up a week, never people', () => {
    // Monday 14 December: this week runs to Sunday 20th.
    const monday = at(14, 9);
    expect(weekOf(NY, monday)).toBe('2026-12-14');
    expect(weekOf(NY, NOW)).toBe('2026-12-07');
    const msg = weeklyDigest({ ...base, now: monday });
    expect(msg).toEqual({
      content: '<@&555555555555>\nOne night this week, 1 still looking for people: https://discord.com/channels/1/2/3',
      allowed_mentions: { roles: ['555555555555'] },
    });
    expect(weeklyDigest({ ...base, now: monday, lastWeek: '2026-12-14' })).toBeNull();
    expect(weeklyDigest({ ...base, now: monday, roles: [] })).toBeNull();
    expect(weeklyDigest({ ...base, now: at(28, 9) })).toBeNull();
  });

  it('round-trips the menu’s values', () => {
    expect(parseEntryValue(entryValue({ poll: 'abcdefgh', owner: 'k3m9xq', night: '2026-12-17' }))).toEqual({ poll: 'abcdefgh', owner: 'k3m9xq', night: '2026-12-17' });
    expect(parseEntryValue('nope')).toBeNull();
    expect(parsePanelId(panelId('abcdefgh', 'raid', '2026-12-17', 'late30'))?.press).toBe('late30');
    expect(parsePanelId(panelId('abcdefgh', 'raid', '2026-12-17', 'refresh'))?.press).toBe('refresh');
  });
});

